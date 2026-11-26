import type { AgentInfo } from '../../src/client.ts'

export type AgentSummary = Pick<AgentInfo, 'name' | 'handle' | 'blocks' | 'computers' | 'usage'>

/** Keep service-supplied labels on one terminal line, without control sequences. */
function label(value: string): string {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** A token count as a person reads it: 1,125 · 416M · 1.2B. One decimal below 10 of a unit. */
export function tokenCount(n: number): string {
  if (n < 1e6) return n.toLocaleString('en-US')
  const units = [[1e6, 'M'], [1e9, 'B'], [1e12, 'T']] as const
  let i = units.findLastIndex(([size]) => n >= size)
  const shown = (k: number) => {
    const v = n / units[k][0]
    return v < 9.95 ? v.toFixed(1).replace(/\.0$/, '') : String(Math.round(v))
  }
  // 999,600,000 reads as 1B, not 1000M.
  if (shown(i) === '1000' && i < units.length - 1) i++
  return `${shown(i)}${units[i][1]}`
}

export function agentSummary(info: AgentSummary): { name: string; handle: string; details: string } {
  const blocks = info.blocks.length
  const computers = info.computers.length
  return {
    name: label(info.name),
    handle: `@${label(info.handle).replace(/^@/, '')}`,
    details: `${blocks} block${blocks === 1 ? '' : 's'} · ${computers} computer${computers === 1 ? '' : 's'}${info.usage ? ` · ${tokenCount(info.usage.totalTokens)} recorded tokens` : ''}`,
  }
}
