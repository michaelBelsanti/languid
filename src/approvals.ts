// Always-allow rules from before they were records (Nov 14): "always allow <tool> on <machine> for
// <agent>", kept in a state.json. pi saved them on each client; the service briefly kept the web
// chat's there. Both now move them into the agent's ai.languid.computer.permissions records (pi when
// it attaches, the service when it opens the agent) and drop them from state with these helpers.

import { loadState, saveState, type State } from './state.ts'

export interface Rule {
  agent: string
  machine: string
  tool: string
}

export function listRules(state: State, agent: string): Rule[] {
  return Object.entries(state.approvals?.[agent] ?? {}).flatMap(([machine, tools]) => tools.map((tool) => ({ agent, machine, tool })))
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
  if (state.approvals && !Object.keys(state.approvals).length) delete state.approvals
}

/** Remove rules for an agent, as removeRules, and save. Re-reads state first, so other writers' changes survive. */
export function revoke(agent: string, machine?: string, tool?: string) {
  const state = loadState()
  if (!state.approvals?.[agent]) return
  removeRules(state, agent, machine, tool)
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
    if ((await allow(r.machine, r.tool)) === 'saved') saved++
    const state = io.load()
    removeRules(state, agent, r.machine, r.tool)
    io.save(state)
  }
  return saved
}
