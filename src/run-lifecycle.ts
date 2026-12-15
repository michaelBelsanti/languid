// A thread's run lifecycle, as the owner sees it: the phase its records put it in (src/work.ts unfinished(), the
// one rule), and the transition table between phases, each move caused by one record being written. The table is
// what the admin run page draws as a statechart; test/run-lifecycle.property.test.ts drives random record
// histories (with restarts, expiring asks, failed replies, wakeups and worker leases) through unfinished() and
// fails when a move isn't in the table, so the drawing can't drift from what the code does.
//
// Pure: no I/O, no clock but the one passed in. Workers outside the service may load it, like src/work.ts.

import { unfinished, type AgentRecords, type UnfinishedKind } from './work.ts'

/** done: nothing left to do. The rest are src/work.ts UnfinishedKind, in the words of the table below. */
export type Phase = 'done' | UnfinishedKind

/** What was written to the thread. */
export type LifecycleEvent =
  | 'owner message'
  | 'reply'
  | 'reply with calls'
  | 'tool result'
  | 'ask'
  | 'answer'
  | 'ask expired'
  | 'wakeup'
  | 'failed reply'
  | 'summary'

export interface Transition {
  from: Phase
  event: LifecycleEvent
  to: Phase
}

/** What each phase means to the owner. */
export const PHASES: Record<Phase, string> = {
  done: 'Done',
  user: 'Waits for a reply',
  results: 'The model goes next',
  calls: 'Tools to run',
  parked: 'Waiting for your answer',
  approved: 'Answered: runs or declines',
  wakeup: 'A routine woke it',
}

const ALL: Phase[] = ['done', 'user', 'results', 'calls', 'parked', 'approved', 'wakeup']
const each = (event: LifecycleEvent, to: Phase, from: Phase[] = ALL): Transition[] => from.map((f) => ({ from: f, event, to }))

/**
 * Every move a single record write makes, worked out from unfinished()'s rule (a reply's calls: any answered ask
 * makes it approved, else any call ready to run makes it calls, else parked). A failed reply or a summary changes
 * nothing (failed replies are skipped; a summary keeps the messages that decide the phase). A wakeup only moves a
 * thread that's done; a reply leaves it woken when another wakeup is still open.
 */
export const TRANSITIONS: Transition[] = [
  ...each('owner message', 'user'),
  ...each('reply', 'done', ['user', 'results', 'wakeup']),
  ...each('reply', 'wakeup', ['user', 'results', 'wakeup']),
  ...each('reply with calls', 'calls', ['user', 'results', 'wakeup']),
  { from: 'calls', event: 'tool result', to: 'results' },
  { from: 'calls', event: 'tool result', to: 'calls' },
  { from: 'calls', event: 'tool result', to: 'parked' },
  { from: 'approved', event: 'tool result', to: 'results' },
  { from: 'approved', event: 'tool result', to: 'approved' },
  { from: 'approved', event: 'tool result', to: 'calls' },
  { from: 'approved', event: 'tool result', to: 'parked' },
  { from: 'calls', event: 'ask', to: 'parked' },
  { from: 'calls', event: 'ask', to: 'calls' },
  { from: 'approved', event: 'ask', to: 'approved' },
  { from: 'parked', event: 'answer', to: 'approved' },
  { from: 'calls', event: 'answer', to: 'approved' },
  { from: 'approved', event: 'answer', to: 'approved' },
  { from: 'parked', event: 'ask expired', to: 'calls' },
  { from: 'done', event: 'wakeup', to: 'wakeup' },
  ...each('wakeup', 'user', ['user']),
  ...each('wakeup', 'results', ['results']),
  ...each('wakeup', 'calls', ['calls']),
  ...each('wakeup', 'parked', ['parked']),
  ...each('wakeup', 'approved', ['approved']),
  ...each('wakeup', 'wakeup', ['wakeup']),
  ...ALL.map((p) => ({ from: p, event: 'failed reply' as const, to: p })),
  ...ALL.map((p) => ({ from: p, event: 'summary' as const, to: p })),
]

/** A thread's phase: what unfinished() says about it, or done. */
export function phaseOf(records: AgentRecords, thread: string, at = Date.now()): Phase {
  return unfinished(records, at).find((u) => u.thread === thread)?.kind ?? 'done'
}

/** Whether the table has this move (staying put counts only when the table says so). */
export function allowed(from: Phase, event: LifecycleEvent, to: Phase): boolean {
  return TRANSITIONS.some((t) => t.from === from && t.event === event && t.to === to)
}

/** The table as a Mermaid statechart: one arrow per move to another phase, labelled with what caused it. */
export function statechart(current?: Phase): string {
  const id = (p: Phase) => (p === 'done' ? 'done_' : p)
  const lines = ['stateDiagram-v2', '  direction LR', `  [*] --> ${id('done')}`]
  for (const p of ALL) lines.push(`  ${id(p)} : ${PHASES[p]}`)
  const seen = new Map<string, LifecycleEvent[]>()
  for (const t of TRANSITIONS) {
    if (t.from === t.to) continue
    const k = `${id(t.from)} --> ${id(t.to)}`
    const list = seen.get(k) ?? []
    if (!list.includes(t.event)) list.push(t.event)
    seen.set(k, list)
  }
  for (const [k, events] of seen) lines.push(`  ${k} : ${events.join(', ')}`)
  if (current) lines.push(`  classDef now fill:#f5c542,stroke:#7a5b00,color:#000`, `  class ${id(current)} now`)
  return lines.join('\n')
}
