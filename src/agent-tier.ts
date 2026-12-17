// How many agents an owner may have on this service's PDS (Cameron, 2026-11-26): a few are free; more will
// be paid, at a price not set yet, so until then the next one is refused. Languid doesn't charge for
// accounts it doesn't host: an owner's own account run as an agent, or an account they own on another PDS,
// never uses up a free agent. Every agent still counts toward the cap (each is a permanent DID). The free
// count starts at 5, the same as the cap, so nobody is limited yet; LANGUID_FREE_HOSTED_AGENTS lowers it.
// Agents an owner already has are kept: the check runs only when one is made.
//
// Familiars (Cameron, 2026-12-03): where Stripe is on, an agent on this PDS is a Familiar, paid per seat ($10 a month,
// billing.ts PLANS.familiar). The ones owners had then stay free (grandfatherFamiliars); new owners get none free,
// since an agent on their own account is free. Without Stripe (self-hosting), the free count above applies.

import type { StateView } from './state-access.ts'
import { getEnv } from './config.ts'
import { makesAccounts } from './pds-admin.ts'

type Agent = StateView['agents'][string]

/** Agents on this service's PDS an owner gets free. */
export const FREE_HOSTED_AGENTS = Number(getEnv('LANGUID_FREE_HOSTED_AGENTS') ?? 5)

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

/**
 * New accounts on this service's PDS can be made: owner sign-up (/signup) and new agent accounts. Off while
 * LANGUID_PDS_ACCOUNTS is "closed" (Cameron, 2026-12-13: "I don't want people signing into Languid PDSs"). Accounts already
 * there keep working, people sign in with their own accounts as before, and agents run on their owner's own account.
 */
export const pdsAccountsOpen = () => getEnv('LANGUID_PDS_ACCOUNTS') !== 'closed' && makesAccounts()

/** Why a new agent account isn't made while pdsAccountsOpen is off. */
export const ACCOUNTS_CLOSED = { status: 403, error: 'AgentAccountsClosed', message: 'New agent accounts on Languid are closed' } as const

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
  /**
   * Where Familiars are paid (Stripe on): the ones kept free from before, and the seats they pay for. Then `free` is
   * ignored, and a new agent here needs a free one or a seat.
   */
  familiars?: { free: number; seats: number }
}

/**
 * The owner's Familiars that are paused (Cameron, 2026-12-08: "Canceled plans, yes, we should pause them"): those
 * beyond the free ones and the seats of a live plan, newest first to go (state.agents keeps the order they were made).
 * A plan in Stripe's retries after a failed payment still counts; one that ended doesn't.
 */
export function pausedFamiliars(state: Pick<StateView, 'agents' | 'pds'>, owner: string, keep: { free: number; seats: number }): string[] {
  return hostedAgentsOf(state, owner).slice(keep.free + keep.seats)
}

/** What a Familiar costs, for messages: kept in step with billing.ts PLANS.familiar and FAMILIAR_CREDIT_USD. */
export const FAMILIAR_PRICE = 'An agent with its own account is $10 a month, with $4 of model credit each month'

/**
 * Familiars became paid (Cameron, 2026-12-03): once, every owner keeps the ones they have free. Returns whether it
 * changed `state` (false once done).
 */
export function grandfatherFamiliars(state: Pick<StateView, 'agents' | 'pds'> & { familiarsFrom?: string; owners?: Record<string, { freeFamiliars?: number }> }, now = new Date()): boolean {
  if (state.familiarsFrom) return false
  for (const [did, o] of Object.entries(state.owners ?? {})) {
    const n = hostedAgentsOf(state, did).length
    if (n > 0) o.freeFamiliars = Math.max(o.freeFamiliars ?? 0, n)
  }
  state.familiarsFrom = now.toISOString()
  return true
}

/**
 * Why a new agent may not be made, or undefined when it may. The installation owner is never limited;
 * check that before calling.
 */
export function agentRefusal(a: AgentAllowance): { status: number; error: string; message: string } | undefined {
  if (a.total >= a.max) return { status: 403, error: 'AgentLimit', message: `you have ${a.max} agents, the most this service allows` }
  if (a.hostedHere !== false && a.familiars) {
    if (a.hosted < a.familiars.free + a.familiars.seats) return undefined
    return { status: 402, error: 'FamiliarPlan', message: `${FAMILIAR_PRICE}.` }
  }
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
