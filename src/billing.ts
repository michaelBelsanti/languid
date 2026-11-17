// Buying model credit with Stripe Checkout, and the ledger of credit grants.
//
// An owner picks a pack on /settings/credits; the service makes a Checkout Session for it and sends
// them to Stripe. Credit is granted only from Stripe's webhook (`checkout.session.completed` with
// payment_status "paid", or `checkout.session.async_payment_succeeded`), never from the browser
// coming back. A grant adds to the owner's budget the way /admin's Add does, and is kept in
// `state.creditGrants` by an id derived from what paid for it, so a redelivered event grants nothing
// twice. A refund (`charge.refunded`) is a negative grant against the payment it refunds.
//
// Each owner is one Stripe Customer, made by their first checkout and remembered on their owner entry,
// so their payments, invoices and tax address stay together. Every purchase gets a paid invoice (a
// receipt PDF Stripe emails), and with STRIPE_TAX=on, Stripe Tax adds sales tax from the billing
// address (turn it on only after Tax is set up in the dashboard, or checkouts fail). A dispute takes the
// credit back like a refund.
//
// Stripe is off unless STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are both set. No Stripe SDK: a few
// form-encoded API calls and one HMAC.

import crypto from 'node:crypto'
import type { State } from './state.ts'

/** Packs on sale, in US dollars. Stripe's card fee is 2.9% + $0.30, which a $5 pack wouldn't cover. */
export const CREDIT_PACKS = [10, 25, 50] as const

export type CreditGrant = {
  did: string
  /** Positive for credit, negative for a refund. */
  usd: number
  source: 'stripe' | 'admin' | 'invite'
  /** What paid for it: a Checkout Session id, with its PaymentIntent for matching refunds. */
  ref?: { session?: string; paymentIntent?: string }
  at: string
}

export type StripeConfig = { secretKey: string; webhookSecret: string; tax?: boolean }

/** Stripe's tax code for the credit: electronically supplied services, general. */
export const CREDIT_TAX_CODE = 'txcd_10000000'

export function stripeConfig(env: NodeJS.ProcessEnv = process.env): StripeConfig | undefined {
  const secretKey = env.STRIPE_SECRET_KEY?.trim()
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim()
  return secretKey && webhookSecret ? { secretKey, webhookSecret, tax: /^(on|1|true)$/i.test(env.STRIPE_TAX ?? '') } : undefined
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
  const base = o.budgetUsd ?? o.spentUsd ?? 0
  o.budgetUsd = Math.max(0, Math.round((base + grant.usd) * 100) / 100)
  return true
}

/** An owner's grants, newest first. */
export function grantsOf(state: State, did: string): (CreditGrant & { id: string })[] {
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
    invoice_creation: { enabled: true, invoice_data: { description: `Languid model credit for ${opts.handle}`, metadata: { did: opts.did } } },
    ...(cfg.tax ? { automatic_tax: { enabled: true }, billing_address_collection: 'required' } : {}),
    payment_intent_data: { metadata: { kind: 'credits', did: opts.did, usd: opts.usd } },
    success_url: `${opts.origin}/settings/credits?paid=1`,
    cancel_url: `${opts.origin}/settings/credits`,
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
 * Apply one verified Stripe event to `state`. Returns what happened, for the log; unknown events and
 * ones for other products are ignored.
 */
export function applyStripeEvent(state: State, event: any, now = new Date()): string {
  const obj = event?.data?.object ?? {}
  const at = now.toISOString()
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
