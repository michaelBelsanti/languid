/**
 * Typed, read-only access to the state file (src/state.ts).
 *
 * Code that only reads state goes through these accessors. They sit on peekState: the file is parsed
 * and unsealed once per change on disk and then shared, so everything they return is typed
 * read-only and must not be changed. loadState (the service's `readState`) is for read-modify-write
 * paths only: it parses, unseals and deep-copies the whole file on every call, which stalled the
 * host's event loop for seconds after each boot when hot paths used it (2026-11-24).
 */
import type { AgentEntry, State } from './state.ts'

/** A value nothing may change: every property and array inside it is read-only. */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T

/** The whole state, read-only. Prefer a named accessor; this is for lookups none covers. */
export type StateView = DeepReadonly<State>
export type AgentView = DeepReadonly<AgentEntry>

type Owners = NonNullable<State['owners']>
type Preferences = NonNullable<State['preferences']>

/** Read accessors over `peek`, which returns the current state without copying it. */
export function stateReader(peek: () => State) {
  const view = (): StateView => peek()
  return {
    view,
    /** The PDS the installation's accounts live on. */
    pds: () => view().pds,
    /** The installation owner's DID, or '' before the installation has one. */
    installOwner: () => view().owner?.did ?? '',
    /** The installation owner's account. */
    owner: () => view().owner,
    /** The ops account (src/ops.ts), once made. */
    ops: () => view().ops,
    /** An agent by name (an own key only, so "constructor" is no agent). */
    agent: (name: string): AgentView | undefined => {
      const agents = view().agents
      return Object.hasOwn(agents, name) ? agents[name] : undefined
    },
    /** An agent by name, or an error naming the agents there are. */
    requireAgent: (name: string): AgentView => {
      const agents = view().agents
      const a = Object.hasOwn(agents, name) ? agents[name] : undefined
      if (!a) throw new Error(`Unknown agent "${name}". Known: ${Object.keys(agents).join(', ') || 'none'}`)
      return a
    },
    /** Every agent on the installation. */
    agents: (): readonly AgentView[] => Object.values(view().agents),
    /** The names of an owner's agents. */
    agentNamesOf: (did: string): string[] =>
      Object.values(view().agents)
        .filter((a) => a.owner === did)
        .map((a) => a.name),
    /** An invited owner's entry, by DID. */
    ownerEntry: (did: string): DeepReadonly<Owners[string]> | undefined => view().owners?.[did],
    /** An owner's UI preferences, by DID. */
    preferences: (did: string): DeepReadonly<Preferences[string]> | undefined => view().preferences?.[did],
  }
}

export type StateReader = ReturnType<typeof stateReader>
