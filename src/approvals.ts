// Saved tool approvals: "always allow <tool> on <machine> for <agent>", kept in state.json. On a
// client they are pi's: it checks them before asking the owner, and --languid-yes still skips every
// question. On the service they are the web chat's, checked before a run asks.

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

/** Add a rule to state (in memory; the caller saves). */
export function addRule(state: State, rule: Rule) {
  const tools = (((state.approvals ??= {})[rule.agent] ??= {})[rule.machine] ??= [])
  if (!tools.includes(rule.tool)) tools.push(rule.tool)
}

/** Remove rules for an agent from state (in memory): all of them, one machine's, or one tool on one machine. */
export function removeRules(state: State, agent: string, machine?: string, tool?: string) {
  const mine = state.approvals?.[agent]
  if (!mine) return
  if (!machine) delete state.approvals![agent]
  else if (!tool) delete mine[machine]
  else {
    mine[machine] = (mine[machine] ?? []).filter((t) => t !== tool)
    if (!mine[machine].length) delete mine[machine]
  }
  if (state.approvals?.[agent] && !Object.keys(state.approvals[agent]).length) delete state.approvals[agent]
}

/** Save a rule. Re-reads state first, so other writers' changes survive. */
export function allowAlways(rule: Rule) {
  const state = loadState()
  addRule(state, rule)
  saveState(state)
}

/** Remove saved rules for an agent, as removeRules, and save. */
export function revoke(agent: string, machine?: string, tool?: string) {
  const state = loadState()
  if (!state.approvals?.[agent]) return
  removeRules(state, agent, machine, tool)
  saveState(state)
}

export function listRules(state: State, agent: string): Rule[] {
  return Object.entries(state.approvals?.[agent] ?? {}).flatMap(([machine, tools]) => tools.map((tool) => ({ agent, machine, tool })))
}
