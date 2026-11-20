import type { AgentInfo } from '../../src/client.ts'

export type AgentSummary = Pick<AgentInfo, 'name' | 'handle' | 'blocks' | 'computers' | 'usage'>

/** Keep service-supplied labels on one terminal line, without control sequences. */
function label(value: string): string {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim()
}

export function agentSummary(info: AgentSummary): { name: string; handle: string; details: string } {
  const blocks = info.blocks.length
  const computers = info.computers.length
  return {
    name: label(info.name),
    handle: `@${label(info.handle).replace(/^@/, '')}`,
    details: `${blocks} block${blocks === 1 ? '' : 's'} · ${computers} computer${computers === 1 ? '' : 's'}${info.usage ? ` · ${info.usage.totalTokens.toLocaleString('en-US')} recorded tokens` : ''}`,
  }
}
