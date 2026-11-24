// Approval prompt formatting shared by packages/pi-languid/index.ts and tests.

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
