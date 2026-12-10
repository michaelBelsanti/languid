// Approval prompt formatting shared by packages/pi-languid/index.ts and tests.

import { XRPC_CALL, xrpcCallView, xrpcCallWhere } from './xrpc-view.ts'
import { cardOf, REQUEST_SCOPES, scopeChangeView, scopeQuestion } from './scope-change.ts'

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
  return `Allow ${who} to run ${opts.tool} once?\n${opts.args}`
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
  } catch {}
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
