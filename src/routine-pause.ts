// Routines turned off because their model's sign-in is gone (2026-12-10: finch and kremlin failed every wakeup with
// "no credentials for openai-codex" for days, and each one was logged). A routine whose run fails on its model's
// sign-in PAUSE_AFTER times in a row is turned off (its record's `enabled`), and the owner's Inbox shows one card
// per agent and provider until it works again: the owner reconnects (the sign-in changes), a run on that provider
// succeeds, or the owner turns the routine back on. Only routines turned off here are turned back on.
// The same goes for the owner's own key running out of credit (a 402; Cameron, 2026-12-14), whose card has Resume.
// The counts and the list live in the host's state (State.routinePauses), so a restart keeps them.

import { createHash } from 'node:crypto'
import { displayNameOf, type State } from './state.ts'
import { hostStore } from './host-store.ts'
import { isModelNoCreditError, isModelSignInError } from './run-error.ts'

/** Model sign-in failures in a row before a routine is turned off. */
export const PAUSE_AFTER = 3

/** A routine turned off here: the provider whose sign-in failed, when, and that sign-in's fingerprint then (absent: none). */
export interface PausedRoutine {
  provider: string
  at: string
  auth?: string
  /** Why: 'credit' when the owner's own key for the provider has no credit (a 402); absent: the sign-in is gone. */
  reason?: 'credit'
}

export type PauseReason = 'signin' | 'credit'

/**
 * Why a routine's failed run counts toward pausing it, if it does: the model's sign-in is gone, or the owner's own key
 * (`ownerFunded`) has no credit. A 402 on Languid's hosted models is Languid's to handle, not the owner's: not counted.
 */
export function pauseReason(message: string, ownerFunded: boolean): PauseReason | undefined {
  if (isModelSignInError(message)) return 'signin'
  if (ownerFunded && isModelNoCreditError(message)) return 'credit'
  return undefined
}

/** One agent's routines failing on, or turned off for, a model sign-in. */
export interface RoutinePauses {
  /** Sign-in failures in a row, by routine record key. */
  failures?: Record<string, number>
  /** Routines turned off here, by record key. */
  paused?: Record<string, PausedRoutine>
}

/** One Inbox card: an agent's routines turned off for one provider. */
export interface RoutinePauseCard {
  agent: string
  agentName: string
  provider: string
  /** The connection the owner reconnects, as Model connections names it. */
  connection: string
  reason: PauseReason
  routines: number
}

/**
 * A sign-in's fingerprint (a hash of what the provider is called with), to tell a new sign-in from the one that failed.
 * Undefined when there is none.
 */
export function authFingerprint(auth: unknown): string | undefined {
  if (!auth || typeof auth !== 'object') return undefined
  const what = (auth as { auth?: unknown }).auth ?? auth
  return createHash('sha256').update(JSON.stringify(what) ?? '').digest('hex').slice(0, 16)
}

const CONNECTIONS: Record<string, string> = {
  'openai-codex': 'ChatGPT',
  xai: 'Grok',
  openrouter: 'OpenRouter',
  anthropic: 'Claude',
  openai: 'OpenAI',
  google: 'Gemini',
}

/** The name Model connections gives a provider's connection. */
export function connectionName(provider: string): string {
  if (provider.startsWith('custom-')) return 'your model server'
  return CONNECTIONS[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1)
}

const allPauses = (s: Pick<State, 'routinePauses'>) => hostStore()?.allKv<RoutinePauses>('routinePauses') ?? s.routinePauses ?? {}
const agentPauses = (s: Pick<State, 'routinePauses'>, agent: string) => hostStore()?.getKv<RoutinePauses>('routinePauses', agent) ?? s.routinePauses?.[agent]

function mutateAgentPauses(s: State, agent: string, fn: (p: RoutinePauses) => void) {
  const hs = hostStore()
  if (hs) {
    const p: RoutinePauses = structuredClone(hs.getKv<RoutinePauses>('routinePauses', agent) ?? {})
    fn(p)
    if (p.failures && !Object.keys(p.failures).length) delete p.failures
    if (p.paused && !Object.keys(p.paused).length) delete p.paused
    if (!p.failures && !p.paused) hs.deleteKv('routinePauses', agent)
    else hs.setKv('routinePauses', agent, p)
    return
  }
  const p = ((s.routinePauses ??= {})[agent] ??= {})
  fn(p)
  tidy(s, agent)
}

const tidy = (s: State, agent: string) => {
  const p = s.routinePauses?.[agent]
  if (!p) return
  if (p.failures && !Object.keys(p.failures).length) delete p.failures
  if (p.paused && !Object.keys(p.paused).length) delete p.paused
  if (!p.failures && !p.paused) delete s.routinePauses![agent]
  if (s.routinePauses && !Object.keys(s.routinePauses).length) delete s.routinePauses
}

/** Count one more sign-in failure of a routine. Returns how many in a row. */
export function countFailure(s: State, agent: string, rkey: string): number {
  let n = 0
  mutateAgentPauses(s, agent, (p) => {
    n = (p.failures?.[rkey] ?? 0) + 1
    ;(p.failures ??= {})[rkey] = n
  })
  return n
}

/** Remember that a routine was turned off here. */
export function markPaused(s: State, agent: string, rkey: string, pause: PausedRoutine) {
  mutateAgentPauses(s, agent, (p) => {
    ;(p.paused ??= {})[rkey] = pause
    if (p.failures) delete p.failures[rkey]
  })
}

/** A routine's run worked: its count starts over. */
export function clearFailures(s: State, agent: string, rkey: string) {
  if (!agentPauses(s, agent)?.failures) return
  mutateAgentPauses(s, agent, (p) => {
    if (p.failures) delete p.failures[rkey]
  })
}

/** Forget a routine: the owner turned it on or deleted it, the owner turned it on or deleted it, or it was turned back on here. */
export function clearRoutine(s: State, agent: string, rkey: string) {
  if (!agentPauses(s, agent)) return
  mutateAgentPauses(s, agent, (p) => {
    if (p.failures) delete p.failures[rkey]
    if (p.paused) delete p.paused[rkey]
  })
}

/** The routines of `agent` turned off here, with their pause, for one provider or all. */
export function pausedRoutines(s: Pick<State, 'routinePauses'>, agent: string, provider?: string): [string, PausedRoutine][] {
  return Object.entries(agentPauses(s, agent)?.paused ?? {}).filter(([, p]) => !provider || p.provider === provider)
}

/** Whether a routine has a failure or a pause to clear, so callers can skip writing state. */
export function tracked(s: Pick<State, 'routinePauses'>, agent: string, rkey: string): boolean {
  const p = agentPauses(s, agent)
  return !!(p?.failures?.[rkey] || p?.paused?.[rkey])
}

/** The owner's Inbox cards: one per agent, provider and reason with routines turned off here. */
export function pauseCards(s: Pick<State, 'routinePauses'> & { agents: { readonly [name: string]: Parameters<typeof displayNameOf>[0] & { owner: string } } }, owner: string): RoutinePauseCard[] {
  const out: RoutinePauseCard[] = []
  for (const [agent, p] of Object.entries(allPauses(s))) {
    const entry = Object.hasOwn(s.agents, agent) ? s.agents[agent] : undefined
    if (!entry || entry.owner !== owner) continue
    const by = new Map<string, { provider: string; reason: PauseReason; routines: number }>()
    for (const r of Object.values(p.paused ?? {})) {
      const reason: PauseReason = r.reason === 'credit' ? 'credit' : 'signin'
      const key = `${r.provider}\n${reason}`
      const g = by.get(key) ?? { provider: r.provider, reason, routines: 0 }
      g.routines++
      by.set(key, g)
    }
    for (const g of by.values()) out.push({ agent, agentName: displayNameOf(entry), provider: g.provider, connection: connectionName(g.provider), reason: g.reason, routines: g.routines })
  }
  return out
}
