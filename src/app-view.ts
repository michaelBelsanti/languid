// What apps show, worked out here so every client only draws it (Cameron, 2026-12-10: "thin clients, thin clients,
// thin clients"). The desktop app (desktop/) reads these from ai.languid.thread.getItems, ai.languid.approval.list and
// ai.languid.routines.list; the words match what the web chat says.

import type { MachineTrigger } from './records.ts'
import { describeRunError, type ErrorSource, type RunErrorView } from './run-error.ts'
import type { RunRecord } from './runs.ts'
import { triggerWords } from './machines.ts'
import { approvalLink, recordQuestion } from './record-card.ts'
import { allowedTag, suggestsAlways } from './always-suggest.ts'
import { cadence } from './schedules-page.ts'
import { callIntention, callSummary, lowerFirst, TOOL_LABEL } from './web.ts'
import { XRPC_CALL, xrpcCallView } from './xrpc-view.ts'
import { REX_WARNING } from './rex-ui.ts'

/** A waiting action in words: the question ("Scout would like to reply on Bluesky"), where and with what, and Always allow's label. */
export interface ApprovalWords {
  question: string
  /** The tool and computer ("bash on clipper"), or the record write's note ("Public, as soon as you allow it"). */
  sub: string
  /** The Always allow button's label, when the request offers a rule to save. */
  alwaysLabel?: string
  /** The call's arguments, one per line (`command: rm drafts/*.md`), without the reason; long values cut. */
  details: string
  /** Set when the owner keeps saying yes to this rule ("Allowed 4 times"): apps show it as a tag and put Always allow first. */
  allowedTag?: string
  /** A button that opens a page, such as a site draft's Preview. HTTPS only. */
  link?: { label: string; url: string }
}

/** A call's arguments as lines to show under its question. */
export function argumentLines(argumentsJson: string, skip: readonly string[] = []): string {
  let a: unknown
  try {
    a = JSON.parse(argumentsJson)
  } catch {
    a = argumentsJson
  }
  const cut = (s: string) => (s.length > 600 ? `${s.slice(0, 600)}…` : s)
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    return Object.entries(a as Record<string, unknown>)
      .filter(([k]) => k !== 'call_intention' && !skip.includes(k))
      .map(([k, v]) => (typeof v === 'string' ? (v.includes('\n') ? `${k}:\n${cut(v)}` : `${k}: ${cut(v)}`) : `${k}: ${cut(JSON.stringify(v))}`))
      .join('\n')
  }
  return a === null || a === undefined ? '' : cut(typeof a === 'string' ? a : JSON.stringify(a))
}

export function approvalWords(
  who: string,
  a: { tool: string; arguments: string; computer?: string; always?: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }; mcp?: { server: string; tool: string }; allowedBefore?: number },
): ApprovalWords {
  const on = a.computer ? ` on ${a.computer}` : ''
  const record = recordQuestion(a.tool, a.arguments)
  const xrpc = a.tool === XRPC_CALL ? xrpcCallView(a.arguments) : undefined
  const intention = callIntention(a.arguments)
  const question = record
    ? `${who} would like to ${record.verb}`
    : xrpc && !intention
      ? `${who} would like to call ${xrpc.nsid}`
      : `${who} would like to ${intention ? lowerFirst(intention) : `run ${a.tool}`}`
  const sub = record?.sub ?? (a.mcp ? `${a.mcp.tool} from ${a.mcp.server}` : xrpc ? xrpc.nsid : `${TOOL_LABEL[a.tool] ?? a.tool}${on}`)
  // As the web chat's alwaysButton: what the saved rule lets run from now on.
  const al = a.always
  const alwaysLabel = !al
    ? undefined
    : al.xrpc
      ? `Always allow ${al.xrpc}`
      : al.domain
        ? `Always allow ${al.domain}`
        : al.service
          ? `Always allow ${al.service}`
          : al.mcp
            ? 'Always allow'
            : a.computer
              ? al.command
                ? `Always allow ${al.command}${on}`
                : `Always allow ${a.tool}${on}`
              : undefined
  const suggest = suggestsAlways(a, !!alwaysLabel)
  // The link is a button, so its URL isn't repeated in the details.
  const link = approvalLink(a.tool, a.arguments)
  return {
    question,
    sub: a.tool === 'rex_run' ? `Rex${on}. ${REX_WARNING}` : sub,
    ...(alwaysLabel ? { alwaysLabel } : {}),
    ...(suggest ? { allowedTag: allowedTag(a.allowedBefore!) } : {}),
    ...(link ? { link } : {}),
    details: argumentLines(a.arguments, link ? ['preview'] : []),
  }
}

/** When a routine runs, in words for a list ("Every day", "After a conversation goes quiet for 30 minutes"). */
export function routineWhen(t: MachineTrigger | undefined): string {
  if (t?.type === 'schedule') return cadence(t.intervalSeconds)
  const w = triggerWords(t)
  return w.charAt(0).toUpperCase() + w.slice(1)
}

/** One entry in a thread as apps draw it (ai.languid.thread.getItems). */
export type AppItem =
  | { kind: 'you'; text: string; at: string; from?: string; clientMessageId?: string; /** How many images came with it. */ images?: number }
  | { kind: 'routine'; name: string; goal: string; at: string }
  | { kind: 'task'; title: string; outcome: string; reply: string; at: string }
  /** What the agent said, and the steps (tool calls) it took since the last thing it said, folded as the web chat folds them. */
  | {
    kind: 'reply'; text: string; at: string; steps: number; calls: AppStep[]
    /** The reply's message record key: what its grade and feedback are keyed by. */
    message?: string
    /** Its grade against the agent's evals, as the web's margin draws it (src/chat-page.ts appGrade). */
    grade?: import('./chat-page.ts').AppGrade
    /** The fold's line as the web chat words it: the step running now, else the latest ("Read the ops log"). */
    stepsTitle?: string
    /** How many steps, and how many failed ("3 steps · 1 failed"). */
    stepsLabel?: string
    /** A plain label (src/run-error.ts), never a raw code. */ error?: string; /** 'action' when the owner has to fix something. */ errorTone?: 'quiet' | 'action'
    errorLink?: RunErrorView['link']
  }

/** Before folding: a message's words precede its own calls. */
export type AppMessage = Exclude<AppItem, { kind: 'reply' }>
  | ({ kind: 'assistant'; text: string; at: string; calls: AppStep[]; stopReason?: string; errorMessage?: string; id?: string } & ErrorSource)
export type AppRunEnd = Pick<RunRecord, 'status' | 'startedAt' | 'finishedAt' | 'error'>

/** A retry can leave several failed messages, or a run can fail without writing one. Only the
 * last outcome before the next input belongs on this turn. A live continuation supersedes it. */
export function appHistory(messages: AppMessage[], runs: AppRunEnd[], active: boolean): AppItem[] {
  const ends = [...runs].sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))
  let cursor = 0
  const items: AppItem[] = []
  let steps: AppStep[] = []
  function reply(at: string, text: string, failed?: RunErrorView, message?: string) {
    const fold = steps.length ? { stepsTitle: stepsTitle(steps), stepsLabel: stepsLabel(steps) } : {}
    items.push({ kind: 'reply', text, at, steps: steps.length, calls: steps, ...(message ? { message } : {}), ...fold, ...(failed ? { error: failed.label, errorTone: failed.tone, ...(failed.link ? { errorLink: failed.link } : {}) } : {}) })
    steps = []
  }
  for (const [i, m] of messages.entries()) {
    const next = messages[i + 1]
    const last = next?.kind !== 'assistant'
    let failed: RunErrorView | undefined
    if (last && (next || !active)) {
      let end: AppRunEnd | undefined
      while (cursor < ends.length && (!next || ends[cursor].finishedAt < next.at)) end = ends[cursor++]
      // The user message is committed before the run starts. Assistant messages fall within it.
      // Don't pin an earlier failure to a later answer or an unrelated run to old progress.
      if (end && (end.finishedAt < m.at || (m.kind === 'assistant' ? end.startedAt > m.at : end.startedAt < m.at))) end = undefined
      const saved = m.kind === 'assistant' ? m : undefined
      if (end?.status === 'stopped' || (!end && saved?.stopReason === 'aborted')) failed = describeRunError('stopped')
      else if (end?.status === 'error' || (!end && saved?.stopReason === 'error')) failed = describeRunError(end?.error ?? saved?.errorMessage, saved?.stopReason === 'error' ? saved : undefined)
    }
    if (m.kind !== 'assistant') items.push(m)
    else {
      if (m.text) {
        reply(m.at, m.text, m.calls.length ? undefined : failed, m.id)
        if (!m.calls.length) failed = undefined
      }
      steps.push(...m.calls)
    }
    // A tool-only tail still belongs here, even after another message arrives.
    if (last && (steps.length || failed)) reply(m.at, '', failed)
  }
  return items
}

/** A fold's count as the web chat's refreshWork says it: "1 step", "3 steps · 1 failed". */
export function stepsLabel(calls: readonly AppStep[]): string {
  const failed = calls.filter((c) => c.status === 'failed').length
  return `${calls.length} ${calls.length === 1 ? 'step' : 'steps'}${failed ? ` · ${failed} failed` : ''}`
}

/** A fold's line: the step running now, else the latest one's words. */
export function stepsTitle(calls: readonly AppStep[]): string {
  return (calls.findLast((c) => c.status === 'running') ?? calls.at(-1))?.what ?? 'Done'
}

/** A thread's state in a list, in words: apps draw it as given. */
export function threadStateLabel(state: 'running' | 'waiting' | 'failed' | undefined, awaiting?: boolean): string | undefined {
  if (state === 'running') return 'Running'
  if (state === 'waiting') return 'Waiting for approval'
  if (state === 'failed') return 'Failed'
  return awaiting ? 'Asked you' : undefined
}

/** What an open thread says while a run goes in it: the header's state and the line under the run. */
export function threadActivity(waitingApprovals: number): { label: string } {
  return { label: waitingApprovals > 0 ? 'Waiting for approval' : 'Working' }
}

/** The message box's placeholder: who you write to, and what sending does now. */
export function composerPlaceholder(who: string, o: { running?: boolean; awaiting?: boolean } = {}): string {
  if (o.awaiting) return `Answer ${who}`
  if (o.running) return 'Add to the queue'
  return `Message ${who}`
}

/** The permissions modes as the chat's Permissions menu says them; Auto says when it needs credit. */
export function approvalModes(noCredit: boolean): { value: 'ask' | 'allow' | 'auto'; label: string; note: string }[] {
  return [
    { value: 'ask', label: 'Ask first', note: 'asks every time' },
    { value: 'allow', label: 'Allow all', note: 'never asks' },
    { value: 'auto', label: 'Auto', note: noCredit ? 'needs credit' : 'asks before risky steps' },
  ]
}

/** The owner's spend against their limit, as apps show it under their handle. */
export function creditLabel(budgetUsd: number, spentUsd: number): string {
  return `$${spentUsd.toFixed(2)} of $${budgetUsd.toFixed(2)} credit used`
}

/** Memory's summary line, as the web's Memory page says it: "12 files · 3,456 characters every turn". */
export function memorySummary(files: readonly { pinned?: boolean; chars: number }[]): string {
  const n = (x: number) => x.toLocaleString('en-US')
  const every = files.filter((f) => f.pinned).reduce((t, f) => t + f.chars, 0)
  return `${n(files.length)} file${files.length === 1 ? '' : 's'} · ${n(every)} characters every turn`
}

/** One step as the chat's fold line says it: what it did in words, the call itself, where, and how it went. */
export interface AppStep {
  /** The agent's reason, or what the call does ("Read the ops log"). */
  what: string
  /** The call itself, shown in monospace (`rm drafts/*.md`, a path, a URL). */
  call: string
  /** The tool in words (Web page, Memory, bash) and the computer it ran on. */
  where: string
  /** done, failed, or running (no result yet). */
  status: 'done' | 'failed' | 'running'
  /** Its output, cut short. */
  output?: string
}

export function appStep(tool: string, argumentsJson: string, computer: string | undefined, result: { output: string; isError: boolean } | undefined): AppStep {
  const call = callSummary(tool, argumentsJson)
  const what = callIntention(argumentsJson) ?? call
  const where = `${TOOL_LABEL[tool] ?? tool}${computer ? ` on ${computer}` : ''}`
  const status = !result ? 'running' : result.isError ? 'failed' : 'done'
  const output = result?.output ? (result.output.length > 2000 ? `${result.output.slice(0, 2000)}…` : result.output) : undefined
  return { what, call, where, status, ...(output ? { output } : {}) }
}
