// Evals are just evals (Cameron, 2026-12-10: "if we're eval-ing something, it cannot go public"; "I want an extremely
// aggressive design to make sure that evals are JUST EVALS"). Eval trials that ran on the host used the agent's real
// session, and its policy let them post to Bluesky: 35 posts on Void's account in one night.
//
// This is the host's last layer: every run made for an eval (a trial, a held-out eval run, an episode replay,
// checkpoint scoring, a trainer's reward, a rollout sample, the sleep-time pass, the examiner) runs inside
// withEvalRun, and every outbound path asks evalRefusal before it acts:
//
// - the PDS clients (atproto/xrpc.ts xrpc, oauth.ts oauthCall): reads pass; writes pass only into Languid's own private
//   spaces (space types ai.languid.*: the scratch copy, the agent's space for its own results, the holdout, training
//   spaces; never an inbox or a group's space, which other people read); a public repo write (createRecord, putRecord, deleteRecord, applyWrites) or a write into anyone else's space
//   (a Colibri channel) is refused;
// - each channel sender (Discord REST, Telegram's Bot API, email, browser push): refused outright.
//
// A refusal throws EvalWriteRefused (the tool call fails; nothing is sent) and reports a breach (ops, kind eval-breach):
// reaching this layer means a layer above (no real session, stub tools) let something through.

import { AsyncLocalStorage } from 'node:async_hooks'
import { parseSpaceUri } from './space-uri.ts'
import { dropped } from './dropped.ts'

export type EvalKind = 'trial' | 'gate' | 'episode' | 'checkpoint' | 'reward' | 'sample' | 'sleep' | 'examiner' | 'judge'

export interface EvalRun {
  kind: EvalKind
  /** The agent it's for, for the breach report. */
  agent?: string
  /** Its computer is a confined workspace (factory.ts: one directory, no network): its tools may run. */
  confined?: boolean
}

/** Tools that are fakes already (an eval case's fixture tools): they run in an eval, since they reach nothing. */
const fakeTools = new WeakSet<object>()
export const markFake = <T extends object>(tool: T): T => (fakeTools.add(tool), tool)
export const isFake = (tool: object) => fakeTools.has(tool)

const store = new AsyncLocalStorage<EvalRun>()

/** Run `fn` as an eval run: nothing it does may leave Languid's own private spaces. */
export const withEvalRun = <T>(run: EvalRun, fn: () => T): T => store.run(run, fn)

/**
 * Run `fn` outside any eval run: the host's own bookkeeping for an eval (recording its scores and progress in Languid's
 * own training space, with the host's own sessions, which may sign in again) is not part of the eval. Only the model's
 * runs stay inside withEvalRun; the guard itself is never loosened (createSession stays refused in an eval).
 */
export const outsideEvalRun = <T>(fn: () => T): T => store.exit(fn)

/** The eval run this code is part of, if any. */
export const evalRun = (): EvalRun | undefined => store.getStore()

export class EvalWriteRefused extends Error {
  constructor(what: string) {
    super(`Not in an eval: ${what}. An eval never writes outside its own space or sends anything.`)
    this.name = 'EvalWriteRefused'
  }
}

/** Breaches: who hears of them (server.ts: an ops event), and how many there were since start. */
let onBreach: ((b: { what: string; run: EvalRun; at: string }) => void) | undefined
export const setBreachHandler = (fn: typeof onBreach) => void (onBreach = fn)
export const breaches: { what: string; kind: EvalKind; agent?: string; at: string }[] = []
/** Since when `breaches` counts: this process's start. */
export const guardSince = new Date().toISOString()

/** Refuse `what` inside an eval run: throws EvalWriteRefused and reports the breach. Outside one, nothing. */
export function refuseInEval(what: string): void {
  const run = store.getStore()
  if (!run) return
  const b = { what, run, at: new Date().toISOString() }
  breaches.push({ what, kind: run.kind, ...(run.agent ? { agent: run.agent } : {}), at: b.at })
  if (breaches.length > 200) breaches.shift()
  try {
    onBreach?.(b)
  } catch (e) {
    dropped('A failing report never lets the write through', e)
  }
  throw new EvalWriteRefused(what)
}

/** Writes into these space types stay private: Languid's own (agent, holdout, training, telemetry). */
const OWN_SPACE = /^ai\.languid\./
/**
 * Languid's types that other people read: an inbox is someone else's publicWrite space (dm_send and a run's end write
 * there), a group's notes space is shared with its members. Refused before OWN_SPACE lets the rest through.
 */
const SHARED_SPACE = new Set(['ai.languid.space.inbox', 'ai.languid.space.group'])

const spaceTypeOf = (space: unknown): string | undefined => (typeof space === 'string' ? parseSpaceUri(space)?.spaceType : undefined)

/**
 * Whether an XRPC call may go out from an eval run, and if not, what it would have done. Queries (GET) pass. Of the
 * procedures, a blob upload passes (a blob is private until a record names it), and space writes pass when the space
 * is one of Languid's own private types. Every other procedure is refused: a public repo write, a write in someone
 * else's space, an account or identity change, any call to another service.
 */
export function evalRefusal(nsid: string, opts: { body?: unknown; params?: Record<string, unknown>; method?: string }): string | undefined {
  if (!store.getStore()) return undefined
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')
  if (method === 'GET') return undefined
  if (nsid === 'com.atproto.repo.uploadBlob') return undefined
  if (nsid.startsWith('com.atproto.space.') || nsid.startsWith('com.atproto.memberspace.')) {
    const body = (opts.body && typeof opts.body === 'object' ? opts.body : {}) as Record<string, unknown>
    const type = typeof body.spaceType === 'string' ? body.spaceType : spaceTypeOf(body.space ?? opts.params?.space)
    if (type && !SHARED_SPACE.has(type) && OWN_SPACE.test(type)) return undefined
    return `${nsid} in ${type ?? 'another'} space`
  }
  return nsid
}

/** The PDS clients' chokepoint: refuse a call an eval run may not make. */
export function guardXrpc(nsid: string, opts: { body?: unknown; params?: Record<string, unknown>; method?: string }): void {
  const why = evalRefusal(nsid, opts)
  if (why) refuseInEval(why)
}
