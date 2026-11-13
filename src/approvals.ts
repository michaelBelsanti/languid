// Saved tool approvals: "always allow <tool> on <machine> for <agent>", kept in the client's
// state.json. pi checks them before asking the owner; --languid-yes still skips every question.

import { loadState, saveState, type State } from './state.ts'

/** By agent, then machine: the tools that run there without asking. */
export type Approvals = Record<string, Record<string, string[]>>

export interface Rule {
  agent: string
  machine: string
  tool: string
}

export function isAllowed(state: State, { agent, machine, tool }: Rule): boolean {
  return !!state.approvals?.[agent]?.[machine]?.includes(tool)
}

/** Save a rule. Re-reads state first, so other writers' changes survive. */
export function allowAlways(rule: Rule) {
  const state = loadState()
  const tools = (((state.approvals ??= {})[rule.agent] ??= {})[rule.machine] ??= [])
  if (!tools.includes(rule.tool)) tools.push(rule.tool)
  saveState(state)
}

/** Remove saved rules for an agent: all of them, one machine's, or one tool on one machine. */
export function revoke(agent: string, machine?: string, tool?: string) {
  const state = loadState()
  const mine = state.approvals?.[agent]
  if (!mine) return
  if (!machine) delete state.approvals![agent]
  else if (!tool) delete mine[machine]
  else {
    mine[machine] = (mine[machine] ?? []).filter((t) => t !== tool)
    if (!mine[machine].length) delete mine[machine]
  }
  if (state.approvals?.[agent] && !Object.keys(state.approvals[agent]).length) delete state.approvals[agent]
  saveState(state)
}

export function listRules(state: State, agent: string): Rule[] {
  return Object.entries(state.approvals?.[agent] ?? {}).flatMap(([machine, tools]) => tools.map((tool) => ({ agent, machine, tool })))
}
