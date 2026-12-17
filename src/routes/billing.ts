// /billing: model credit and the monthly plans (cloud sandbox with its volume, agent accounts), bought through Stripe.
import type http from 'node:http'
import { applyStripeEvent, forSale, plansOpen, createCreditCheckout, createPortalSession, createSubscriptionCheckout, creditAmount, CREDIT_MAX, CREDIT_MIN, customerOf, grantsOf, isActive, isComp, isPlan, INCLUDED, isSupportTier, PLANS, supportAgentAccounts, setCancelAtPeriodEnd, setSeats, setSupportTier, stripeConfig, stripeWebhookSigner, subscriptionEventOwner, applySubscription, type BillingEntry } from '../billing.ts'
import { hostedAgentsOf } from '../agent-tier.ts'
import { billingPage } from '../billing-page.ts'
import { plansPage } from '../plans-page.ts'
import type { RunnerHub } from '../hub.ts'
import { MANAGED_MARKUP, ownerSpent } from '../owners.ts'
import { INCLUDED_HOURS, SANDBOX_COMPUTER, type SandboxProvider } from '../sandboxes.ts'
import { saveState, updateState } from '../state.ts'
import { simplePage, type Page } from '../web.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx, Route } from './ctx.ts'
import { selfHosted } from '../selfhost.ts'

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
  /** Runs fn holding the named lock (server.ts's withLock). */
  withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>
  /** What follows a plan change for an owner: paused or resumed agents, seats. */
  afterBilling: (did: string) => Promise<unknown>
  /** Each applied webhook event and what it did, for analytics and the ops log (src/site-traffic.ts). */
  onStripe?: (event: unknown, outcome: string) => void
}

export function billingRoutes(ctx: PageCtx, deps: BillingDeps): Route[] {
  const { opts, readState, reads, log, signIn, signedInPage, seeOther, seeOtherWithNotice, writePage, readText, takeNotice, zoneOf, limit, tooMany } = ctx
  const MAX_BODY = ctx.maxBody
  const { sandboxes, sandboxStarting, sandboxHours, runnerKey, hub, creditReturn, followCreditReturn } = deps

  /**
   * `/billing`: model credit and the monthly plans (cloud sandbox with its volume, agent accounts). Credit and subscriptions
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
          const used = Math.max(0, hostedAgentsOf(state, who.did).length - (state.owners?.[who.did]?.freeFamiliars ?? 0) - supportAgentAccounts(state, who.did))
          if (!live || !isActive(live) || isComp(live) || !Number.isInteger(seats) || seats < Math.max(1, used) || seats >= (b?.familiar?.seats ?? 1)) return back('Nothing to change.', true)
          const sub = await setSeats(stripe, live.id, seats)
          updateState(readState(), (s) => applySubscription(s, sub))
          log(`${who.handle} went down to ${seats} agent account seats`)
          return back(`You have ${seats} paid ${seats === 1 ? 'seat' : 'seats'} now.`)
        }
        if (action === 'subscribe') {
          if (!plansOpen()) return back('Plans are paused.', true)
          if (plan === 'support') return seeOther(res, '/plans')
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
          if (!forSale(plan)) return back('The cloud sandbox includes its volume.', true)
          const session = await createSubscriptionCheckout(stripe, { did: who.did, handle: who.handle, plan, origin, customer: customerOf(state, who.did) })
          log(`${who.handle} started a ${plan} subscription checkout (${session.id})`)
          return checkout(session.url)
        }
        if (action === 'cancel' || action === 'resume') {
          if (!live || !isActive(live)) return back('Nothing to change.', true)
          if (isComp(live)) return back(live.id === INCLUDED ? 'It comes with your supporter plan.' : 'Languid gave you this; nothing to cancel.', true)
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
      plansOpen: plansOpen(),
      tax: !!stripe?.tax,
      credit: o?.budgetUsd === undefined ? undefined : { left: Math.max(0, o.budgetUsd - ownerSpent(state, who.did)), budget: o.budgetUsd, spent: ownerSpent(state, who.did) },
      markupPct: Math.round(MANAGED_MARKUP * 100),
      grants: grantsOf(state, who.did),
      sandboxes: !!sandboxes,
      sandbox: b?.sandbox
        ? { ...b.sandbox, hoursUsed: sandboxHours(b), hoursIncluded: INCLUDED_HOURS, state: sandboxStarting.has(who.did) ? 'starting' : key && hub.online(key) ? 'running' : 'asleep' }
        : undefined,
      volume: b?.volume,
      ...(b?.support ? { support: b.support } : {}),
      // Plans paused: only an owner with an agent account plan (paid or given) sees its section.
      ...(stripe && (plansOpen() || isActive(b?.familiar)) ? { familiars: { ...(b?.familiar ? { plan: b.familiar } : {}), used: hostedAgentsOf(state, who.did).length, free: (o?.freeFamiliars ?? 0) + supportAgentAccounts(state, who.did), paused: deps.pausedOf(who.did) } } : {}),
      portal: !!customerOf(state, who.did),
      zone: zoneOf(req),
    })
    followCreditReturn(res, onward, shown)
    if (onward.waiting && url.searchParams.get('paid')) shown.headers = { ...shown.headers, refresh: '3' }
    return writePage(req, res, shown)
  }


  /**
   * `/plans`: the supporter plans, for anyone. Choose signs a visitor in first and brings them back to confirm; an owner
   * with no plan goes to Stripe Checkout, and one with a plan moves to the tier picked. Like /billing, the plan changes
   * only when Stripe's webhook says so, apart from a tier change, which Stripe answers at once.
   */
  async function plansRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    // Supporting Languid is languid.ai's page; a self-hosted install has no plans of its own to sell.
    if (selfHosted()) return writePage(req, res, simplePage(404, 'Not found', '<p>This Languid has no plans. <a href="/billing">Billing</a> has your credit.</p>'))
    const who = ctx.webSession(req.headers.cookie)
    const retry = ctx.pageLimit(ip, who)
    if (retry) return ctx.tooMany(res, retry)
    const stripe = stripeConfig()
    const origin = 'origin' in signIn ? signIn.origin : (opts.url ?? '')
    if (req.method === 'POST') {
      if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      if (form.get('action') === 'listing') {
        if (!who) return seeOther(res, '/plans')
        const to = form.get('listing')
        const listing = to === 'name' || to === 'anonymous' ? to : undefined
        updateState(readState(), (s) => {
          const b = s.billing?.[who.did]
          if (!b?.support) return
          if (listing) b.supportListing = listing
          else delete b.supportListing
        })
        return seeOtherWithNotice(res, who.did, '/plans', { text: listing === 'name' ? `Saved. Supporters lists you as ${who.handle}.` : listing === 'anonymous' ? 'Saved. Supporters counts you as anonymous.' : 'Saved. Supporters leaves you out.' }, '#supporters')
      }
      const usd = Number(form.get('usd'))
      if (!isSupportTier(usd)) return seeOther(res, '/plans')
      // Signed out: sign in (or make an account), then back here to confirm.
      if (!who) return seeOther(res, `/?${new URLSearchParams({ next: `/plans?pick=${usd}` })}#sign-in`)
      const back = (text: string, error = false) => seeOtherWithNotice(res, who.did, '/plans', { text, error })
      if (!stripe) return back("Plans aren't on sale yet.", true)
      if (!plansOpen()) return back('Plans are paused.', true)
      const state = reads.view()
      if (!state.owners?.[who.did]) return back('Make your first agent, then pick a plan.', true)
      const live = state.billing?.[who.did]?.support
      try {
        if (live && isActive(live) && !isComp(live)) {
          if (live.usd === usd) return back(`You're already on $${usd} a month.`)
          const sub = await setSupportTier(stripe, live.id, usd)
          updateState(readState(), (s) => applySubscription(s, sub))
          log(`${who.handle} moved their supporter plan from $${live.usd} to $${usd}`)
          return back(usd > (live.usd ?? 0) ? `You're on $${usd} a month now. Stripe charged the difference for the rest of this month.` : `You're on $${usd} a month from your next renewal.`)
        }
        if (isComp(live) && isActive(live)) return back('Languid gave you a plan already.', true)
        const session = await createSubscriptionCheckout(stripe, { did: who.did, handle: who.handle, plan: 'support', usd, origin, customer: customerOf(state, who.did), back: { success: `/plans?subscribed=${usd}`, cancel: '/plans' } })
        log(`${who.handle} started a $${usd} supporter checkout (${session.id})`)
        return seeOther(res, session.url)
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        log(`supporter plan for ${who.handle} failed: ${why}`)
        return back(`Stripe didn't take that: ${why}`, true)
      }
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the buttons on the page.</p>'))
    const consume = req.method === 'GET'
    const done = who ? takeNotice(who.did, '/plans', 'done', url.searchParams.get('done'), consume) : undefined
    const error = who ? takeNotice(who.did, '/plans', 'error', url.searchParams.get('error'), consume) : undefined
    const subscribed = Number(url.searchParams.get('subscribed'))
    const pick = Number(url.searchParams.get('pick'))
    const view = reads.view()
    const plan = who ? view.billing?.[who.did]?.support : undefined
    // Live supporters who chose to be listed, biggest tier first.
    const listed = Object.entries(view.billing ?? {})
      .filter(([, b]) => b.supportListing && isActive(b.support))
      .sort(([, a], [, b]) => (b.support?.usd ?? 0) - (a.support?.usd ?? 0))
    const handles = listed.filter(([did, b]) => b.supportListing === 'name' && view.owners?.[did]?.handle).map(([did]) => view.owners![did].handle)
    return writePage(req, res, plansPage({
      supporters: { handles, anonymous: listed.length - handles.length },
      ...(who && view.billing?.[who.did]?.supportListing ? { listing: view.billing[who.did].supportListing } : {}),
      stripe: !!stripe,
      plansOpen: plansOpen(),
      signedIn: !!who,
      ...(plan ? { plan } : {}),
      ...(sandboxes ? { sandbox: { hours: INCLUDED_HOURS, ...(who && view.billing?.[who.did]?.sandbox ? { live: view.billing[who.did].sandbox } : {}) } } : {}),
      ...(isSupportTier(pick) ? { pick } : {}),
      notice: error ? { text: error, error: true } : done ? { text: done } : isSupportTier(subscribed) && who ? { text: 'Thank you. Your plan and its credit show here once Stripe confirms them, usually within a few seconds.' } : undefined,
      markupPct: Math.round(MANAGED_MARKUP * 100),
      zone: zoneOf(req),
    }))
  }

  /** Stripe's webhook: verified by its signature over the raw body, then applied to the credit ledger. */
  async function stripeWebhook(_url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const send = (status: number, body: unknown) => {
      if (res.headersSent || res.destroyed) return
      res.writeHead(status, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const retry = limit('oauth', ip)
    if (retry) return tooMany(res, retry)
    const stripe = stripeConfig()
    if (!stripe) return send(404, { error: 'NotFound' })
    if (req.method !== 'POST') return send(405, { error: 'MethodNotAllowed' })
    const raw = await readText(req, 512 * 1024)
    const signer = stripeWebhookSigner(raw, req.headers['stripe-signature'] as string | undefined, stripe)
    if (!signer) {
      log(`stripe webhook: bad signature from ${ip}`)
      return send(400, { error: 'BadSignature' })
    }
    let event: { type?: unknown; id?: unknown }
    try {
      event = JSON.parse(raw)
    } catch {
      return send(400, { error: 'BadJson' })
    }
    // The sandbox's endpoint: acknowledge so Stripe stops retrying, but never credit or bill from it.
    if (signer === 'test') {
      log(`stripe ${event?.type} ${event?.id}: ignored (sandbox)`)
      return send(200, { received: true, ignored: 'sandbox' })
    }
    // One at a time, so two deliveries of one event can't both grant.
    const outcome = await deps.withLock('credits', async () => {
      const state = readState()
      const what = applyStripeEvent(state, event)
      if (!what.startsWith('ignored') && !what.startsWith('nothing') && !what.startsWith('waiting')) saveState(state)
      return what
    })
    log(`stripe ${event?.type} ${event?.id}: ${outcome}`)
    try {
      deps.onStripe?.(event, outcome)
    } catch (e: unknown) {
      log(`stripe ${event?.type}: not counted: ${e instanceof Error ? e.message : String(e)}`)
    }
    const subscriber = subscriptionEventOwner(event)
    if (subscriber) await deps.afterBilling(subscriber.did).catch((e) => log(`after billing for ${subscriber.did}: ${e?.message ?? e}`))
    return send(200, { received: true })
  }

  return [
    { match: (url) => url.pathname === '/billing', handle: billingRequest },
    { match: (url) => url.pathname === '/stripe/webhook', handle: stripeWebhook },
    { match: (url) => url.pathname === '/plans', handle: plansRequest },
  ]
}
