// Cloud sandboxes: a computer that's asleep counts as available, starts when a call is sent to it,
// runs the call, and stops itself when idle. The sandbox here is an in-process runner.

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { hashToken, RunnerHub } from '../src/hub.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { JobManager } from '../src/jobs.ts'
import { connect } from '../src/runner.ts'
import { applyStripeEvent, applySubscription, cancelNow, createSubscriptionCheckout, duplicateVolume, hasVolume, isActive, volumeExpired } from '../src/billing.ts'
import { imageCommands, sandboxName, volumeName } from '../src/sandboxes.ts'

test('an asleep computer wakes for a call, runs it, and stops when idle', async () => {
  const runners: Record<string, any> = { 'languid-cloud': { name: 'languid-cloud', tokenHash: hashToken('old'), registeredAt: '', owner: 'did:x' } }
  const hub = new RunnerHub(() => runners)
  // A tiny service: the runner endpoints, backed by the hub.
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c)
    const input = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    const key = hub.authenticate((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (!key) return res.writeHead(401).end('{}')
    const closed = new AbortController()
    res.on('close', () => closed.abort())
    const body = req.url!.endsWith('.poll') ? await hub.poll(key, input.session, input.running ?? [], closed.signal) : (hub.result(key, input.id, input), {})
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as any).port}`
  let starts = 0
  let stopped: Promise<void> | undefined
  hub.waker = {
    can: (key) => key === 'languid-cloud',
    wake: async (key) => {
      starts++
      const token = `t${starts}`
      runners[key].tokenHash = hashToken(token)
      hub.forget(key)
      stopped = connect({ serviceUrl: url, token, idleExitMs: 300, jobs: new JobManager(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-sbx-'))), log: () => {} })
    },
  }
  const pool = hub.forOwner('did:x', (r) => r.owner!)
  assert.equal(hub.online('languid-cloud'), false)
  assert.equal(pool.online('languid-cloud'), true, 'asleep counts as available')
  const r = await pool.dispatch('languid-cloud', { tool: 'bash', args: { command: 'echo woke' } } as any)
  assert.equal(r.isError, false)
  assert.match(r.output, /woke/)
  assert.equal(starts, 1)
  // Idle past 300ms, the runner returns at its next poll (closing the hub ends the one waiting), and the sandbox would end.
  await new Promise((r) => setTimeout(r, 400))
  hub.close()
  await stopped
  hub.waker = { can: () => false, wake: async () => {} }
  hub.forget('languid-cloud')
  assert.equal(pool.online('languid-cloud'), false)
  server.close()
})

test('a woken computer that never connects fails the call instead of hanging', async () => {
  const runners: Record<string, any> = { c: { name: 'c', tokenHash: hashToken('x'), registeredAt: '', owner: 'd' } }
  const hub = new RunnerHub(() => runners)
  hub.waker = { can: () => true, wake: async () => Promise.reject(new Error('no capacity')) }
  const r = await hub.dispatch('c', { tool: 'bash', args: { command: 'true' } } as any)
  assert.equal(r.isError, true)
  assert.match(r.output, /couldn't start: no capacity/)
  hub.close()
})

test('subscriptions: checkout, Stripe updates, cancellation and the end', () => {
  const state: any = {}
  const completed = { type: 'checkout.session.completed', data: { object: { id: 'cs_1', mode: 'subscription', subscription: 'sub_1', customer: 'cus_1', client_reference_id: 'did:x', payment_status: 'paid', metadata: { kind: 'sandbox', did: 'did:x' } } } }
  assert.match(applyStripeEvent(state, completed), /subscribed did:x to sandbox \(active\)/)
  assert.ok(isActive(state.billing['did:x'].sandbox))
  assert.equal(state.billing['did:x'].stripeCustomer, 'cus_1')
  const sub = (fields: object) => ({ id: 'sub_1', customer: 'cus_1', status: 'active', metadata: { kind: 'sandbox', did: 'did:x' }, items: { data: [{ current_period_end: 1_800_000_000 }] }, ...fields })
  applyStripeEvent(state, { type: 'customer.subscription.updated', data: { object: sub({ cancel_at_period_end: true }) } })
  assert.equal(state.billing['did:x'].sandbox.cancelAtPeriodEnd, true)
  assert.equal(state.billing['did:x'].sandbox.periodEnd, new Date(1_800_000_000_000).toISOString())
  applyStripeEvent(state, { type: 'customer.subscription.updated', data: { object: sub({ status: 'past_due' }) } })
  assert.ok(isActive(state.billing['did:x'].sandbox), 'still on while Stripe retries the card')
  applyStripeEvent(state, { type: 'customer.subscription.deleted', data: { object: sub({ status: 'canceled' }) } })
  assert.equal(isActive(state.billing['did:x'].sandbox), false)
  assert.ok(state.billing['did:x'].sandbox.endedAt)
  // Subscribing again replaces the ended subscription.
  assert.deepEqual(applySubscription(state, { ...sub({}), id: 'sub_2' }), { did: 'did:x', plan: 'sandbox' })
  assert.equal(state.billing['did:x'].sandbox.id, 'sub_2')
  assert.equal(state.billing['did:x'].sandbox.endedAt, undefined)
  assert.equal(applyStripeEvent(state, { type: 'customer.subscription.updated', data: { object: { id: 'sub_9', metadata: {} } } }), 'ignored: not one of our plans')
})

test('a subscription checkout is monthly, for the owner, and says which plan', async () => {
  let sent: URLSearchParams | undefined
  const fake = (async (_u: string, init: any) => ((sent = init.body), new Response(JSON.stringify({ id: 'cs', url: 'https://checkout.stripe.com/x' })))) as typeof fetch
  await createSubscriptionCheckout({ secretKey: 'k', webhookSecret: 'w' }, { did: 'did:x', handle: 'x', plan: 'sandbox', origin: 'https://languid.ai', customer: 'cus_1' }, fake)
  assert.equal(sent!.get('mode'), 'subscription')
  assert.equal(sent!.get('line_items[0][price_data][recurring][interval]'), 'month')
  assert.equal(sent!.get('line_items[0][price_data][unit_amount]'), '1000')
  assert.match(sent!.get('line_items[0][price_data][product_data][description]')!, /10 GB/)
  assert.equal(sent!.get('subscription_data[metadata][kind]'), 'sandbox')
  assert.equal(sent!.get('subscription_data[metadata][did]'), 'did:x')
  assert.equal(sent!.get('customer'), 'cus_1')
  assert.equal(sent!.get('success_url'), 'https://languid.ai/billing?subscribed=sandbox')
  sent = undefined
  await assert.rejects(createSubscriptionCheckout({ secretKey: 'k', webhookSecret: 'w' }, { did: 'did:x', handle: 'x', plan: 'volume', origin: 'https://languid.ai' }, fake), /includes its volume/)
  assert.equal(sent, undefined, 'a volume alone is no longer sold')
})

test('the sandbox includes its volume; a paid volume beside it is the one to cancel, and files go 14 days after both end', async () => {
  const day = 86_400_000
  const now = Date.parse('2026-12-20T00:00:00Z')
  assert.equal(hasVolume({ sandbox: { id: 'sub_s', status: 'active' } }), true)
  assert.equal(hasVolume({ sandbox: { id: 'comp', status: 'active' } }), true)
  assert.equal(hasVolume({ volume: { id: 'sub_v', status: 'active' } }), true, 'a volume from before keeps working')
  assert.equal(hasVolume({ sandbox: { id: 'sub_s', status: 'canceled' } }), false)
  assert.equal(duplicateVolume({ sandbox: { id: 'sub_s', status: 'active' }, volume: { id: 'sub_v', status: 'active' } })?.id, 'sub_v')
  assert.equal(duplicateVolume({ sandbox: { id: 'comp', status: 'active' }, volume: { id: 'sub_v', status: 'past_due' } })?.id, 'sub_v')
  assert.equal(duplicateVolume({ volume: { id: 'sub_v', status: 'active' } }), undefined, 'a volume alone is kept until they cancel')
  const month = new Date(Date.now() + 10 * 86_400_000).toISOString()
  assert.equal(duplicateVolume({ sandbox: { id: 'comp', status: 'active', periodEnd: month }, volume: { id: 'sub_v', status: 'active' } }), undefined, 'a gifted month ends before the volume they pay for')
  assert.equal(duplicateVolume({ sandbox: { id: 'sub_s', status: 'active' }, volume: { id: 'comp', status: 'active' } }), undefined, 'a given volume costs nothing')
  assert.equal(duplicateVolume({ sandbox: { id: 'sub_s', status: 'active' }, volume: { id: 'sub_v', status: 'canceled' } }), undefined)
  const ended = (at: number) => ({ id: 'sub_s', status: 'canceled', endedAt: new Date(at).toISOString() })
  assert.equal(volumeExpired({ sandbox: ended(now - 13 * day) }, now), false)
  assert.equal(volumeExpired({ sandbox: ended(now - 15 * day) }, now), true)
  assert.equal(volumeExpired({ sandbox: ended(now - 15 * day), volume: { id: 'sub_v', status: 'active' } }, now), false)
  assert.equal(volumeExpired({ sandbox: ended(now - 15 * day), volume: { ...ended(now - 2 * day), id: 'sub_v' } }, now), false, 'the later end counts')
  assert.equal(volumeExpired({ sandbox: ended(now - 15 * day), volumeDeletedAt: new Date(now - day).toISOString() }, now), false, 'deleted once')
  assert.equal(volumeExpired({ sandbox: ended(now - 30 * day), volumeDeletedAt: new Date(now - 60 * day).toISOString() }, now), true, 'a later sandbox ended again')
  let call: { url: string; method?: string } | undefined
  const fake = (async (url: string, init: RequestInit) => ((call = { url, method: init.method }), new Response(JSON.stringify({ id: 'sub_v', status: 'canceled' })))) as typeof fetch
  assert.equal((await cancelNow({ secretKey: 'k', webhookSecret: 'w' }, 'sub_v', fake)).status, 'canceled')
  assert.equal(call!.method, 'DELETE')
  assert.equal(call!.url, 'https://api.stripe.com/v1/subscriptions/sub_v?prorate=true&invoice_now=true')
})

test('Modal names come from the DID without showing it', () => {
  assert.match(sandboxName('did:plc:abc'), /^owner-[0-9a-f]{20}$/)
  assert.match(volumeName('did:plc:abc'), /^languid-vol-[0-9a-f]{20}$/)
  assert.notEqual(volumeName('did:plc:abc'), volumeName('did:plc:abd'))
})

test('imageCommands validates serviceUrl and single-quotes it in RUN', () => {
  const cmds = imageCommands('https://languid.ai/', 'git-abc123')
  const run = cmds.find((c) => c.includes('/install'))!
  assert.equal(run, "RUN curl -fsSL 'https://languid.ai/install' | LANGUID_NO_LOGIN=1 LANGUID_SERVER='https://languid.ai' LANGUID_APP_DIR=/opt/languid LANGUID_BIN_DIR=/usr/local/bin sh")

  const local = imageCommands('http://127.0.0.1:4321', 'dev').find((c) => c.includes('/install'))!
  assert.equal(local, "RUN curl -fsSL 'http://127.0.0.1:4321/install' | LANGUID_NO_LOGIN=1 LANGUID_SERVER='http://127.0.0.1:4321' LANGUID_APP_DIR=/opt/languid LANGUID_BIN_DIR=/usr/local/bin sh")

  for (const bad of [
    'https://languid.ai; id',
    "https://languid.ai'$(id)'",
    'https://languid.ai/$(whoami)',
    'https://languid.ai/`id`',
    'https://languid.ai\nRUN id',
    'https://user:pass@languid.ai',
    'https://languid.ai?foo=bar',
    'https://languid.ai#frag',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '',
  ]) {
    assert.throws(() => imageCommands(bad, 'rev'), /invalid sandbox serviceUrl|must be http|must not contain/, bad)
  }
})

test('the sandbox gets its runner token on stdin, never in an environment, and runs tools as a non-root user', async () => {
  const { command, AGENT_UID, TOKEN_FILE } = await import('../src/sandboxes.ts')
  const script = command(true).join(' ')
  assert.match(script, /IFS= read -r token/)
  assert.doesNotMatch(script, /export token|LANGUID_RUNNER_TOKEN=/)
  assert.match(script, new RegExp(`setpriv --reuid=${AGENT_UID} --regid=${AGENT_UID} --clear-groups`))
  assert.match(script, new RegExp(`chown ${AGENT_UID}:${AGENT_UID} ${TOKEN_FILE}`))
  assert.match(script, /no-new-privs languid computer run; sync \/workspace/)
  const cmds = imageCommands('https://languid.ai', 'rev')
  assert.ok(cmds.some((c) => c.includes(`useradd --uid ${AGENT_UID}`)))
  assert.ok(!cmds.some((c) => c.includes('/root/.local')), 'languid is installed where the agent user can read it')
})
