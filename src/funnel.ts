// The sign-up funnel: how far each new owner got (signed up, signed in, said what Languid is for,
// made an agent, sent it a message), so the operator can see where people stop.
//
// One record per step an owner reaches, kept on the PDS in a private space of the installation
// owner's (the operator's), at://<operator DID>/space/ai.languid.space.ops/self. The operator is
// its only member; owners' own records never go there, only the step, their DID and handle, and for
// a failed sign-in the reason. /admin reads it.
//
// Writes are best effort: a step that can't be recorded is logged and dropped, never an error for
// the owner. Steps an owner reaches once (signed up, first agent, …) are written once; sign-in
// attempts and failures at most once every ten minutes per owner.

import { SpaceRepo, type Actor } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { now } from './records.ts'

export const OPS_SPACE_TYPE = 'ai.languid.space.ops'
export const FUNNEL_COLLECTION = 'ai.languid.ops.funnel'

/** In the order an owner meets them. */
export const FUNNEL_STEPS = ['signed-up', 'sign-in-started', 'sign-in-failed', 'signed-in', 'onboarded', 'first-agent', 'first-chat'] as const
export type FunnelStep = (typeof FUNNEL_STEPS)[number]

/** Steps that can happen more than once; the rest are recorded the first time only. */
const REPEATED: ReadonlySet<FunnelStep> = new Set(['sign-in-started', 'sign-in-failed'])
const REPEAT_GAP_MS = 10 * 60_000

/** ai.languid.ops.funnel: one owner reaching one step. */
export interface FunnelEvent {
  step: FunnelStep
  /** The owner's DID. */
  owner: string
  handle?: string
  /** A failed sign-in's reason; the agent made; how the first message came (web, cli, mcp). */
  detail?: string
  createdAt: string
}

export const opsSpaceRef = (operatorDid: string) => `at://${operatorDid}/space/${OPS_SPACE_TYPE}/self`

export class Funnel {
  private actor?: Promise<{ repo: SpaceRepo }>
  private events?: Promise<FunnelEvent[]>
  private writing: Promise<unknown> = Promise.resolve()

  /** `operator` logs in as the installation owner; `log` reports a step that couldn't be written. */
  private operator: () => Promise<Actor>
  private log: (line: string) => void

  constructor(operator: () => Promise<Actor>, log: (line: string) => void = () => {}) {
    this.operator = operator
    this.log = log
  }

  private open() {
    this.actor ??= (async () => {
      const actor = await this.operator()
      const space = opsSpaceRef(actor.did)
      try {
        await actor.call('com.atproto.space.getSpace', { params: { space } })
      } catch (e) {
        if (!(e instanceof XrpcError && e.error === 'SpaceNotFound')) throw e
        try {
          await actor.call('com.atproto.space.createSpace', { body: { spaceType: OPS_SPACE_TYPE, skey: 'self', policy: { $type: 'com.atproto.memberspace.policy' } } })
        } catch (e) {
          if (!(e instanceof XrpcError && e.error === 'SpaceAlreadyExists')) throw e
        }
        await actor.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: actor.did, read: true, write: true }] } })
      }
      return { repo: new SpaceRepo(actor, space) }
    })().catch((e) => {
      this.actor = undefined
      throw e
    })
    return this.actor
  }

  /** Every step recorded so far, oldest first. Read from the PDS once, then kept up to date here. */
  list(): Promise<FunnelEvent[]> {
    this.events ??= this.open()
      .then(({ repo }) => repo.list<FunnelEvent>(FUNNEL_COLLECTION))
      .then((records) => records.map((r) => r.value).sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
      .catch((e) => {
        this.events = undefined
        throw e
      })
    return this.events
  }

  /** Record that `owner` reached `step`. Never throws; resolves once it's written or dropped. */
  record(step: FunnelStep, owner: string, extra: { handle?: string; detail?: string } = {}): Promise<void> {
    if (!owner) return Promise.resolve()
    const run = this.writing.then(async () => {
      try {
        const events = await this.list()
        const t = Date.now()
        const seen = events.filter((e) => e.owner === owner && e.step === step)
        if (!REPEATED.has(step) && seen.length) return
        if (REPEATED.has(step) && seen.some((e) => t - Date.parse(e.createdAt) < REPEAT_GAP_MS)) return
        const event: FunnelEvent = { step, owner, createdAt: now() }
        if (extra.handle) event.handle = extra.handle.slice(0, 253)
        if (extra.detail) event.detail = extra.detail.slice(0, 300)
        const { repo } = await this.open()
        await repo.put(FUNNEL_COLLECTION, tid(), { ...event })
        events.push(event)
      } catch (e: any) {
        this.log(`funnel: couldn't record ${step} for ${owner}: ${e?.message ?? e}`)
      }
    })
    this.writing = run
    return run
  }
}

/** One row of /admin's funnel: when an owner first reached each step, and their last failed sign-in. */
export interface FunnelRow {
  owner: string
  handle: string
  signedUp?: string
  signInStarted?: string
  signedIn?: string
  onboarded?: string
  firstAgent?: string
  firstChat?: string
  lastFailure?: { at: string; detail?: string }
}

const FIELD: Partial<Record<FunnelStep, keyof FunnelRow>> = {
  'signed-up': 'signedUp',
  'sign-in-started': 'signInStarted',
  'signed-in': 'signedIn',
  onboarded: 'onboarded',
  'first-agent': 'firstAgent',
  'first-chat': 'firstChat',
}

/**
 * Rows for the owners given (newest sign-up first), from the recorded steps. Owners from before the
 * funnel was recorded still show their sign-up time and, as `before`, that they made an agent.
 */
export function funnelRows(owners: { did: string; handle: string; createdAt?: string; agents?: boolean }[], events: FunnelEvent[]): FunnelRow[] {
  const rows = new Map<string, FunnelRow>()
  for (const o of owners) rows.set(o.did, { owner: o.did, handle: o.handle, ...(o.createdAt ? { signedUp: o.createdAt } : {}) })
  for (const e of events) {
    const row = rows.get(e.owner)
    if (!row) continue
    if (e.step === 'sign-in-failed') {
      row.lastFailure = { at: e.createdAt, ...(e.detail ? { detail: e.detail } : {}) }
      continue
    }
    const field = FIELD[e.step]
    if (field && !row[field]) (row as any)[field] = e.createdAt
  }
  for (const o of owners) if (o.agents && !rows.get(o.did)!.firstAgent) rows.get(o.did)!.firstAgent = 'before'
  return [...rows.values()].sort((a, b) => (b.signedUp ?? '').localeCompare(a.signedUp ?? ''))
}
