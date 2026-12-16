// Credit grants and Stripe's webhook events, without Stripe.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import { applyStripeEvent, grantFamiliarCredit, createCreditCheckout, creditAmount, grantCredit, grantsOf, stripeConfig, stripeWebhookSigner, verifyStripeSignature } from '../src/billing.ts'

test('an amount the owner types: whole dollars from $10 to $500', () => {
  assert.equal(creditAmount('37'), 37)
  assert.equal(creditAmount(' $120 '), 120)
  assert.equal(creditAmount('10'), 10)
  assert.equal(creditAmount('500.00'), 500)
  for (const bad of ['9', '501', '12.50', '-20', '', 'abc', '1e2', null, '0x20']) assert.equal(creditAmount(bad), undefined, String(bad))
})

const owner = () => ({ owners: { 'did:x': { handle: 'x', createdAt: '', budgetUsd: 5, spentUsd: 4 } } }) as any
const paid = (id = 'cs_1', cents = 1000) => ({
  id: `evt_${id}`,
  type: 'checkout.session.completed',
  data: { object: { id, client_reference_id: 'did:x', amount_total: cents, payment_status: 'paid', payment_intent: `pi_${id}`, metadata: { kind: 'credits', did: 'did:x', usd: '10' } } },
})

test('a paid checkout grants its amount once, however often Stripe delivers it', () => {
  const state = owner()
  assert.match(applyStripeEvent(state, paid()), /granted \$10\.00/)
  assert.equal(state.owners['did:x'].budgetUsd, 15)
  assert.match(applyStripeEvent(state, paid()), /nothing to grant/)
  assert.equal(state.owners['did:x'].budgetUsd, 15)
  // Unpaid (a bank transfer still settling), another product, an owner this service doesn't meter.
  const pending = paid('cs_2')
  pending.data.object.payment_status = 'unpaid'
  assert.match(applyStripeEvent(state, pending), /waiting/)
  const other = paid('cs_3')
  other.data.object.metadata.kind = 'sandbox'
  assert.match(applyStripeEvent(state, other), /ignored/)
  const stranger = paid('cs_4')
  stranger.data.object.client_reference_id = 'did:nobody'
  assert.match(applyStripeEvent(state, stranger), /nothing to grant/)
  assert.equal(state.owners['did:x'].budgetUsd, 15)
  assert.deepEqual(grantsOf(state, 'did:x').map((g) => g.usd), [10])
})

test('refunds take back only what is newly refunded', () => {
  const state = owner()
  applyStripeEvent(state, paid('cs_r', 2500))
  assert.equal(state.owners['did:x'].budgetUsd, 30)
  const refund = (cents: number) => ({ type: 'charge.refunded', data: { object: { id: 'ch_1', payment_intent: 'pi_cs_r', amount_refunded: cents } } })
  assert.match(applyStripeEvent(state, refund(1000)), /took back \$10\.00/)
  assert.equal(state.owners['did:x'].budgetUsd, 20)
  assert.match(applyStripeEvent(state, refund(1000)), /nothing to take back/)
  assert.match(applyStripeEvent(state, refund(2500)), /took back \$15\.00/)
  assert.equal(state.owners['did:x'].budgetUsd, 5)
  assert.match(applyStripeEvent(state, { type: 'charge.refunded', data: { object: { payment_intent: 'pi_other', amount_refunded: 100 } } }), /ignored/)
})

test('an owner with no budget gets one of what they spent plus the grant', () => {
  const state = { owners: { 'did:y': { handle: 'y', createdAt: '', spentUsd: 2 } } } as any
  assert.ok(grantCredit(state, 'admin:1', { did: 'did:y', usd: 10, source: 'admin', at: '' }))
  assert.equal(state.owners['did:y'].budgetUsd, 12)
})

test('webhook signatures: right secret, fresh timestamp, raw body', () => {
  const body = JSON.stringify(paid())
  const t = 1_800_000_000
  const sig = crypto.createHmac('sha256', 'whsec_test').update(`${t}.${body}`).digest('hex')
  assert.ok(verifyStripeSignature(body, `t=${t},v1=${sig}`, 'whsec_test', t))
  assert.ok(verifyStripeSignature(body, `t=${t},v1=00,v1=${sig}`, 'whsec_test', t), 'any v1 may match (secret rotation)')
  assert.ok(!verifyStripeSignature(body, `t=${t},v1=${sig}`, 'whsec_other', t))
  assert.ok(!verifyStripeSignature(body + ' ', `t=${t},v1=${sig}`, 'whsec_test', t))
  assert.ok(!verifyStripeSignature(body, `t=${t},v1=${sig}`, 'whsec_test', t + 301), 'too old')
  assert.ok(!verifyStripeSignature(body, undefined, 'whsec_test', t))
})

test('webhook signer: the live secret applies, the sandbox secret is only acknowledged', () => {
  const body = JSON.stringify(paid())
  const t = 1_800_000_000
  const sign = (secret: string) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
  const config = { webhookSecret: 'whsec_live', testWebhookSecret: 'whsec_sandbox' }
  assert.equal(stripeWebhookSigner(body, sign('whsec_live'), config, t), 'live')
  assert.equal(stripeWebhookSigner(body, sign('whsec_sandbox'), config, t), 'test')
  assert.equal(stripeWebhookSigner(body, sign('whsec_other'), config, t), undefined)
  assert.equal(stripeWebhookSigner(body, sign('whsec_sandbox'), { webhookSecret: 'whsec_live' }, t), undefined, 'no sandbox secret, no sandbox events')
  assert.equal(stripeConfig({ STRIPE_SECRET_KEY: 'k', STRIPE_WEBHOOK_SECRET: 'w', STRIPE_WEBHOOK_SECRET_TEST: ' s ' })?.testWebhookSecret, 's')
  assert.equal(stripeConfig({ STRIPE_SECRET_KEY: 'k', STRIPE_WEBHOOK_SECRET: 'w' })?.testWebhookSecret, undefined)
  assert.equal(stripeConfig({ STRIPE_SECRET_KEY: 'k', STRIPE_WEBHOOK_SECRET_TEST: 's' }), undefined, 'the sandbox secret alone turns nothing on')
})

test('a checkout session is one pack, paid in dollars, for the owner', async () => {
  let sent: URLSearchParams | undefined
  let auth = ''
  const fake = (async (_url: string, init: any) => {
    sent = init.body
    auth = init.headers.authorization
    return new Response(JSON.stringify({ id: 'cs_9', url: 'https://checkout.stripe.com/c/pay/cs_9' }), { status: 200 })
  }) as typeof fetch
  const s = await createCreditCheckout({ secretKey: 'sk_test_1', webhookSecret: 'whsec' }, { did: 'did:x', handle: 'x.languid.ai', usd: 25, origin: 'https://languid.ai' }, fake)
  assert.equal(s.url, 'https://checkout.stripe.com/c/pay/cs_9')
  assert.equal(auth, 'Bearer sk_test_1')
  assert.equal(sent!.get('mode'), 'payment')
  assert.equal(sent!.get('client_reference_id'), 'did:x')
  assert.equal(sent!.get('line_items[0][price_data][unit_amount]'), '2500')
  assert.equal(sent!.get('metadata[kind]'), 'credits')
  assert.equal(sent!.get('success_url'), 'https://languid.ai/billing?paid=1')
  const failing = (async () => new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 })) as unknown as typeof fetch
  await assert.rejects(createCreditCheckout({ secretKey: 'bad', webhookSecret: 'w' }, { did: 'd', handle: 'h', usd: 10, origin: 'o' }, failing), /Invalid API Key/)
})

test('a checkout reuses the owner\'s Customer, skips one-off invoicing, and adds tax only when Tax is on', async () => {
  const bodies: URLSearchParams[] = []
  const fake = (async (_url: string, init: any) => (bodies.push(init.body), new Response(JSON.stringify({ id: 'cs', url: 'https://checkout.stripe.com/x' })))) as typeof fetch
  const base = { did: 'did:x', handle: 'x', usd: 10, origin: 'https://languid.ai' }
  await createCreditCheckout({ secretKey: 'k', webhookSecret: 'w' }, base, fake)
  await createCreditCheckout({ secretKey: 'k', webhookSecret: 'w', tax: true }, { ...base, customer: 'cus_1' }, fake)
  const [first, taxed] = bodies
  assert.equal(first.get('customer_creation'), 'always')
  assert.equal(first.get('invoice_creation[enabled]'), null)
  assert.equal(first.get('automatic_tax[enabled]'), null)
  assert.equal(taxed.get('customer'), 'cus_1')
  assert.equal(taxed.get('customer_creation'), null)
  assert.equal(taxed.get('customer_update[address]'), 'auto')
  assert.equal(taxed.get('automatic_tax[enabled]'), 'true')
  assert.equal(taxed.get('line_items[0][price_data][tax_behavior]'), 'exclusive')
  assert.equal(taxed.get('line_items[0][price_data][product_data][tax_code]'), 'txcd_10000000')
})

test('the webhook keeps the Customer, credits the pre-tax amount, and takes back disputed credit', () => {
  const state = owner()
  const e = paid('cs_t', 1080)
  Object.assign(e.data.object, { amount_subtotal: 1000, customer: 'cus_9' })
  assert.match(applyStripeEvent(state, e), /granted \$10\.00/)
  assert.equal(state.owners['did:x'].stripeCustomer, 'cus_9')
  const dispute = { type: 'charge.dispute.created', data: { object: { id: 'dp_1', payment_intent: 'pi_cs_t', amount: 1080 } } }
  assert.match(applyStripeEvent(state, dispute), /took back \$10\.00 .*dispute/)
  assert.equal(state.owners['did:x'].budgetUsd, 5)
  assert.match(applyStripeEvent(state, dispute), /nothing to take back/)
})

test('Familiars: seats come from the subscription, and each seat brings $4 of credit once a month', async () => {
  const { FAMILIAR_CREDIT_USD, isPlan } = await import('../src/billing.ts')
  assert.ok(isPlan('familiar'))
  const state = owner()
  // Periods measured from now: a fixed end date (2027-01-15) started prorating the first seat once it was under a month away.
  const end = Math.floor(Date.now() / 1000) + 31 * 86_400
  const sub = (quantity: number, end: number, status = 'active') => ({
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_f', customer: 'cus_1', status, quantity, current_period_end: end, metadata: { kind: 'familiar', did: 'did:x' } } },
  })
  // The checkout: active, one seat, but no credit until the subscription's period is known.
  applyStripeEvent(state, { type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_f', client_reference_id: 'did:x', payment_status: 'paid', metadata: { kind: 'familiar', did: 'did:x' } } } })
  assert.equal(state.billing['did:x'].familiar.seats, 1)
  assert.equal(state.owners['did:x'].budgetUsd, 5)
  applyStripeEvent(state, sub(1, end))
  assert.equal(state.owners['did:x'].budgetUsd, 5 + FAMILIAR_CREDIT_USD)
  // Redelivered, then a second seat mid-month: only the new seat's share.
  applyStripeEvent(state, sub(1, end))
  applyStripeEvent(state, sub(2, end))
  assert.equal(state.billing['did:x'].familiar.seats, 2)
  assert.equal(state.owners['did:x'].budgetUsd, 5 + 2 * FAMILIAR_CREDIT_USD)
  // Down to one and back up in the same month: nothing more. Next month: both seats.
  applyStripeEvent(state, sub(1, end))
  applyStripeEvent(state, sub(2, end))
  assert.equal(state.owners['did:x'].budgetUsd, 5 + 2 * FAMILIAR_CREDIT_USD)
  applyStripeEvent(state, sub(2, end + 2_600_000))
  assert.equal(state.owners['did:x'].budgetUsd, 5 + 4 * FAMILIAR_CREDIT_USD)
  // A failed payment grants nothing; history labels it.
  applyStripeEvent(state, sub(2, end + 5_200_000, 'past_due'))
  assert.equal(state.owners['did:x'].budgetUsd, 5 + 4 * FAMILIAR_CREDIT_USD)
  assert.ok(grantsOf(state, 'did:x').every((g) => g.source === 'familiar'))
  // An owner with no budget (unlimited) isn't capped by a grant.
  const open = owner()
  delete open.owners['did:x'].budgetUsd
  applyStripeEvent(open, sub(1, end))
  assert.equal(open.owners['did:x'].budgetUsd, undefined)
})

test('starting a Familiar plan again buys a seat for each paused one', async () => {
  const { createSubscriptionCheckout } = await import('../src/billing.ts')
  let body = ''
  const fake = (async (_url: string, init: RequestInit) => {
    body = String(init.body)
    return new Response(JSON.stringify({ id: 'cs_x', url: 'https://checkout.stripe.com/x' }))
  }) as typeof fetch
  await createSubscriptionCheckout({ secretKey: 'sk', webhookSecret: 'wh' }, { did: 'did:x', handle: 'x', plan: 'familiar', origin: 'https://l', seats: 3 }, fake)
  const form = new URLSearchParams(body)
  assert.equal(form.get('line_items[0][quantity]'), '3')
  assert.equal(form.get('metadata[seats]'), '3')
  // The checkout's own event records all three seats before Stripe's subscription event comes.
  const state = owner()
  applyStripeEvent(state, { type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_g', client_reference_id: 'did:x', payment_status: 'paid', metadata: { kind: 'familiar', did: 'did:x', seats: '3' } } } })
  assert.equal(state.billing['did:x'].familiar.seats, 3)
})

test('a seat added late in the month gets only that part of the month\'s credit; a new month gets it all', () => {
  const state = { owners: { 'did:plc:a': { budgetUsd: 0 } } } as unknown as Parameters<typeof grantFamiliarCredit>[0]
  const end = '2026-12-31T00:00:00.000Z'
  assert.equal(grantFamiliarCredit(state, 'did:plc:a', { id: 'sub_1', status: 'active', periodEnd: end, seats: 1 }, '2026-12-01T00:00:00.000Z'), 4)
  const late = grantFamiliarCredit(state, 'did:plc:a', { id: 'sub_1', status: 'active', periodEnd: end, seats: 2 }, '2026-12-30T00:00:00.000Z')
  assert.ok(late > 0 && late < 0.2, String(late))
  assert.equal(grantFamiliarCredit(state, 'did:plc:a', { id: 'sub_1', status: 'active', periodEnd: '2027-01-31T00:00:00.000Z', seats: 2 }, '2026-12-31T00:01:00.000Z'), 8)
})

test('a given plan with an end date stops counting once it passes; one with none never does', async () => {
  const { isActive, compExpired, applySubscription } = await import('../src/billing.ts')
  const now = Date.parse('2026-12-12T00:00:00Z')
  const month = { id: 'comp', status: 'active', periodEnd: '2027-01-11T00:00:00Z' }
  assert.equal(isActive(month, now), true)
  assert.equal(isActive(month, Date.parse('2027-01-11T00:00:01Z')), false)
  assert.equal(compExpired(month, Date.parse('2027-01-11T00:00:01Z')), true)
  assert.equal(isActive({ id: 'comp', status: 'active' }, Date.parse('2099-01-01T00:00:00Z')), true, 'no end date: no expiry')
  // A paid plan's periodEnd is Stripe's business, not an expiry.
  assert.equal(isActive({ id: 'sub_1', status: 'active', periodEnd: '2000-01-01T00:00:00Z' }, now), true)
  // An expired given plan no longer holds off a Stripe subscription.
  const state = { billing: { 'did:plc:x': { sandbox: { id: 'comp', status: 'active', periodEnd: '2000-01-01T00:00:00Z' } } } }
  applySubscription(state as never, { id: 'sub_2', status: 'incomplete', customer: 'cus_1', metadata: { kind: 'sandbox', did: 'did:plc:x' } })
  assert.equal(state.billing['did:plc:x'].sandbox.id, 'sub_2')
})
