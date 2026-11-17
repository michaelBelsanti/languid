// Credit grants and Stripe's webhook events, without Stripe.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import { applyStripeEvent, createCreditCheckout, grantCredit, grantsOf, verifyStripeSignature } from '../src/billing.ts'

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
  assert.equal(sent!.get('success_url'), 'https://languid.ai/settings/credits?paid=1')
  const failing = (async () => new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 })) as unknown as typeof fetch
  await assert.rejects(createCreditCheckout({ secretKey: 'bad', webhookSecret: 'w' }, { did: 'd', handle: 'h', usd: 10, origin: 'o' }, failing), /Invalid API Key/)
})
