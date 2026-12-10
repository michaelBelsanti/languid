// What apps show, worked out here so every client only draws it (Cameron, 2026-12-10: "thin clients, thin clients,
// thin clients"). The desktop app (desktop/) reads these from ai.languid.thread.getItems, ai.languid.approval.list and
// ai.languid.routines.list; the words match what the web chat says.

import type { MachineTrigger } from './records.ts'
import { triggerWords } from './machines.ts'
import { recordQuestion } from './record-card.ts'
import { cadence } from './schedules-page.ts'
import { callIntention, lowerFirst, TOOL_LABEL } from './web.ts'
import { XRPC_CALL, xrpcCallView } from './xrpc-view.ts'

/** A waiting action in words: the question ("Scout would like to reply on Bluesky"), where and with what, and Always allow's label. */
export interface ApprovalWords {
  question: string
  /** The tool and computer ("bash on clipper"), or the record write's note ("Public, as soon as you allow it"). */
  sub: string
  /** The Always allow button's label, when the request offers a rule to save. */
  alwaysLabel?: string
  /** The call's arguments, one per line (`command: rm drafts/*.md`), without the reason; long values cut. */
  details: string
}

/** A call's arguments as lines to show under its question. */
export function argumentLines(argumentsJson: string): string {
  let a: unknown
  try {
    a = JSON.parse(argumentsJson)
  } catch {
    a = argumentsJson
  }
  const cut = (s: string) => (s.length > 600 ? `${s.slice(0, 600)}…` : s)
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    return Object.entries(a as Record<string, unknown>)
      .filter(([k]) => k !== 'call_intention')
      .map(([k, v]) => (typeof v === 'string' ? (v.includes('\n') ? `${k}:\n${cut(v)}` : `${k}: ${cut(v)}`) : `${k}: ${cut(JSON.stringify(v))}`))
      .join('\n')
  }
  return a === null || a === undefined ? '' : cut(typeof a === 'string' ? a : JSON.stringify(a))
}

export function approvalWords(
  who: string,
  a: { tool: string; arguments: string; computer?: string; always?: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }; mcp?: { server: string; tool: string } },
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
  return { question, sub, ...(alwaysLabel ? { alwaysLabel } : {}), details: argumentLines(a.arguments) }
}

/** When a routine runs, in words for a list ("Every day", "After a conversation goes quiet for 30 minutes"). */
export function routineWhen(t: MachineTrigger | undefined): string {
  if (t?.type === 'schedule') return cadence(t.intervalSeconds)
  const w = triggerWords(t)
  return w.charAt(0).toUpperCase() + w.slice(1)
}

/** One entry in a thread as apps draw it (ai.languid.thread.getItems). */
export type AppItem =
  | { kind: 'you'; text: string; at: string; from?: string }
  | { kind: 'routine'; name: string; goal: string; at: string }
  | { kind: 'task'; title: string; outcome: string; reply: string; at: string }
  /** What the agent said, and how many steps (tool calls) it took since the last thing it said. */
  | { kind: 'reply'; text: string; at: string; steps: number; error?: string }
