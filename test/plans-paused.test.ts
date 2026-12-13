// Paid plans paused (LANGUID_PLANS=paused) and new accounts on this PDS closed (LANGUID_PDS_ACCOUNTS=closed).

import assert from 'node:assert/strict'
import test from 'node:test'
import { applySubscription, COMP, createSubscriptionCheckout, isActive, plansOpen, setSupportTier } from '../src/billing.ts'
import { billingPage } from '../src/billing-page.ts'
import { plansPage } from '../src/plans-page.ts'
import { pdsAccountsOpen } from '../src/agent-tier.ts'
import type { State } from '../src/state.ts'

const cfg = { secretKey: 'sk_test_x', webhookSecret: 'whsec_x' } as never

function withEnv(key: string, value: string | undefined, fn: () => Promise<void> | void) {
  const before = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  return Promise.resolve(fn()).finally(() => {
    if (before === undefined) delete process.env[key]
    else process.env[key] = before
  })
}

test('paused: no plan checkout or tier change reaches Stripe', () =>
  withEnv('LANGUID_PLANS', 'paused', async () => {
    assert.equal(plansOpen(), false)
    let called = false
    const fetchImpl = (async () => {
      called = true
      return new Response('{}')
    }) as typeof fetch
    await assert.rejects(createSubscriptionCheckout(cfg, { did: 'did:plc:a', handle: 'a.test', plan: 'sandbox', origin: 'https://x' }, fetchImpl), /paused/)
    await assert.rejects(createSubscriptionCheckout(cfg, { did: 'did:plc:a', handle: 'a.test', plan: 'support', usd: 5, origin: 'https://x' }, fetchImpl), /paused/)
    await assert.rejects(setSupportTier(cfg, 'sub_1', 10, fetchImpl), /paused/)
    assert.equal(called, false)
  }))

test('plans are open unless paused, and PDS accounts unless closed', () =>
  withEnv('LANGUID_PLANS', undefined, () =>
    withEnv('LANGUID_PDS_ACCOUNTS', undefined, () => {
      assert.equal(plansOpen(), true)
      assert.equal(pdsAccountsOpen(), true)
      process.env.LANGUID_PDS_ACCOUNTS = 'closed'
      assert.equal(pdsAccountsOpen(), false)
    })))

test('paused /plans is its heading and Possibly coming soon, with nothing to choose', () => {
  const html = plansPage({ stripe: true, plansOpen: false, signedIn: true, markupPct: 5, sandbox: { hours: 100 } }).body
  assert.match(html, /Possibly coming soon/)
  assert.doesNotMatch(html, /Choose|Subscribe|name="usd"/)
})

test('paused Billing keeps credit packs and offers no plan', () => {
  const html = billingPage({ stripe: true, plansOpen: false, tax: false, credit: { left: 5, budget: 5, spent: 0 }, markupPct: 5, grants: [], sandboxes: true, portal: false }).body
  assert.match(html, /name="action" value="credit"/)
  assert.doesNotMatch(html, /value="subscribe"/)
  assert.doesNotMatch(html, /See plans|Cloud sandbox/)
})

test('a given plan outlives the paid one it replaced being cancelled in Stripe', () => {
  const end = new Date(Date.now() + 180 * 86_400_000).toISOString()
  const state = { owners: {}, agents: {}, billing: { 'did:plc:k': { sandbox: { id: COMP, status: 'active', periodEnd: end }, familiar: { id: COMP, status: 'active', periodEnd: end, seats: 1 } } } } as unknown as State
  for (const kind of ['sandbox', 'familiar']) applySubscription(state, { id: `sub_${kind}`, status: 'canceled', metadata: { did: 'did:plc:k', kind } })
  const b = state.billing!['did:plc:k']
  assert.equal(b.sandbox?.id, COMP)
  assert.equal(b.familiar?.id, COMP)
  assert.ok(isActive(b.sandbox) && isActive(b.familiar))
})
