// Pausing an agent (Cameron, 2026-12-16: the /agents table and `languid agent pause` act on many agents at once).
// Pause turns off every routine of the agent that is on (its Machine records' `enabled`) and remembers exactly which,
// so Resume turns back on only those: a routine its owner had off stays off. Chats, channels and tasks still answer;
// pause stops what the agent does on its own (schedules, watches, job reviews, memory after conversations).
//
// The list lives in the host's state (hostStore kv `agentPauses`, else State.agentPauses), as routine-pause.ts keeps
// its own, so a restart keeps it. While an agent is paused:
// - pausing it again turns off routines turned on since, and adds them to the list;
// - the owner turning a routine on or off, or deleting it, takes it off the list (their choice stands);
// - a routine turned back on after a lost model sign-in (routine-pause.ts) is kept off and put on the list instead.

import { hostStore } from './host-store.ts'
import type { State } from './state.ts'
import type { StateView } from './state-access.ts'

/** One paused agent: when, by whom (a DID), and the routines (record keys) pause turned off. */
export interface AgentPause {
  at: string
  by?: string
  routines: readonly string[]
}

const NS = 'agentPauses'

type PauseState = Pick<StateView, 'agentPauses'>

/** An agent's pause, if it is paused. */
export function agentPauseOf(s: PauseState, agent: string): Readonly<AgentPause> | undefined {
  const hs = hostStore()
  if (hs) return hs.getKv<AgentPause>(NS, agent)
  return s.agentPauses && Object.hasOwn(s.agentPauses, agent) ? s.agentPauses[agent] : undefined
}

/** Whether `agent` is paused. */
export const isPaused = (s: PauseState, agent: string): boolean => !!agentPauseOf(s, agent)

/** Every paused agent's name. */
export function pausedAgentNames(s: PauseState): string[] {
  const hs = hostStore()
  return Object.keys(hs ? hs.allKv<AgentPause>(NS) : (s.agentPauses ?? {}))
}

/** Set (or clear, with null) `agent`'s pause in `s` or the host store. */
export function setAgentPause(s: State, agent: string, pause: AgentPause | null) {
  const hs = hostStore()
  if (hs) {
    if (pause) hs.setKv(NS, agent, pause)
    else hs.deleteKv(NS, agent)
    return
  }
  if (pause) (s.agentPauses ??= {})[agent] = pause
  else if (s.agentPauses) {
    delete s.agentPauses[agent]
    if (!Object.keys(s.agentPauses).length) delete s.agentPauses
  }
}

/** Take routines off a paused agent's list: the owner turned them on or off, or deleted them. The agent stays paused. */
export function dropPausedRoutines(s: State, agent: string, rkeys: string[]) {
  const p = agentPauseOf(s, agent)
  if (!p || !rkeys.some((k) => p.routines.includes(k))) return
  setAgentPause(s, agent, { ...p, routines: p.routines.filter((k) => !rkeys.includes(k)) })
}

/** Put routines on a paused agent's list, so Resume turns them on. No-op when it isn't paused. */
export function addPausedRoutines(s: State, agent: string, rkeys: string[]) {
  const p = agentPauseOf(s, agent)
  if (!p) return
  const routines = [...new Set([...p.routines, ...rkeys])]
  if (routines.length !== p.routines.length) setAgentPause(s, agent, { ...p, routines })
}

/** What pauseAgent and resumeAgent need from the service, for one agent. */
export interface PauseDeps {
  /** The state to read pauses from. */
  view(): PauseState
  /** Change state (or the host store; then `s` is a throwaway). */
  edit(fn: (s: State) => void): void
  /** The agent's routines (the Machine records the service wrote). */
  routines(): Promise<{ rkey: string; value: { enabled?: boolean } }[]>
  /** Turn one routine on or off, through the service's own routine update. */
  setEnabled(rkey: string, enabled: boolean): Promise<void>
}

/** What pausing one agent did. */
export interface PauseResult {
  /** It was paused already (routines turned on since are turned off too). */
  already: boolean
  /** Routines turned off now. */
  turnedOff: number
  /** Routines that couldn't be turned off, with why. They stay on the list, so pausing again tries them again. */
  failed: { rkey: string; error: string }[]
}

/**
 * Pause `agent`: turn off its routines that are on, remembering which. The list is saved before any routine is
 * turned off, so a restart midway leaves nothing on that Resume wouldn't know about.
 */
export async function pauseAgent(agent: string, deps: PauseDeps, by?: string, now = new Date()): Promise<PauseResult> {
  const before = agentPauseOf(deps.view(), agent)
  const on = (await deps.routines()).filter((m) => m.value.enabled === true).map((m) => m.rkey)
  const routines = [...new Set([...(before?.routines ?? []), ...on])]
  const who = before ? before.by : by
  deps.edit((s) => setAgentPause(s, agent, { at: before?.at ?? now.toISOString(), ...(who ? { by: who } : {}), routines }))
  const failed: PauseResult['failed'] = []
  let turnedOff = 0
  for (const rkey of on) {
    try {
      await deps.setEnabled(rkey, false)
      turnedOff++
    } catch (e) {
      failed.push({ rkey, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return { already: !!before, turnedOff, failed }
}

/** What resuming one agent did. */
export interface ResumeResult {
  /** It was paused. */
  wasPaused: boolean
  /** Routines turned back on. */
  turnedOn: number
  /** Routines that couldn't be turned on: the agent stays paused with these on its list. */
  failed: { rkey: string; error: string }[]
}

/** Resume `agent`: turn back on only the routines pause turned off (gone or on already: skipped), then forget the pause. */
export async function resumeAgent(agent: string, deps: PauseDeps): Promise<ResumeResult> {
  const pause = agentPauseOf(deps.view(), agent)
  if (!pause) return { wasPaused: false, turnedOn: 0, failed: [] }
  const byKey = new Map((await deps.routines()).map((m) => [m.rkey, m]))
  const failed: ResumeResult['failed'] = []
  let turnedOn = 0
  for (const rkey of pause.routines) {
    const m = byKey.get(rkey)
    if (!m || m.value.enabled === true) continue
    try {
      await deps.setEnabled(rkey, true)
      turnedOn++
    } catch (e) {
      failed.push({ rkey, error: e instanceof Error ? e.message : String(e) })
    }
  }
  deps.edit((s) => setAgentPause(s, agent, failed.length ? { ...pause, routines: failed.map((f) => f.rkey) } : null))
  return { wasPaused: true, turnedOn, failed }
}
