// Writes to the account an agent operates (phase 2 of agents as account operators, 2026-12-10): ai.languid.account.applyWrites
// creates, updates and deletes records in the agent's own public repo only, each through its gate (src/account-gates.ts).
// Never refuses the whole batch; Ask asks the owner once, with a card that shows what would change. A run that writes more
// than BLAST_WRITES records or deletes more than BLAST_DELETES asks once with the full list, unless the app's root is set
// to Always for that action. Every write the agent makes is kept in a change log in its private space (before and after),
// written before the writes when the change is bulk, so the owner can undo one change or a whole run.
//
// Creates and updates carry the agent marker: "ai.languid.agent": { did, op }. Writes go to the PDS in chunks, paced under
// its rate limits.

import { appOf, clearAppsCache, isNsid, kindOne, kindPlural, type OwnAccount } from './account-apps.ts'
import { resolveGate, type AccountGates, type Resolved } from './account-gates.ts'
import type { PdsCall } from './atproto/xrpc.ts'
import { tid } from './atproto/tid.ts'
import { NSID } from './records.ts'

export type WriteAction = 'create' | 'update' | 'delete'

export interface AccountWrite {
  action: WriteAction
  collection: string
  rkey?: string
  value?: Record<string, unknown>
}

/** One entry of the change log (NSID.accountChange), in the agent's private space. */
export interface AccountChange {
  uri: string
  action: WriteAction
  /** The record before the change: absent for a create. */
  before?: { cid?: string; value: unknown }
  /** The record after it: absent for a delete. */
  after?: { cid?: string; value: unknown }
  /** The run it was part of (RunTally.id), or the tool call's rkey outside a run. */
  run?: string
  thread?: string
  call?: string
  /** How it was allowed: the gate was Always, the owner said yes, or the owner made it (an undo from the Apps tab). */
  approval: 'always' | 'asked' | 'owner'
  /** planned: saved before a bulk change; applied once it went through; failed when the PDS refused it. */
  status: 'planned' | 'applied' | 'failed'
  /** This change undoes that one (its rkey). */
  undoes?: string
  /** The change that undid this one. */
  undoneBy?: string
  error?: string
  createdAt: string
}

export const MAX_WRITES = 200
export const BLAST_WRITES = 25
export const BLAST_DELETES = 5
/** Writes per applyWrites call, and the wait between calls when a change needs more than one. */
const CHUNK = 10
const PACE_MS = 1_000
const MAX_VALUE_BYTES = 100_000
/** The marker every create and update carries. */
export const AGENT_MARKER = 'ai.languid.agent'

const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/
const isRkey = (s: unknown): s is string => typeof s === 'string' && RKEY_RE.test(s) && s !== '.' && s !== '..'
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A caller's writes, checked: at most MAX_WRITES, NSIDs, record keys, and a record for each create and update. */
export function parseWrites(input: unknown): AccountWrite[] {
  if (!Array.isArray(input) || !input.length) throw new Error('writes must be a list of 1 to 200 writes')
  if (input.length > MAX_WRITES) throw new Error(`at most ${MAX_WRITES} writes at once`)
  const seen = new Set<string>()
  return input.map((w, i) => {
    if (!isObj(w)) throw new Error(`writes[${i}] must be an object`)
    const action = w.action
    if (action !== 'create' && action !== 'update' && action !== 'delete') throw new Error(`writes[${i}].action must be create, update or delete`)
    if (!isNsid(w.collection)) throw new Error(`writes[${i}].collection must be a collection NSID`)
    const rkey = w.rkey === undefined || w.rkey === '' ? undefined : w.rkey
    if (rkey !== undefined && !isRkey(rkey)) throw new Error(`writes[${i}].rkey is not a record key`)
    if (action !== 'create' && rkey === undefined) throw new Error(`writes[${i}]: ${action} needs the record's rkey`)
    let value: Record<string, unknown> | undefined
    if (action !== 'delete') {
      const v = w.value ?? w.record
      if (!isObj(v)) throw new Error(`writes[${i}].value must be the record, an object`)
      if (JSON.stringify(v).length > MAX_VALUE_BYTES) throw new Error(`writes[${i}].value is over ${MAX_VALUE_BYTES / 1000} kB`)
      if (v.$type !== undefined && v.$type !== w.collection) throw new Error(`writes[${i}].value.$type must be ${w.collection}`)
      value = v
    }
    const key = rkey ? `${w.collection}/${rkey}` : ''
    if (key && seen.has(key)) throw new Error(`writes[${i}]: ${key} appears twice`)
    if (key) seen.add(key)
    return { action, collection: w.collection, ...(rkey ? { rkey } : {}), ...(value ? { value } : {}) }
  })
}

export const gateActionOf = (a: WriteAction) => (a === 'delete' ? 'delete' : 'write')

/** Whether an Always came from an app's root or above (app.bsky.*, ai.languid.*): the app is the agent's outright, no cap. */
export function wholeApp(r: Resolved, nsid: string): boolean {
  if (r.gate !== 'always' || !r.from.endsWith('*')) return false
  const prefix = r.from.slice(0, -1).replace(/\.$/, '')
  return !prefix || appOf(nsid).id.startsWith(prefix)
}

/** What a run has written so far through applyWrites, for the blast-radius caps. */
export interface RunWrites {
  writes: number
  deletes: number
}

export interface Plan {
  /** Why nothing may run: a write whose gate is Never. */
  refused?: string
  /** Why the owner must say yes first. */
  ask?: string
  /** Each write's gate. */
  gates: Resolved[]
}

/** How a batch goes: refused if any write's gate is Never; asked if any is Ask, or past the run's caps outside a whole app. */
export function planWrites(g: AccountGates | undefined, writes: AccountWrite[], so: RunWrites = { writes: 0, deletes: 0 }): Plan {
  const gates = writes.map((w) => resolveGate(g, w.collection, gateActionOf(w.action)))
  const never = writes.findIndex((_, i) => gates[i].gate === 'never')
  if (never >= 0) {
    const w = writes[never]
    const why = gates[never].from === 'floor' ? 'Languid keeps it' : gates[never].from === 'bluesky' ? 'Bluesky is read only until your owner turns on writes in Apps' : `your owner set ${gates[never].from} to Never`
    return { refused: `${w.action} in ${w.collection} is not allowed: ${why}. Nothing was written.`, gates }
  }
  if (gates.some((r) => r.gate === 'ask')) return { ask: 'your owner asks first for these', gates }
  const writing = writes.filter((w) => w.action !== 'delete').length
  const deleting = writes.length - writing
  const capped = (i: number) => !wholeApp(gates[i], writes[i].collection)
  if (so.writes + writing > BLAST_WRITES && writes.some((w, i) => w.action !== 'delete' && capped(i))) return { ask: `more than ${BLAST_WRITES} writes in one run`, gates }
  if (so.deletes + deleting > BLAST_DELETES && writes.some((w, i) => w.action === 'delete' && capped(i))) return { ask: `more than ${BLAST_DELETES} deletes in one run`, gates }
  return { gates }
}

/** What the writes do, in words after "… would like to": "post on Bluesky", "delete 6 likes on Bluesky", "make 14 changes on Tangled". */
export function writesSentence(writes: { action: WriteAction; collection: string }[]): string {
  const apps = new Set(writes.map((w) => appOf(w.collection).name))
  const where = apps.size === 1 ? `on ${[...apps][0]}` : 'on your account'
  const verb = (a: WriteAction) => (a === 'create' ? 'add' : a === 'update' ? 'change' : 'delete')
  if (writes.length === 1) {
    const [w] = writes
    return `${verb(w.action)} ${kindOne(w.collection)} ${where}`
  }
  const same = writes.every((w) => w.action === writes[0].action && w.collection === writes[0].collection)
  return same ? `${verb(writes[0].action)} ${writes.length} ${kindPlural(writes[0].collection)} ${where}` : `make ${writes.length} changes ${where}`
}

/** What a run of applyWrites needs: the account, a session call, where the change log lives, and the run it belongs to. */
export interface WriteEnv {
  self: OwnAccount
  call: PdsCall
  log: ChangeLog
  run?: string
  thread?: string
  callId?: string
  approval: AccountChange['approval']
  /** Waits between chunks (tests pass a fake). */
  sleep?: (ms: number) => Promise<void>
}

export interface ChangeLog {
  put(rkey: string, value: AccountChange): Promise<void>
  list(): { rkey: string; value: AccountChange }[]
}

export interface WriteResult {
  uri: string
  cid?: string
  action: WriteAction
  /** The change log entry's rkey. */
  change: string
}

/** One write on its way: its key, the record before it, what it writes, and its change log entry's key. */
interface Item {
  w: AccountWrite
  rkey: string
  before?: { cid?: string; value: unknown }
  value?: Record<string, unknown>
  change: string
  uri: string
  /** The change this write undoes. */
  undoes?: string
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** A create or update's record with $type and the agent marker. */
export function stamped(w: AccountWrite, agentDid: string): Record<string, unknown> {
  return { ...w.value, $type: w.collection, [AGENT_MARKER]: { did: agentDid, op: w.action === 'create' ? 'create' : 'update' } }
}

/** The record as it is now, or undefined when there is none. */
async function current(call: PdsCall, did: string, collection: string, rkey: string): Promise<{ cid?: string; value: unknown } | undefined> {
  try {
    const r = await call<{ cid?: string; value: unknown }>('com.atproto.repo.getRecord', { params: { repo: did, collection, rkey } })
    return { ...(r.cid ? { cid: r.cid } : {}), value: r.value }
  } catch (e: unknown) {
    const err = (e as { error?: string; status?: number }) ?? {}
    if (err.error === 'RecordNotFound' || err.status === 404 || /RecordNotFound|Could not locate record/i.test(String((e as Error)?.message))) return undefined
    throw e
  }
}

/**
 * Apply writes to the agent's own repo and log each one. `mark` stamps creates and updates with the agent marker (an undo
 * puts the record back as it was, so it doesn't). Returns what went through; throws only when nothing did.
 */
export async function applyWrites(env: WriteEnv, writes: AccountWrite[], o: { mark?: boolean; undoes?: (i: number) => string | undefined; /** An undo's delete of a record that is already gone counts as done. */ skipMissing?: boolean } = {}): Promise<{ results: WriteResult[]; error?: string }> {
  const { self, call } = env
  const sleep = env.sleep ?? realSleep
  const mark = o.mark !== false
  // Each write's record before it, and its key. An undo's delete of what is already gone needs no write.
  const results0: WriteResult[] = []
  const items: Item[] = []
  for (const [n, w] of writes.entries()) {
    const rkey = w.rkey ?? tid()
    const before = w.action === 'create' ? undefined : await current(call, self.did, w.collection, rkey)
    if (w.action === 'delete' && !before) {
      if (o.skipMissing) {
        results0.push({ uri: `at://${self.did}/${w.collection}/${rkey}`, action: 'delete', change: '' })
        continue
      }
      throw new Error(`there is no ${w.collection} record ${rkey} to delete. Nothing was written.`)
    }
    const value = w.action === 'delete' ? undefined : mark ? stamped(w, self.did) : { ...w.value, $type: w.collection }
    const undoes = o.undoes?.(n)
    items.push({ w, rkey, before, value, change: tid(), uri: `at://${self.did}/${w.collection}/${rkey}`, ...(undoes ? { undoes } : {}) })
  }
  const entry = (it: Item, status: AccountChange['status'], cid?: string, error?: string): AccountChange => ({
    uri: it.uri,
    action: it.w.action,
    ...(it.before ? { before: it.before } : {}),
    ...(it.value ? { after: { ...(cid ? { cid } : {}), value: it.value } } : {}),
    ...(env.run ? { run: env.run } : {}),
    ...(env.thread ? { thread: env.thread } : {}),
    ...(env.callId ? { call: env.callId } : {}),
    approval: env.approval,
    status,
    ...(it.undoes ? { undoes: it.undoes } : {}),
    ...(error ? { error } : {}),
    createdAt: new Date().toISOString(),
  })
  // A bulk change is snapshotted first: every record's value before it, in the log, before anything is written.
  const bulk = items.length > BLAST_WRITES
  if (bulk) for (const it of items) await env.log.put(it.change, entry(it, 'planned'))
  const results: WriteResult[] = [...results0]
  let error: string | undefined
  for (let at = 0; at < items.length; at += CHUNK) {
    const chunk = items.slice(at, at + CHUNK)
    if (at > 0) await sleep(PACE_MS)
    const ops = chunk.map((it) =>
      it.w.action === 'delete'
        ? { $type: 'com.atproto.repo.applyWrites#delete', collection: it.w.collection, rkey: it.rkey }
        : it.w.action === 'create' || !it.before
          ? { $type: 'com.atproto.repo.applyWrites#create', collection: it.w.collection, rkey: it.rkey, value: it.value }
          : { $type: 'com.atproto.repo.applyWrites#update', collection: it.w.collection, rkey: it.rkey, value: it.value },
    )
    let out: { results?: { cid?: string }[] } | undefined
    try {
      out = await applyChunk(call, self.did, ops, sleep)
    } catch (e: unknown) {
      error = e instanceof Error ? e.message : String(e)
      for (const it of chunk) if (bulk) await env.log.put(it.change, entry(it, 'failed', undefined, error))
      // The rest weren't tried: a planned entry for them is no change at all.
      for (const it of items.slice(at + CHUNK)) if (bulk) await env.log.put(it.change, entry(it, 'failed', undefined, 'not tried'))
      break
    }
    for (const [j, it] of chunk.entries()) {
      const cid = out?.results?.[j]?.cid
      await env.log.put(it.change, entry(it, 'applied', cid))
      results.push({ uri: it.uri, ...(cid ? { cid } : {}), action: it.w.action, change: it.change })
    }
  }
  if (results.length > results0.length) clearAppsCache(self.did)
  if (results.length === results0.length && error) throw new Error(`${error}. Nothing was written.`)
  return { results, ...(error ? { error: `${results.length} of ${items.length} written; then: ${error}` } : {}) }
}

/** One applyWrites call; a rate limit waits once (up to a minute) and tries again. */
async function applyChunk(call: PdsCall, did: string, writes: object[], sleep: (ms: number) => Promise<void>) {
  try {
    return await call<{ results?: { cid?: string }[] }>('com.atproto.repo.applyWrites', { body: { repo: did, writes } })
  } catch (e: unknown) {
    const status = (e as { status?: number })?.status
    if (status !== 429) throw e
    await sleep(60_000)
    return await call<{ results?: { cid?: string }[] }>('com.atproto.repo.applyWrites', { body: { repo: did, writes } })
  }
}

/** The write that undoes a change: delete what was created, put back what was changed or deleted. */
export function inverseOf(c: AccountChange): AccountWrite {
  const m = /^at:\/\/[^/]+\/([^/]+)\/([^/]+)$/.exec(c.uri)
  if (!m) throw new Error(`${c.uri} is not a record URI`)
  const [, collection, rkey] = m
  if (c.action === 'create') return { action: 'delete', collection, rkey }
  const before = c.before?.value
  if (!isObj(before)) throw new Error(`the change to ${c.uri} has no earlier record to put back`)
  const { $type: _t, ...value } = before
  return { action: c.action === 'delete' ? 'create' : 'update', collection, rkey, value }
}

/** The changes an undo reverses: one change, or every change of a run, newest first; each applied and not yet undone. */
export function toUndo(log: { rkey: string; value: AccountChange }[], o: { change?: string; run?: string }): { rkey: string; value: AccountChange }[] {
  const open = (c: { rkey: string; value: AccountChange }) => c.value.status === 'applied' && !c.value.undoneBy && !c.value.undoes
  if (o.change) {
    const c = log.find((x) => x.rkey === o.change)
    if (!c) throw new Error(`no change ${o.change}`)
    if (!open(c)) throw new Error(c.value.undoneBy ? 'that change is already undone' : 'that change has nothing to undo')
    return [c]
  }
  if (o.run) {
    const list = log.filter((x) => x.value.run === o.run && open(x)).sort((a, b) => (a.rkey < b.rkey ? 1 : -1))
    if (!list.length) throw new Error('that run has no changes left to undo')
    return list
  }
  throw new Error('give change or run')
}

/** Undo changes, newest first, and mark each undone. */
export async function undoChanges(env: WriteEnv, changes: { rkey: string; value: AccountChange }[]): Promise<{ results: WriteResult[]; error?: string }> {
  const writes = changes.map((c) => inverseOf(c.value))
  const out = await applyWrites(env, writes, { mark: false, undoes: (i) => changes[i].rkey, skipMissing: true })
  for (const c of changes) {
    const r = out.results.find((x) => x.uri === c.value.uri)
    if (r) await env.log.put(c.rkey, { ...c.value, undoneBy: r.change })
  }
  return out
}

/** The change log, newest first. */
export const newestFirst = <T extends { rkey: string }>(list: T[]) => [...list].sort((a, b) => (a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0))

export const CHANGE_NSID = NSID.accountChange
