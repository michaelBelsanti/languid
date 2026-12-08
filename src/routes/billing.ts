// /billing: model credit and the monthly plans (cloud sandbox, volume), bought through Stripe.
import type http from 'node:http'
import { createCreditCheckout, createPortalSession, createSubscriptionCheckout, creditAmount, CREDIT_MAX, CREDIT_MIN, customerOf, grantsOf, isActive, isComp, isPlan, PLANS, setCancelAtPeriodEnd, setSeats, stripeConfig, applySubscription, type BillingEntry } from '../billing.ts'
import { hostedAgentsOf } from '../agent-tier.ts'
import { billingPage } from '../billing-page.ts'
import type { RunnerHub } from '../hub.ts'
import { MANAGED_MARKUP } from '../owners.ts'
import { INCLUDED_HOURS, SANDBOX_COMPUTER, type SandboxProvider } from '../sandboxes.ts'
import { saveState, updateState } from '../state.ts'
import { simplePage, type Page } from '../web.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What /billing needs from createService besides PageCtx: the cloud sandboxes and their use. */
export interface BillingDeps {
  sandboxes: SandboxProvider | undefined
  /** Owners whose sandbox is starting right now. */
  sandboxStarting: Map<string, Promise<void>>
  /** Sandbox hours used this month. */
  sandboxHours: (b?: BillingEntry) => number
  /** The key of an owner's computer by name. */
  runnerKey: (state: StateView, owner: string, name: string) => string | undefined
  hub: RunnerHub
  /** The owner's paused Familiars (their plan ended). */
  pausedOf: (did: string) => string[]
  /** Where the welcome page's Credit step goes back to once the owner has credit (server.ts). */
  creditReturn: (req: http.IncomingMessage, url: URL, did: string) => Promise<{ location?: string; cookie?: string; waiting?: boolean }>
  /** Sends the owner on when creditReturn says to (true), else adds its cookie to the page. */
  followCreditReturn: (res: http.ServerResponse, r: { location?: string; cookie?: string }, p?: Page) => boolean
}

export function billingRoutes(ctx: PageCtx, deps: BillingDeps): Route[] {
  const { opts, readState, reads, log, signIn, signedInPage, seeOther, seeOtherWithNotice, writePage, readText, takeNotice, zoneOf } = ctx
  const MAX_BODY = ctx.maxBody
  const { sandboxes, sandboxStarting, sandboxHours, runnerKey, hub, creditReturn, followCreditReturn } = deps

  /**
   * `/billing`: model credit and the monthly plans (cloud sandbox, volume). Credit and subscriptions
   * change only when Stripe's webhook says so, so coming back from Stripe just says it's on its way.
   */
  async function billingRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    const stripe = stripeConfig()
    const origin = 'origin' in signIn ? signIn.origin : (opts.url ?? '')
    const back = (text: string, error = false) => {
      seeOtherWithNotice(res, who.did, '/billing', { text, error })
    }
    const checkout = (url: string) => {
      seeOther(res, url)
    }
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      const action = form.get('action')
      const state = reads.view()
      if (!stripe) return back('Buying isn\'t open yet.', true)
      try {
        if (action === 'credit') {
          const usd = creditAmount(form.get('usd'))
          const o = state.owners?.[who.did]
          if (!o) return back("Can't buy that.", true)
          if (usd === undefined) return back(`Pick a whole amount from $${CREDIT_MIN} to $${CREDIT_MAX}.`, true)
          const session = await createCreditCheckout(stripe, { did: who.did, handle: who.handle, usd, origin, customer: customerOf(state, who.did) })
          log(`${who.handle} started a $${usd} credit checkout (${session.id})`)
          return checkout(session.url)
        }
        if (action === 'portal') {
          const customer = customerOf(state, who.did)
          if (!customer) return back('Nothing to manage yet: you haven\'t paid by card here.', true)
          return checkout(await createPortalSession(stripe, customer, `${origin}/billing`))
        }
        const plan = form.get('plan')
        if (!isPlan(plan)) return back('Unknown plan.', true)
        const b = state.billing?.[who.did]
        const live = b?.[plan]
        if (action === 'seats' && plan === 'familiar') {
          // Only an unused seat goes: never below the Familiars they have beyond the free ones.
          const seats = Number(form.get('seats'))
          const used = Math.max(0, hostedAgentsOf(state, who.did).length - (state.owners?.[who.did]?.freeFamiliars ?? 0))
          if (!live || !isActive(live) || isComp(live) || !Number.isInteger(seats) || seats < Math.max(1, used) || seats >= (b?.familiar?.seats ?? 1)) return back('Nothing to change.', true)
          const sub = await setSeats(stripe, live.id, seats)
          updateState(readState(), (s) => applySubscription(s, sub))
          log(`${who.handle} went down to ${seats} agent account seats`)
          return back(`You have ${seats} paid ${seats === 1 ? 'seat' : 'seats'} now.`)
        }
        if (action === 'subscribe') {
          if (plan === 'familiar') {
            // Paused Familiars: a plan with a seat for each wakes them. Otherwise a new one starts from New agent.
            const paused = deps.pausedOf(who.did)
            if (!paused.length || isActive(live)) return seeOther(res, '/agents/new?where=new')
            const session = await createSubscriptionCheckout(stripe, { did: who.did, handle: who.handle, plan, origin, customer: customerOf(state, who.did), seats: paused.length })
            log(`${who.handle} started an agent account checkout for ${paused.length} paused`)
            return checkout(session.url)
          }
          if (!sandboxes) return back("Cloud sandboxes aren't offered here.", true)
          if (isActive(live)) return back(`You already have ${PLANS[plan].name.replace(/^Languid /, 'a ')}.`, true)
          if (plan === 'volume' && !isActive(b?.sandbox)) return back('A volume needs a cloud sandbox.', true)
          const session = await createSubscriptionCheckout(stripe, { did: who.did, handle: who.handle, plan, origin, customer: customerOf(state, who.did) })
          log(`${who.handle} started a ${plan} subscription checkout (${session.id})`)
          return checkout(session.url)
        }
        if (action === 'cancel' || action === 'resume') {
          if (!live || !isActive(live)) return back('Nothing to change.', true)
          if (isComp(live)) return back('Languid gave you this; nothing to cancel.', true)
          const cancel = action === 'cancel'
          await setCancelAtPeriodEnd(stripe, live.id, cancel)
          const after = readState()
          const entry = after.billing?.[who.did]?.[plan]
          if (entry) entry.cancelAtPeriodEnd = cancel
          saveState(after)
          log(`${who.handle} ${cancel ? 'cancelled' : 'kept'} their ${plan} subscription`)
          return back(cancel ? `It stops ${live.periodEnd ? `on ${new Date(live.periodEnd).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}` : 'at the end of this month'}.` : 'It renews as before.')
        }
        return back('Unknown action.', true)
      } catch (e: any) {
        log(`billing for ${who.handle} failed: ${e?.message ?? e}`)
        return back(`Stripe didn't take that: ${e?.message ?? e}`, true)
      }
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    // From the welcome page's Credit step: back to it once the credit is in (Stripe's webhook may take a few seconds).
    const onward = await creditReturn(req, url, who.did)
    if (followCreditReturn(res, onward)) return
    const state = reads.view()
    const o = state.owners?.[who.did]
    const b = state.billing?.[who.did]
    const key = runnerKey(state, who.did, SANDBOX_COMPUTER)
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, '/billing', 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, '/billing', 'error', url.searchParams.get('error'), consume)
    const subscribed = url.searchParams.get('subscribed')
    const notice = error
      ? { text: error, error: true }
      : done
        ? { text: done }
        : url.searchParams.get('paid')
          ? { text: 'Paid. Your credit shows here once Stripe confirms it, usually within a few seconds.' }
          : isPlan(subscribed)
            ? { text: `Subscribed. It shows here once Stripe confirms it, usually within a few seconds.` }
            : undefined
    const shown = billingPage({
      notice,
      stripe: !!stripe,
      tax: !!stripe?.tax,
      credit: o?.budgetUsd === undefined ? undefined : { left: Math.max(0, o.budgetUsd - (o.spentUsd ?? 0)), budget: o.budgetUsd, spent: o.spentUsd ?? 0 },
      markupPct: Math.round(MANAGED_MARKUP * 100),
      grants: grantsOf(state, who.did),
      sandboxes: !!sandboxes,
      sandbox: b?.sandbox
        ? { ...b.sandbox, hoursUsed: sandboxHours(b), hoursIncluded: INCLUDED_HOURS, state: sandboxStarting.has(who.did) ? 'starting' : key && hub.online(key) ? 'running' : 'asleep' }
        : undefined,
      volume: b?.volume,
      ...(stripe ? { familiars: { ...(b?.familiar ? { plan: b.familiar } : {}), used: hostedAgentsOf(state, who.did).length, free: o?.freeFamiliars ?? 0, paused: deps.pausedOf(who.did) } } : {}),
      portal: !!customerOf(state, who.did),
      zone: zoneOf(req),
    })
    followCreditReturn(res, onward, shown)
    if (onward.waiting && url.searchParams.get('paid')) shown.headers = { ...shown.headers, refresh: '3' }
    return writePage(req, res, shown)
  }


  return [{ match: (url) => url.pathname === '/billing', handle: billingRequest }]
}
