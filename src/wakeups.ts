// One authoritative dispatcher, replaceable observers, no durable queue status.
// A work item is a wakeup with no successful assistant message naming its URI + CID.
// Machines (src/machines.ts) fire through here too: each firing is a wakeup of kind "machine".
// The tool-free worker below runs old schedule and job wakeups; Machine wakeups are runs in the turn loop (launchMachine in src/server.ts).
import { createHash } from 'node:crypto'
import type { SpaceOp, SpaceRecord, SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import type { Harness } from './harness.ts'
import { openWakeups } from './work.ts'
import { REMOTE_OK } from './remote-steps.ts'
import { STEP_OPTION } from './meter.ts'
import { advance, directLane } from './step.ts'
import { MANAGED_MARKUP } from './owners.ts'
import type { WorkIndex } from './work-index.ts'
import { machineScope, awaitingOwner, batchPrompt, jobKey, jobPrompt, migrateLegacy, recordBatch, recordFires, recordKey, recordPrompt, runsToday, settledConversations, settledKey, type WatchedRecord } from './machines.ts'
import { NSID, now, type Machine, type Message, type Schedule, type StrongRef, type Thread, type ToolJob, type Wakeup } from './records.ts'
import { dropped } from './dropped.ts'

export const ref = (r: SpaceRecord): StrongRef => ({ uri: r.uri, cid: r.cid })
export const occurrenceKey = (source: StrongRef, at: string) => createHash('sha256').update(JSON.stringify([source.uri, source.cid, at])).digest('hex')
export function dueAt(schedule: Schedule, time: number): string | undefined {
  if (schedule.enabled !== true) return
  const start = Date.parse(schedule.startsAt)
  if (!Number.isFinite(start) || start > time) return
  const interval = schedule.intervalSeconds
  if (interval === undefined) return new Date(start).toISOString()
  if (!Number.isSafeInteger(interval) || interval < 60) return
  return new Date(start + Math.floor((time - start) / (interval * 1000)) * interval * 1000).toISOString()
}

export function validateSchedule(input: any, owner: string): Schedule {
  if (typeof input?.prompt !== 'string' || !input.prompt.trim() || Buffer.byteLength(input.prompt, 'utf8') > 8000) throw new Error('prompt must be 1-8000 UTF-8 bytes')
  if (typeof input.startsAt !== 'string' || !Number.isFinite(Date.parse(input.startsAt))) throw new Error('startsAt must be an ISO timestamp')
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(input.startsAt)) throw new Error('startsAt must include a timezone')
  if (input.intervalSeconds !== undefined && (!Number.isSafeInteger(input.intervalSeconds) || input.intervalSeconds < 60 || input.intervalSeconds > 366 * 86400)) throw new Error('intervalSeconds must be an integer between 60 and 31622400')
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('enabled must be boolean')
  return { prompt: input.prompt.trim(), startsAt: new Date(input.startsAt).toISOString(), ...(input.intervalSeconds === undefined ? {} : { intervalSeconds: input.intervalSeconds }), enabled: input.enabled ?? true, authorizedBy: owner, createdAt: now() }
}

/** Wakeups whose run hasn't finished: the "not done" rule's (src/work.ts). */
export function pendingWakeups(wakeups: SpaceRecord<Wakeup>[], messages: SpaceRecord<Message>[]): SpaceRecord<Wakeup>[] {
  return openWakeups(wakeups, messages)
}

/** The records reconcileWakeups reads, listed before the agent lock (listWakeupInputs). */
export interface WakeupListing {
  schedules: SpaceRecord<Schedule>[]
  machines: SpaceRecord<Machine>[]
  wakeups: SpaceRecord<Wakeup>[]
  /** All of them after a full listing; after an op-log check, only those created or changed since. */
  messages?: SpaceRecord<Message>[]
  threads?: SpaceRecord<Thread>[]
  /** The harness's `removed` count when the listing started: a record deleted since makes it stale. */
  removed: number
  /** Record in the work index how far this listing read, once the harness has taken it in. */
  saveRev?: () => void
  /** For recordWritten Machines: the records of each collection they watch, by collection. */
  watched?: Map<string, WatchedRecord[]>
}

/**
 * Where a harness finds the records recordWritten routines watch. The service sets it (the agent's own
 * space, plus the ops space and shared feedback for the maintainer's agents); without it, only the
 * agent's own space is watched.
 */
export interface RecordWatch {
  watchRecords?(collection: string): Promise<WatchedRecord[]>
}

/** The collections the agent's enabled recordWritten Machines watch. */
const watchedCollections = (machines: SpaceRecord<Machine>[]) =>
  [...new Set(machines.filter((m) => m.value.enabled === true && m.value.trigger?.type === 'recordWritten').map((m) => (m.value.trigger as { collection: string }).collection))]

/** Read what recordWritten routines watch. Best effort: a collection that can't be read is left out. */
async function watchInputs(h: Harness, machines: SpaceRecord<Machine>[]): Promise<Map<string, WatchedRecord[]>> {
  const w = h as unknown as RecordWatch
  const out = new Map<string, WatchedRecord[]>()
  for (const c of watchedCollections(machines)) {
    try {
      out.set(c, w.watchRecords ? await w.watchRecords(c) : (await h.repo.list(c)).map((r) => ({ uri: r.uri, cid: r.cid, value: r.value })))
    } catch (e) {
      dropped("a watched collection that won't list: skip it this pass", e)
    }
  }
  return out
}

/** How often the service re-reads a whole history to repair a harness's cache after writes whose response was lost. */
export const FULL_LIST_MS = 10 * 60_000
const fullListedAt = new WeakMap<object, number>()

/** More changed records than this since the last check: list the whole history instead of reading them one by one. */
export const OPLOG_MAX_FETCH = 100
const OPLOG_MAX_OPS = 1000
/** The collections the repair reads: the harness keeps its own writes to everything else, or lists it each tick. */
const REPAIRED = new Set<string>([NSID.message, NSID.thread])

/** Reading a space's op log since the last check instead of its whole history (docs/work.md#index). */
export interface OpLog {
  index: WorkIndex
  /** An op-log check that fell back to a full listing: why, and counts only. */
  onFallback?: (reason: 'error' | 'too-many', counts: { ops: number }) => void
}

/**
 * Read what reconcileWakeups needs, without the agent lock (network only). The small collections are
 * read every time. Messages and threads, an agent's whole history, only on a harness's first call and
 * then every FULL_LIST_MS (or with `full`): the harness loaded them and keeps them up to date itself.
 * With an op log, a timed repair reads only what changed since the rev the index holds, and lists the
 * whole history only when there is no rev yet or the log can't answer.
 */
export async function listWakeupInputs(h: Harness, full?: boolean, opLog?: OpLog): Promise<WakeupListing> {
  const whole = full ?? Date.now() - (fullListedAt.get(h) ?? 0) >= FULL_LIST_MS
  const removed = (h as { removed?: number }).removed ?? 0
  const [schedules, machines, wakeups, history] = await Promise.all([
    // Only Machines the service wrote fire (store.ts trustSignedRecords).
    h.repo.list<Schedule>(NSID.schedule), h.repo.list<Machine>(NSID.machine).then((ms) => ms.filter((m) => h.controlTrusted?.(m) ?? true)), h.repo.list<Wakeup>(NSID.wakeup),
    whole ? (async () => (full !== true && opLog ? await changedHistory(h, opLog) : undefined) ?? (await wholeHistory(h, opLog)))() : {},
  ])
  if (whole) fullListedAt.set(h, Date.now())
  const watched = await watchInputs(h, machines)
  return { schedules, machines, wakeups, ...history, removed, ...(watched.size ? { watched } : {}) }
}

/** The whole history, and (with an op log) the rev it reads up to: taken first, so nothing after it is missed. */
async function wholeHistory(h: Harness, opLog?: OpLog): Promise<Pick<WakeupListing, 'messages' | 'threads' | 'saveRev'>> {
  const repo = h.repo
  const commit = opLog && typeof repo.latestCommit === 'function' ? await repo.latestCommit().catch((e) => {
    console.warn(`wakeups: latestCommit failed: ${e instanceof Error ? e.message : e}`)
    return undefined
  }) : undefined
  const [messages, threads] = await Promise.all([repo.list<Message>(NSID.message), repo.list<Thread>(NSID.thread)])
  return { messages, threads, ...(commit && opLog ? { saveRev: () => opLog.index.setRev(repo.space, repo.repo, commit.rev) } : {}) }
}

/** What changed since the index's rev, or undefined when only a full listing will do. */
async function changedHistory(h: Harness, opLog: OpLog): Promise<Pick<WakeupListing, 'messages' | 'threads' | 'saveRev'> | undefined> {
  const repo = h.repo
  const since = opLog.index.rev(repo.space, repo.repo)
  if (!since || typeof repo.opsSince !== 'function') return
  let read: Awaited<ReturnType<SpaceRepo['opsSince']>>
  try {
    read = await repo.opsSince(since, { excludeValues: true, max: OPLOG_MAX_OPS })
  } catch {
    opLog.onFallback?.('error', { ops: 0 })
    return
  }
  const { ops, commit, complete } = read
  if (!ops.length) {
    opLog.index.touch(repo.space, repo.repo)
    return {}
  }
  // The latest op per record. A delete needs nothing: a listing only ever adds what the harness lacks.
  const latest = new Map<string, SpaceOp>()
  for (const op of ops) if (REPAIRED.has(op.collection)) latest.set(`${op.collection}/${op.rkey}`, op)
  const changed = [...latest.values()].filter((op) => op.cid)
  if (!complete || changed.length > OPLOG_MAX_FETCH) {
    opLog.onFallback?.('too-many', { ops: ops.length })
    return
  }
  const records = (await Promise.all(changed.map((op) => repo.get(op.collection, op.rkey)))).filter((r): r is SpaceRecord => !!r)
  return {
    messages: records.filter((r) => r.collection === NSID.message),
    threads: records.filter((r) => r.collection === NSID.thread),
    saveRev: () => opLog.index.setRev(repo.space, repo.repo, commit.rev),
  }
}

/** What the harness holds, merged with a listing taken before the lock (see reconcileWakeups). */
function merged(h: Harness, l: WakeupListing) {
  // The harness loaded every record and keeps its own writes; a listing only adds what it is missing
  // (a write whose response was lost). Never replace: a listing is older than an edit made since.
  // Records deleted since it was taken would come back: skip it then, and repair on a later scan.
  if (l.removed === h.removed) {
    h.remember([...l.machines, ...l.wakeups, ...(l.messages ?? []), ...(l.threads ?? [])], { missingOnly: true })
    l.saveRev?.()
  }
  return {
    machines: [...h.recordsOf<Machine>(NSID.machine)],
    wakeups: [...h.recordsOf<Wakeup>(NSID.wakeup)],
    messages: h.messages as SpaceRecord<Message>[],
    threads: h.threads as SpaceRecord<Thread>[],
  }
}

/**
 * One routine run, now, for a request to its link (src/webhooks.ts): a wakeup under `key` with a thread
 * of its own, written in one transaction as the sweep writes them. False when `key` already exists
 * (the same delivery again). The sweep starts it like any other.
 */
export async function fireNow(h: Harness, key: string, machine: SpaceRecord<Machine>, prompt: string): Promise<boolean> {
  if (h.recordsOf<Wakeup>(NSID.wakeup).some((w) => w.rkey === key) || (await h.repo.get<Wakeup>(NSID.wakeup, key))) return false
  const thread = tid()
  const createdAt = now()
  const scope = machineScope(machine.value)
  const value: Wakeup = { source: ref(machine), kind: 'machine', scheduledFor: createdAt, prompt, thread, ...(scope ? { scope } : {}), createdAt }
  const threadValue: Thread = { title: machine.value.name, createdAt, ...(machine.value.model ? { model: { provider: machine.value.model.provider, id: machine.value.model.id } } : {}) }
  await h.repo.applyWrites([
    { op: 'create', collection: NSID.thread, rkey: thread, value: { $type: NSID.thread, ...threadValue } },
    { op: 'create', collection: NSID.wakeup, rkey: key, value: { $type: NSID.wakeup, ...value } },
  ])
  const [w, t] = await Promise.all([h.repo.get<Wakeup>(NSID.wakeup, key), h.repo.get(NSID.thread, thread)])
  if (!w || !t) throw new Error('wakeup transaction was not readable')
  h.remember([w, t])
  return true
}

/**
 * Called only while holding the service's per-agent lock. Also repairs caches after ambiguous writes.
 * With a listing from listWakeupInputs (taken before the lock, so slow reads don't hold up chat), it
 * works from the harness's records; without one, it reads everything now.
 * Old schedules and `wakeOnJobEnd` become Machines first (src/machines.ts migrateLegacy); then each
 * enabled Machine's due firings become wakeups, within its daily cap.
 */
export async function reconcileWakeups(h: Harness, time = Date.now(), listing?: WakeupListing, opLog?: OpLog) {
  let schedules: SpaceRecord<Schedule>[], machines: SpaceRecord<Machine>[], wakeups: SpaceRecord<Wakeup>[], messages: SpaceRecord<Message>[], threads: SpaceRecord<Thread>[]
  let watched: Map<string, WatchedRecord[]> | undefined
  if (listing) {
    ;({ machines, wakeups, messages, threads } = merged(h, listing))
    watched = listing.watched
    // Old schedules are rare; read them again under the lock before migrating any.
    schedules = listing.schedules.length ? await h.repo.list<Schedule>(NSID.schedule) : []
  } else {
    const l = await listWakeupInputs(h, true, opLog)
    ;({ schedules, machines, wakeups, watched } = l)
    messages = l.messages!
    threads = l.threads!
    h.remember([...machines, ...wakeups, ...messages, ...threads])
    l.saveRev?.()
  }
  if (schedules.length || h.config.wakeOnJobEnd !== undefined) await migrateLegacy(h as any, schedules, machines)
  const known = new Set(wakeups.map((w) => w.rkey))
  // A source's occurrence already run, by source URI and time: editing a Machine (a new CID) doesn't
  // run an occurrence again, and a Machine made from a schedule doesn't repeat the schedule's.
  const seen = new Set(wakeups.map((w) => `${w.value.source.uri}|${w.value.scheduledFor}`))
  const ranFrom = new Set(wakeups.map((w) => w.value.source.uri))
  // A Machine already working (or parked on approval) on a thread finishes before reviewing that thread again.
  const openSourceThreads = new Set(
    pendingWakeups(wakeups, messages)
      .filter((w) => w.value.sourceThread)
      .map((w) => `${w.value.source.uri}|${w.value.sourceThread}`),
  )
  const materialize = async (key: string, source: SpaceRecord, kind: Wakeup['kind'], scheduledFor: string, prompt: string, extra: { sourceThread?: string; subject?: StrongRef; title?: string; model?: Thread['model'] } = {}) => {
    if (known.has(key)) return false
    const thread = tid()
    // What the run is for, at the source (a Memory routine only tends memory): training's In scope reads it.
    const scope = kind === 'machine' ? machineScope(source.value as Machine) : undefined
    const value: Wakeup = { source: ref(source), kind, scheduledFor, prompt, thread, ...(extra.sourceThread ? { sourceThread: extra.sourceThread } : {}), ...(extra.subject ? { subject: extra.subject } : {}), ...(scope ? { scope } : {}), createdAt: now() }
    const threadValue: Thread = { title: extra.title ?? `${kind} wakeup ${scheduledFor}`, createdAt: value.createdAt, ...(extra.model ? { model: extra.model } : {}) }
    // Thread and event are one transaction: no orphan thread after a crash.
    await h.repo.applyWrites([
      { op: 'create', collection: NSID.thread, rkey: thread, value: { $type: NSID.thread, ...threadValue } },
      { op: 'create', collection: NSID.wakeup, rkey: key, value: { $type: NSID.wakeup, ...value } },
    ])
    const [w, t] = await Promise.all([h.repo.get<Wakeup>(NSID.wakeup, key), h.repo.get(NSID.thread, thread)])
    if (!w || !t) throw new Error('wakeup transaction was not readable')
    h.remember([w, t])
    wakeups.push(w)
    known.add(key)
    seen.add(`${w.value.source.uri}|${scheduledFor}`)
    ranFrom.add(w.value.source.uri)
    if (extra.sourceThread) openSourceThreads.add(`${w.value.source.uri}|${extra.sourceThread}`)
    return true
  }
  // Leftover schedules (none after migration) still fire as before.
  for (const s of schedules.length ? await h.repo.list<Schedule>(NSID.schedule) : []) {
    if (s.value.authorizedBy !== h.entry.owner) continue
    const at = dueAt(s.value, time)
    if (at) await materialize(occurrenceKey(ref(s), at), s, 'schedule', at, s.value.prompt)
  }
  const automated = new Set(wakeups.map((w) => w.value.thread))
  for (const t of threads) if ((t.value as Thread).ephemeral || (t.value as Thread).parent) automated.add(t.rkey)
  let jobs: SpaceRecord<ToolJob>[] | undefined
  // migrateLegacy adds the Machines it makes to `machines`.
  for (const m of [...machines].sort((a, b) => a.rkey.localeCompare(b.rkey))) {
    if (m.value.enabled !== true) continue
    if (m.value.authorizedBy !== h.entry.owner) continue
    // An old template (no trigger) never runs. One still naming a parent waits for flattenInherited
    // (src/machines.ts, when its agent loads): run alone, it would miss the goal and rules it inherited.
    const trigger = m.value.trigger
    if (!trigger || m.value.extends) continue
    const eff = m.value
    let left = (eff.dailyRuns ?? 50) - runsToday(m, wakeups, time)
    if (left <= 0) continue
    const goal = eff.goal
    // What came due while it was off doesn't run: it picks up from when it was last turned on.
    const since = m.value.enabledAt && m.value.enabledAt > m.value.createdAt ? m.value.enabledAt : m.value.createdAt
    const extra = { title: m.value.name, ...(eff.model ? { model: { provider: eff.model.provider, id: eff.model.id } } : {}) }
    if (trigger.type === 'recordWritten') {
      const records = (watched?.get(trigger.collection) ?? []).filter((r) => recordFires(trigger, r, since))
      records.sort((a, b) => new Date(a.value.createdAt).toISOString().localeCompare(new Date(b.value.createdAt).toISOString()))
      if (trigger.quietMinutes) {
        // Batched: one run for every record since the last run's newest, once they go quiet.
        const mine = wakeups.filter((w) => w.value.source.uri === m.uri)
        const after = mine.reduce<string | undefined>((a, w) => (!a || w.value.scheduledFor > a ? w.value.scheduledFor : a), undefined)
        const batch = recordBatch(trigger, records, after, time)
        if (!batch) continue
        const newest = batch.records[batch.records.length - 1]
        await materialize(recordKey(m.uri, newest.uri), m, 'machine', batch.at, batchPrompt(goal, trigger.collection, batch.records), { ...extra, subject: { uri: newest.uri, cid: newest.cid } })
        continue
      }
      for (const r of records) {
        if (left <= 0) break
        if (await materialize(recordKey(m.uri, r.uri), m, 'machine', new Date(r.value.createdAt).toISOString(), recordPrompt(goal, trigger.collection, r), { ...extra, subject: { uri: r.uri, cid: r.cid } })) left--
      }
    } else if (trigger.type === 'schedule') {
      const at = dueAt({ prompt: goal, startsAt: trigger.startsAt, intervalSeconds: trigger.intervalSeconds, enabled: true, authorizedBy: m.value.authorizedBy, createdAt: m.value.createdAt }, time)
      if (!at || (m.value.enabledAt && at < new Date(m.value.enabledAt).toISOString())) continue
      const sources = [m.value.migratedFrom?.uri, m.uri].filter(Boolean) as string[]
      if (sources.some((u) => seen.has(`${u}|${at}`))) continue
      // A one-off fires once, however often it's edited.
      if (trigger.intervalSeconds === undefined && sources.some((u) => ranFrom.has(u))) continue
      await materialize(occurrenceKey(ref(m), at), m, 'machine', at, goal, extra)
    } else if (trigger.type === 'threadSettled') {
      const quiet = trigger.quietMinutes ?? 30
      for (const { message, settledAt } of settledConversations(messages.filter((x) => !automated.has(x.value.thread)), automated, quiet, since, time)) {
        if (left <= 0) break
        if (openSourceThreads.has(`${m.uri}|${message.value.thread}`)) continue
        // A reply that asked the owner something isn't a finished conversation: leave it until they answer.
        if (!trigger.includeAwaiting && awaitingOwner(threads.find((t) => t.rkey === message.value.thread), messages, h.entry.owner)) continue
        if (await materialize(settledKey(m.uri, message.uri), m, 'machine', settledAt, goal, { ...extra, subject: ref(message), sourceThread: message.value.thread })) left--
      }
    } else if (trigger.type === 'jobEnd') {
      jobs ??= await h.repo.list<ToolJob>(NSID.toolJob)
      const finished = jobs
        .filter((j) => j.value.status !== 'running' && j.value.finishedAt && Number.isFinite(Date.parse(j.value.finishedAt)) && j.value.finishedAt >= since)
        .sort((a, b) => a.value.finishedAt!.localeCompare(b.value.finishedAt!))
      for (const j of finished) {
        if (left <= 0) break
        const at = new Date(j.value.finishedAt!).toISOString()
        // Reviewed already by the job wakeups this Machine replaced.
        if (m.value.migratedFrom && known.has(occurrenceKey(ref(j), at))) continue
        if (await materialize(jobKey(m.uri, ref(j), at), m, 'machine', at, jobPrompt(goal, j.value), { ...extra, subject: ref(j), sourceThread: j.value.thread })) left--
      }
    }
  }
  return pendingWakeups(wakeups, messages)
}

/** No loop, tools, implicit owner identity, or computer approval. The output itself completes work. */
export async function performWakeup(h: Harness, wakeup: SpaceRecord<Wakeup>, signal?: AbortSignal) {
  const abort = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(60000)])
  abort.throwIfAborted()
  await h.prepareThread(wakeup.value.thread)
  const messages = h.compileTranscript(wakeup.value.thread, [])
  // One step (src/step.ts), through a lane like every other run. Never the flexible lane: an old schedule's reply
  // isn't a run the sweep can pick up again when the answer comes (they become Machines, which can).
  const requestAt = Date.now()
  const step = await advance({ thread: wakeup.value.thread, latency: 'soon', model: h.model(), context: { messages }, maxTokens: 1024, signal: abort, options: { [REMOTE_OK]: 'soon', [STEP_OPTION]: true } }, (h.lanesFor?.() ?? [directLane(h.models, MANAGED_MARKUP)]).filter((l) => !l.background), MANAGED_MARKUP)
  if (step.next !== 'done') throw new Error('wakeup worker does not execute tools')
  const latencyMs = Date.now() - requestAt
  const first = messages[0] as { role: string } | undefined
  const context = await h.stepContext(first?.role === 'system' ? (first as Parameters<typeof h.stepContext>[0]) : undefined, {}, { lane: step.lane })
  await h.persistAssistant(wakeup.value.thread, step.message, {}, { wakeup: ref(wakeup), context, requestAt, latencyMs })
}

/** The longest an agent nobody uses goes between sweeps: a safety net, should a time be worked out wrong. */
export const SWEEP_CHECK_MAX_MS = 6 * 3600_000

/** When an agent needs the wakeup sweep again, worked out from its records right after a sweep (SweepIndex). */
export interface NextSweep {
  /** Epoch ms of the next time it can have something to start. */
  at: number
  /** Swept every tick: it has triggers no time can be worked out for (records written elsewhere, job ends). */
  always: boolean
}

/**
 * When the sweep must look at this agent next, if nothing writes to it meanwhile (a write goes through
 * its store, which the sweep always sweeps): its schedule Machines' next occurrence, the moment a
 * conversation settles for a threadSettled Machine, or every tick for triggers time can't predict. At
 * most SWEEP_CHECK_MAX_MS ahead. Unfinished work (a pending wakeup, a parked call) is in the work index.
 */
export function nextSweepAt(
  input: { owner?: string; machines: SpaceRecord<Machine>[]; wakeups: SpaceRecord<Wakeup>[]; messages: SpaceRecord<Message>[]; threads: SpaceRecord<Thread>[]; legacySchedules?: number; wakeOnJobEnd?: unknown },
  time: number,
): NextSweep {
  let at = time + SWEEP_CHECK_MAX_MS
  if (input.legacySchedules || input.wakeOnJobEnd !== undefined) return { at: time, always: true }
  const automated = new Set(input.wakeups.map((w) => w.value.thread))
  for (const t of input.threads) if (t.value.ephemeral || t.value.parent) automated.add(t.rkey)
  for (const m of input.machines) {
    if (m.value.enabled !== true || m.value.authorizedBy !== input.owner) continue
    const trigger = m.value.trigger
    if (!trigger) continue
    if (trigger.type === 'recordWritten' || trigger.type === 'jobEnd') return { at: time, always: true }
    if (trigger.type === 'schedule') {
      const start = Date.parse(trigger.startsAt)
      if (!Number.isFinite(start)) continue
      const step = trigger.intervalSeconds === undefined ? undefined : trigger.intervalSeconds * 1000
      // The first occurrence after now (the sweep that just ran handled any at or before it).
      const next = start > time ? start : step && step >= 60_000 ? start + (Math.floor((time - start) / step) + 1) * step : undefined
      if (next !== undefined) at = Math.min(at, next)
    } else if (trigger.type === 'threadSettled') {
      const quietMs = (trigger.quietMinutes ?? 30) * 60_000
      const last = new Map<string, SpaceRecord<Message>>()
      for (const msg of input.messages) {
        if (automated.has(msg.value.thread)) continue
        const prev = last.get(msg.value.thread)
        if (!prev || msg.rkey > prev.rkey) last.set(msg.value.thread, msg)
      }
      for (const msg of last.values()) {
        const settles = Date.parse(msg.value.createdAt) + quietMs
        if (Number.isFinite(settles) && settles > time) at = Math.min(at, settles)
      }
    }
  }
  return { at, always: false }
}
