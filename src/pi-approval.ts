// Approval prompt formatting shared by packages/pi-languid/index.ts and tests.

import { XRPC_CALL, xrpcCallView, xrpcCallWhere } from './xrpc-view.ts'
import { cardOf, REQUEST_SCOPES, scopeChangeView, scopeQuestion } from './scope-change.ts'
import { dropped } from './dropped.ts'

export function formatApprovalPrompt(opts: {
  agent?: string
  tool: string
  computer?: string
  intention?: string
  what?: string
}): string {
  const who = opts.agent || 'this agent'
  const head = opts.intention ? `${opts.intention}\n` : ''
  if (opts.tool === 'feedback_share') {
    return `${head}Allow ${who} to share error reports and feedback with the Languid maintainer?`
  }
  const where = opts.computer ?? '?'
  const body = opts.what ? `\n${opts.what}` : ''
  return `${head}Allow ${who} to use ${opts.tool} on ${where}?${body}`
}

export function formatStreamToolApprovalPrompt(opts: {
  agent?: string
  tool: string
  args: string
}): string {
  const who = opts.agent || 'this agent'
  // More access: each request in words, the reason, then the scopes.
  const card = opts.tool === REQUEST_SCOPES ? cardOf(opts.args) : undefined
  if (card) return `${card.q}\n${card.next}${card.what.length ? `\n\n${card.what.map((l) => `- ${l}`).join('\n')}` : ''}\n\n${card.details.join('\n')}`
  const sc = opts.tool === REQUEST_SCOPES ? scopeChangeView(opts.args) : undefined
  if (sc) return `${scopeQuestion(who, sc.ask).q}\n${scopeQuestion(who, sc.ask).sub}${sc.reason ? `\n“${sc.reason}”` : ''}\n\n${sc.lines.map((l) => `- ${l}`).join('\n')}\n\n${sc.scopes.join('\n')}`
  // An XRPC call reads as the method, where it goes, the agent's reason, and its parameters.
  const x = opts.tool === XRPC_CALL ? xrpcCallView(opts.args) : undefined
  if (x) return `${who} would like to call ${x.nsid}\n${xrpcCallWhere(x)}${x.intention ? `\n“${x.intention}”` : ''}${x.lines ? `\n\n${x.lines}` : ''}`
  return `Allow ${who} to run ${opts.tool} once?\n${readableArgs(opts.args)}`
}

/** Control and formatting characters as visible escapes; `keep` lets newlines through (pretty JSON's own layout). */
const visible = (t: string, keep = false) => t.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => (keep && ch === '\n' ? ch : `\\u{${ch.codePointAt(0)!.toString(16)}}`))

/** Arguments too long for one line as pretty JSON, so a preview of the first lines reads as their first fields. */
function readableArgs(args: string): string {
  if (args.length <= 100) return args
  try {
    const parsed = JSON.parse(args)
    // Parsing turns escapes like \u202e back into characters: escape them again after printing.
    if (parsed && typeof parsed === 'object') return visible(JSON.stringify(parsed, null, 2), true)
  } catch (e) {
    dropped('Not JSON (or escaped by the caller past parsing): shown as it came', e)
  }
  return args
}

export interface ApprovalPreview {
  /** The prompt cut to fit a terminal question, ending in a line that says how much more there is. */
  text: string
  /** Lines of the full prompt left out of the preview; 0 when it fits whole. */
  hidden: number
}

/**
 * The start of a long approval prompt, so the question and its choices fit on screen: at most `rows`
 * terminal rows at `width` columns (a long line counts once per row it wraps to). The full prompt is a
 * choice away; nothing about the call itself is decided here.
 */
export function previewApprovalPrompt(prompt: string, opts: { rows?: number; width?: number } = {}): ApprovalPreview {
  const rows = opts.rows ?? 16
  const width = Math.max(20, opts.width ?? 100)
  const lines = prompt.split('\n')
  const kept: string[] = []
  let used = 0
  let partial = false
  for (const line of lines) {
    const need = Math.max(1, Math.ceil(line.length / width))
    if (used + need > rows) {
      // A line that doesn't fit whole shows its first rows, if any are left (a 3000-character body on one line).
      const left = rows - used
      if (left > 0) {
        kept.push(`${line.slice(0, left * width - 1)}…`)
        partial = true
      }
      break
    }
    kept.push(line)
    used += need
  }
  if (kept.length === lines.length && !partial) return { text: prompt, hidden: 0 }
  const hidden = lines.length - kept.length + (partial ? 1 : 0)
  return { text: `${kept.join('\n')}\n… ${hidden} more line${hidden === 1 ? '' : 's'}`, hidden }
}

export function formatScriptApprovalArgs(argumentsJson: string): string {
  try {
    const parsed = JSON.parse(argumentsJson)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const { call_intention: _i, ...rest } = parsed as Record<string, unknown>
      // A Machine question's card fields are for the web chat's card; here it reads as words.
      if (rest.kind === 'machine') {
        delete rest.kind
        delete rest.fields
      }
      if (!Object.keys(rest).length) return ''
      return JSON.stringify(rest, null, 2)
    }
  } catch (e) {
    dropped("approval arguments that aren't JSON: show them as given", e)
  }
  return argumentsJson
}

export function formatScriptApprovalPrompt(opts: {
  agent?: string
  method: string
  intention?: string
  argumentsJson: string
}): string {
  const who = opts.agent || 'this agent'
  const head = opts.intention ? `${opts.intention}\n` : ''
  const args = formatScriptApprovalArgs(opts.argumentsJson)
  return `${head}Allow ${who} to call ${opts.method}?${args ? `\n${args}` : ''}`
}
