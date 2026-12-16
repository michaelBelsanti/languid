// Authenticated XRPC calls as the agent's own account (PDS atproto-proxy, PDS-native, and direct
// service-auth), service-level approval ("Always allow <service>"), hard floor, and SSRF guards.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { callAuthenticatedXrpc, parseServiceTarget, resolveService, serviceLabel } from '../src/atproto/service-proxy.ts'
import { Session } from '../src/atproto/xrpc.ts'
import { decide, DEFAULT_POLICY, isServiceRule, isXrpcRule, narrow, parsePolicy, serviceRule, visible, withBuiltins, XRPC_CALL_METHOD, type Policy } from '../src/policy.ts'
import { ServiceAuth } from '../src/service-auth.ts'
import { skipWithoutStack } from './stack.ts'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('parseServiceTarget normalizes hosts, URLs, DIDs and fragments, and rejects unsafe targets', () => {
  assert.deepEqual(parseServiceTarget(undefined), { kind: 'pds', canonical: 'pds' })
  assert.deepEqual(parseServiceTarget(''), { kind: 'pds', canonical: 'pds' })
  assert.deepEqual(parseServiceTarget('pds'), { kind: 'pds', canonical: 'pds' })
  assert.deepEqual(parseServiceTarget('PDS'), { kind: 'pds', canonical: 'pds' })
  assert.deepEqual(parseServiceTarget('self'), { kind: 'pds', canonical: 'pds' })

  assert.deepEqual(parseServiceTarget('api.delve.town'), { kind: 'remote', did: 'did:web:api.delve.town', canonical: 'did:web:api.delve.town' })
  assert.deepEqual(parseServiceTarget('API.DELVE.TOWN'), { kind: 'remote', did: 'did:web:api.delve.town', canonical: 'did:web:api.delve.town' })
  assert.deepEqual(parseServiceTarget('https://api.delve.town'), { kind: 'remote', did: 'did:web:api.delve.town', canonical: 'did:web:api.delve.town' })
  assert.deepEqual(parseServiceTarget('https://api.delve.town/#bsky_appview'), { kind: 'remote', did: 'did:web:api.delve.town', canonical: 'did:web:api.delve.town', fragment: '#bsky_appview' })
  assert.deepEqual(parseServiceTarget('did:web:API.DELVE.TOWN#bsky_appview'), { kind: 'remote', did: 'did:web:api.delve.town', canonical: 'did:web:api.delve.town', fragment: '#bsky_appview' })
  assert.deepEqual(parseServiceTarget('did:plc:z72i7hdynmk6r22z27h6tvur#bsky_appview'), {
    kind: 'remote',
    did: 'did:plc:z72i7hdynmk6r22z27h6tvur',
    canonical: 'did:plc:z72i7hdynmk6r22z27h6tvur',
    fragment: '#bsky_appview',
  })

  assert.equal(serviceLabel('pds'), "the agent's own account")
  assert.equal(serviceLabel('did:web:api.delve.town'), 'api.delve.town')
  assert.equal(serviceLabel('did:plc:z72i7hdynmk6r22z27h6tvur'), 'did:plc:z72i7hdynmk6r22z27h6tvur')

  for (const bad of [
    'http://api.delve.town',
    'https://api.delve.town:8443',
    'https://api.delve.town/xrpc',
    'https://user:pass@api.delve.town',
    'localhost',
    '127.0.0.1',
    'did:web:localhost',
    'did:web:127.0.0.1',
    'did:web:example.com%2Fpath',
    'did:web:example.com:path',
    'did:plc:short',
    'did:key:z123',
    'api.delve.town#bad frag',
    'api.delve.town#a#b',
    'api.delve.town#',
  ]) {
    assert.throws(() => parseServiceTarget(bad), bad)
  }
})

test('policy gates ai.languid.xrpc.call by approved service and enforces the hard floor on inner NSIDs', () => {
  const call = (service: string, xrpc: string, write = false) => ({ method: XRPC_CALL_METHOD, repo: 'network' as const, service, xrpc, write })

  // Default policy: visible, asks for any unapproved service (both GET and POST).
  assert.ok(visible(DEFAULT_POLICY, XRPC_CALL_METHOD, { collection: false, service: true, repos: ['network'] }))
  assert.equal(decide(DEFAULT_POLICY, call('did:web:api.delve.town', 'town.delve.notification.listNotifications', false)).effect, 'approve')
  assert.equal(decide(DEFAULT_POLICY, call('did:web:api.delve.town', 'town.delve.notification.updateSeen', true)).effect, 'approve')
  assert.equal(decide(DEFAULT_POLICY, call('pds', 'app.bsky.actor.getPreferences', false)).effect, 'approve')

  // Approving one service allows both GET and POST there while keeping other services asking.
  const approvedDelve: Policy = {
    rules: [serviceRule('api.delve.town', 'allow'), ...DEFAULT_POLICY.rules],
  }
  assert.ok(isServiceRule(approvedDelve.rules[0]))
  assert.equal(decide(approvedDelve, call('did:web:api.delve.town', 'town.delve.notification.listNotifications', false)).effect, 'allow')
  assert.equal(decide(approvedDelve, call('did:web:api.delve.town', 'town.delve.notification.updateSeen', true)).effect, 'allow')
  assert.equal(decide(approvedDelve, call('did:web:api.example.com', 'com.example.feed.getTimeline', false)).effect, 'approve')
  assert.equal(decide(approvedDelve, call('pds', 'app.bsky.actor.getPreferences', false)).effect, 'approve')

  // Older custom policies without an ai.languid.xrpc.call rule get it via withBuiltins; an explicit deny stays denied.
  const legacy = withBuiltins({ rules: [{ method: 'com.atproto.repo.getRecord', effect: 'allow' }] })
  assert.equal(decide(legacy, call('did:web:api.delve.town', 'town.delve.notification.listNotifications', false)).effect, 'approve')
  const denied = withBuiltins({ rules: [{ method: XRPC_CALL_METHOD, effect: 'deny' }] })
  assert.equal(decide(denied, call('did:web:api.delve.town', 'town.delve.notification.listNotifications', false)).effect, 'deny')

  // Narrowed Machine policies do not grant ai.languid.xrpc.call unless the Machine explicitly includes it.
  const machine = narrow(approvedDelve, [{ method: 'ai.languid.memory.*Block', effect: 'allow' }])
  assert.equal(visible(machine, XRPC_CALL_METHOD, { collection: false, service: true, repos: ['network'] }), false)
  assert.equal(decide(machine, call('did:web:api.delve.town', 'town.delve.notification.listNotifications', false)).effect, 'deny')

  // Hard floor holds even under { method: '*', effect: 'allow' }.
  const everything: Policy = { rules: [{ method: '*', effect: 'allow' }] }
  for (const forbidden of [
    'com.atproto.server.getServiceAuth',
    'com.atproto.server.createAppPassword',
    'com.atproto.server.deleteAccount',
    'com.atproto.admin.getAccountInfo',
    'com.atproto.identity.updateHandle',
    'com.atproto.space.getRecord',
    'com.atproto.temp.fetchLabels',
    'tools.ozone.moderation.emitEvent',
    'com.atproto.repo.createRecord',
    'com.atproto.repo.putRecord',
    'com.atproto.repo.deleteRecord',
    'com.atproto.repo.applyWrites',
    'ai.languid.approval.answer',
    'Ai.Languid.agent.run',
  ]) {
    const d = decide(everything, call('did:web:api.delve.town', forbidden, true))
    assert.equal(d.effect, 'deny', forbidden)
  }
  assert.equal(decide(everything, { method: XRPC_CALL_METHOD, repo: 'network', service: 'pds', write: false }).effect, 'deny', 'unnamed inner NSID refused')

  // parsePolicy round-trips service and xrpc fields and validates them.
  const parsed = parsePolicy({ rules: [{ method: XRPC_CALL_METHOD, service: 'did:web:api.delve.town', xrpc: 'town.delve.*', effect: 'allow' }] })
  assert.deepEqual(parsed.rules[0], { method: XRPC_CALL_METHOD, service: 'did:web:api.delve.town', xrpc: 'town.delve.*', effect: 'allow' })
  assert.throws(() => parsePolicy({ rules: [{ method: XRPC_CALL_METHOD, service: '', effect: 'allow' }] }), /service must be a non-empty string/)
  assert.throws(() => parsePolicy({ rules: [{ method: XRPC_CALL_METHOD, xrpc: '', effect: 'allow' }] }), /xrpc must be a non-empty string/)
})

test('resolveService and callAuthenticatedXrpc support PDS atproto-proxy, direct service-auth, array params, and block SSRF/redirects', async (t) => {
  const serviceDid = 'did:plc:abcdefghijklmnopqrstuvwx'
  const privateDid = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
  const selfDid = 'did:plc:cccccccccccccccccccccccc'
  const multiDid = 'did:plc:dddddddddddddddddddddddd'
  const bskyLikeDid = 'did:plc:eeeeeeeeeeeeeeeeeeeeeeee'

  const received: { where: 'pds' | 'appview'; method: string; url: string; auth?: string; proxy?: string; body?: string }[] = []
  let expiredOnce = true

  const appview = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    received.push({ where: 'appview', method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: body || undefined })
    if (req.url?.includes('redirect.me')) {
      res.writeHead(302, { location: 'https://evil.example/steal' })
      return res.end()
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, via: 'direct', gotAuth: req.headers.authorization }))
  })
  await new Promise<void>((r) => appview.listen(0, '127.0.0.1', r))
  const appviewOrigin = `http://127.0.0.1:${(appview.address() as net.AddressInfo).port}`

  const plc = http.createServer((req, res) => {
    const docs: Record<string, any> = {
      [`/${serviceDid}`]: { id: serviceDid, service: [{ id: '#bsky_appview', type: 'BskyAppView', serviceEndpoint: appviewOrigin }] },
      [`/${privateDid}`]: { id: privateDid, service: [{ id: '#svc', type: 'Evil', serviceEndpoint: 'https://169.254.169.254' }] },
      [`/${selfDid}`]: { id: selfDid, service: [{ id: '#languid', type: 'LanguidService', serviceEndpoint: appviewOrigin }] },
      // Like did:web:api.bsky.app: a notification service and an AppView.
      [`/${bskyLikeDid}`]: {
        id: bskyLikeDid,
        service: [
          { id: '#bsky_notif', type: 'BskyNotificationService', serviceEndpoint: appviewOrigin },
          { id: '#bsky_appview', type: 'BskyAppView', serviceEndpoint: appviewOrigin },
        ],
      },
      [`/${multiDid}`]: {
        id: multiDid,
        service: [
          { id: '#one', type: 'One', serviceEndpoint: appviewOrigin },
          { id: '#two', type: 'Two', serviceEndpoint: appviewOrigin },
        ],
      },
    }
    const doc = docs[req.url ?? '']
    res.writeHead(doc ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(doc ?? { error: 'NotFound' }))
  })
  await new Promise<void>((r) => plc.listen(0, '127.0.0.1', r))
  const plcOrigin = `http://127.0.0.1:${(plc.address() as net.AddressInfo).port}`

  const stubPds = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/xrpc/com.atproto.server.refreshSession') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ did: 'did:plc:agent1111111111111111111', handle: 'a.test', accessJwt: 'fresh-jwt', refreshJwt: 'refresh-2' }))
    }
    if (expiredOnce && req.headers.authorization === 'Bearer stale-jwt') {
      expiredOnce = false
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: 'ExpiredToken', message: 'token expired' }))
    }
    received.push({
      where: 'pds',
      method: req.method ?? '',
      url: req.url ?? '',
      auth: req.headers.authorization,
      proxy: req.headers['atproto-proxy'] as string | undefined,
      body: body || undefined,
    })
    if (url.pathname === '/xrpc/com.atproto.server.getServiceAuth') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ token: `svc-jwt:${url.searchParams.get('aud')}:${url.searchParams.get('lxm')}` }))
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, proxiedTo: req.headers['atproto-proxy'] ?? 'pds' }))
  })
  await new Promise<void>((r) => stubPds.listen(0, '127.0.0.1', r))
  const pdsOrigin = `http://127.0.0.1:${(stubPds.address() as net.AddressInfo).port}`

  const prevPlc = process.env.LANGUID_PLC
  process.env.LANGUID_PLC = plcOrigin
  t.after(() => {
    if (prevPlc === undefined) delete process.env.LANGUID_PLC
    else process.env.LANGUID_PLC = prevPlc
    appview.close()
    plc.close()
    stubPds.close()
  })

  const trusted = [pdsOrigin, plcOrigin, appviewOrigin]
  const session = new Session(pdsOrigin, { did: 'did:plc:agent1111111111111111111', handle: 'a.test', accessJwt: 'stale-jwt', refreshJwt: 'refresh-1' })

  // 1. Default proxy mode auto-selects the sole fragment, refreshes an expired PDS token, and encodes array params.
  const r1: any = await callAuthenticatedXrpc({
    session,
    localPds: pdsOrigin,
    nsid: 'town.delve.notification.listNotifications',
    target: parseServiceTarget(serviceDid),
    method: 'GET',
    params: { limit: 10, reasons: ['reply', 'mention'] },
    trusted,
  })
  assert.equal(r1.proxiedTo, `${serviceDid}#bsky_appview`)
  assert.equal(received[0].where, 'pds')
  assert.equal(received[0].auth, 'Bearer fresh-jwt')
  assert.equal(received[0].proxy, `${serviceDid}#bsky_appview`)
  assert.equal(received[0].url, '/xrpc/town.delve.notification.listNotifications?limit=10&reasons=reply&reasons=mention')

  // 2. Direct service-auth mode mints a token for (aud, lxm) on PDS and sends it directly to the AppView.
  const r2: any = await callAuthenticatedXrpc({
    session,
    localPds: pdsOrigin,
    nsid: 'town.delve.notification.updateSeen',
    target: parseServiceTarget(`${serviceDid}#bsky_appview`),
    method: 'POST',
    body: { seenAt: '2026-11-23T00:00:00Z' },
    auth: 'service-auth',
    trusted,
  })
  assert.equal(r2.via, 'direct')
  assert.equal(r2.gotAuth, `Bearer svc-jwt:${serviceDid}:town.delve.notification.updateSeen`)

  // 3. Direct service-auth refuses redirects so bearer tokens are never forwarded elsewhere.
  await assert.rejects(
    callAuthenticatedXrpc({
      session,
      localPds: pdsOrigin,
      nsid: 'town.delve.redirect.me',
      target: parseServiceTarget(serviceDid),
      method: 'GET',
      auth: 'service-auth',
      trusted,
    }),
    /redirect, which is not followed/,
  )

  // 4. auth: 'none' sends an unauthenticated GET directly (no Authorization header, no PDS call) and rejects POST/pds/self/redirects.
  const beforeNone = received.length
  const r3: any = await callAuthenticatedXrpc({
    session,
    localPds: pdsOrigin,
    nsid: 'app.bsky.feed.getPostThread',
    target: parseServiceTarget(serviceDid),
    method: 'GET',
    params: { uri: 'at://did:plc:abc/app.bsky.feed.post/123' },
    auth: 'none',
    trusted,
  })
  assert.equal(r3.via, 'direct')
  assert.equal(r3.gotAuth, undefined)
  assert.equal(received.length, beforeNone + 1, 'no PDS hop for auth: none')
  assert.equal(received[beforeNone].where, 'appview')
  assert.equal(received[beforeNone].auth, undefined)
  await assert.rejects(
    callAuthenticatedXrpc({
      session,
      localPds: pdsOrigin,
      nsid: 'town.delve.notification.updateSeen',
      target: parseServiceTarget(serviceDid),
      method: 'POST',
      body: { seenAt: '2026-11-23T00:00:00Z' },
      auth: 'none',
      trusted,
    }),
    /only supports GET queries/,
  )
  await assert.rejects(
    callAuthenticatedXrpc({
      session,
      localPds: pdsOrigin,
      nsid: 'com.atproto.sync.getRepoStatus',
      target: parseServiceTarget('pds'),
      method: 'GET',
      auth: 'none',
      trusted,
    }),
    /applies only to remote services/,
  )
  await assert.rejects(
    callAuthenticatedXrpc({
      session,
      localPds: pdsOrigin,
      nsid: 'app.bsky.actor.getProfile',
      target: parseServiceTarget('languid.ai'),
      method: 'GET',
      auth: 'none',
      selfOrigins: ['https://languid.ai'],
      trusted,
    }),
    /cannot call Languid itself/,
  )
  await assert.rejects(
    callAuthenticatedXrpc({
      session,
      localPds: pdsOrigin,
      nsid: 'town.delve.redirect.me',
      target: parseServiceTarget(serviceDid),
      method: 'GET',
      auth: 'none',
      trusted,
    }),
    /redirect, which is not followed/,
  )

  // 5. SSRF, self-origin, unknown fragment, and ambiguous fragment checks.
  await assert.rejects(resolveService(parseServiceTarget(privateDid) as any, pdsOrigin, { trusted: [pdsOrigin, plcOrigin] }), /private address/)
  await assert.rejects(resolveService(parseServiceTarget(selfDid) as any, pdsOrigin, { trusted, selfOrigins: [appviewOrigin] }), /cannot proxy calls to Languid itself/)
  await assert.rejects(resolveService(parseServiceTarget(`${serviceDid}#wrong`) as any, pdsOrigin, { trusted }), /available: #bsky_appview/)
  await assert.rejects(resolveService(parseServiceTarget(multiDid) as any, pdsOrigin, { trusted }), /multiple services \(#one, #two\)/)
  assert.equal((await resolveService(parseServiceTarget(bskyLikeDid) as never, pdsOrigin, { trusted })).fragment, '#bsky_appview')
})

test('agents authenticate to PDS-native endpoints and real service-auth end to end, with one-click service approval in chat, Pi stream, and settings', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-xrpc-auth-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `own${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const entry = await createAgent(state, `xa${sfx}`, { model: { provider: model.provider, model: model.id } })
  const models = createModels()
  models.setProvider(faux.provider)

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const alice = { handle: state.owner!.handle, did: state.owner!.did }
  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => (handles.set(st, handle), new URL(`https://pds.invalid/oauth/authorize?state=${st}`)),
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      if (handles.get(st) !== alice.handle) throw new Error('unknown state')
      return { did: alice.did, state: st }
    },
    act: async () => { throw new Error('not used') },
    forget: async () => {},
  }

  const prevPlc = process.env.LANGUID_PLC
  process.env.LANGUID_PLC = process.env.LANGUID_PLC || 'http://127.0.0.1:2582'
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, wakeups: false, discord: false, log: () => {} })
  await svc.listen()
  t.after(async () => {
    if (prevPlc === undefined) delete process.env.LANGUID_PLC
    else process.env.LANGUID_PLC = prevPlc
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)

  // 1. Real PDS com.atproto.server.getServiceAuth produces a valid JWT signed by the agent's #atproto key.
  const session = await agentSession(state, entry)
  const verifier = new ServiceAuth({
    did: 'did:web:languid.ai',
    resolveKey: async (did) => {
      const data: any = await (await fetch(`${process.env.LANGUID_PLC}/${did}/data`)).json()
      return String(data?.verificationMethods?.atproto ?? '').replace(/^did:key:/, '') || undefined
    },
  })
  const { token: jwt } = await session.call<{ token: string }>('com.atproto.server.getServiceAuth', {
    params: { aud: 'did:web:languid.ai', lxm: 'ai.languid.agent.run' },
  })
  assert.equal(await verifier.verify(jwt, 'ai.languid.agent.run'), entry.agent.did)

  // 2. In a run, two PDS calls in one script ask on the first call; "Always allow" approves the service
  //    once so the second call in the same script runs immediately without asking.
  faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall('xrpc', {
          call_intention: 'Check repo status and blobs on PDS',
          code: `
            const status = await tools.ai_languid_xrpc_call({ nsid: 'com.atproto.sync.getRepoStatus', params: { did: '${entry.agent.did}' } })
            const again = await tools.ai_languid_xrpc_call({ nsid: 'com.atproto.sync.getRepoStatus', params: { did: '${entry.agent.did}' } })
            return { did: status.did, active: status.active, again: again.active }`,
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxText('Status checked.')]),
  ])

  const started = await client.run('check pds status', { approval: 'ask' })
  // Wait for the approval request to appear.
  const approval: any = await waitFor(async () => (await client.listApprovals(started.thread))[0], { label: 'the approval request' })
  assert.ok(approval, 'expected an approval request for unapproved service "pds"')
  assert.equal(approval.tool, XRPC_CALL_METHOD)
  assert.deepEqual(approval.always, { xrpc: 'com.atproto.sync.getRepoStatus' })

  const ans: any = await client.answerApproval(approval.uri, true, { always: true })
  assert.deepEqual(ans.rule, { tool: XRPC_CALL_METHOD, xrpc: 'com.atproto.sync.getRepoStatus' })

  // Wait for the run to finish: the second call in the same script should NOT ask!
  const status = await waitFor(async () => {
    const s = await client.getRun(started.run)
    return s.status !== 'running' && s
  }, { label: 'the run to finish' })
  assert.equal(status.status, 'done')
  const toolResult = status.events.find((e: any) => e.type === 'tool_result') as any
  assert.equal(toolResult.isError, false, toolResult.output)
  assert.deepEqual(JSON.parse(toolResult.output), { did: entry.agent.did, active: true, again: true })
  assert.equal(status.events.filter((e: { type: string }) => e.type === 'approval').length, 1, 'only asked once for the method')

  // 3. Settings page renders Authenticated services and supports adding & removing a service rule.
  const loginStart = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: alice.handle }),
  })
  const st = new URL(loginStart.headers.get('location')!).searchParams.get('state')!
  const flow = loginStart.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]

  const addService = await fetch(`${url}/agents/${entry.name}/settings`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'service-add', service: 'api.delve.town', effect: 'allow' }),
  })
  assert.equal(addService.status, 303)
  // Services, methods, sites and writes are on Settings → Permissions → More rules (/settings/rules).
  assert.match(addService.headers.get('location')!, /^\/agents\/[^/]+\/settings\/rules\?done=/, 'a rule saves back to More rules')
  const settingsHtml = await (await fetch(`${url}/agents/${entry.name}/settings/rules`, { headers: { cookie } })).text()
  assert.ok(settingsHtml.includes('id="services"'))
  assert.ok(settingsHtml.includes('api.delve.town'))
  assert.ok(settingsHtml.includes('did:web:api.delve.town'))

  const perms = await client.getPermissions()
  assert.ok(perms.policy.rules.some((r) => isServiceRule(r) && r.service === 'did:web:api.delve.town' && r.effect === 'allow'))
  assert.ok(perms.policy.rules.some((r) => isXrpcRule(r) && r.xrpc === 'com.atproto.sync.getRepoStatus' && r.effect === 'allow'))
  // Legacy whole-service rules still show, marked, so they can be removed.
  assert.ok(settingsHtml.includes('every method'))

  // Add and remove a method rule (and a namespace) from settings.
  const addMethod = await fetch(`${url}/agents/${entry.name}/settings`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'method-add', nsid: 'app.bsky.feed.*', effect: 'allow' }),
  })
  assert.equal(addMethod.status, 303)
  const nsRule = (await client.getPermissions()).policy.rules.find((r) => isXrpcRule(r) && r.xrpc === 'app.bsky.feed.*')
  assert.ok(nsRule)
  assert.match(await (await fetch(`${url}/agents/${entry.name}/settings/rules`, { headers: { cookie } })).text(), /<code>app\.bsky\.feed\.\*<\/code>/)
  const removeMethod = await fetch(`${url}/agents/${entry.name}/settings`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'method-remove', rule: JSON.stringify(nsRule) }),
  })
  assert.equal(removeMethod.status, 303)
  assert.ok(!(await client.getPermissions()).policy.rules.some((r) => isXrpcRule(r) && r.xrpc === 'app.bsky.feed.*'))

  // The list of abilities (abilities.ts): one form, a row per thing the agent can do; only changed rows are written.
  const listed = await (await fetch(`${url}/agents/${entry.name}/settings/permissions`, { headers: { cookie } })).text()
  assert.match(listed, /id="abilities"/)
  assert.match(listed, /name="ab:bluesky-read" value="always" checked/)
  assert.match(listed, /name="approval" value="auto" checked/, 'never chosen, with credit: Auto')
  const saveList = await fetch(`${url}/agents/${entry.name}/settings`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'abilities', 'ab:bluesky-read': 'always', 'ab:bluesky-post': 'always', 'ab:bluesky-like': 'always', 'ab:bluesky-chat': 'never', approval: 'ask' }),
  })
  assert.equal(saveList.status, 303)
  const after = (await client.getPermissions()).policy.rules
  assert.ok(after.some((r) => r.collection === 'app.bsky.feed.like' && r.repo === 'network' && r.effect === 'allow'))
  assert.ok(after.some((r) => r.xrpc === 'chat.bsky.*' && r.effect === 'deny'))
  assert.equal(after.filter((r) => r.xrpc === 'app.bsky.*').length, 1, 'an unchanged row writes nothing new')
  const relisted = await (await fetch(`${url}/agents/${entry.name}/settings/permissions`, { headers: { cookie } })).text()
  assert.match(relisted, /name="ab:bluesky-post" value="always" checked/)
  assert.match(relisted, /name="ab:bluesky-chat" value="never" checked/)
  assert.match(relisted, /name="approval" value="ask" checked/, 'a choice of Ask first is saved, not left to the default')
  // Its rows don't show again under More rules.
  const rules = await (await fetch(`${url}/agents/${entry.name}/settings/rules`, { headers: { cookie } })).text()
  assert.ok(rules.includes('id="writes"'))
  assert.doesNotMatch(rules.slice(rules.indexOf('id="writes"')), /<code>app\.bsky\.feed\.like<\/code><span class="tag/)

  // Remove the Delvetown rule via settings.
  const delRule = perms.policy.rules.find((r) => isServiceRule(r) && r.service === 'did:web:api.delve.town')!
  const removeService = await fetch(`${url}/agents/${entry.name}/settings`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'service-remove', rule: JSON.stringify(delRule) }),
  })
  assert.equal(removeService.status, 303)
  assert.ok(!(await client.getPermissions()).policy.rules.some((r) => isServiceRule(r) && r.service === 'did:web:api.delve.town'))

  // 4. Pi streamTool also offers always.service and persists the rule when answered with always: true.
  // First reset policy to default so "pds" asks again.
  await client.setPolicy(null)
  const piThread = await client.createThread('pi-stream')
  const callId = 'pi_call_1'
  const rec = await client.recordMessage(piThread, {
    role: 'assistant',
    content: [
      fauxToolCall('xrpc', {
        call_intention: 'Check repo status via Pi stream',
        code: `return await tools.ai_languid_xrpc_call({ nsid: 'com.atproto.sync.getRepoStatus', params: { did: '${entry.agent.did}' } })`,
      }, { id: callId }),
    ],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'toolUse',
    timestamp: Date.now(),
  })
  const ref = rec.calls?.[0]?.ref
  assert.ok(ref)
  let askedQuestion: any
  const streamed = await client.streamTool(callId, ref!, async (q) => {
    askedQuestion = q
    return { approved: true, always: true }
  })
  assert.equal(streamed.isError, false, streamed.output)
  assert.deepEqual(askedQuestion?.always, { xrpc: 'com.atproto.sync.getRepoStatus' })
  assert.ok((await client.getPermissions()).policy.rules.some((r) => isXrpcRule(r) && r.xrpc === 'com.atproto.sync.getRepoStatus' && r.effect === 'allow'))

  // 5. A web page no search found and nobody sent: pi is offered Always allow for its site, and the owner's answer puts
  // the site on the agent's list (Settings → Permissions → More rules, Sites).
  const fetchId = 'pi_call_2'
  const fetchRec = await client.recordMessage(piThread, {
    role: 'assistant',
    content: [fauxToolCall('web_fetch', { call_intention: 'Read the releases', url: 'https://releases.invalid/acme/widget?tab=latest' }, { id: fetchId })],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'toolUse',
    timestamp: Date.now(),
  })
  let fetchQuestion: { always?: unknown } | undefined
  await client.streamTool(fetchId, fetchRec.calls![0].ref!, async (q) => {
    fetchQuestion = q
    return { approved: true, always: true }
  })
  assert.deepEqual(fetchQuestion?.always, { domain: 'releases.invalid' })
  const sites = await (await fetch(`${url}/agents/${encodeURIComponent(entry.name)}/settings/rules`, { headers: { cookie } })).text()
  assert.match(sites, /<code>releases\.invalid<\/code>/)
  saveState(loadState()) // keep state clean
})
