// Supporter plans (/plans): checkout, tier changes, and the monthly credit, without Stripe.

import assert from 'node:assert/strict'
import test from 'node:test'
import { applyStripeEvent, createSubscriptionCheckout, grantSupportCredit, grantsOf, INCLUDED, isPlan, PLANS, setSupportTier, supportCredit, SUPPORT_TIERS } from '../src/billing.ts'
import { plansPage } from '../src/plans-page.ts'
import { INCLUDED_HOURS } from '../src/sandboxes.ts'

type S = Parameters<typeof applyStripeEvent>[0]
const owner = () => ({ owners: { 'did:x': { handle: 'x', createdAt: '', budgetUsd: 5, spentUsd: 0 } } }) as unknown as S
const sub = (usd: number, end: string, status = 'active') => ({
  type: 'customer.subscription.updated',
  data: { object: { id: 'sub_s', customer: 'cus_1', status, current_period_end: Date.parse(end) / 1000, items: { data: [{ id: 'si_1', quantity: 1, price: { unit_amount: usd * 100, product: 'prod_1' } }] }, metadata: { kind: 'support', did: 'did:x', usd: String(usd) } } },
})

test('the tiers, and half of each back as credit', () => {
  assert.deepEqual([...SUPPORT_TIERS], [5, 10, 20])
  assert.deepEqual(SUPPORT_TIERS.map(supportCredit), [2.5, 5, 10])
  assert.ok(isPlan('support'))
})

test('a supporter checkout is one monthly price at the tier picked, and refuses any other amount', async () => {
  let body = ''
  const fake = (async (_url: string, init: RequestInit) => {
    body = String(init.body)
    return new Response(JSON.stringify({ id: 'cs_x', url: 'https://checkout.stripe.com/x' }))
  }) as typeof fetch
  const cfg = { secretKey: 'sk', webhookSecret: 'wh' }
  await createSubscriptionCheckout(cfg, { did: 'did:x', handle: 'x', plan: 'support', usd: 20, origin: 'https://l', back: { success: '/plans?subscribed=20', cancel: '/plans' } }, fake)
  const form = new URLSearchParams(body)
  assert.equal(form.get('mode'), 'subscription')
  assert.equal(form.get('line_items[0][price_data][unit_amount]'), '2000')
  assert.equal(form.get('line_items[0][price_data][recurring][interval]'), 'month')
  assert.equal(form.get('line_items[0][price_data][product_data][name]'), 'Languid supporter, $20 a month')
  assert.equal(form.get('metadata[kind]'), 'support')
  assert.equal(form.get('metadata[usd]'), '20')
  assert.equal(form.get('success_url'), 'https://l/plans?subscribed=20')
  await assert.rejects(createSubscriptionCheckout(cfg, { did: 'did:x', handle: 'x', plan: 'support', usd: 7, origin: 'https://l' }, fake))
  await assert.rejects(createSubscriptionCheckout(cfg, { did: 'did:x', handle: 'x', plan: 'support', usd: 100, origin: 'https://l' }, fake))
  await assert.rejects(createSubscriptionCheckout(cfg, { did: 'did:x', handle: 'x', plan: 'support', origin: 'https://l' }, fake))
})

test('each paid month brings the tier\'s credit once; a failed payment brings none', () => {
  const state = owner()
  applyStripeEvent(state, { type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_s', client_reference_id: 'did:x', payment_status: 'paid', metadata: { kind: 'support', did: 'did:x', usd: '10' } } } })
  assert.equal(state.billing!['did:x'].support!.usd, 10)
  assert.equal(state.owners!['did:x'].budgetUsd, 5)
  const now = new Date('2026-12-10T00:00:00Z')
  applyStripeEvent(state, sub(10, '2027-01-10T00:00:00Z'), now)
  applyStripeEvent(state, sub(10, '2027-01-10T00:00:00Z'), now)
  assert.equal(state.owners!['did:x'].budgetUsd, 10)
  applyStripeEvent(state, sub(10, '2027-02-10T00:00:00Z'), new Date('2027-01-10T00:01:00Z'))
  assert.equal(state.owners!['did:x'].budgetUsd, 15)
  applyStripeEvent(state, sub(10, '2027-03-10T00:00:00Z', 'past_due'), new Date('2027-02-10T00:01:00Z'))
  assert.equal(state.owners!['did:x'].budgetUsd, 15)
  assert.ok(grantsOf(state, 'did:x').every((g) => g.source === 'support'))
  // An owner with no budget (unlimited) gets nothing.
  const open = owner()
  delete open.owners!['did:x'].budgetUsd
  applyStripeEvent(open, sub(10, '2027-01-10T00:00:00Z'), now)
  assert.equal(open.owners!['did:x'].budgetUsd, undefined)
})

test('moving up mid-month grants the difference for the part of the month left; moving down and up again grants nothing more', () => {
  const state = { owners: { 'did:x': { budgetUsd: 0 } } } as unknown as S
  const end = '2026-12-31T00:00:00.000Z'
  assert.equal(grantSupportCredit(state, 'did:x', { id: 's', status: 'active', periodEnd: end, usd: 5 }, '2026-12-01T00:00:00.000Z'), 2.5)
  // Halfway through: $10 tier is $5, less the $2.50 already, for about half a month.
  const half = grantSupportCredit(state, 'did:x', { id: 's', status: 'active', periodEnd: end, usd: 10 }, '2026-12-16T00:00:00.000Z')
  assert.ok(half > 1.1 && half < 1.3, String(half))
  // Last day, up to $20: only a sliver.
  const late = grantSupportCredit(state, 'did:x', { id: 's', status: 'active', periodEnd: end, usd: 20 }, '2026-12-30T12:00:00.000Z')
  assert.ok(late > 0 && late < 1, String(late))
  assert.equal(grantSupportCredit(state, 'did:x', { id: 's', status: 'active', periodEnd: end, usd: 5 }, '2026-12-30T13:00:00.000Z'), 0)
  assert.equal(grantSupportCredit(state, 'did:x', { id: 's', status: 'active', periodEnd: end, usd: 10 }, '2026-12-30T13:00:00.000Z'), 0)
  // The next month at the tier in force: all of it.
  assert.equal(grantSupportCredit(state, 'did:x', { id: 's', status: 'active', periodEnd: '2027-01-31T00:00:00.000Z', usd: 5 }, '2026-12-31T00:01:00.000Z'), 2.5)
})

test('a tier change keeps the product, prorates and charges now only when moving up', async () => {
  const calls: { url: string; body: string }[] = []
  const fake = (async (url: string, init?: RequestInit) => {
    if (!init?.method) return new Response(JSON.stringify({ id: 'sub_s', items: { data: [{ id: 'si_1', price: { unit_amount: 1000, product: 'prod_1' } }] } }))
    calls.push({ url, body: String(init.body) })
    return new Response(JSON.stringify({ id: 'sub_s' }))
  }) as typeof fetch
  const cfg = { secretKey: 'sk', webhookSecret: 'wh' }
  await setSupportTier(cfg, 'sub_s', 20, fake)
  let form = new URLSearchParams(calls[0].body)
  assert.equal(form.get('items[0][id]'), 'si_1')
  assert.equal(form.get('items[0][price_data][product]'), 'prod_1')
  assert.equal(form.get('items[0][price_data][unit_amount]'), '2000')
  assert.equal(form.get('proration_behavior'), 'always_invoice')
  assert.equal(form.get('payment_behavior'), 'error_if_incomplete')
  await setSupportTier(cfg, 'sub_s', 5, fake)
  form = new URLSearchParams(calls[1].body)
  assert.equal(form.get('proration_behavior'), 'none')
  assert.equal(form.get('payment_behavior'), null)
  await assert.rejects(setSupportTier(cfg, 'sub_s', 15, fake))
  await assert.rejects(setSupportTier(cfg, 'sub_s', 100, fake))
  await assert.rejects(setSupportTier(cfg, 'sub_s', 200, fake))
})

test('/plans shows every tier with its credit, marks the owner\'s own, and offers checkout for a tier picked before sign-in', () => {
  const out = plansPage({ stripe: true, signedIn: false, markupPct: 5 }).body
  for (const usd of SUPPORT_TIERS) assert.match(out, new RegExp(`Choose \\$${usd}<`))
  assert.match(out, /\$2\.50 of model credit each month/)
  assert.match(out, /\$10 of model credit each month/)
  assert.doesNotMatch(out, /\$100|\$200|Training/)
  const mine = plansPage({ stripe: true, signedIn: true, markupPct: 5, plan: { id: 's', status: 'active', usd: 20 } }).body
  assert.match(mine, /Your plan/)
  assert.match(mine, /value="10"><button class="small">Switch</)
  assert.doesNotMatch(mine, /Choose \$20</)
  const picked = plansPage({ stripe: true, signedIn: true, markupPct: 5, pick: 10 }).body
  assert.match(picked, /Continue to checkout/)
  assert.match(plansPage({ stripe: false, signedIn: false, markupPct: 5 }).body, /Opens soon/)
})

test('/plans shows the cloud sandbox as Billing sells it: signed out through sign-in to Billing, signed in subscribes on Billing', () => {
  const out = plansPage({ stripe: true, signedIn: false, markupPct: 5, sandbox: { hours: INCLUDED_HOURS } }).body
  assert.match(out, /<h2>Cloud sandbox<\/h2>/)
  assert.match(out, new RegExp(`<span class="pl-usd">\\$${PLANS.sandbox.usd}</span>`))
  assert.match(out, /A Linux computer for your agents/)
  assert.match(out, new RegExp(`${INCLUDED_HOURS} hours a month`))
  assert.match(out, /10 GB volume that keeps your files/)
  assert.doesNotMatch(out, /\$3/, 'the volume has no price of its own')
  assert.match(out, /href="\/\?next=%2Fbilling#sign-in">Sign in to subscribe</)
  const signedIn = plansPage({ stripe: true, signedIn: true, markupPct: 5, sandbox: { hours: INCLUDED_HOURS } }).body
  assert.match(signedIn, /action="\/billing"><input type="hidden" name="action" value="subscribe"><input type="hidden" name="plan" value="sandbox"><button class="small">Subscribe · \$10\/month</)
  const mine = plansPage({ stripe: true, signedIn: true, markupPct: 5, sandbox: { hours: INCLUDED_HOURS, live: { id: 'sub_x', status: 'active' } } }).body
  assert.match(mine, /Your plan<\/span><a class="pl-btn" href="\/billing">Manage</)
  const included = plansPage({ stripe: true, signedIn: true, markupPct: 5, sandbox: { hours: INCLUDED_HOURS, live: { id: INCLUDED, status: 'active' } } }).body
  assert.match(included, /With your supporter plan/)
  assert.doesNotMatch(plansPage({ stripe: true, signedIn: false, markupPct: 5 }).body, /Cloud sandbox<\/h2>/)
})

test('perks follow the tier: no fee from $10, a sandbox with its volume from $20, agent accounts by tier, and all end with the plan', async () => {
  const { managedPrice } = await import('../src/owners.ts')
  const { supportAgentAccounts, isComp, hasVolume } = await import('../src/billing.ts')
  const state = owner()
  const now = new Date('2026-12-10T00:00:00Z')
  applyStripeEvent(state, sub(5, '2027-01-10T00:00:00Z'), now)
  assert.equal(state.owners!['did:x'].noMarkup, undefined)
  assert.equal(state.billing!['did:x'].sandbox, undefined)
  assert.equal(supportAgentAccounts(state, 'did:x'), 0)
  applyStripeEvent(state, sub(20, '2027-01-10T00:00:00Z'), now)
  assert.equal(state.owners!['did:x'].noMarkup, true)
  assert.equal(managedPrice(1, state.owners!['did:x']), 1)
  assert.equal(managedPrice(1), 1.05)
  assert.equal(state.billing!['did:x'].sandbox!.status, 'active')
  assert.equal(state.billing!['did:x'].volume, undefined, 'the sandbox includes the volume')
  assert.equal(hasVolume(state.billing!['did:x']), true)
  assert.ok(isComp(state.billing!['did:x'].sandbox))
  assert.equal(supportAgentAccounts(state, 'did:x'), 2)
  applyStripeEvent(state, sub(10, '2027-01-10T00:00:00Z'), now)
  assert.equal(state.billing!['did:x'].sandbox!.status, 'canceled')
  assert.equal(hasVolume(state.billing!['did:x']), false)
  assert.equal(state.owners!['did:x'].noMarkup, true)
  applyStripeEvent(state, { type: 'customer.subscription.deleted', data: { object: { ...sub(10, '2027-01-10T00:00:00Z').data.object, status: 'canceled' } } }, now)
  assert.equal(state.owners!['did:x'].noMarkup, undefined)
  assert.equal(supportAgentAccounts(state, 'did:x'), 0)
  // A sandbox they pay for themselves is left alone.
  const paying = owner()
  ;(paying.billing ??= {})['did:x'] = { sandbox: { id: 'sub_box', status: 'active' } }
  applyStripeEvent(paying, sub(20, '2027-01-10T00:00:00Z'), now)
  applyStripeEvent(paying, sub(5, '2027-01-10T00:00:00Z'), now)
  assert.equal(paying.billing!['did:x'].sandbox!.id, 'sub_box')
  assert.equal(paying.billing!['did:x'].sandbox!.status, 'active')
})

test('/plans says what each tier adds and lists supporters who chose to be listed', () => {
  const out = plansPage({ stripe: true, signedIn: false, markupPct: 5, supporters: { handles: ['a.example.com'], anonymous: 2 } }).body
  // Each tier's block lists everything it includes; the table marks the rest with a dash.
  const block = (usd: number) => out.split('<ol class="pl-cards"')[1].split(`<span class="pl-usd">$${usd}</span>`)[1].split('</ul>')[0]
  assert.doesNotMatch(block(5), /agent account|No 5% fee|Cloud sandbox|Training/)
  assert.match(block(10), /1 agent account<.*No 5% fee on credit<.*Early access</)
  assert.doesNotMatch(block(10), /Cloud sandbox|Training/)
  assert.match(block(20), /2 agent accounts<.*Cloud sandbox</)
  assert.doesNotMatch(block(20), /Training/)
  assert.match(out, /a\.example\.com<\/a>/)
  assert.match(out, /and 2 more/)
  assert.doesNotMatch(out, /Show me under Supporters/)
  const mine = plansPage({ stripe: true, signedIn: true, markupPct: 5, plan: { id: 's', status: 'active', usd: 10 }, listing: 'anonymous' }).body
  assert.match(mine, /value="anonymous" checked/)
})
