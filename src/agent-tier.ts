// How many agents an owner may have on this service's PDS (Cameron, 2026-11-26): a few are free; more will
// be paid, at a price not set yet, so until then the next one is refused. Languid doesn't charge for
// accounts it doesn't host: an owner's own account run as an agent, or an account they own on another PDS,
// never uses up a free agent. Every agent still counts toward the cap (each is a permanent DID). The free
// count starts at 5, the same as the cap, so nobody is limited yet; LANGUID_FREE_HOSTED_AGENTS lowers it.
// Agents an owner already has are kept: the check runs only when one is made.

import type { StateView } from './state-access.ts'

type Agent = StateView['agents'][string]

/** Agents on this service's PDS an owner gets free. */
export const FREE_HOSTED_AGENTS = Number(process.env.LANGUID_FREE_HOSTED_AGENTS ?? 5)

/** Whether two PDS addresses are the same server. */
export function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return a === b
  }
}

/**
 * Whether Languid hosts this agent's account: one it made on its own PDS. An account the owner already
 * had (linked, which is also self) counts only when it lives on this service's PDS. The owner's own
 * account (self alone) is their identity, free like every owner account.
 */
export function hostedHere(entry: Pick<Agent, 'self' | 'linked' | 'pds'>, servicePds: string): boolean {
  if (entry.linked) return !!entry.pds && sameHost(entry.pds, servicePds)
  if (entry.self) return false
  return true
}

/** The owner's live agents whose accounts Languid hosts. Deleted ones are deactivated and don't count. */
export function hostedAgentsOf(state: Pick<StateView, 'agents' | 'pds'>, owner: string): string[] {
  return Object.values(state.agents)
    .filter((a) => a.owner === owner && hostedHere(a, state.pds))
    .map((a) => a.name)
}

export interface AgentAllowance {
  /** Their live agents Languid hosts. */
  hosted: number
  /** Live agents plus deleted ones still in their grace period, wherever they live. */
  total: number
  /** The free count on this service's PDS. */
  free: number
  /** The cap on all agents, deleted ones included (each is a permanent DID). */
  max: number
  /** Whether the new agent's account would be hosted here. Default true. */
  hostedHere?: boolean
}

/**
 * Why a new agent may not be made, or undefined when it may. The installation owner is never limited;
 * check that before calling.
 */
export function agentRefusal(a: AgentAllowance): { status: number; error: string; message: string } | undefined {
  if (a.total >= a.max) return { status: 403, error: 'AgentLimit', message: `you have ${a.max} agents, the most this service allows` }
  if (a.hostedHere !== false && a.hosted >= a.free) {
    return {
      status: 402,
      error: 'FreeAgentLimit',
      message: a.free === 1
        ? 'Your first agent on Languid is free. More agents will be paid, and that isn’t open yet.'
        : `Your first ${a.free} agents on Languid are free. More agents will be paid, and that isn’t open yet.`,
    }
  }
  return undefined
}
