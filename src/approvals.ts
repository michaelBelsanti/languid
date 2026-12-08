// Always-allow rules from before they were records (Nov 14): "always allow <tool> on <computer> for
// <agent>", kept in a state.json. pi saved them on each client; the service briefly kept the web
// chat's there. Both now move them into the agent's ai.languid.computer.permissions records (pi when
// it attaches, the service when it opens the agent) and drop them from state with these helpers.

import { loadState, saveState, type State } from './state.ts'

export interface Rule {
  agent: string
  computer: string
  tool: string
}

export function listRules(state: State, agent: string): Rule[] {
  return Object.entries(state.approvals?.[agent] ?? {}).flatMap(([computer, tools]) => tools.map((tool) => ({ agent, computer, tool })))
}

/** Remove rules for an agent from state (in memory): all of them, one computer's, or one tool on one computer. */
export function removeRules(state: State, agent: string, computer?: string, tool?: string) {
  const mine = state.approvals?.[agent]
  if (!mine) return
  if (!computer) delete state.approvals![agent]
  else if (!tool) delete mine[computer]
  else {
    mine[computer] = (mine[computer] ?? []).filter((t) => t !== tool)
    if (!mine[computer].length) delete mine[computer]
  }
  if (state.approvals?.[agent] && !Object.keys(state.approvals[agent]).length) delete state.approvals[agent]
  if (state.approvals && !Object.keys(state.approvals).length) delete state.approvals
}

/** Remove rules for an agent, as removeRules, and save. Re-reads state first, so other writers' changes survive. */
export function revoke(agent: string, computer?: string, tool?: string) {
  const state = loadState()
  if (!state.approvals?.[agent]) return
  removeRules(state, agent, computer, tool)
  saveState(state)
}

/**
 * Move an agent's old rules out of state: `allow` saves each one as a record (or says to drop it,
 * for a computer the agent no longer has), and each rule leaves state once handled. An error stops
 * the move and leaves the rest for next time. Returns how many were saved as records.
 */
export async function moveRules(
  agent: string,
  allow: (computer: string, tool: string) => Promise<'saved' | 'dropped'>,
  io: { load: () => State; save: (s: State) => void } = { load: loadState, save: saveState },
): Promise<number> {
  let saved = 0
  for (const r of listRules(io.load(), agent)) {
    if ((await allow(r.computer, r.tool)) === 'saved') saved++
    const state = io.load()
    removeRules(state, agent, r.computer, r.tool)
    io.save(state)
  }
  return saved
}

/**
 * The agent's Permissions mode: what the owner chose, or, when they never chose, Auto while they have credit (it pays
 * for the check) and Ask first without (Cameron, 2026-12-08: "The auto thing here should be default if there's a credit
 * balance"). Ask first is saved as 'ask' so a choice of it holds once credit comes.
 */
export function approvalOf(saved: string | undefined, credit: boolean): 'ask' | 'auto' | 'allow' {
  return saved === 'ask' || saved === 'allow' || saved === 'auto' ? saved : credit ? 'auto' : 'ask'
}
