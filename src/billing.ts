// Buying model credit with Stripe Checkout, and the ledger of credit grants.
//
// An owner picks a pack on /billing; the service makes a Checkout Session for it and sends
// them to Stripe. Credit is granted only from Stripe's webhook (`checkout.session.completed` with
// payment_status "paid", or `checkout.session.async_payment_succeeded`), never from the browser
// coming back. A grant adds to the owner's budget the way /admin's Add does, and is kept in
// `state.creditGrants` by an id derived from what paid for it, so a redelivered event grants nothing
// twice. A refund (`charge.refunded`) is a negative grant against the payment it refunds.
//
// Each owner is one Stripe Customer, made by their first checkout and remembered on their owner entry,
// so their payments, receipts and tax address stay together. Stripe emails a receipt for every
// purchase (no paid one-off invoice), and with STRIPE_TAX=on, Stripe Tax adds sales tax from the
// billing address (turn it on only after Tax is set up in the dashboard, or checkouts fail). A
// dispute takes the credit back like a refund.
//
// Stripe is off unless STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are both set. No Stripe SDK: a few
// form-encoded API calls and one HMAC.

import crypto from 'node:crypto'
import type { State } from './state.ts'
import type { StateView } from './state-access.ts'
import { hostStore } from './host-store.ts'
import { getEnv, processEnv } from './config.ts'
import { selfHosted } from './selfhost.ts'

/**
 * Monthly subscriptions: a cloud sandbox, and Familiars. A Familiar is an agent with an account of its own on Languid's PDS
 * (Cameron, 2026-12-03: "Familiar is kinda cool"): one seat each, $10 a month with FAMILIAR_CREDIT_USD of model credit
 * each month. An agent on the owner's own account stays free.
 *
 * The sandbox includes its volume (Cameron, 2026-12-12: buying storage apart from compute was "a bad purchasing
 * experience"). `volume` is no longer sold: it stays so subscriptions from before still apply from Stripe's webhook, and
 * a paid one is cancelled once the owner has a sandbox (duplicateVolume).
 */
export const PLANS = {
  sandbox: { usd: 10, name: 'Languid cloud sandbox', description: 'A Linux computer for your agents, with 10 GB that keeps files in /workspace' },
  /** Not sold since 2026-12-12: the sandbox includes it. Kept for subscriptions from before. */
  volume: { usd: 3, name: 'Languid sandbox volume', description: '10 GB that keeps files in /workspace between runs' },
  familiar: { usd: 10, name: 'Languid agent account', description: 'An agent with its own account on Languid, and $4 of model credit each month' },
  /** A supporter plan: its price is the tier picked on /plans (SUPPORT_TIERS), so `usd` here is the smallest. */
  support: { usd: 5, name: 'Languid supporter', description: 'Supports Languid, with half of it back as model credit each month' },
} as const
export type Plan = keyof typeof PLANS
export const isPlan = (v: unknown): v is Plan => v === 'sandbox' || v === 'volume' || v === 'familiar' || v === 'support'

/** Model credit each Familiar seat brings every month, in US dollars. */
export const FAMILIAR_CREDIT_USD = 4

/**
 * Supporter plans on /plans (Cameron, 2026-12-09: "a way to support me … $5, $10, $20, $100, and $200 plans"): monthly, one
 * per owner, and SUPPORT_CREDIT_SHARE of the price comes back as model credit each paid month. $100 and $200 dropped before
 * anyone subscribed (Cameron, 2026-12-11: "I'm not sure I want that level of commitment").
 */
export const SUPPORT_TIERS = [5, 10, 20] as const
export const SUPPORT_CREDIT_SHARE = 0.5
/** Agent accounts each tier includes (Cameron, 2026-12-09: "make that available at $10"). */
export const SUPPORT_AGENT_ACCOUNTS: Record<number, number> = { 5: 0, 10: 1, 20: 2 }
/** From this tier up: no markup on credit, and early access (Cameron, 2026-12-09). */
export const SUPPORT_NO_MARKUP_FROM = 10
export const SUPPORT_EARLY_FROM = 10
/** From this tier up: a cloud sandbox, with its volume (Cameron, 2026-12-09: "just easier to explain"). */
export const SUPPORT_SANDBOX_FROM = 20
/** The subscription id of a sandbox a supporter plan includes: like a comp, nothing to cancel in Stripe. */
export const INCLUDED = 'support'
export const isSupportTier = (v: unknown): v is number => typeof v === 'number' && (SUPPORT_TIERS as readonly number[]).includes(v)
/** The model credit a supporter tier brings each month, in US dollars. */
export const supportCredit = (usd: number) => Math.round(usd * SUPPORT_CREDIT_SHARE * 100) / 100

/** An owner's subscription to a plan, as Stripe last reported it. */
export type Subscription = {
  id: string
  /** Stripe's status: active, trialing, past_due, unpaid, canceled, incomplete… */
  status: string
  /** When the paid period ends (and, if cancelling, when it stops). */
  periodEnd?: string
  cancelAtPeriodEnd?: boolean
  /** When it stopped for good. */
  endedAt?: string
}

/** What an owner pays for besides credit, by DID. */
export type BillingEntry = {
  stripeCustomer?: string
  sandbox?: Subscription & { usedSeconds?: number; usedMonth?: string }
  volume?: Subscription
  /** Familiars: one subscription, one seat (quantity) per Familiar paid for. */
  familiar?: Subscription & { seats?: number }
  /** A supporter plan, and its monthly price in US dollars (a SUPPORT_TIERS tier). */
  support?: Subscription & { usd?: number }
  /** How /plans lists them under Supporters while their plan is live: by handle, or as anonymous. Unset: not listed. */
  supportListing?: 'name' | 'anonymous'
  /** When the volume's files were deleted, VOLUME_KEEP_MS after the owner's sandbox (or volume from before) ended. */
  volumeDeletedAt?: string
  /** What the volume held when it was last measured (sandboxes.ts volumeBytes): bytes, and when. */
  volumeUsage?: { bytes: number; at: string }
}

/** A plan the installation owner gave someone, with no Stripe subscription behind it. */
export const COMP = 'comp'
/** A plan with no Stripe subscription of its own: given by the installation owner, or included with a supporter plan. */
export const isComp = (s?: Subscription) => s?.id === COMP || s?.id === INCLUDED

/** How long "Give 1 month" in /admin gives a plan for. */
export const COMP_MONTH_MS = 30 * 86_400_000

/** A given plan whose end date (periodEnd) has passed. Given plans with no end date never expire. */
export const compExpired = (s?: Subscription, now = Date.now()) => s?.id === COMP && !!s.periodEnd && Date.parse(s.periodEnd) <= now

/** A subscription that's paid for, or in Stripe's retries after a failed payment. A given plan past its end date isn't. */
export const isActive = (s?: Subscription, now = Date.now()) => !!s && ['active', 'trialing', 'past_due'].includes(s.status) && !compExpired(s, now)

/**
 * Monthly plans (sandbox, agent accounts, supporter tiers) can be bought: off while LANGUID_PLANS is "paused" (Cameron,
 * 2026-12-13: paid plans paused). Paused, no plan checkout or seat starts, agent accounts are counted as before they were
 * paid (FREE_HOSTED_AGENTS), and given plans and subscriptions already paid keep working. Credit packs aren't plans.
 */
// Monthly plans (supporter, agent account seats, the cloud sandbox) are languid.ai's own: never on a self-host (src/selfhost.ts).
export const plansOpen = () => getEnv('LANGUID_PLANS') !== 'paused' && !selfHosted()

/** Plans on sale. A volume comes with the sandbox. */
export const forSale = (plan: Plan) => plan !== 'volume'

/** Whether the owner's sandbox keeps its files: any live sandbox, or a volume subscription from before the sandbox included one. */
export const hasVolume = (b?: BillingEntry) => isActive(b?.sandbox) || isActive(b?.volume)

/** How often a live volume is measured, besides after each sandbox run. */
export const VOLUME_MEASURE_MS = 6 * 3600_000

/** Whether to measure the owner's volume now: it's live, and was never measured or not for VOLUME_MEASURE_MS. */
export const volumeMeasureDue = (b: BillingEntry | undefined, now = Date.now()) =>
  hasVolume(b) && (!b?.volumeUsage || now - Date.parse(b.volumeUsage.at) >= VOLUME_MEASURE_MS)

/** How long a volume's files are kept after the owner's last sandbox or volume ended. */
export const VOLUME_KEEP_MS = 14 * 86_400_000

/**
 * Whether the owner's volume is due to be deleted: neither a sandbox nor a volume is live, the later of the two ended over
 * VOLUME_KEEP_MS ago, and the files weren't deleted since.
 */
export function volumeExpired(b: BillingEntry | undefined, now = Date.now()): boolean {
  if (!b || hasVolume(b)) return false
  const ended = [b.sandbox?.endedAt, b.volume?.endedAt].filter((t): t is string => !!t).sort().at(-1)
  if (!ended || (b.volumeDeletedAt && b.volumeDeletedAt >= ended)) return false
  return now - Date.parse(ended) >= VOLUME_KEEP_MS
}

/**
 * A volume subscription paid in Stripe that a live sandbox makes redundant: the one to cancel, or undefined. A sandbox
 * given for a set time (Give 1 month) doesn't count: the volume they pay for outlasts it.
 */
export function duplicateVolume(b?: BillingEntry): Subscription | undefined {
  const v = b?.volume
  const s = b?.sandbox
  const lasting = isActive(s) && !(s!.id === COMP && s!.periodEnd)
  return lasting && v && isActive(v) && !isComp(v) ? v : undefined
}

/** The owner's Stripe Customer, from a credit purchase or a subscription. */
export const customerOf = (state: StateView, did: string) => state.billing?.[did]?.stripeCustomer ?? state.owners?.[did]?.stripeCustomer

/** Packs on sale, in US dollars. Stripe's card fee is 2.9% + $0.30, which a $5 pack wouldn't cover. */
export const CREDIT_PACKS = [10, 25, 50] as const

/** The range for an amount the owner types in, whole dollars. The low end is the smallest pack, for the same card fee. */
export const CREDIT_MIN = 10
export const CREDIT_MAX = 500

/** An amount from the credit form in whole dollars, or undefined if it isn't one on sale. */
export function creditAmount(input: unknown): number | undefined {
  const text = String(input ?? '').trim().replace(/^\$/, '')
  if (!/^\d+(\.0+)?$/.test(text)) return undefined
  const usd = Number(text)
  return usd >= CREDIT_MIN && usd <= CREDIT_MAX ? usd : undefined
}

export type CreditGrant = {
  did: string
  /** Positive for credit, negative for a refund. */
  usd: number
  source: 'stripe' | 'admin' | 'invite' | 'familiar' | 'support'
  /** What paid for it: a Checkout Session id, with its PaymentIntent for matching refunds. */
  ref?: { session?: string; paymentIntent?: string }
  at: string
}

/**
 * `testWebhookSecret` is the signing secret of a Stripe sandbox (test-mode) endpoint pointed at the same URL:
 * its events are acknowledged and ignored, so a sandbox can't grant credit or change plans here.
 */
export type StripeConfig = { secretKey: string; webhookSecret: string; testWebhookSecret?: string; tax?: boolean }

/** Stripe's tax code for the credit: electronically supplied services, general. */
export const CREDIT_TAX_CODE = 'txcd_10000000'

export function stripeConfig(env: NodeJS.ProcessEnv = processEnv()): StripeConfig | undefined {
  const secretKey = env.STRIPE_SECRET_KEY?.trim()
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim()
  const testWebhookSecret = env.STRIPE_WEBHOOK_SECRET_TEST?.trim()
  return secretKey && webhookSecret
    ? { secretKey, webhookSecret, ...(testWebhookSecret ? { testWebhookSecret } : {}), tax: /^(on|1|true)$/i.test(env.STRIPE_TAX ?? '') }
    : undefined
}

/**
 * Record a grant and add it to the owner's budget. False when `id` was granted before (a redelivered
 * webhook) or the owner isn't one this service meters.
 */
export function grantCredit(state: State, id: string, grant: CreditGrant): boolean {
  if (state.creditGrants?.[id]) return false
  const o = state.owners?.[grant.did]
  if (!o) return false
  state.creditGrants = { ...state.creditGrants, [id]: grant }
  // As /admin's Add: an owner with no budget gets one of what they've spent plus the grant.
  const base = o.budgetUsd ?? hostStore()?.getCounters(grant.did)?.spentUsd ?? o.spentUsd ?? 0
  o.budgetUsd = Math.max(0, Math.round((base + grant.usd) * 100) / 100)
  return true
}

/** An owner's grants, newest first. */
export function grantsOf(state: StateView, did: string): (CreditGrant & { id: string })[] {
  return Object.entries(state.creditGrants ?? {})
    .filter(([, g]) => g.did === did)
    .map(([id, g]) => ({ id, ...g }))
    .sort((a, b) => b.at.localeCompare(a.at))
}

/** Form-encode nested params the way Stripe's API reads them: `line_items[0][price_data][currency]`. */
function stripeForm(params: Record<string, unknown>, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(params)) {
    const key = prefix ? `${prefix}[${k}]` : k
    if (v === undefined) continue
    if (v !== null && typeof v === 'object') stripeForm(v as Record<string, unknown>, key, out)
    else out.append(key, String(v))
  }
  return out
}

/** A Checkout Session for one credit pack. Returns the URL to send the owner to. */
export async function createCreditCheckout(
  cfg: StripeConfig,
  opts: { did: string; handle: string; usd: number; origin: string; customer?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string; url: string }> {
  const body = stripeForm({
    mode: 'payment',
    client_reference_id: opts.did,
    line_items: { 0: { quantity: 1, price_data: { currency: 'usd', unit_amount: Math.round(opts.usd * 100), ...(cfg.tax ? { tax_behavior: 'exclusive' } : {}), product_data: { name: `$${opts.usd} of Languid model credit`, description: `For ${opts.handle}`, tax_code: CREDIT_TAX_CODE } } } },
    metadata: { kind: 'credits', did: opts.did, usd: opts.usd },
    // Their Stripe Customer if they have one; otherwise this checkout makes it, and the webhook keeps its id.
    ...(opts.customer ? { customer: opts.customer, ...(cfg.tax ? { customer_update: { address: 'auto', name: 'auto' } } : {}) } : { customer_creation: 'always' }),
    ...(cfg.tax ? { automatic_tax: { enabled: true }, billing_address_collection: 'required' } : {}),
    payment_intent_data: { metadata: { kind: 'credits', did: opts.did, usd: opts.usd } },
    success_url: `${opts.origin}/billing?paid=1`,
    cancel_url: `${opts.origin}/billing`,
  })
  const r = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.secretKey}`, 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  const json: any = await r.json().catch(() => ({}))
  if (!r.ok || typeof json?.url !== 'string') throw new Error(`Stripe didn't start a checkout: ${json?.error?.message ?? r.status}`)
  return { id: json.id, url: json.url }
}

/** A Checkout Session for a monthly plan (one seat). `back` is where Stripe returns to, by path: done and cancelled. */
export async function createSubscriptionCheckout(
  cfg: StripeConfig,
  opts: { did: string; handle: string; plan: Plan; origin: string; customer?: string; back?: { success: string; cancel: string }; seats?: number; usd?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string; url: string }> {
  // A supporter plan is priced by its tier; every other plan by PLANS.
  if (opts.plan === 'support' && !isSupportTier(opts.usd)) throw new Error('pick one of the plans')
  if (!plansOpen()) throw new Error('paid plans are paused')
  if (!forSale(opts.plan)) throw new Error('the cloud sandbox includes its volume')
  const plan = opts.plan === 'support' ? supportProduct(opts.usd!) : PLANS[opts.plan]
  const seats = Math.max(1, Math.floor(opts.seats ?? 1))
  const meta = { kind: opts.plan, did: opts.did, ...(seats > 1 ? { seats } : {}), ...(opts.plan === 'support' ? { usd: opts.usd } : {}) }
  const body = stripeForm({
    mode: 'subscription',
    client_reference_id: opts.did,
    line_items: {
      0: {
        quantity: seats,
        price_data: {
          currency: 'usd',
          unit_amount: plan.usd * 100,
          recurring: { interval: 'month' },
          ...(cfg.tax ? { tax_behavior: 'exclusive' } : {}),
          product_data: { name: plan.name, description: plan.description, tax_code: CREDIT_TAX_CODE },
        },
      },
    },
    metadata: meta,
    subscription_data: { metadata: meta, description: `${plan.name} for ${opts.handle}` },
    ...(opts.customer ? { customer: opts.customer, ...(cfg.tax ? { customer_update: { address: 'auto', name: 'auto' } } : {}) } : {}),
    ...(cfg.tax ? { automatic_tax: { enabled: true }, billing_address_collection: 'required' } : {}),
    success_url: `${opts.origin}${opts.back?.success ?? `/billing?subscribed=${opts.plan}`}`,
    cancel_url: `${opts.origin}${opts.back?.cancel ?? '/billing'}`,
  })
  const r = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.secretKey}`, 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  const json: any = await r.json().catch(() => ({}))
  if (!r.ok || typeof json?.url !== 'string') throw new Error(`Stripe didn't start a checkout: ${json?.error?.message ?? r.status}`)
  return { id: json.id, url: json.url }
}

/** What a supporter tier is called on Stripe's checkout, receipts and invoices. */
export function supportProduct(usd: number) {
  return { usd, name: `Languid supporter, $${usd} a month`, description: `Supports Languid, with $${supportCredit(usd)} of model credit each month` }
}

/**
 * Move a supporter plan to another tier. A higher tier charges the rest of this month's difference now (prorated, and it
 * fails if the card is declined); a lower one takes effect at renewal with no refund. Returns Stripe's subscription.
 */
export async function setSupportTier(cfg: StripeConfig, subscription: string, usd: number, fetchImpl: typeof fetch = fetch): Promise<StripeSubscription> {
  if (!isSupportTier(usd)) throw new Error('pick one of the plans')
  if (!plansOpen()) throw new Error('paid plans are paused')
  const auth = { authorization: `Bearer ${cfg.secretKey}` }
  const url = `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscription)}`
  type Item = { id?: string; price?: { unit_amount?: number; product?: string | { id?: string } } }
  const sub = (await (await fetchImpl(url, { headers: auth })).json().catch(() => ({}))) as { items?: { data?: Item[] }; error?: { message?: string } }
  const first = sub?.items?.data?.[0]
  const product = typeof first?.price?.product === 'string' ? first.price.product : first?.price?.product?.id
  if (typeof first?.id !== 'string' || typeof product !== 'string') throw new Error(sub?.error?.message ?? 'no subscription item')
  const up = usd * 100 > Number(first?.price?.unit_amount ?? 0)
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
    body: stripeForm({
      items: { 0: { id: first.id, price_data: { currency: 'usd', product, unit_amount: usd * 100, recurring: { interval: 'month' }, ...(cfg.tax ? { tax_behavior: 'exclusive' } : {}) } } },
      metadata: { usd },
      description: supportProduct(usd).name,
      proration_behavior: up ? 'always_invoice' : 'none',
      ...(up ? { payment_behavior: 'error_if_incomplete' } : {}),
    }),
  })
  const json = (await r.json().catch(() => ({}))) as StripeSubscription
  if (!r.ok) throw new Error(json?.error?.message ?? `HTTP ${r.status}`)
  return json
}

/**
 * Grant a supporter plan's monthly credit: supportCredit(tier) once per paid period. A move to a higher tier partway through
 * the month grants only the difference, for the part of the month left (its charge was prorated too), so moving up on the
 * last day and back down before renewal buys almost no credit. The grant ids hold the subscription, the period and the
 * tier. Owners with no budget (unlimited) get nothing.
 */
export function grantSupportCredit(state: State, did: string, sub: { id: string; status: string; periodEnd?: string; usd?: number }, at: string): number {
  if (!isActive(sub) || isComp(sub) || !sub.periodEnd || sub.status === 'past_due' || !isSupportTier(sub.usd)) return 0
  if (state.owners?.[did]?.budgetUsd === undefined) return 0
  const prefix = `support:${sub.id}:${sub.periodEnd}:`
  const before = Object.keys(state.creditGrants ?? {})
    .filter((k) => k.startsWith(prefix))
    .map((k) => Number(k.slice(prefix.length)))
    .filter(isSupportTier)
  const top = Math.max(0, ...before)
  if (top >= sub.usd) return 0
  const left = (Date.parse(sub.periodEnd) - Date.parse(at)) / MONTH_MS
  const share = !before.length || !Number.isFinite(left) || left >= 0.97 ? 1 : Math.max(0, Math.min(1, left))
  const usd = Math.round((supportCredit(sub.usd) - (top ? supportCredit(top) : 0)) * share * 100) / 100
  if (usd <= 0) return 0
  return grantCredit(state, `${prefix}${sub.usd}`, { did, usd, source: 'support', at }) ? usd : 0
}

/**
 * Change a subscription's seats (its one item's quantity). Adding a seat charges the rest of this month now (prorated,
 * invoiced at once) and fails if the card is declined; removing one takes effect with no refund. Returns Stripe's subscription.
 */
export async function setSeats(cfg: StripeConfig, subscription: string, seats: number, fetchImpl: typeof fetch = fetch): Promise<StripeSubscription> {
  const auth = { authorization: `Bearer ${cfg.secretKey}` }
  const url = `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscription)}`
  const sub = (await (await fetchImpl(url, { headers: auth })).json().catch(() => ({}))) as StripeSubscription
  const first = sub?.items?.data?.[0]
  const item = first?.id
  if (typeof item !== 'string') throw new Error(sub?.error?.message ?? 'no subscription item')
  const adding = seats > Number(first?.quantity ?? 1)
  if (adding && !plansOpen()) throw new Error('paid plans are paused')
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
    body: stripeForm({ items: { 0: { id: item, quantity: seats } }, proration_behavior: adding ? 'always_invoice' : 'none', ...(adding ? { payment_behavior: 'error_if_incomplete' } : {}) }),
  })
  const json = (await r.json().catch(() => ({}))) as StripeSubscription
  if (!r.ok) throw new Error(json?.error?.message ?? `HTTP ${r.status}`)
  return json
}

/** The parts of a Stripe subscription read here; applySubscription reads the rest. */
export type StripeSubscription = { id?: string; items?: { data?: { id?: string; quantity?: number }[] }; error?: { message?: string } } & Record<string, unknown>

/**
 * Grant a Familiar subscription's monthly credit: FAMILIAR_CREDIT_USD per seat, once per paid period (the id holds the
 * subscription, the period and the seat count, so a redelivered event or a later event in the same period grants
 * nothing, and a seat added mid-period grants only its own share). Owners with no budget (unlimited) get nothing.
 */
/** A billing month, for prorating seat credit. */
const MONTH_MS = (365.25 / 12) * 86_400_000

export function grantFamiliarCredit(state: State, did: string, sub: { id: string; status: string; periodEnd?: string; seats?: number }, at: string): number {
  if (!isActive(sub) || isComp(sub) || !sub.periodEnd || sub.status === 'past_due') return 0
  if (state.owners?.[did]?.budgetUsd === undefined) return 0
  const seats = Math.max(0, Math.floor(sub.seats ?? 1))
  // A seat first granted partway through the month gets that part of the month's credit, as its charge was prorated:
  // otherwise seats added on the last day and dropped before renewal buy $4 of credit each for cents.
  const left = (Date.parse(sub.periodEnd) - Date.parse(at)) / MONTH_MS
  const share = !Number.isFinite(left) || left >= 0.97 ? 1 : Math.max(0, Math.min(1, left))
  const usd = Math.round(FAMILIAR_CREDIT_USD * share * 100) / 100
  let granted = 0
  if (usd <= 0) return 0
  for (let n = 1; n <= seats; n++) {
    if (grantCredit(state, `familiar:${sub.id}:${sub.periodEnd}:${n}`, { did, usd, source: 'familiar', at })) granted += usd
  }
  return granted
}

/** End a subscription now, crediting the unused part of the month to the owner's next invoice. Returns Stripe's subscription. */
export async function cancelNow(cfg: StripeConfig, subscription: string, fetchImpl: typeof fetch = fetch): Promise<StripeSubscription> {
  const r = await fetchImpl(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscription)}?${stripeForm({ prorate: true, invoice_now: true })}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${cfg.secretKey}` },
  })
  const json = (await r.json().catch(() => ({}))) as StripeSubscription
  if (!r.ok) throw new Error(json?.error?.message ?? `HTTP ${r.status}`)
  return json
}

/** Cancel a subscription at the end of its paid month, or take that back. Returns Stripe's subscription. */
export async function setCancelAtPeriodEnd(cfg: StripeConfig, subscription: string, cancel: boolean, fetchImpl: typeof fetch = fetch): Promise<any> {
  const r = await fetchImpl(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscription)}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.secretKey}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: stripeForm({ cancel_at_period_end: cancel }),
  })
  const json: any = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(json?.error?.message ?? `HTTP ${r.status}`)
  return json
}

/**
 * The Customer Portal's configuration: the account's default, or the first active one, or a new one
 * (card updates, invoices, and cancelling at the end of the month). A new account has none until one is
 * saved in the dashboard or made here.
 */
async function portalConfiguration(cfg: StripeConfig, fetchImpl: typeof fetch): Promise<string> {
  const auth = { authorization: `Bearer ${cfg.secretKey}` }
  const list: any = await (await fetchImpl('https://api.stripe.com/v1/billing_portal/configurations?active=true&limit=10', { headers: auth })).json().catch(() => ({}))
  const found = (list?.data ?? []).find((c: any) => c.is_default) ?? list?.data?.[0]
  if (found?.id) return found.id
  const r = await fetchImpl('https://api.stripe.com/v1/billing_portal/configurations', {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
    body: stripeForm({
      business_profile: { headline: 'Languid billing' },
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        customer_update: { enabled: true, allowed_updates: { 0: 'email', 1: 'address', 2: 'name' } },
        subscription_cancel: { enabled: true, mode: 'at_period_end' },
      },
    }),
  })
  const made: any = await r.json().catch(() => ({}))
  if (!r.ok || typeof made?.id !== 'string') throw new Error(made?.error?.message ?? `HTTP ${r.status}`)
  return made.id
}

/** A Stripe Customer Portal session, where an owner changes their card and sees invoices. */
export async function createPortalSession(cfg: StripeConfig, customer: string, returnUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const configuration = await portalConfiguration(cfg, fetchImpl)
  const r = await fetchImpl('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.secretKey}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: stripeForm({ customer, return_url: returnUrl, configuration }),
  })
  const json: any = await r.json().catch(() => ({}))
  if (!r.ok || typeof json?.url !== 'string') throw new Error(json?.error?.message ?? `HTTP ${r.status}`)
  return json.url
}

/** Copy a Stripe subscription object's state onto the owner's entry for its plan. Returns the owner and plan, if it's one of ours. */
export function applySubscription(state: State, obj: any, now = new Date()): { did: string; plan: Plan } | undefined {
  const plan = obj?.metadata?.kind
  const did = obj?.metadata?.did
  if (!isPlan(plan) || typeof did !== 'string' || !did || typeof obj.id !== 'string') return undefined
  const b = ((state.billing ??= {})[did] ??= {})
  if (typeof obj.customer === 'string') b.stripeCustomer ??= obj.customer
  const prior = b[plan]
  if (isComp(prior) && isActive(prior) && obj.status !== 'active') return { did, plan }
  // A different subscription to the same plan replaces an ended one, not a live one.
  if (prior && prior.id !== obj.id && isActive(prior) && obj.status !== 'active') return { did, plan }
  const end = obj.current_period_end ?? obj.items?.data?.[0]?.current_period_end
  const quantity = Number(obj.quantity ?? obj.items?.data?.[0]?.quantity)
  const next: Subscription & { seats?: number } = {
    ...(prior?.id === obj.id ? prior : {}),
    id: obj.id,
    status: String(obj.status ?? 'active'),
    ...(typeof end === 'number' ? { periodEnd: new Date(end * 1000).toISOString() } : {}),
    cancelAtPeriodEnd: !!obj.cancel_at_period_end,
    ...(plan === 'familiar' && quantity > 0 ? { seats: quantity } : {}),
    ...(plan === 'support' ? supportUsdOf(obj, prior as { usd?: number } | undefined) : {}),
  }
  if (['canceled', 'unpaid', 'incomplete_expired'].includes(next.status)) next.endedAt ??= now.toISOString()
  else delete next.endedAt
  b[plan] = next as any
  if (plan === 'familiar') grantFamiliarCredit(state, did, next, now.toISOString())
  if (plan === 'support') {
    grantSupportCredit(state, did, next, now.toISOString())
    syncSupportPerks(state, did, now)
  }
  return { did, plan }
}

/** The tier of the owner's live supporter plan, or 0. A failed payment keeps it while Stripe retries. */
export function supportTierOf(state: StateView, did: string): number {
  const s = state.billing?.[did]?.support
  return s && isActive(s) && isSupportTier(s.usd) ? s.usd : 0
}

/** Agent accounts the owner's supporter plan includes. */
export const supportAgentAccounts = (state: StateView, did: string) => SUPPORT_AGENT_ACCOUNTS[supportTierOf(state, did)] ?? 0

/**
 * Keep the perks that live outside the plan in step with its tier: no markup (OwnerEntry.noMarkup), and a cloud sandbox
 * (its volume included), made as an INCLUDED plan when the owner has none and ended when the tier drops below
 * SUPPORT_SANDBOX_FROM. A sandbox they pay for themselves is left alone. An INCLUDED volume from before ends with the
 * tier too. Agent accounts are counted where they're used.
 */
export function syncSupportPerks(state: State, did: string, now = new Date()) {
  const tier = supportTierOf(state, did)
  const o = state.owners?.[did]
  if (o) {
    if (tier >= SUPPORT_NO_MARKUP_FROM) o.noMarkup = true
    else delete o.noMarkup
  }
  const b = ((state.billing ??= {})[did] ??= {})
  for (const kind of ['sandbox', 'volume'] as const) {
    const live = b[kind]
    if (tier >= SUPPORT_SANDBOX_FROM) {
      if (kind === 'sandbox' && !isActive(live)) b[kind] = { id: INCLUDED, status: 'active' } as never
    } else if (live?.id === INCLUDED && isActive(live)) {
      b[kind] = { ...live, status: 'canceled', endedAt: now.toISOString() } as never
    }
  }
}

/** A supporter subscription's tier: its item's price before tax, else the tier in its metadata, else what was known. */
function supportUsdOf(obj: { items?: { data?: { price?: { unit_amount?: unknown } }[] }; metadata?: { usd?: unknown } }, prior?: { usd?: number }): { usd?: number } {
  const unit = Number(obj.items?.data?.[0]?.price?.unit_amount)
  const usd = Number.isFinite(unit) && unit > 0 ? unit / 100 : Number(obj.metadata?.usd)
  return isSupportTier(usd) ? { usd } : prior?.usd ? { usd: prior.usd } : {}
}

/** Whose billing a Stripe event is about, when it's a subscription event. */
export function subscriptionEventOwner(event: any): { did: string; plan: Plan } | undefined {
  const obj = event?.data?.object ?? {}
  const plan = obj.metadata?.kind
  const did = obj.metadata?.did ?? obj.client_reference_id
  return isPlan(plan) && typeof did === 'string' ? { did, plan } : undefined
}

/**
 * Check a `Stripe-Signature` header (`t=…,v1=…`) against the raw body: HMAC-SHA256 of `t.body` with
 * the webhook's signing secret, and a timestamp within `toleranceSec`.
 */
export function verifyStripeSignature(raw: string, header: string | undefined, secret: string, nowSec = Date.now() / 1000, toleranceSec = 300): boolean {
  if (!header) return false
  const parts = header.split(',').map((p) => p.split('=') as [string, string])
  const t = Number(parts.find(([k]) => k === 't')?.[1])
  if (!Number.isFinite(t) || Math.abs(nowSec - t) > toleranceSec) return false
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest()
  return parts
    .filter(([k]) => k === 'v1')
    .some(([, v]) => {
      const got = Buffer.from(v ?? '', 'hex')
      return got.length === expected.length && crypto.timingSafeEqual(got, expected)
    })
}

/**
 * Which endpoint signed a webhook delivery: `live` for `webhookSecret` (the events this service applies),
 * `test` for the sandbox's `testWebhookSecret` (acknowledged, never applied), undefined for neither.
 */
export function stripeWebhookSigner(raw: string, header: string | undefined, config: Pick<StripeConfig, 'webhookSecret' | 'testWebhookSecret'>, nowSec = Date.now() / 1000): 'live' | 'test' | undefined {
  if (verifyStripeSignature(raw, header, config.webhookSecret, nowSec)) return 'live'
  if (config.testWebhookSecret && verifyStripeSignature(raw, header, config.testWebhookSecret, nowSec)) return 'test'
  return undefined
}

/**
 * Apply one verified Stripe event to `state`. Returns what happened, for the log; unknown events and
 * ones for other products are ignored.
 */
export function applyStripeEvent(state: State, event: any, now = new Date()): string {
  const obj = event?.data?.object ?? {}
  const at = now.toISOString()
  if (event?.type === 'checkout.session.completed' && obj.mode === 'subscription' && isPlan(obj.metadata?.kind)) {
    const did = String(obj.client_reference_id ?? obj.metadata?.did ?? '')
    if (!did || typeof obj.subscription !== 'string') return 'ignored: no owner or subscription'
    const b = ((state.billing ??= {})[did] ??= {})
    if (typeof obj.customer === 'string') b.stripeCustomer ??= obj.customer
    const plan: Plan = obj.metadata.kind
    // The subscription's own events carry its status; until one arrives, a completed checkout is active.
    if (b[plan]?.id !== obj.subscription) b[plan] = { id: obj.subscription, status: obj.payment_status === 'paid' || obj.payment_status === 'no_payment_required' ? 'active' : 'incomplete', ...(plan === 'familiar' ? { seats: Math.max(1, Number(obj.metadata?.seats) || 1) } : {}), ...(plan === 'support' && isSupportTier(Number(obj.metadata?.usd)) ? { usd: Number(obj.metadata.usd) } : {}) }
    return `subscribed ${did} to ${plan} (${b[plan]!.status})`
  }
  if (event?.type === 'customer.subscription.created' || event?.type === 'customer.subscription.updated' || event?.type === 'customer.subscription.deleted') {
    const hit = applySubscription(state, obj, now)
    return hit ? `${hit.plan} for ${hit.did} is ${state.billing![hit.did][hit.plan]!.status}` : 'ignored: not one of our plans'
  }
  if (event?.type === 'checkout.session.completed' || event?.type === 'checkout.session.async_payment_succeeded') {
    if (obj.metadata?.kind !== 'credits') return 'ignored: not a credit purchase'
    if (obj.payment_status !== 'paid') return `waiting: payment is ${obj.payment_status}`
    const did = String(obj.client_reference_id ?? obj.metadata?.did ?? '')
    // What they paid, before tax, not what the metadata says, decides the credit.
    const usd = Math.round(Number(obj.amount_subtotal ?? obj.amount_total)) / 100
    if (!did || !(usd > 0)) return 'ignored: no owner or amount'
    const o = state.owners?.[did]
    if (o && typeof obj.customer === 'string' && !o.stripeCustomer) o.stripeCustomer = obj.customer
    const ok = grantCredit(state, `stripe:${obj.id}`, { did, usd, source: 'stripe', ref: { session: obj.id, paymentIntent: obj.payment_intent ?? undefined }, at })
    return ok ? `granted $${usd.toFixed(2)} to ${did}` : `nothing to grant (already granted, or ${did} isn't metered here)`
  }
  if (event?.type === 'charge.refunded') {
    const pi = obj.payment_intent
    const paid = Object.values(state.creditGrants ?? {}).find((g) => g.source === 'stripe' && g.usd > 0 && g.ref?.paymentIntent && g.ref.paymentIntent === pi)
    if (!paid) return 'ignored: not a credit purchase'
    // amount_refunded is the charge's running total, so the id makes each new total its own grant, and only the difference is taken back.
    const total = Math.round(Number(obj.amount_refunded)) / 100
    const already = -Object.values(state.creditGrants ?? {}).filter((g) => g.usd < 0 && g.ref?.paymentIntent === pi).reduce((n, g) => n + g.usd, 0)
    const back = Math.round((total - already) * 100) / 100
    if (!(back > 0)) return 'nothing to take back'
    grantCredit(state, `stripe-refund:${obj.id}:${obj.amount_refunded}`, { did: paid.did, usd: -back, source: 'stripe', ref: { paymentIntent: pi }, at })
    return `took back $${back.toFixed(2)} from ${paid.did} (refund)`
  }
  if (event?.type === 'charge.dispute.created') {
    const pi = obj.payment_intent
    const paid = Object.values(state.creditGrants ?? {}).find((g) => g.source === 'stripe' && g.usd > 0 && g.ref?.paymentIntent && g.ref.paymentIntent === pi)
    if (!paid) return 'ignored: not a credit purchase'
    // Take back what's left of the purchase after refunds, at most what's disputed.
    const refunded = -Object.values(state.creditGrants ?? {}).filter((g) => g.usd < 0 && g.ref?.paymentIntent === pi).reduce((n, g) => n + g.usd, 0)
    const back = Math.min(Math.round(Number(obj.amount)) / 100, Math.round((paid.usd - refunded) * 100) / 100)
    if (!(back > 0)) return 'nothing to take back'
    const ok = grantCredit(state, `stripe-dispute:${obj.id}`, { did: paid.did, usd: -back, source: 'stripe', ref: { paymentIntent: pi }, at })
    return ok ? `took back $${back.toFixed(2)} from ${paid.did} (dispute)` : 'nothing to take back'
  }
  return `ignored: ${event?.type}`
}
