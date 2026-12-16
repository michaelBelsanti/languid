// Owners the service lets in, and what their model calls may cost.
//
// The installation owner invites people (`languid admin invite-owner`). An invite is a one-time
// link to /signup, where the invitee picks a handle and a password: the service makes them an
// account on its own PDS and adds them to `state.owners`, which is the sign-in allow list.
//
// An invite can carry a budget in US dollars. Every model call an owner's agents make (pi's turns,
// service-side runs, compaction summaries) goes through `meteredModels`, which refuses calls once
// the owner has spent their budget and adds each call's price afterwards. The price is the call's
// cost plus MANAGED_MARKUP: the cost is pi-ai's, the provider's billed cost where it reports one
// (OpenRouter does), otherwise the catalog price. spentUsd is what the owner is charged;
// providerCostUsd is what the calls cost the service, so the margin can be read off.

import crypto from 'node:crypto'
import type { Models } from '@earendil-works/pi-ai'
import { hashToken } from './hub.ts'
import { flatRate } from './models.ts'
import { canonicalModelId, canonicalModelRef } from './model-aliases.ts'
import type { OwnerEntry, State } from './state.ts'
import type { Completion } from './sail.ts'
import { recordUsage, usageBook, usageTag } from './usage.ts'
import { overCap, SpendCapError } from './spend-caps.ts'
import { FairUseError, fairUseLimit, fairUseRefusal, meterCall, meterStep, STEP_OPTION } from './meter.ts'
import type { StateView } from './state-access.ts'
import { hostStore } from './host-store.ts'
import { noop } from './noop.ts'
import { getEnv, processEnv } from './config.ts'

export type ModelRef = { provider: string; model: string }
/** uses: how many more people the link signs up (absent means one). A meetup gets one link for the room. */
/** test: it signs up a throwaway test owner (/admin's Test onboarding). */
/** createdAt, total (uses it began with) and label (where it was posted) are kept from 2026-11-30, for /admin/signups. */
export type OwnerInvite = { expiresAt: string; budgetUsd?: number; model?: ModelRef; uses?: number; test?: boolean; createdAt?: string; total?: number; label?: string }

/** An invite's short name on /admin/signups and in an owner's record: the start of its hash, as failed sign-ups record it (src/funnel.ts). */
export const inviteRef = (key: string) => key.slice(0, 12)

/** The most people one invite link can sign up. */
export const MAX_INVITE_USES = 200

/** Handle labels people can pick at sign-up: 3 to 20 of a-z, 0-9 and inner hyphens. */
export const HANDLE_LABEL = /^[a-z0-9](?:[a-z0-9-]{1,18})[a-z0-9]$/
export const MIN_PASSWORD = 10

/** A new invite. Only its hash is kept, so state.json alone can't be used to sign up. */
export function newOwnerInvite(state: State, opts: { ttlDays?: number; budgetUsd?: number; model?: ModelRef; uses?: number; test?: boolean; label?: string } = {}) {
  const code = crypto.randomBytes(18).toString('base64url')
  const days = opts.ttlDays ?? 7
  const expiresAt = new Date(Date.now() + days * 86_400_000).toISOString()
  const live = Object.fromEntries(Object.entries(state.ownerInvites ?? {}).filter(([, v]) => Date.parse(v.expiresAt) > Date.now()))
  const invite: OwnerInvite = { expiresAt, ...(opts.budgetUsd !== undefined ? { budgetUsd: opts.budgetUsd } : {}), ...(opts.model ? { model: opts.model } : {}), ...(opts.uses && opts.uses > 1 ? { uses: opts.uses } : {}), ...(opts.test ? { test: true } : {}), createdAt: new Date().toISOString(), total: opts.uses ?? 1, ...(opts.label ? { label: opts.label.slice(0, 60) } : {}) }
  state.ownerInvites = { ...live, [hashToken(code)]: invite }
  return { code, invite }
}

/** The unexpired invite a code stands for, and its key in state. */
export function findOwnerInvite(state: StateView, code: unknown): { key: string; invite: OwnerInvite } | undefined {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code)) return undefined
  const key = hashToken(code)
  const invite = state.ownerInvites?.[key]
  if (!invite || Date.parse(invite.expiresAt) <= Date.now()) return undefined
  return { key, invite }
}

/** Use up one sign-up from an invite: it's gone once its last use is taken. */
export function takeOwnerInvite(state: State, key: string) {
  const invite = state.ownerInvites?.[key]
  if (!invite) return
  if ((invite.uses ?? 1) > 1) state.ownerInvites![key] = { ...invite, uses: invite.uses! - 1 }
  else delete state.ownerInvites![key]
}

/** Give back a sign-up that failed, to the invite as it is now. */
export function returnOwnerInvite(state: State, key: string, invite: OwnerInvite) {
  const now = state.ownerInvites?.[key]
  state.ownerInvites = { ...state.ownerInvites, [key]: now ? { ...now, uses: (now.uses ?? 1) + 1 } : { ...invite, uses: undefined } }
}

/** How many more sign-ups the open invites allow. */
export const openInviteUses = (state: StateView) =>
  Object.values(state.ownerInvites ?? {}).filter((v) => Date.parse(v.expiresAt) > Date.now()).reduce((n, v) => n + (v.uses ?? 1), 0)

/** Languid's fee on calls made on the service's keys: 5% on top of what the provider bills. Calls on an owner's own key pay nothing. */
export const MANAGED_MARKUP = 0.05

/**
 * What an owner is charged for a call that cost the service `costUsd`. Owners on a supporter plan of $10 or more
 * (`noMarkup`, kept by billing.ts syncSupportPerks) pay the provider's price.
 */
export const managedPrice = (costUsd: number, owner?: { noMarkup?: boolean }) => (owner?.noMarkup ? costUsd : costUsd * (1 + MANAGED_MARKUP))

export const ownerSpent = (state: StateView | undefined, did: string) => hostStore()?.getCounters(did)?.spentUsd ?? state?.owners?.[did]?.spentUsd ?? 0
export const ownerProviderCost = (state: StateView | undefined, did: string) => hostStore()?.getCounters(did)?.providerCostUsd ?? state?.owners?.[did]?.providerCostUsd ?? 0
export const ownerLastSeen = (state: StateView | undefined, did: string) => hostStore()?.getCounters(did)?.lastSeenAt ?? state?.owners?.[did]?.lastSeenAt

export function addOwnerSpend(did: string, chargedUsd: number, providerCostUsd: number, editState?: (fn: (s: State) => void) => void) {
  const hs = hostStore()
  if (hs) {
    hs.addSpend(did, chargedUsd, providerCostUsd)
    return
  }
  editState?.((s) => {
    const o = s.owners?.[did]
    if (!o) return
    o.spentUsd = (o.spentUsd ?? 0) + chargedUsd
    o.providerCostUsd = (o.providerCostUsd ?? 0) + providerCostUsd
  })
}

export function setOwnerLastSeen(did: string, iso: string, editState?: (fn: (s: State) => void) => void) {
  const hs = hostStore()
  if (hs) {
    hs.setLastSeen(did, iso)
    return
  }
  editState?.((s) => {
    if (s.owners?.[did]) s.owners[did].lastSeenAt = iso
  })
}

/** What an owner may still spend, in US dollars, or undefined when they have no budget. */
export function budgetLeft(state: StateView, did: string): number | undefined {
  const o = state.owners?.[did]
  if (o?.budgetUsd === undefined) return undefined
  const completions = hostStore()?.allKv<Completion>('completions') ?? state.completions ?? {}
  let reserved = 0
  for (const c of Object.values(completions)) {
    if (c.owner === did && !c.billed && c.reservedUsd) reserved += c.reservedUsd
  }
  for (const f of Object.values(state.flexSteps ?? {})) if (f.owner === did) reserved += f.reservedUsd
  return o.budgetUsd - ownerSpent(state, did) - reserved
}

export class BudgetError extends Error {}

/**
 * The models people other than the installation owner may run on the service's own keys:
 * LANGUID_GUEST_MODELS, comma-separated `provider/model` prefixes (`openrouter/deepseek/` is every
 * DeepSeek model on OpenRouter). Unset or empty: any model. Their own connections (ChatGPT, API
 * keys) are never limited by it.
 */
export function guestModels(env: NodeJS.ProcessEnv = processEnv()): string[] | undefined {
  const list = (env.LANGUID_GUEST_MODELS ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  return list.length ? list : undefined
}

/**
 * The models Languid picks and asks people to use, first in the model pickers: LANGUID_HOUSE_MODELS,
 * comma-separated `provider/model` values, in order. Unset: the guest default model, if any. Guests
 * may always run them on the service's keys.
 */
export function houseModels(env: NodeJS.ProcessEnv = processEnv()): string[] {
  // An old id (model-aliases.ts) still names its model.
  const list = (env.LANGUID_HOUSE_MODELS ?? '').split(',').map((p) => canonicalModelId(p.trim())).filter(Boolean)
  if (list.length) return list
  const d = guestDefaultModel(env)
  return d ? [`${d.provider}/${d.model}`] : []
}

/**
 * Whether a call to `model` may go on Languid's own keys (and credit): only Languid's picks
 * (LANGUID_HOUSE_MODELS, or the guest default), for everyone. Every other model runs on the owner's own connection (ChatGPT, Claude or OpenRouter key).
 */
export function onLanguidKeys(model: { provider?: string; id?: string }, house = houseModels()): boolean {
  // A service that names no picks (a self-hosted install, a dev stack) doesn't limit its own keys.
  const name = canonicalModelId(`${model.provider}/${model.id}`)
  return !house.length || house.includes(name) || slowHouseModels().includes(name)
}

/**
 * Languid's Slow picks (src/speed.ts): models its credit runs only at Sail's flex speed, on Languid's own Sail key,
 * at Sail's flex price plus 5%. GLM 5.3 (Cameron, 2026-12-11: Sail serves neither house model). None without the key.
 */
export const SLOW_HOUSE = ['sail/zai-org/GLM-5.3']
export const slowHouseModels = (env: NodeJS.ProcessEnv = processEnv()): string[] => (env.SAIL_API_KEY?.trim() ? SLOW_HOUSE : [])

/** Whether a guest may run `model` on the service's keys. */
export function guestMayUse(model: { provider?: string; id?: string }, prefixes = guestModels(), house = houseModels()): boolean {
  if (!prefixes) return true
  const name = canonicalModelId(`${model.provider}/${model.id}`)
  return house.includes(name) || prefixes.some((p) => name.startsWith(p))
}

/** A `provider/model` setting as a ModelRef, an old id (model-aliases.ts) read as its new one. */
function modelRefOf(v: string | undefined): ModelRef | undefined {
  const slash = v?.indexOf('/') ?? -1
  if (!v || slash <= 0) return undefined
  const c = canonicalModelRef(v.slice(0, slash), v.slice(slash + 1))
  return { provider: c.provider, model: c.id }
}

/** The model new agents of people other than the installation owner get when nothing else names one: LANGUID_GUEST_MODEL, as provider/model. */
export function guestDefaultModel(env: NodeJS.ProcessEnv = processEnv()): ModelRef | undefined {
  const v = env.LANGUID_GUEST_MODEL?.trim()
  return modelRefOf(v)
}

/**
 * The model new agents get when their owner hasn't picked one and no house model applies:
 * LANGUID_DEFAULT_MODEL, as provider/model. Unlike LANGUID_GUEST_MODEL it limits nothing, so a
 * self-hosted install can name a sensible default and still run any model on its keys.
 */
export function installDefaultModel(env: NodeJS.ProcessEnv = processEnv()): ModelRef | undefined {
  const v = env.LANGUID_DEFAULT_MODEL?.trim()
  return modelRefOf(v)
}

/** Why `did` may not call `model` now, or undefined if they may. */
export function budgetRefusal(state: StateView, did: string, model: { provider?: string; id?: string; cost?: { input: number; output: number } }, ownerFunded = false): string | undefined {
  if (ownerFunded) return undefined
  // Languid's credit pays only for Languid's picks, for everyone (the installation owner too).
  const house = houseModels()
  if (!onLanguidKeys(model, house)) {
    return `Languid's credit covers ${house.join(' and ') || 'no models'}; for ${model.provider}/${model.id}, connect your own key on Model connections (/settings/models)`
  }
  const left = budgetLeft(state, did)
  if (left === undefined) return undefined
  const spent = ownerSpent(state, did)
  if (left <= 0) return `you've used your $${state.owners![did].budgetUsd} of Languid credit ($${spent.toFixed(2)} spent); connect your own account or key on Model connections (/settings/models)`
  // A model with no price (a subscription login, say) can't be metered.
  if (!model.cost || (model.cost.input === 0 && model.cost.output === 0)) return 'that model has no price this service can meter, so it is not available to accounts with a budget'
  return undefined
}

/**
 * How long meter writes wait to go to state.json together (LANGUID_METER_FLUSH_MS): every model call's charge was its
 * own read, write and fsync of the whole file, the top host CPU cost left in the 2026-12-10 profiles. On the hosted
 * service a second; elsewhere (tests, laptops) 0, written at once as before. The service flushes on stop.
 */
const meterFlushMs = () => Number(getEnv('LANGUID_METER_FLUSH_MS') ?? (getEnv('FLY_APP_NAME') ? 1000 : 0)) || 0
const meterQueues = new Map<(s: State) => void, { read: () => State; changes: ((s: State) => void)[]; timer?: NodeJS.Timeout }>()

/** Write every meter change waiting for its flush (on stop, and in tests). */
export function flushMeterWrites() {
  for (const [save, q] of meterQueues) {
    clearTimeout(q.timer)
    q.timer = undefined
    const changes = q.changes.splice(0)
    if (!changes.length) continue
    const state = q.read()
    for (const fn of changes) {
      try {
        fn(state)
      } catch (e) {
        console.error(`a meter change failed: ${e instanceof Error ? e.message : e}`)
      }
    }
    save(state)
  }
}

/** Apply `fn` to the state on disk and save it: at once, or with the others in this window. */
function meterUpdate(read: () => State, save: (s: State) => void, fn: (s: State) => void) {
  const ms = meterFlushMs()
  if (!ms) {
    const state = read()
    fn(state)
    save(state)
    return
  }
  let q = meterQueues.get(save)
  if (!q) meterQueues.set(save, (q = { read, changes: [] }))
  q.changes.push(fn)
  q.timer ??= setTimeout(() => {
    try {
      flushMeterWrites()
    } catch (e) {
      console.error(`meter writes failed: ${e instanceof Error ? e.message : e}`)
    }
  }, ms)
}

/**
 * The service's models, metered for one owner: calls are refused once their budget is spent, and
 * each call's cost is added to what they've spent when it ends (also when it fails or is stopped).
 * Every call, on the owner's own key too, is added to their usage (usage.ts) under `agent`.
 *
 * Every call also goes into the owner's runtime meter (meter.ts): one the service marks as a step
 * (STEP_OPTION) counts as a step, failed or not, and is refused once the agent has taken today's
 * fair-use steps (LANGUID_FAIR_USE_STEPS, when set); other calls count their tokens only.
 */
export function meteredModels(models: Models, did: string, readState: () => State, saveState: (s: State) => void, log: (msg: string) => void = noop, ownerFunded: (model: { provider: string }) => boolean = () => false, agent = '', peek: () => StateView = readState): Models {
  const streamSimple: Models['streamSimple'] = (model, context, opts) => {
    let options = opts
    const step = !!(options as Record<string, unknown> | undefined)?.[STEP_OPTION]
    if (step) {
      const { [STEP_OPTION]: _, ...rest } = options as Record<string, unknown>
      options = rest as typeof opts
      const limit = fairUseLimit()
      const view = limit ? peek() : undefined
      // The installation owner (no owner entry) has no step limit, as with credit.
      const tooMany = limit && view?.owners?.[did] ? fairUseRefusal(view, did, agent, limit) : undefined
      if (tooMany) throw new FairUseError(tooMany)
    }
    // The agent's daily credit cap (src/spend-caps.ts), on any key: checked before every call, so a run stops mid-way.
    if (agent) {
      const view = peek()
      if (view.spendCaps?.[agent] && overCap(view, did, agent)) throw new SpendCapError()
    }
    const ownKey = ownerFunded(model)
    // Our own GPUs (models.ts selfHostedInkling): already paid for, so free and never refused for budget.
    const flat = !ownKey && flatRate(model)
    if (!ownKey && !flat) {
      // A read-only check on every call: the shared view (peekState), not a decrypted copy.
      const refusal = budgetRefusal(peek(), did, model as any)
      if (refusal) throw new BudgetError(refusal)
    }
    // What the call is for (run, Machine, source), as it is now: the result arrives later.
    const tag = usageTag.getStore()
    if (step && tag?.run) {
      tag.run.lastStepOwnKey = ownKey
      tag.run.lastStepProvider = model.provider
    }
    const stream = models.streamSimple(model, context, options)
    const done: Promise<any> | undefined = typeof (stream as any)?.result === 'function' ? stream.result() : undefined
    let counted = false
    /** Change the state and save it: one read and one write for the meter and usage together (batched: meterUpdate). */
    const update = (fn: (state: State) => void) => meterUpdate(readState, saveState, fn)
    done
      ?.then((message) => {
        const usage = message?.usage
        const toks = { input: usage?.input ?? 0, output: usage?.output ?? 0, cached: usage?.cacheRead ?? 0, ownKey }
        const cost = usage && !flat && typeof usage.cost?.total === 'number' && usage.cost.total > 0 ? usage.cost.total : 0
        let charged = ownKey ? 0 : managedPrice(cost)
        const used = !!usage && !!(cost || toks.input || toks.output)
        if (!step && !used) return
        // The charge goes on the reply now (src/store.ts persistAssistant writes it next); the state may follow a moment later.
        const seen = peek().owners?.[did]
        if (seen?.noMarkup && !ownKey) charged = managedPrice(cost, seen)
        if (used) Object.assign(message, { languidCharge: { cost, charged: seen ? charged : 0 } })
        const applyUsage = (state: State | undefined) => {
          if (step) {
            meterStep(state as State, did, agent, { ...toks, failed: message?.stopReason === 'error' || message?.stopReason === 'aborted' })
            counted = true
          } else meterCall(state as State, did, agent, toks)
          if (!used) return
          const o = state ? state.owners?.[did] : seen
          if (o && charged) {
            if (hostStore()) {
              hostStore()!.addSpend(did, charged, cost)
            } else {
              ;(o as OwnerEntry).spentUsd = ((o as OwnerEntry).spentUsd ?? 0) + charged
              ;(o as OwnerEntry).providerCostUsd = ((o as OwnerEntry).providerCostUsd ?? 0) + cost
            }
          }
          recordUsage(state as State, did, {
            at: new Date().toISOString(),
            agent,
            model: `${model.provider}/${model.id}`,
            input: toks.input,
            output: toks.output,
            cached: toks.cached,
            cost,
            // An owner without a budget entry (the installation owner) isn't charged.
            charged: o ? charged : 0,
            ...(ownKey ? { ownKey: true } : {}),
            // A flexible step's answer (src/flex-lane.ts): its usage and run say so.
            ...(message?.languidFlex === true ? { flex: true } : {}),
          }, { tag })
        }
        if (hostStore() && usageBook()) applyUsage(undefined)
        else update((state) => applyUsage(state))
      })
      .catch((e) => {
        log(`metering a model call for ${did} failed: ${e?.message ?? e}`)
        // A stream that rejects is a failed step all the same.
        if (!step || counted) return
        try {
          const failStep = (state: State | undefined) => meterStep(state as State, did, agent, { input: 0, output: 0, cached: 0, ownKey, failed: true })
          if (hostStore()) failStep(undefined)
          else update((state) => failStep(state))
        } catch (err) {
          log(`metering a failed step for ${did} failed: ${err instanceof Error ? err.message : err}`)
        }
      })
    return stream
  }
  return new Proxy(models, {
    get(target, prop) {
      if (prop === 'streamSimple') return streamSimple
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

/** The DID of an invited owner, named by DID or handle. */
export function findOwnerDid(state: State, who: unknown): string | undefined {
  if (typeof who !== 'string' || !who) return undefined
  return Object.entries(state.owners ?? {}).find(([d, o]) => d === who || o.handle === who)?.[0]
}

/** A dollar amount typed into a form: digits with up to two decimals, at most $100,000. */
export function parseDollars(v: string | null): number | undefined {
  const t = (v ?? '').trim().replace(/^\$/, '')
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(t)) return undefined
  const n = Number(t)
  return n <= 100_000 ? n : undefined
}

/** An owner's record, for `languid admin owners`. */
export function ownerSummary(did: string, o: OwnerEntry, counters?: { spentUsd?: number; providerCostUsd?: number }) {
  const c = hostStore()?.getCounters(did)
  const spent = counters?.spentUsd ?? c?.spentUsd ?? o.spentUsd ?? 0
  const provider = counters?.providerCostUsd ?? c?.providerCostUsd ?? o.providerCostUsd ?? 0
  return { did, handle: o.handle, createdAt: o.createdAt, budgetUsd: o.budgetUsd, spentUsd: Number(spent.toFixed(4)), providerCostUsd: Number(provider.toFixed(4)), model: o.model }
}
