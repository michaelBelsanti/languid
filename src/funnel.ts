// The sign-up funnel: how far each new owner got (signed up, signed in, said what Languid is for,
// made an agent, sent it a message), so the operator can see where people stop.
//
// One record per step an owner reaches, kept in the ops space (src/ops.ts), which belongs to the
// service's ops account and which the installation owner reads. Owners' own records never go there,
// only the step, their DID and handle, and for a failed sign-in the reason. /admin reads it.
//
// Writes are best effort: a step that can't be recorded is logged and dropped, never an error for
// the owner. Steps an owner reaches once (signed up, first agent, …) are written once, onboarding
// screens once each; attempts and failures at most once every ten minutes per owner.
//
// A failed sign-up has no DID yet: its `owner` is `invite:` and the start of the invite's hash, and
// its handle is the one asked for.

import type { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { FUNNEL_COLLECTION } from './ops.ts'
import { now } from './records.ts'
import { noop } from './noop.ts'

/** In the order an owner meets them. */
export const FUNNEL_STEPS = [
  'sign-up-failed',
  'signed-up',
  'sign-in-started',
  'sign-in-failed',
  'signed-in',
  'onboarding-opened',
  'onboarding-step',
  // Getting to know you (/about), which replaced the onboarding step: opened, each screen, then done or skipped (with the goal).
  'about-opened',
  'about-step',
  'about-done',
  'about-skipped',
  'onboarded',
  'model-setup-opened',
  'model-setup-attempted',
  'model-setup-connected',
  'first-agent-form-opened',
  'first-agent-failed',
  'first-agent',
  'first-chat-failed',
  'first-chat',
] as const
export type FunnelStep = (typeof FUNNEL_STEPS)[number]

/** Steps that can happen more than once; the rest are recorded the first time only. */
const REPEATED: ReadonlySet<FunnelStep> = new Set(['sign-up-failed', 'sign-in-started', 'sign-in-failed', 'first-agent-failed', 'first-chat-failed'])
/** Steps recorded once per detail (each onboarding screen once). */
const PER_DETAIL: ReadonlySet<FunnelStep> = new Set(['onboarding-step', 'about-step'])
const REPEAT_GAP_MS = 10 * 60_000

/** When the funnel began recording (Nov 19): owners who signed up before may have reached steps it never saw. */
export const FUNNEL_SINCE = '2026-11-19T19:38:00Z'
export const MODEL_SETUP_SINCE = '2026-12-16T16:50:00Z'
/** Steps added later, and when they began. */
const STEP_SINCE: Partial<Record<FunnelStep, string>> = {
  'onboarding-opened': '2026-11-20T10:00:00Z',
  'first-agent-form-opened': '2026-11-20T10:00:00Z',
  'model-setup-opened': MODEL_SETUP_SINCE,
  'model-setup-attempted': MODEL_SETUP_SINCE,
  'model-setup-connected': MODEL_SETUP_SINCE,
}
export const stepSince = (step: FunnelStep) => STEP_SINCE[step] ?? FUNNEL_SINCE

/** A failed sign-up's stand-in owner: the invite, by the start of its hash. */
export const signupOwner = (inviteKey: string) => `invite:${inviteKey.slice(0, 12)}`

/** ai.languid.ops.funnel: one owner reaching one step. */
export interface FunnelEvent {
  step: FunnelStep
  /** The owner's DID; for a failed sign-up, `invite:<hash prefix>`. */
  owner: string
  handle?: string
  /**
   * A failure's reason (scrubbed); the onboarding screen; the agent made; how the first message came
   * (web, cli, mcp); `backfill` for a sign-in written later from the owner's sessions.
   */
  detail?: string
  createdAt: string
}

/** Only the first setup flow, not later changes to a model connection in Settings. */
export const inModelSetup = (mine: FunnelEvent[]) => mine.some((e) => e.step === 'model-setup-opened') && !mine.some((e) => e.step === 'first-agent-form-opened' || e.step === 'first-agent')

export class Funnel {
  private events?: Promise<FunnelEvent[]>
  private writing: Promise<unknown> = Promise.resolve()

  /** `open` gives the ops space; `log` reports a step that couldn't be written. */
  private open: () => Promise<SpaceRepo>
  private log: (line: string) => void
  /** Told each step once it's written (product analytics writes it too: src/analytics-events.ts). */
  private onRecord?: (event: FunnelEvent) => void

  constructor(open: () => Promise<SpaceRepo>, log: (line: string) => void = noop, onRecord?: (event: FunnelEvent) => void) {
    this.open = open
    this.log = log
    this.onRecord = onRecord
  }

  /** Every step recorded so far, oldest first. Read from the PDS once, then kept up to date here. */
  list(): Promise<FunnelEvent[]> {
    this.events ??= this.open()
      .then((repo) => repo.list<FunnelEvent>(FUNNEL_COLLECTION))
      .then((records) => records.map((r) => r.value).sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
      .catch((e) => {
        this.events = undefined
        throw e
      })
    return this.events
  }

  /**
   * Record that `owner` reached `step`. Never throws; resolves once it's written or dropped. `when`
   * sees the owner's steps so far and can drop this one (a failure after the step it failed at
   * succeeded); `at` backdates it.
   */
  record(step: FunnelStep, owner: string, extra: { handle?: string; detail?: string; at?: string; when?: (mine: FunnelEvent[]) => boolean } = {}): Promise<void> {
    if (!owner) return Promise.resolve()
    const run = this.writing.then(async () => {
      try {
        const events = await this.list()
        const t = Date.now()
        const mine = events.filter((e) => e.owner === owner)
        if (extra.when && !extra.when(mine)) return
        // A failed sign-up's stand-in owner is the invite, which a room shares: each handle counts on its own.
        const seen = mine.filter((e) => e.step === step && (!PER_DETAIL.has(step) || e.detail === extra.detail) && (step !== 'sign-up-failed' || e.handle === extra.handle))
        if (!REPEATED.has(step) && seen.length) return
        if (REPEATED.has(step) && seen.some((e) => t - Date.parse(e.createdAt) < REPEAT_GAP_MS)) return
        const event: FunnelEvent = { step, owner, createdAt: extra.at ?? now() }
        if (extra.handle) event.handle = extra.handle.slice(0, 253)
        if (extra.detail) event.detail = extra.detail.slice(0, 300)
        const repo = await this.open()
        await repo.put(FUNNEL_COLLECTION, tid(), { ...event })
        events.push(event)
        if (extra.at) events.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        this.onRecord?.(event)
      } catch (e: any) {
        this.log(`funnel: couldn't record ${step} for ${owner}: ${e?.message ?? e}`)
      }
    })
    this.writing = run
    return run
  }
}

/** One row of /admin's funnel: when an owner first reached each step, and their last failures. */
export interface FunnelRow {
  owner: string
  handle: string
  signedUp?: string
  signInStarted?: string
  signedIn?: string
  onboardingOpened?: string
  onboarded?: string
  modelSetupOpened?: string
  modelSetupAttempted?: string
  modelSetupConnected?: string
  firstAgentFormOpened?: string
  firstAgent?: string
  firstChat?: string
  /** The onboarding screens they saw, in order. */
  screens?: string[]
  lastFailure?: { at: string; detail?: string }
  lastAgentFailure?: { at: string; detail?: string }
  lastChatFailure?: { at: string; detail?: string }
  /** Sign-in taken from their sessions rather than recorded when it happened. */
  signedInDerived?: boolean
  /** Steps with no record that may have happened before the funnel recorded them. */
  unrecorded?: FunnelTime[]
  lastSeenAt?: string
}

/** The row fields that hold when a step was first reached. */
export type FunnelTime = 'signedUp' | 'signInStarted' | 'signedIn' | 'onboardingOpened' | 'onboarded' | 'modelSetupOpened' | 'modelSetupAttempted' | 'modelSetupConnected' | 'firstAgentFormOpened' | 'firstAgent' | 'firstChat'

const FIELD: Partial<Record<FunnelStep, FunnelTime>> = {
  'signed-up': 'signedUp',
  'sign-in-started': 'signInStarted',
  'signed-in': 'signedIn',
  'onboarding-opened': 'onboardingOpened',
  onboarded: 'onboarded',
  'model-setup-opened': 'modelSetupOpened',
  'model-setup-attempted': 'modelSetupAttempted',
  'model-setup-connected': 'modelSetupConnected',
  'first-agent-form-opened': 'firstAgentFormOpened',
  'first-agent': 'firstAgent',
  'first-chat': 'firstChat',
}
const STEP_OF = Object.fromEntries(Object.entries(FIELD).map(([step, field]) => [field, step])) as Record<FunnelTime, FunnelStep>

const FAILURE: Partial<Record<FunnelStep, 'lastFailure' | 'lastAgentFailure' | 'lastChatFailure'>> = {
  'sign-in-failed': 'lastFailure',
  'first-agent-failed': 'lastAgentFailure',
  'first-chat-failed': 'lastChatFailure',
}

/** What /admin knows of an owner besides the funnel. */
export interface FunnelOwner {
  did: string
  handle: string
  createdAt?: string
  /** They have an agent (made before the funnel, perhaps). */
  agents?: boolean
  /** Their earliest web or CLI session, if any is still kept: evidence they signed in. */
  firstSession?: string
  lastSeenAt?: string
}

/**
 * Rows for the owners given (newest sign-up first), from the recorded steps. Owners from before the
 * funnel was recorded still show their sign-up time, as `before` that they made an agent, a sign-in
 * taken from their sessions, and which steps went unrecorded.
 */
export function funnelRows(owners: FunnelOwner[], events: FunnelEvent[]): FunnelRow[] {
  const rows = new Map<string, FunnelRow>()
  for (const o of owners) rows.set(o.did, { owner: o.did, handle: o.handle, ...(o.createdAt ? { signedUp: o.createdAt } : {}), ...(o.lastSeenAt ? { lastSeenAt: o.lastSeenAt } : {}) })
  for (const e of events) {
    const row = rows.get(e.owner)
    if (!row) continue
    const failure = FAILURE[e.step]
    if (failure) {
      row[failure] = { at: e.createdAt, ...(e.detail ? { detail: e.detail } : {}) }
      continue
    }
    if (e.step === 'about-opened') {
      row.onboardingOpened ??= e.createdAt
      continue
    }
    if (e.step === 'onboarding-step' || e.step === 'about-step') {
      if (e.detail && !row.screens?.includes(e.detail)) row.screens = [...(row.screens ?? []), e.detail]
      continue
    }
    const field = FIELD[e.step]
    if (field && !row[field]) {
      row[field] = e.createdAt
      if (e.step === 'signed-in' && e.detail === 'backfill') row.signedInDerived = true
    }
  }
  for (const o of owners) {
    const row = rows.get(o.did)!
    if (o.agents && !row.firstAgent) row.firstAgent = 'before'
    if (!row.signedIn && o.firstSession) {
      row.signedIn = o.firstSession
      row.signedInDerived = true
    }
    // Before a step was recorded, an empty cell says nothing: they may have reached it then.
    if (row.signedUp) {
      const unrecorded = (Object.keys(STEP_OF) as FunnelTime[]).filter((f) => !row[f] && row.signedUp! < stepSince(STEP_OF[f]))
      if (unrecorded.length) row.unrecorded = unrecorded
    }
  }
  return [...rows.values()].sort((a, b) => (b.signedUp ?? '').localeCompare(a.signedUp ?? ''))
}

/** Failed sign-ups (no account made), newest first. */
export function failedSignups(events: FunnelEvent[]): FunnelEvent[] {
  return events.filter((e) => e.step === 'sign-up-failed').reverse()
}

/** An owner's earliest web or CLI session still kept (expired ones are dropped at the next sign-in). */
export function firstSessionOf(state: { sessions?: Record<string, { did: string; createdAt: string; kind?: string }> }, did: string): string | undefined {
  return Object.values(state.sessions ?? {})
    .filter((s) => s.did === did && (s.kind === undefined || s.kind === 'web'))
    .map((s) => s.createdAt)
    .sort()[0]
}
