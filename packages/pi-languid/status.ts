// The status line pi shows under the editor while attached to a languid agent:
//
//   blip | ● clipper · "fix the deploy script"     (green dot: the runner is connected)
//   blip | ○ clipper (seen 2h ago) · new thread     (hollow amber dot: it isn't)
//   blip | 2 of 3 computers online · "…"
//   blip on ollama/lfm3:latest | ● clipper · …        (turns run on a local model, --languid-local or /model)
//   blip | ● clipper · auto · "…"                    (permissions: auto or allow all; ask first shows nothing)
//
// Whether the agent's computer is up comes first: when its runner is down, tool calls wait
// with nothing else on screen to say why. The dot says it, so there's no "online" or "offline".

import type { ComputerStatus, ThreadInfo } from '../../src/client.ts'

export type StatusColor = 'success' | 'error' | 'warning' | 'muted'
export type Paint = (color: StatusColor, text: string) => string

export interface StatusInput {
  agent: string
  /** The session's computer (--computer), if one was picked. */
  computer?: string
  /** The agent's computers, by name. */
  computers: string[]
  /** Runner status from ai.languid.computer.list; undefined when the service couldn't be reached. */
  runners: ComputerStatus[] | undefined
  thread?: Pick<ThreadInfo, 'title' | 'preview' | 'messages'> & { name?: string; named?: boolean }
  /** A model outside the service this session's turns run on ("provider/id"). */
  local?: string
  /** The session's permissions mode; "ask" (the default) isn't shown. */
  approval?: 'ask' | 'auto' | 'allow'
  now?: number
}

const PREVIEW_CHARS = 40

export function statusLine(input: StatusInput, paint: Paint = (_c, t) => t): string {
  const who = input.local ? `${input.agent}${paint('muted', ' on ')}${paint('warning', input.local)}` : input.agent
  const head = `${who}${paint('muted', ' | ')}${computerPart(input, paint)}`
  const mode = input.approval === 'auto' ? paint('success', 'auto') : input.approval === 'allow' ? paint('warning', 'allow all') : undefined
  return [head, mode, threadPart(input.thread)].filter(Boolean).join(paint('muted', ' · '))
}

function computerPart({ computer, computers, runners, now = Date.now() }: StatusInput, paint: Paint): string {
  if (!runners) return paint('error', "can't reach the service")
  const status = (name: string) => runners.find((m) => m.name === name)
  const one = computer ?? (computers.length === 1 ? computers[0] : undefined)
  if (one) {
    const m = status(one)
    if (m?.online) return `${paint('success', '●')} ${one}`
    const why = m?.legacy ? 'needs to join again' : m?.lastSeenAt ? `seen ${ago(Date.parse(m.lastSeenAt), now)}` : ''
    return `${paint('warning', '○')} ${one}${why ? paint('muted', ` (${why})`) : ''}`
  }
  if (!computers.length) return paint('warning', 'no computers')
  const online = computers.filter((c) => status(c)?.online).length
  if (!online) return paint('warning', 'no computers online')
  return `${online} of ${computers.length} computers online`
}

function threadPart(thread: StatusInput['thread']): string | undefined {
  if (!thread) return undefined
  // A name the owner gave it is shown as itself, whether or not it has messages yet.
  if (thread.named && thread.name) return thread.name
  if (!thread.messages) return 'new thread'
  const preview = thread.preview.replace(/\s+/g, ' ').trim()
  if (preview) return `"${preview.length > PREVIEW_CHARS ? `${preview.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : preview}"`
  return thread.title
}

/**
 * The footer: the languid status on the left, the model on the right, one line. Drops the right
 * side when both don't fit. (The caller still clips the result to the width, since textWidth is an
 * estimate.)
 */
export function footerLine(left: string, right: string, width: number): string {
  const gap = width - textWidth(left) - textWidth(right)
  if (!right || gap < 2) return left
  return left + ' '.repeat(gap) + right
}

const ANSI = /\x1b\[[0-9;]*m/g

/** Terminal columns a string takes: escape codes take none, wide characters (CJK, emoji) two, combining marks none. */
export function textWidth(s: string): number {
  let n = 0
  for (const ch of s.replace(ANSI, '')) {
    const c = ch.codePointAt(0)!
    if (/\p{Mn}|\p{Me}|\p{Cf}/u.test(ch)) continue
    n += /\p{Extended_Pictographic}/u.test(ch) || (c >= 0x1100 && /\p{scx=Han}|\p{scx=Hiragana}|\p{scx=Katakana}|\p{scx=Hangul}/u.test(ch)) || (c >= 0xff00 && c <= 0xff60) ? 2 : 1
  }
  return n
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
