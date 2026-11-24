// Work items: which threads of an agent still have work left, worked out from its records alone.
//
// This is the "not done" rule (docs/work.md). It is a pure function of an agent's records, so any
// worker can run it against any PDS that hosts the agent's space and get the same answer as the
// service. Nothing records a status: a thread is unfinished because of which records exist, and the
// write that finishes it (a reply, a result, an answer) is the same write that makes it done.
//
// No imports from the rest of the service: workers outside it (Modal, an owner's computer) load this.

/** A record as read from a space: its key and value (other fields are ignored here). */
export interface Rec<T> {
  uri: string
  cid: string
  rkey: string
  value: T
}

export interface WorkMessage {
  thread: string
  role: 'user' | 'assistant'
  stopReason?: string
  contextEnd?: string
  wakeup?: { uri: string; cid: string }
  createdAt: string
}
export interface WorkCall {
  thread: string
  message: string
  index: number
  tool: string
  createdAt: string
}
export interface WorkResult {
  call: string
}
export interface WorkRequest {
  thread: string
  call: { uri: string; cid: string }
  n?: number
  machine?: { uri: string; cid: string }
  expiresAt: string
}
export interface WorkWakeup {
  thread: string
  kind: string
  createdAt: string
}
export interface WorkSummary {
  thread: string
  firstKept?: string
}
export interface WorkThread {
  ephemeral?: boolean
  parent?: { thread: string; call: string; wake?: boolean }
}

/** The records the rule reads. Approvals are keyed by their request's rkey. */
export interface AgentRecords {
  threads: Rec<WorkThread>[]
  messages: Rec<WorkMessage>[]
  calls: Rec<WorkCall>[]
  results: Rec<WorkResult>[]
  requests: Rec<WorkRequest>[]
  approvals: Rec<unknown>[]
  wakeups: Rec<WorkWakeup>[]
  summaries: Rec<WorkSummary>[]
}

/** How soon an item should be done. Set on the message or wakeup that made it; interactive chat is 'now'. */
export type Latency = 'now' | 'soon' | 'whenever'

/**
 * Why a thread has work left:
 * - `user`: it ends in a message nobody answered.
 * - `results`: the latest reply's calls all have results, so the model goes next.
 * - `approved`: a call that asked the owner has its answer, and has not run yet.
 * - `calls`: calls with no result and no ask: ready to run, or cut off by a restart.
 * - `parked`: calls waiting on the owner's answer. Nothing can move until the owner answers.
 * - `wakeup`: a Machine run or schedule fired and its run hasn't finished.
 */
export type UnfinishedKind = 'user' | 'results' | 'approved' | 'calls' | 'parked' | 'wakeup'

export interface Unfinished {
  thread: string
  kind: UnfinishedKind
  /** The newest record the verdict rests on: if a newer one appears, work it out again. */
  head: string
  /** A Machine or schedule run (latency 'soon'); otherwise interactive ('now'). */
  latency: Latency
}

/** Transcript order: an assistant message sorts right after the newest message its context had. */
export function transcriptKey(m: { rkey: string; value: { role: string; contextEnd?: string } }): string {
  if (m.value.role === 'assistant' && m.value.contextEnd && m.value.contextEnd < m.rkey) return `${m.value.contextEnd}~${m.rkey}`
  return m.rkey
}

const failed = (m: Rec<WorkMessage>) => m.value.stopReason === 'error' || m.value.stopReason === 'aborted'

/** Wakeups that no successful assistant message names by URI and CID, oldest first. */
export function openWakeups<R extends Rec<{ createdAt: string }>>(wakeups: R[], messages: Rec<WorkMessage>[]): R[] {
  const done = new Set(messages.filter((m) => m.value.role === 'assistant' && !failed(m) && m.value.wakeup).map((m) => `${m.value.wakeup!.uri}|${m.value.wakeup!.cid}`))
  return wakeups.filter((w) => !done.has(`${w.uri}|${w.cid}`)).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt) || a.rkey.localeCompare(b.rkey))
}

/** Every thread with work left, and why. Ephemeral threads and finished tasks' threads count like any other. */
export function unfinished(r: AgentRecords, at = Date.now()): Unfinished[] {
  const byThread = new Map<string, Rec<WorkMessage>[]>()
  for (const m of r.messages) {
    if (failed(m)) continue
    const list = byThread.get(m.value.thread)
    if (list) list.push(m)
    else byThread.set(m.value.thread, [m])
  }
  const firstKept = new Map<string, string | undefined>()
  for (const s of [...r.summaries].sort((a, b) => a.rkey.localeCompare(b.rkey))) firstKept.set(s.value.thread, s.value.firstKept)
  const resulted = new Set(r.results.map((x) => x.value.call))
  const answered = new Set(r.approvals.map((a) => a.rkey))
  const requestFor = (call: Rec<WorkCall>) => r.requests.findLast((q) => q.value.n === undefined && q.value.call.uri.endsWith(`/${call.rkey}`))
  const wakeupThreads = new Map(openWakeups(r.wakeups, r.messages).map((w) => [w.value.thread, w]))

  const out: Unfinished[] = []
  const threads = new Set([...byThread.keys(), ...wakeupThreads.keys()])
  for (const thread of threads) {
    const latency: Latency = wakeupThreads.has(thread) ? 'soon' : 'now'
    const msgs = (byThread.get(thread) ?? []).sort((a, b) => {
      const ka = transcriptKey(a), kb = transcriptKey(b)
      return ka < kb ? -1 : ka > kb ? 1 : 0
    })
    const from = firstKept.get(thread)
    const live = from ? msgs.filter((m) => m.rkey >= from) : msgs
    const last = live.at(-1)
    const push = (kind: UnfinishedKind, head: string) => out.push({ thread, kind, head, latency })
    if (!last) {
      const w = wakeupThreads.get(thread)
      if (w) push('wakeup', w.rkey)
      continue
    }
    if (last.value.role === 'user') {
      push('user', last.rkey)
      continue
    }
    const calls = r.calls.filter((c) => c.value.message === last.rkey)
    const open = calls.filter((c) => !resulted.has(c.rkey))
    if (calls.length && !open.length) {
      push('results', last.rkey)
      continue
    }
    if (open.length) {
      let parked = false, approved = false, ready = false
      for (const c of open) {
        const q = requestFor(c)
        if (!q) ready = true
        else if (answered.has(q.rkey)) approved = true
        else if (Date.parse(q.value.expiresAt) > at) parked = true
        else ready = true // the ask expired: it gets a "not run" result next
      }
      push(approved ? 'approved' : ready ? 'calls' : parked ? 'parked' : 'calls', last.rkey)
      continue
    }
    // A reply that called nothing. Its thread is done, unless a run fired into it and is still open.
    const w = wakeupThreads.get(thread)
    if (w) push('wakeup', w.rkey)
  }
  return out.sort((a, b) => (a.thread < b.thread ? -1 : a.thread > b.thread ? 1 : 0))
}

/** Whether a worker can move the thread forward now (everything but `parked`). */
export const runnable = (u: Unfinished) => u.kind !== 'parked'
