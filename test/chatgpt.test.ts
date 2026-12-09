import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Api, AssistantMessage, CredentialStore, Model } from '@earendil-works/pi-ai'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { ChatGPTConnections, CODEX, withOwnerChatGPT } from '../src/chatgpt.ts'
import { hashToken } from '../src/hub.ts'
import { meteredModels } from '../src/owners.ts'
import { createService } from '../src/server.ts'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const codex = { provider: CODEX, id: 'test-codex', cost: { input: 1, output: 1 } }
const api = { provider: 'openrouter', id: 'test-api' }
function fakeRuntime() {
  let connected = false
  let succeed: () => void = () => {}
  let fail: (e: Error) => void = () => {}
  let logins = 0
  const runtime = {
    listCredentials: async () => connected ? [{ providerId: CODEX, type: 'oauth' }] : [],
    getAvailable: async () => connected ? [codex] : [],
    getAuth: async () => connected ? { auth: { apiKey: 'OWNER_SECRET' } } : undefined,
    streamSimple: () => 'owner stream',
    logout: async () => { connected = false },
    login: async (provider: string, type: string, interaction: any) => {
      logins++
      assert.equal(provider, CODEX)
      assert.equal(type, 'oauth')
      assert.equal(await interaction.prompt({ type: 'select', options: [{ id: 'device_code' }] }), 'device_code')
      interaction.notify({ type: 'device_code', userCode: 'ABCD-1234', verificationUri: 'https://auth.openai.com/codex/device' })
      await new Promise<void>((resolve, reject) => {
        succeed = resolve
        fail = reject
        interaction.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
      })
      connected = true
      return { type: 'oauth', access: 'OWNER_SECRET', refresh: 'REFRESH_SECRET' }
    },
  } as unknown as ModelRuntime
  return { runtime, succeed: () => succeed(), fail: () => fail(new Error('SECRET token response')), logins: () => logins }
}

test('device login is deduplicated, owner scoped, cancellable, and sanitizes errors', async (t) => {
  const alice = fakeRuntime(), bob = fakeRuntime()
  const connections = new ChatGPTConnections(async (did) => did === 'alice' ? alice.runtime : bob.runtime)
  t.after(() => connections.close())
  assert.deepEqual(await connections.status('alice'), { status: 'disconnected' })
  await Promise.all([connections.start('alice'), connections.start('alice')])
  await tick()
  assert.equal(alice.logins(), 1)
  assert.equal((await connections.status('alice')).code, 'ABCD-1234')
  assert.equal((await connections.status('bob')).status, 'disconnected')
  alice.succeed()
  await tick()
  assert.deepEqual(await connections.status('alice'), { status: 'connected' })
  await connections.disconnect('alice')
  assert.deepEqual(await connections.status('alice'), { status: 'disconnected' })
  await connections.start('bob')
  await tick()
  bob.fail()
  await tick()
  assert.deepEqual(await connections.status('bob'), { status: 'error' })
  await connections.start('bob')
  await tick()
  await connections.disconnect('bob')
  assert.deepEqual(await connections.status('bob'), { status: 'disconnected' })
})

test('model routing never falls back to host Codex credentials; own calls bypass dollar budgets', async () => {
  const owner = fakeRuntime()
  const host = {
    getAvailable: async () => [api, codex],
    getAuth: async () => ({ auth: { apiKey: 'HOST_SECRET' } }),
    streamSimple: () => 'host stream',
  } as any
  const models = withOwnerChatGPT(host, owner.runtime)
  assert.deepEqual(await models.getAvailable(), [api])
  assert.equal(await models.getAuth(CODEX), undefined)
  assert.equal((await models.getAuth('openrouter'))?.auth.apiKey, 'HOST_SECRET')
  const state = { owners: { alice: { budgetUsd: 0, spentUsd: 0 } } } as any
  const metered = meteredModels(models, 'alice', () => state, () => assert.fail('must not charge own subscription'), () => {}, (m) => m.provider === CODEX)
  assert.equal(metered.streamSimple(codex as any, { messages: [] }), 'owner stream')
  assert.throws(() => metered.streamSimple(api as any, { messages: [] }), /used your/)
})

test('website connection requires a web session and same-origin form; no secrets in pages', async (t) => {
  const alice = fakeRuntime(), bob = fakeRuntime()
  const connections = new ChatGPTConnections(async (did) => did === 'alice' ? alice.runtime : bob.runtime)
  const token = 'lgs_' + 'a'.repeat(43)
  const bobToken = 'lgs_' + 'b'.repeat(43)
  const sessions = Object.fromEntries([[token, 'alice'], [bobToken, 'bob']].map(([token, did]) => [hashToken(token), {
    did, handle: `${did}.test`, kind: 'web', expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }]))
  const service = createService({
    host: '127.0.0.1', port: 0, token: 'unused', url: 'http://127.0.0.1:2590',
    state: () => ({ agents: {}, runners: {}, sessions } as any),
    oauth: { metadata: () => ({}), forget: async () => {} } as any,
    chatgpt: connections, wakeups: false, limits: false,
  })
  const server = await service.listen()
  t.after(() => service.close())
  const url = `http://127.0.0.1:${(server.address() as any).port}/settings/models`
  const cookie = `languid_session=${token}`
  const post = (origin: string, action: string) => fetch(url, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action }),
  })
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 303)
  assert.equal((await post('https://evil.test', 'connect')).status, 403)
  assert.equal(alice.logins(), 0)
  assert.equal((await post('http://127.0.0.1:2590', 'connect')).status, 303)
  await tick()
  let response = await fetch(url, { headers: { cookie } })
  let html = await response.text()
  assert.match(html, /ABCD-1234/)
  assert.match(html, /auth.openai.com\/codex\/device/)
  assert.match(response.headers.get('cache-control')!, /no-store/)
  assert.doesNotMatch(html, /OWNER_SECRET|REFRESH_SECRET/)
  const other = await (await fetch(url, { headers: { cookie: `languid_session=${bobToken}` } })).text()
  assert.doesNotMatch(other, /ABCD-1234/)
  alice.succeed()
  await tick()
  html = await (await fetch(url, { headers: { cookie } })).text()
  assert.match(html, /ChatGPT<\/span><span class="k-sub">Plan<\/span><\/span><span class="k-do"><form method="post" action="\/settings\/models"><input type="hidden" name="action" value="disconnect"><button class="k-quiet">Disconnect<\/button><\/form><span class="k-tag on"><i aria-hidden="true"><\/i>Connected<\/span>/)
  assert.doesNotMatch(html, /OWNER_SECRET|REFRESH_SECRET/)
  await post('http://127.0.0.1:2590', 'disconnect')
  assert.equal((await connections.status('alice')).status, 'disconnected')
})

test('a ChatGPT token OpenAI refuses early is renewed and the call made once more; a dead login says to reconnect', async () => {
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai')
  const { renewingChatGPT, RECONNECT_MESSAGE } = await import('../src/chatgpt.ts')
  // An in-memory store and a runtime that refreshes by the clock, as pi does.
  type Stored = { type: 'oauth'; access: string; refresh: string; expires: number }
  let stored: Stored = { type: 'oauth', access: 'OLD', refresh: 'R1', expires: Date.now() + 86_400_000 }
  const store = {
    read: async () => stored,
    list: async () => [{ providerId: CODEX, type: 'oauth' }],
    modify: async (_p: string, fn: (c: Stored) => Promise<Stored | undefined>) => { const next = await fn(stored); if (next !== undefined) stored = next; return stored },
  } as unknown as CredentialStore
  let refreshWorks = true
  let accepted = 'NEW'
  const sent: string[] = []
  const reply = (access: string) => {
    const s = createAssistantMessageEventStream()
    const base = { role: 'assistant', content: [], api: 'openai-codex-responses', provider: CODEX, model: 'test-codex', usage: {}, timestamp: 0 } as unknown as AssistantMessage
    queueMicrotask(() => {
      s.push({ type: 'start', partial: base })
      if (access === accepted) s.push({ type: 'done', reason: 'stop', message: { ...base, stopReason: 'stop' } })
      else s.push({ type: 'error', reason: 'error', error: { ...base, stopReason: 'error', errorMessage: access === '' ? 'OAuth refresh failed for openai-codex' : 'Your authentication token has expired. Please try refreshing it.' } })
      s.end()
    })
    return s
  }
  const runtime = {
    listCredentials: async () => [{ providerId: CODEX, type: 'oauth' }],
    streamSimple: (model: { provider: string }) => {
      if (model.provider !== CODEX) return 'other'
      if (Date.now() >= stored.expires) {
        if (!refreshWorks) return reply('')
        stored = { ...stored, access: 'NEW', refresh: 'R2', expires: Date.now() + 86_400_000 }
      }
      sent.push(stored.access)
      return reply(stored.access)
    },
  } as unknown as ModelRuntime
  const connections = new ChatGPTConnections(async () => runtime, () => store)
  await connections.runtime('alice')
  const models = renewingChatGPT(runtime, 'alice', connections)
  assert.equal(models.streamSimple({ provider: 'openrouter' } as Model<Api>, { messages: [] }), 'other')

  let result = await models.streamSimple(codex as Model<Api>, { messages: [] }).result()
  assert.equal(result.stopReason, 'stop')
  assert.deepEqual(sent, ['OLD', 'NEW'])
  assert.equal(stored.refresh, 'R2')
  assert.deepEqual(await connections.status('alice'), { status: 'connected' })

  // The refresh token is dead too: one retry, then a message that says what to do.
  stored = { ...stored, access: 'STALE' }
  refreshWorks = false
  sent.length = 0
  const events: string[] = []
  const s = models.streamSimple(codex as Model<Api>, { messages: [] })
  for await (const e of s) events.push(e.type)
  result = await s.result()
  assert.deepEqual(events, ['start', 'error'])
  assert.equal(result.errorMessage, RECONNECT_MESSAGE)
  assert.deepEqual(sent, ['STALE'])
  assert.deepEqual(await connections.status('alice'), { status: 'expired' })
})
