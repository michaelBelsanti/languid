// Approval buttons in chat apps. A button's data names the call by a short hash of the agent and the
// call id, not an in-memory key, so a question asked before a deploy can still be answered after it
// (a resumed run keeps its call ids). Only the agent's approver on that app may press it.

import crypto from 'node:crypto'
import type { ApprovalEvent, Question } from './types.ts'

/** The call's token in button data: 16 characters, so Telegram's 64-byte limit holds. */
export const callToken = (agent: string, callId: string) => crypto.createHash('sha256').update(`${agent}\u0000${callId}`).digest('base64url').slice(0, 16)

/** Whether a question offers "Always allow": a rule it can save (a computer, service, xrpc method or site). */
export const offersAlways = (ev: Pick<ApprovalEvent, 'always' | 'machine' | 'computer'>) => !!ev.always && !!(ev.machine || ev.computer || ev.always.service || ev.always.xrpc || ev.always.domain)

/** The "Always allow" button's label: what it will let run without asking. Discord caps labels at 80 characters. */
export function alwaysLabel(tool: string, computer?: string, command?: string, service?: string): string {
  if (service) {
    const label = service === 'pds' ? "your agent's account" : service.startsWith('did:web:') ? service.slice('did:web:'.length) : service
    return `Always allow ${label}`.slice(0, 80)
  }
  const what = command ? (command.length > 40 ? `${command.slice(0, 39)}…` : command) : tool
  return `Always allow ${what} on ${computer}`.slice(0, 80)
}

/** The buttons for a question: Allow, Always allow (when it offers one), Deny. `prefix` is the app's tag in the data. */
export function buttonsFor(agent: string, ev: ApprovalEvent, prefix: string): Question['buttons'] {
  const t = callToken(agent, ev.id)
  const machine = ev.machine ?? ev.computer
  return [
    { choice: 'y', label: 'Allow', data: `${prefix}:${t}:y` },
    ...(offersAlways(ev) ? [{ choice: 'a' as const, label: alwaysLabel(ev.tool, machine, ev.always?.command, ev.always?.xrpc ?? ev.always?.service ?? ev.always?.domain), data: `${prefix}:${t}:a` }] : []),
    { choice: 'n', label: 'Deny', data: `${prefix}:${t}:n` },
  ]
}

/** A button's data, read back: the call's token and the choice. */
export function parseButton(data: string, prefix: string): { token: string; choice: 'y' | 'n' | 'a' } | undefined {
  const m = new RegExp(`^${prefix}:([\\w-]{6,32}):([yna])$`).exec(data)
  return m ? { token: m[1], choice: m[2] as 'y' | 'n' | 'a' } : undefined
}

/** A call waiting for its answer. */
export interface WaitingCall {
  run: string
  callId: string
  event: ApprovalEvent
}

/**
 * The call a token names among the running runs of `agent`, by the calls each still waits on
 * (`open`): how the host finds a call after a deploy, when no button was kept in memory.
 */
export function findWaiting(
  runs: { id: string; agent: string; status: string; events: { type: string; id?: string }[] }[],
  open: (run: string) => Iterable<string>,
  agent: string,
  token: string,
): WaitingCall | undefined {
  for (const r of runs) {
    if (r.agent !== agent || r.status !== 'running') continue
    for (const callId of open(r.id)) {
      if (callToken(agent, callId) !== token) continue
      const ev = r.events.findLast((e) => e.type === 'approval' && e.id === callId) as (ApprovalEvent & { type: string }) | undefined
      return { run: r.id, callId, event: ev ?? { id: callId, tool: 'a call', arguments: '{}' } }
    }
  }
  return undefined
}
