// Eval trials and episode replays on job workers (src/remote-jobs.ts, src/job-worker.ts, src/memory-space.ts):
// lease tokens, the trial's in-memory space refusing anything outside it, a trial end to end through a worker
// over HTTP, and replays.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createAssistantMessageEventStream, createModels, type AssistantMessage, type Models } from '@earendil-works/pi-ai'
import { scaled } from './wait.ts'
process.env.LANGUID_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), 'languid-jobs-'))
const { JobRefused, jobRequest, readLease, RemoteJobs, signLease } = await import('../src/remote-jobs.ts')
const { MemorySpace } = await import('../src/memory-space.ts')
const { workJobs, runScoreJob } = await import('../src/job-worker.ts')
const { smokeHost, smokePayload, SMOKE_MODEL, SMOKE_SPACE } = await import('../src/job-smoke.ts')
const { remoteTrial, trialOutcomeOf } = await import('../src/evals.ts')
const { remoteEpisodes, episodeResultOf } = await import('../src/train-eval.ts')
const { mintWorkerToken, workerTokenValid } = await import('../src/worker-token.ts')

const SECRET = 'job-secret'
const noSpawn = async () => undefined

test('a lease token holds only with its secret, unchanged and before its expiry', () => {
  const t = signLease(SECRET, { j: 'job1', a: 'scout', s: 'at://x/space/y/z', e: 2_000 })
  assert.deepEqual(readLease(SECRET, t, 1_000), { j: 'job1', a: 'scout', s: 'at://x/space/y/z', e: 2_000 })
  assert.equal(readLease(SECRET, t, 2_000), undefined, 'expired')
  assert.equal(readLease('other', t, 1_000), undefined, 'another secret')
  const [body, mac] = t.split('.')
  const forged = Buffer.from(JSON.stringify({ j: 'job2', a: 'scout', s: 'at://x/space/y/z', e: 2_000 })).toString('base64url')
  assert.equal(readLease(SECRET, `${forged}.${mac}`, 1_000), undefined, 'claims changed')
  assert.equal(readLease(SECRET, `${body}.${mac}.x`, 1_000), undefined)
  assert.equal(readLease(SECRET, 'garbage', 1_000), undefined)
})

test('a token works only for its own leased job, and dies with the lease', async () => {
  let now = 1_000_000
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET, now: () => now, leaseMs: 60_000, claimWaitMs: 60_000 })
  const reads: string[] = []
  const done = jobs.submit('trial', { n: 1 }, { agent: 'scout', space: 'at://o/space/a/scout.eval.1', read: async (nsid) => (reads.push(nsid), { ok: true }) })
  const other = jobs.submit('trial', { n: 2 }, { agent: 'void', space: 'at://o/space/a/void.eval.1' })
  const a = await jobs.claim('w1', ['trial'], 0)
  const b = await jobs.claim('w1', ['trial'], 0)
  assert.ok(a && b && a.token !== b.token)
  assert.deepEqual(await jobs.call(a.token, { op: 'read', args: { nsid: 'com.atproto.repo.getRecord', params: {} } }), { result: { ok: true } })
  // The other job has no reader; and no token reads with another's claims.
  assert.match((await jobs.call(b.token, { op: 'read', args: { nsid: 'com.atproto.repo.getRecord' } })).error ?? '', /reads nothing/)
  // Space reads (the agent's real space or any other) and service methods are never answered.
  for (const nsid of ['com.atproto.space.getRecord', 'com.atproto.server.getSession', 'ai.languid.agent.list']) {
    assert.match((await jobs.call(a.token, { op: 'read', args: { nsid } })).error ?? '', /can't read/)
  }
  assert.deepEqual(reads, ['com.atproto.repo.getRecord'])
  assert.equal(jobs.complete(a.token, { result: 1 }), true)
  assert.deepEqual(await done, { result: 1 })
  await assert.rejects(jobs.call(a.token, { op: 'read', args: {} }), (e) => e instanceof JobRefused && e.status === 409)
  assert.equal(jobs.complete(a.token, {}), false, 'a finished job takes no second result')
  // Past the lease: the job runs here, and its token is refused.
  now += 61_000
  await assert.rejects(jobs.call(b.token, { op: 'read', args: {} }), (e) => e instanceof JobRefused && e.status === 401)
  await assert.rejects(jobs.call('nonsense', { op: 'read', args: {} }), (e) => e instanceof JobRefused && e.status === 401)
  const [status] = await jobRequest(jobs, 'complete', { token: b.token, result: {} })
  assert.equal(status, 409)
  assert.equal(await Promise.race([other, new Promise((r) => setTimeout(() => r('pending'), 50))]), 'pending')
})

test('a model call from a worker uses the service model and never the worker credentials or endpoint', async () => {
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET })
  const seen: { model: unknown; options: Record<string, unknown> }[] = []
  const models = {
    getModel: (provider: string, id: string) => (provider === 'smoke' && id === 'smoke-1' ? SMOKE_MODEL : undefined),
    streamSimple: (model: unknown, _c: unknown, options: Record<string, unknown>) => {
      seen.push({ model, options })
      const s = createAssistantMessageEventStream()
      const message = { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stopReason: 'stop', usage: {}, timestamp: 0 } as unknown as AssistantMessage
      queueMicrotask(() => {
        s.push({ type: 'done', reason: 'stop', message })
        s.end()
      })
      return s
    },
  } as unknown as Models
  const done = jobs.submit('trial', {}, { agent: 'scout', space: 's', models })
  const c = (await jobs.claim('w', ['trial'], 0))!
  const r = await jobs.call(c.token, { op: 'model', args: { model: { ...SMOKE_MODEL, baseUrl: 'https://evil.example' }, context: { messages: [] }, options: { apiKey: 'stolen?', headers: { x: 1 }, baseUrl: 'https://evil.example', maxTokens: 10, languidRemoteOk: 'soon' } } })
  assert.equal((r.result as AssistantMessage).content[0].type, 'text')
  assert.equal(seen[0].model, SMOKE_MODEL, "the service's own model object")
  assert.deepEqual(seen[0].options, { maxTokens: 10, languidRemoteOk: 'soon' })
  assert.match((await jobs.call(c.token, { op: 'model', args: { model: { provider: 'other', id: 'x' } } })).error ?? '', /unknown model/)
  jobs.complete(c.token, null)
  await done
})

test("a trial's in-memory space refuses writes and reads outside it", async () => {
  const s = new MemorySpace({ did: 'did:plc:a', space: SMOKE_SPACE, records: [], read: async () => ({ read: true }) })
  await s.call('com.atproto.space.putRecord', { body: { space: SMOKE_SPACE, repo: 'did:plc:a', collection: 'x.y.z', rkey: 'k', record: { a: 1 } } })
  await assert.rejects(s.call('com.atproto.space.putRecord', { body: { space: 'at://did:plc:o/space/ai.languid.space.agent/real', repo: 'did:plc:a', collection: 'x.y.z', rkey: 'k', record: {} } }), /only its own space/)
  await assert.rejects(s.call('com.atproto.space.getRecord', { params: { space: 'at://did:plc:o/space/ai.languid.space.agent/real', repo: 'did:plc:a', collection: 'x.y.z', rkey: 'k' } }), /only its own space/)
  await assert.rejects(s.call('com.atproto.repo.createRecord', { body: { repo: 'did:plc:a', collection: 'app.bsky.feed.post', record: { text: 'hi' } } }), /writes outside the trial/)
  await assert.rejects(s.call('com.atproto.space.deleteSpace', { body: { space: SMOKE_SPACE } }), /writes outside the trial/)
  await assert.rejects(s.upload('com.atproto.sync.uploadAnything', new Uint8Array([1]), 'x/y'))
  assert.deepEqual(await s.call('com.atproto.repo.getRecord', { params: { repo: 'did:plc:b' } }), { read: true })
  // CIDs change with the value and stay with it.
  const one = await s.call('com.atproto.space.getRecord', { params: { space: SMOKE_SPACE, repo: 'did:plc:a', collection: 'x.y.z', rkey: 'k' } })
  await s.call('com.atproto.space.applyWrites', { body: { space: SMOKE_SPACE, repo: 'did:plc:a', writes: [{ $type: 'com.atproto.space.applyWrites#update', collection: 'x.y.z', rkey: 'k', value: { a: 2 } }] } })
  const two = await s.call('com.atproto.space.getRecord', { params: { space: SMOKE_SPACE, repo: 'did:plc:a', collection: 'x.y.z', rkey: 'k' } })
  assert.notEqual(one.cid, two.cid)
  await assert.rejects(s.call('com.atproto.space.applyWrites', { body: { space: SMOKE_SPACE, writes: [{ $type: 'com.atproto.space.applyWrites#create', collection: 'x.y.z', rkey: 'k', value: {} }] } }), /exists/)
})

test('a trial runs on a worker over HTTP, its model calls answered here, and only the outcome comes back', async () => {
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET })
  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (!workerTokenValid(req.headers.authorization, SECRET, 'job')) return send(401, {})
    let body = ''
    for await (const c of req) body += c
    const [status, out] = await jobRequest(jobs, String(req.url).replace('/xrpc/ai.languid.job.', ''), JSON.parse(body))
    send(status, out)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    // The service's side: its models answer as the stand-in host would.
    const stand = smokeHost()
    const base = createModels()
    const models = new Proxy(base, {
      get(t, prop) {
        if (prop === 'getModel') return (p: string, id: string) => (p === SMOKE_MODEL.provider && id === SMOKE_MODEL.id ? SMOKE_MODEL : t.getModel(p as never, id as never))
        if (prop === 'streamSimple')
          return (model: { provider: string; id: string }) => {
            const s = createAssistantMessageEventStream()
            void stand.call('model', { model }).then((message) => {
              s.push({ type: 'done', reason: (message as AssistantMessage).stopReason as 'stop', message: message as AssistantMessage })
              s.end()
            })
            return s
          }
        return Reflect.get(t, prop, t)
      },
    }) as Models
    const p = smokePayload()
    const worker = workJobs({ host, secret: mintWorkerToken(SECRET, 'job'), idleMs: 300, log: () => undefined })
    const outcome = await remoteTrial(jobs, {
      state: { pds: p.pds, agents: {}, runners: {} } as never,
      entry: { ...p.entry, space: 'at://did:plc:smokeowner/space/ai.languid.space.agent/smoke', agent: { ...p.entry.agent, password: 'secret-password' } },
      key: 'k1',
      listed: p.records.map((r) => ({ ...r, uri: '', cid: '' })),
      c: p.case,
      models: models as never,
      model: 'smoke/smoke-1',
      ownModel: 'smoke/smoke-1',
      untrustedScripts: false,
      overrideModel: false,
      agent: { did: 'did:plc:smokeagent', call: async () => ({}) } as never,
      slowDown: () => undefined,
    })
    assert.ok(outcome)
    assert.equal(outcome.status, 'completed', outcome.error ?? '')
    assert.equal(outcome.passed, true, JSON.stringify(outcome.checks))
    assert.equal(stand.seen.length, 2, 'both model calls were made here')
    assert.ok(outcome.transcript?.length)
    assert.equal(await worker, 1)
    assert.equal(jobs.status().remote, 1)
  } finally {
    server.close()
  }
})

test('the payload never carries the agent password, and a bad outcome is an error outcome', async () => {
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET })
  const p = smokePayload()
  const going = remoteTrial(jobs, {
    state: { pds: p.pds } as never,
    entry: { ...p.entry, agent: { ...p.entry.agent, password: 'hunter2' }, authority: { did: 'did:plc:auth', handle: 'a', password: 'authpw' } },
    key: 'k2',
    listed: p.records.map((r) => ({ ...r, uri: '', cid: '' })),
    c: p.case,
    models: { getModel: () => SMOKE_MODEL } as never,
    model: 'smoke/smoke-1',
    ownModel: 'smoke/smoke-1',
    untrustedScripts: false,
    overrideModel: false,
    agent: {} as never,
    slowDown: () => undefined,
  })
  const c = (await jobs.claim('w', ['trial'], 1000))!
  const wire = JSON.stringify(c.job)
  assert.doesNotMatch(wire, /hunter2|authpw/)
  assert.match(wire, /smoke\.eval\.k2/, 'the trial has a space of its own')
  jobs.complete(c.token, { status: 'completed', passed: 'yes' })
  assert.equal((await going)?.status, 'error')
  assert.equal(trialOutcomeOf({ status: 'completed', passed: true, checks: [], usage: {} }).status, 'completed')
})

test('an unclaimed job runs here, and a failed spawn sends jobs here at once', async (t) => {
  // The queue's timers don't hold the process open (the server does): this test does.
  const keep = setInterval(() => undefined, 1000)
  t.after(() => clearInterval(keep))
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET, claimWaitMs: 20 })
  assert.equal(await jobs.submit('score', {}, { agent: 'a', space: 's' }), undefined)
  const failing = new RemoteJobs({ spawn: async () => Promise.reject(new Error('no modal')), secret: SECRET, claimWaitMs: 5_000 })
  assert.equal(await failing.submit('score', {}, { agent: 'a', space: 's' }), undefined)
  assert.equal(failing.available(), false)
})

test('an episode replays on a worker: steps and the judge answered here', async (t) => {
  const keep = setInterval(() => undefined, 1000)
  t.after(() => clearInterval(keep))
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET })
  const episode = { id: 'e1', kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'colibri', context: 'c', messages: [{ role: 'user', text: 'hi' }], maxSends: 1, maxSteps: 4, holdout: true } as never
  const asked: string[][] = []
  const models = {
    getModel: () => SMOKE_MODEL,
    streamSimple: () => {
      const s = createAssistantMessageEventStream()
      const message = { role: 'assistant', content: [{ type: 'text', text: 'hello there' }], stopReason: 'stop', usage: { cost: { total: 0.001 } }, timestamp: 0 } as unknown as AssistantMessage
      queueMicrotask(() => {
        s.push({ type: 'done', reason: 'stop', message })
        s.end()
      })
      return s
    },
  }
  const judge = { askAll: async (q: string[]) => (asked.push(q), q.map(() => 'yes' as const)) }
  const run = remoteEpisodes(jobs, { agent: 'scout', space: 's', models: models as never, spec: 'smoke/smoke-1', checks: { judge, criteria: [{ name: 'kind', question: 'Is it kind?' }] } })!
  const going = run(episode, { system: 'be brief', tools: [] })
  const c = (await jobs.claim('w', ['score'], 1000))!
  const call = async (op: string, args: unknown) => {
    const r = await jobs.call(c.token, { op, args })
    if (r.error) throw new Error(r.error)
    return r.result
  }
  const result = await runScoreJob(c.job.payload as never, call)
  jobs.complete(c.token, result)
  const r = await going
  assert.equal(r?.end, 'ended')
  assert.equal(r?.passed, true, JSON.stringify(r))
  assert.deepEqual(asked, [['Is it kind?']])
  assert.equal(episodeResultOf({ nope: 1 }, episode).end, 'error')
})

test("a trainer's rollout is scored on a worker: the replay there, the judge's questions here", async (t) => {
  const keep = setInterval(() => undefined, 1000)
  t.after(() => clearInterval(keep))
  const { runReplyJob } = await import('../src/job-worker.ts')
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET })
  const asked: string[][] = []
  const episode = { id: 'e2', kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'colibri', context: 'c', messages: [{ role: 'user', text: 'hi' }], maxSends: 1, maxSteps: 4, holdout: false } as never
  const going = jobs.submit(
    'reply',
    { episode, context: { system: 's', tools: [] }, steps: [{ text: 'hello', calls: [] }], criteria: [{ name: 'kind', question: 'Is it kind?' }], judge: true },
    { agent: 'void', space: 's', askAll: async (q) => (asked.push(q), q.map(() => 'no')) },
    undefined,
    { claimWaitMs: 5_000 },
  )
  const c = (await jobs.claim('w', ['reply'], 1000))!
  assert.equal(c.job.kind, 'reply')
  const result = await runReplyJob(c.job.payload as never, async (op, args) => {
    const r = await jobs.call(c.token, { op, args })
    if (r.error) throw new Error(r.error)
    return r.result
  })
  jobs.complete(c.token, result)
  const r = episodeResultOf(await going, episode)
  assert.equal(r.end, 'ended')
  assert.deepEqual(asked, [['Is it kind?']])
  assert.ok(r.checks.some((k) => k.name === 'kind' && !k.passed), JSON.stringify(r.checks))
})

test('a worker busy with trials still takes rewards, and a reward waits only its own claim time', async (t) => {
  const keep = setInterval(() => undefined, 1000)
  t.after(() => clearInterval(keep))
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET, claimWaitMs: 60_000 })
  for (let i = 0; i < 3; i++) void jobs.submit('trial', { i }, { agent: 'a', space: 's' })
  for (let i = 0; i < 3; i++) assert.equal((await jobs.claim('w', ['trial', 'reply'], 0))?.job.kind, 'trial')
  // Its trial room is full: it asks only for light kinds, and gets the reward.
  void jobs.submit('trial', { i: 4 }, { agent: 'a', space: 's' })
  void jobs.submit('reply', {}, { agent: 'a', space: 's' })
  assert.equal((await jobs.claim('w', ['reply', 'score'], 0))?.job.kind, 'reply')
  const started = Date.now()
  assert.equal(await jobs.submit('reply', {}, { agent: 'a', space: 's' }, undefined, { claimWaitMs: 30 }), undefined)
  assert.ok(Date.now() - started < scaled(5_000))
})

test('a worker from another commit gets no job and is told to stop', async () => {
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET, version: 'new' })
  void jobs.submit('trial', {}, { agent: 'a', space: 's' })
  assert.deepEqual(await jobRequest(jobs, 'claim', { worker: 'old', version: 'old', kinds: ['trial'] }), [200, { stop: true }])
  const [, fresh] = await jobRequest(jobs, 'claim', { worker: 'cur', version: 'new', kinds: ['trial'] })
  assert.ok((fresh as { token?: string }).token)
  const stopped = await workJobs({ host: '', secret: SECRET, post: async () => ({ stop: true }), log: () => undefined })
  assert.equal(stopped, 0)
})

test('evals are just evals: a trial here runs in memory, posts nothing, and no trial runs with a real session', async (t) => {
  const keep = setInterval(() => undefined, 1000)
  t.after(() => clearInterval(keep))
  const { memoryTrial, runTrial, TRIAL_NOT_IN_MEMORY } = await import('../src/evals.ts')
  const { methodByNsid } = await import('../src/methods.ts')
  const { Harness } = await import('../src/harness.ts')
  const p = smokePayload()
  // The agent's real session: every call it gets is recorded. A trial may only read through it, by GET.
  const real: { nsid: string; opts: Record<string, unknown> }[] = []
  const agent = { did: p.entry.agent.did, call: async (nsid: string, opts: Record<string, unknown>) => (real.push({ nsid, opts }), {}), upload: async () => ({}), download: async () => ({}) }
  const stand = smokeHost()
  const models = {
    getModel: (prov: string, id: string) => (prov === SMOKE_MODEL.provider && id === SMOKE_MODEL.id ? SMOKE_MODEL : undefined),
    streamSimple: (model: { provider: string; id: string }) => {
      const s = createAssistantMessageEventStream()
      void stand.call('model', { model }).then((message) => (s.push({ type: 'done', reason: 'stop', message: message as AssistantMessage }), s.end()))
      return s
    },
  }
  // Its policy allows Bluesky posts outright: the trial still can't make one.
  const records = p.records.map((r) => (r.collection === 'ai.languid.agent.config' ? { ...r, value: { ...r.value, policy: { rules: [{ method: 'com.atproto.repo.createRecord', effect: 'allow' }] } } } : r))
  const out = await memoryTrial({
    state: { pds: p.pds } as never,
    entry: { ...p.entry, space: 'at://did:plc:smokeowner/space/ai.languid.space.agent/smoke', agent: { ...p.entry.agent, password: 'real-password' } },
    key: 'k3',
    listed: records.map((r) => ({ ...r, uri: '', cid: '' })),
    c: p.case,
    models: models as never,
    model: 'smoke/smoke-1',
    ownModel: 'smoke/smoke-1',
    untrustedScripts: false,
    overrideModel: false,
    agent: agent as never,
    slowDown: () => undefined,
  })
  assert.equal(out.status, 'completed', out.error ?? '')
  assert.ok(real.every((c) => c.opts.method === 'GET' && c.opts.body === undefined), JSON.stringify(real))
  // The same in-memory store, asked to post to the agent's public repo: refused, nothing sent anywhere.
  const space = new MemorySpace({ did: p.entry.agent.did, space: SMOKE_SPACE, records, read: async () => ({}) })
  const h = new Harness({ pds: p.pds, agents: {}, runners: {} } as never, p.entry, space, models as never)
  await h.load()
  const post = methodByNsid.get('com.atproto.repo.createRecord')!
  await assert.rejects(post.run({ repo: p.entry.agent.did, collection: 'app.bsky.feed.post', record: { text: 'leak' } }, { store: h, allowed: () => true }), /writes outside the trial/)
  // A harness with a real session is no trial.
  const realHarness = new Harness({ pds: p.pds, agents: {}, runners: {} } as never, p.entry, agent as never, models as never)
  const saved = process.env.FLY_APP_NAME
  try {
    await assert.rejects(runTrial(realHarness, p.case), new RegExp(TRIAL_NOT_IN_MEMORY))
    process.env.FLY_APP_NAME = 'languid-nimbus'
    process.env.LANGUID_TRIALS = 'on'
    await assert.rejects(runTrial(realHarness, p.case, { realSpace: true }), new RegExp(TRIAL_NOT_IN_MEMORY), 'never on the hosted service')
  } finally {
    if (saved === undefined) delete process.env.FLY_APP_NAME
    else process.env.FLY_APP_NAME = saved
    delete process.env.LANGUID_TRIALS
  }
})

test('a trial reads only queries, and a worker without a commit gets no jobs from a service that has one', async () => {
  const { trialReadAllowed } = await import('../src/remote-jobs.ts')
  for (const ok of ['com.atproto.repo.getRecord', 'com.atproto.repo.listRecords', 'app.bsky.feed.getPostThread', 'com.atproto.identity.resolveHandle', 'app.bsky.actor.searchActors']) assert.ok(trialReadAllowed(ok), ok)
  for (const no of ['com.atproto.repo.createRecord', 'com.atproto.repo.applyWrites', 'app.bsky.feed.post', 'com.atproto.space.getRecord', 'com.atproto.server.getServiceAuth', 'ai.languid.agent.list', 'chat.bsky.convo.getConvo', 'app.bsky.notification.updateSeen']) assert.ok(!trialReadAllowed(no), no)
  const jobs = new RemoteJobs({ spawn: noSpawn, secret: SECRET, version: 'new' })
  assert.deepEqual(await jobRequest(jobs, 'claim', { worker: 'old', kinds: ['trial'] }), [200, { stop: true }])
})

test('a web fetch goes only to a worker already polling, and keeps the service guard there', async (t) => {
  const keep = setInterval(() => undefined, 1000)
  t.after(() => clearInterval(keep))
  const { runFetchJob } = await import('../src/job-worker.ts')
  let spawns = 0
  const jobs = new RemoteJobs({ spawn: async () => void spawns++, secret: SECRET })
  // Nobody polling: here at once, and a worker starts for the next one.
  assert.equal(await jobs.submit('fetch', { url: 'https://example.com', maxChars: 100 }, { agent: '(web)', space: '' }, undefined, { warmOnly: true }), undefined)
  assert.equal(spawns, 1)
  // A worker polling: it takes the fetch.
  const claim = jobs.claim('w', ['fetch'], 2000)
  await new Promise((r) => setTimeout(r, 10))
  const going = jobs.submit('fetch', { url: 'http://127.0.0.1/', maxChars: 100 }, { agent: '(web)', space: '' }, undefined, { warmOnly: true })
  const c = (await claim)!
  assert.equal(c.job.kind, 'fetch')
  const result = await runFetchJob(c.job.payload as never)
  assert.ok('refused' in result, JSON.stringify(result))
  jobs.complete(c.token, result)
  assert.deepEqual(await going, result)
})
