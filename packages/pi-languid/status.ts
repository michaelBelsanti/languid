// The status line pi shows under the editor while attached to a languid agent:
//
//   blip on clipper ● online · "fix the deploy script"
//   blip on clipper ○ offline, seen 2h ago · new thread
//   blip · 2 of 3 computers online · "…"
//
// Whether the agent's computer is up comes first: when its runner is down, tool calls wait
// with nothing else on screen to say why.

import type { MachineStatus, ThreadInfo } from '../../src/client.ts'

export type StatusColor = 'success' | 'error' | 'warning' | 'muted'
export type Paint = (color: StatusColor, text: string) => string

export interface StatusInput {
  agent: string
  /** The session's computer (--computer), if one was picked. */
  computer?: string
  /** The agent's computers, by name. */
  computers: string[]
  /** Runner status from ai.languid.machine.list; undefined when the service couldn't be reached. */
  machines: MachineStatus[] | undefined
  thread?: Pick<ThreadInfo, 'title' | 'preview' | 'messages'>
  now?: number
}

const PREVIEW_CHARS = 40

export function statusLine(input: StatusInput, paint: Paint = (_c, t) => t): string {
  return [input.agent + computerPart(input, paint), threadPart(input.thread)].filter(Boolean).join(paint('muted', ' · '))
}

function computerPart({ computer, computers, machines, now = Date.now() }: StatusInput, paint: Paint): string {
  if (!machines) return paint('muted', ' · ') + paint('error', "can't reach the service")
  const status = (name: string) => machines.find((m) => m.name === name)
  const one = computer ?? (computers.length === 1 ? computers[0] : undefined)
  if (one) {
    const m = status(one)
    if (m?.online) return ` on ${one} ${paint('success', '● online')}`
    if (m?.legacy) return ` on ${one} ${paint('warning', '○ needs to join again')}`
    const seen = m?.lastSeenAt ? `, seen ${ago(Date.parse(m.lastSeenAt), now)}` : ''
    return ` on ${one} ${paint('warning', `○ offline${seen}`)}`
  }
  const sep = paint('muted', ' · ')
  if (!computers.length) return sep + paint('warning', 'no computers')
  const online = computers.filter((c) => status(c)?.online).length
  if (!online) return sep + paint('warning', 'no computers online')
  return sep + `${online} of ${computers.length} computers online`
}

function threadPart(thread: StatusInput['thread']): string | undefined {
  if (!thread) return undefined
  const preview = thread.preview.replace(/\s+/g, ' ').trim()
  if (preview) return `"${preview.length > PREVIEW_CHARS ? `${preview.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : preview}"`
  if (!thread.messages) return 'new thread'
  return thread.title
}

/** "just now", "5m ago", "2h ago", "3d ago". */
export function ago(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60_000)
  if (!(minutes >= 1)) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
