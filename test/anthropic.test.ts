import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { ANTHROPIC, checkAnthropicKey, ClaudeConnections } from '../src/anthropic.ts'
import { CODEX, withOwnerChatGPT } from '../src/chatgpt.ts'
import { hashToken } from '../src/hub.ts'
import { meteredModels } from '../src/owners.ts'
import { createService, type ServeOptions } from '../src/server.ts'
import { OPENROUTER, OpenRouterConnections } from '../src/model-keys.ts'

const KEY = 'sk-ant-api03-' + 'A1b2'.repeat(10) + 'WXYZ'
const claudeModel = { provider: ANTHROPIC, id: 'claude-test', cost: { input: 1, output: 1 } }
const api = { provider: 'openrouter', id: 'test-api', cost: { input: 1, output: 1 } }

function fakeRuntime() {
  const keys = new Map<string, string>()
  const runtime = {
    setRuntimeApiKey: async (p: string, k: string) => { keys.set(p, k) },
    removeRuntimeApiKey: async (p: string) => { keys.delete(p) },
    getAvailable: async (p?: string) => (!p || p === ANTHROPIC) && keys.has(ANTHROPIC) ? [claudeModel] : [],
    getAuth: async (p: string) => keys.has(p) ? { auth: { apiKey: keys.get(p) } } : undefined,
    streamSimple: () => 'owner stream',
    listCredentials: async () => [],
    hasConfiguredAuth: () => false,
    logout: async () => {},
  } as unknown as ModelRuntime
  return { runtime, keys }
}

function withSecretKey(t: any) {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  t.after(() => { if (before === undefined) delete process.env.LANGUID_SECRET_KEY; else process.env.LANGUID_SECRET_KEY = before })
}

const tmp = (t: any) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-claude-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('a Claude key is checked, sealed on disk, owner scoped, and removable', async (t) => {
  withSecretKey(t)
  const dir = tmp(t)
  let verdict: 'ok' | 'invalid' | 'unreachable' = 'invalid'
  const claude = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async () => verdict })
  const alice = fakeRuntime()
  await assert.rejects(claude.save('alice', 'not-a-key', alice.runtime), /sk-ant-/)
  await assert.rejects(claude.save('alice', KEY, alice.runtime), /didn’t accept/)
  verdict = 'unreachable'
  await assert.rejects(claude.save('alice', KEY, alice.runtime), /Couldn’t reach/)
  assert.equal(claude.has('alice'), false)
  verdict = 'ok'
  await claude.save('alice', `  ${KEY}\n`, alice.runtime)
  assert.equal(alice.keys.get(ANTHROPIC), KEY)
  assert.deepEqual({ ...claude.status('alice'), addedAt: undefined }, { status: 'connected', hint: 'WXYZ', addedAt: undefined })
  assert.equal(claude.has('bob'), false)
  const file = path.join(dir, 'alice', 'anthropic.json')
  const disk = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(disk, /A1b2A1b2/)
  assert.match(disk, /enc:v1:/)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)

  // A fresh process (new instance, new runtime) opens the sealed key into memory once.
  const again = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async () => 'ok' })
  const fresh = fakeRuntime()
  await again.apply('alice', fresh.runtime)
  assert.equal(fresh.keys.get(ANTHROPIC), KEY)

  await claude.remove('alice', alice.runtime)
  assert.equal(fs.existsSync(file), false)
  assert.equal(alice.keys.has(ANTHROPIC), false)
  assert.deepEqual(claude.status('alice'), { status: 'disconnected' })
})

test('without LANGUID_SECRET_KEY a Claude key is never stored', async (t) => {
  const before = process.env.LANGUID_SECRET_KEY
  delete process.env.LANGUID_SECRET_KEY
  t.after(() => { if (before !== undefined) process.env.LANGUID_SECRET_KEY = before })
  const dir = tmp(t)
  const claude = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async () => 'ok' })
  await assert.rejects(claude.save('alice', KEY, fakeRuntime().runtime), /encryption key/)
  assert.equal(fs.existsSync(path.join(dir, 'alice', 'anthropic.json')), false)
})

test('checkAnthropicKey reads Anthropic’s answer', async () => {
  const answer = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch
  assert.equal(await checkAnthropicKey(KEY, answer(200)), 'ok')
  assert.equal(await checkAnthropicKey(KEY, answer(401)), 'invalid')
  assert.equal(await checkAnthropicKey(KEY, answer(529)), 'unreachable')
  assert.equal(await checkAnthropicKey(KEY, (async () => { throw new Error('down') }) as unknown as typeof fetch), 'unreachable')
})

test('with a key, anthropic models run on the owner’s runtime and skip the budget', async () => {
  const owner = fakeRuntime()
  await owner.runtime.setRuntimeApiKey(ANTHROPIC, KEY)
  const hostClaude = { ...claudeModel, id: 'host-claude' }
  const host = {
    getAvailable: async () => [api, hostClaude],
    getAuth: async () => ({ auth: { apiKey: 'HOST_SECRET' } }),
    streamSimple: () => 'host stream',
  } as any
  let connected = true
  const models = withOwnerChatGPT(host, owner.runtime, () => false, () => (connected ? [ANTHROPIC] : []))
  assert.deepEqual(await models.getAvailable(), [api, claudeModel])
  assert.equal((await models.getAuth(ANTHROPIC))?.auth.apiKey, KEY)
  assert.equal((await models.getAuth('openrouter'))?.auth.apiKey, 'HOST_SECRET')
  const state = { owners: { alice: { budgetUsd: 0, spentUsd: 0 } } } as any
  const metered = meteredModels(models, 'alice', () => state, () => assert.fail('must not charge own key'), () => {}, (m) => m.provider === CODEX || (m.provider === ANTHROPIC && connected))
  assert.equal(metered.streamSimple(claudeModel as any, { messages: [] }), 'owner stream')
  connected = false
  assert.deepEqual(await models.getAvailable(), [api, hostClaude])
  assert.equal((await models.getAuth(ANTHROPIC))?.auth.apiKey, 'HOST_SECRET')
  assert.throws(() => metered.streamSimple(claudeModel as any, { messages: [] }), /used your/)
})

test('the Model connections page saves and removes a Claude key without ever showing it', async (t) => {
  withSecretKey(t)
  const dir = tmp(t)
  const alice = fakeRuntime()
  const claude = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async (k) => k === KEY ? 'ok' : 'invalid' })
  const chatgpt = { runtime: async () => alice.runtime, status: async () => ({ status: 'disconnected' }), close: async () => {} } as any
  const token = 'lgs_' + 'a'.repeat(43)
  const sessions = { [hashToken(token)]: { did: 'alice', handle: 'alice.test', kind: 'web', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
  const service = createService({
    host: '127.0.0.1', port: 0, token: 'unused', url: 'http://127.0.0.1:2590',
    state: () => ({ agents: {}, runners: {}, sessions } as any),
    oauth: { metadata: () => ({}), forget: async () => {} } as any,
    chatgpt, claude, wakeups: false, limits: false,
  })
  const server = await service.listen()
  t.after(() => service.close())
  const url = `http://127.0.0.1:${(server.address() as any).port}/settings/models`
  const cookie = `languid_session=${token}`
  const post = (origin: string, body: Record<string, string>, sub = '') => fetch(url + sub, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  })
  let html = await (await fetch(url, { headers: { cookie } })).text()
  assert.match(html, /<span class=\"k-title\">Claude<\/span>/)
  assert.match(html, /<a class="k-btn" href="\/settings\/models\/claude">Connect<\/a>/)
  // The key's own page: the form posts back to it, and a refused key stays there with the error.
  const claudePage = await fetch(`${url}/claude`, { headers: { cookie } })
  assert.equal(claudePage.status, 200)
  assert.match(await claudePage.text(), /<h1[^>]*>Claude<\/h1>[^]*action="\/settings\/models\/claude" class="k-form"><input type="hidden" name="action" value="claude-save">/)
  assert.equal((await post('https://evil.test', { action: 'claude-save', key: KEY })).status, 403)
  assert.equal(claude.has('alice'), false)
  const bad = 'sk-ant-api03-' + 'Q'.repeat(40)
  const refused = await post('http://127.0.0.1:2590', { action: 'claude-save', key: bad }, '/claude')
  assert.equal(refused.status, 400)
  html = await refused.text()
  assert.match(html, /<h1[^>]*>Claude<\/h1>/)
  assert.match(html, /didn’t accept/)
  assert.doesNotMatch(html, /QQQQ/)
  const saved = await post('http://127.0.0.1:2590', { action: 'claude-save', key: KEY }, '/claude')
  assert.equal(saved.status, 303)
  assert.equal(saved.headers.get('location'), '/settings/models')
  // Connected: its page has nothing to set up, so it goes back to the list.
  assert.equal((await fetch(`${url}/claude`, { redirect: 'manual', headers: { cookie } })).headers.get('location'), '/settings/models')
  const response = await fetch(url, { headers: { cookie } })
  html = await response.text()
  assert.match(html, /Key ending <code>WXYZ<\/code>/)
  assert.doesNotMatch(html, /A1b2A1b2/)
  assert.match(response.headers.get('cache-control')!, /no-store/)
  assert.equal((await post('http://127.0.0.1:2590', { action: 'claude-remove' })).status, 303)
  assert.equal(claude.has('alice'), false)
  assert.equal(alice.keys.has(ANTHROPIC), false)
})

test('OpenRouter connects through its own sign-in (PKCE); the old page address redirects', async (t) => {
  withSecretKey(t)
  const dir = tmp(t)
  const alice = fakeRuntime()
  const OR_KEY = 'sk-or-v1-' + 'cd34'.repeat(16)
  const exchanges: any[] = []
  const fetcher = (async (input: string, init: RequestInit) => {
    assert.equal(input, 'https://openrouter.ai/api/v1/auth/keys')
    const body = JSON.parse(String(init.body))
    exchanges.push(body)
    return body.code === 'good' ? Response.json({ key: OR_KEY }) : new Response('{}', { status: 403 })
  }) as unknown as typeof fetch
  const openrouter = new OpenRouterConnections({ dir: (did) => path.join(dir, did), check: async (k) => (k === OR_KEY ? 'ok' : 'invalid'), fetcher })
  const chatgpt = { runtime: async () => alice.runtime, status: async () => ({ status: 'disconnected' }), close: async () => {} } as any
  const token = 'lgs_' + 'b'.repeat(43)
  const sessions = { [hashToken(token)]: { did: 'alice', handle: 'alice.test', kind: 'web', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
  const service = createService({
    host: '127.0.0.1', port: 0, token: 'unused', url: 'http://127.0.0.1:2590',
    state: () => ({ agents: {}, runners: {}, sessions } as any),
    oauth: { metadata: () => ({}), forget: async () => {} } as any,
    chatgpt, openrouter, wakeups: false, limits: false,
  })
  const server = await service.listen()
  t.after(() => service.close())
  const base = `http://127.0.0.1:${(server.address() as any).port}`
  const cookie = `languid_session=${token}`
  const get = (p: string, extraCookie?: string) =>
    fetch(base + p, { redirect: 'manual', headers: { cookie: extraCookie ? `${cookie}; ${extraCookie}` : cookie } })
  const connect = () => fetch(base + '/settings/models', {
    method: 'POST', redirect: 'manual', headers: { cookie, origin: 'http://127.0.0.1:2590', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'openrouter-connect' }),
  })

  const old = await get('/settings/chatgpt')
  assert.equal(old.status, 301)
  assert.equal(old.headers.get('location'), '/settings/models')
  assert.match(await (await get('/settings/models')).text(), /<a class="k-btn" href="\/settings\/models\/openrouter">Connect<\/a>/)
  // OpenRouter's own page shares the sign-in's way back; with no query it's the page.
  const orPage = await get('/settings/models/openrouter')
  assert.equal(orPage.status, 200)
  const html = await orPage.text()
  assert.match(html, /<h1[^>]*>OpenRouter<\/h1>/)
  assert.match(html, /value="openrouter-connect"><button class="k-primary">Sign in with OpenRouter<\/button>/)
  assert.match(html, /value="openrouter-save">/)

  // A code with no sign-in started here is refused, and nothing is asked of OpenRouter.
  assert.equal((await get('/settings/models/openrouter?code=good')).status, 400)
  assert.equal(exchanges.length, 0)

  const started = await connect()
  assert.equal(started.status, 303)
  const stateCookieHeader = started.headers.get('set-cookie') ?? ''
  assert.match(stateCookieHeader, /^languid_openrouter_state=[A-Za-z0-9_-]+; Path=\/settings\/models\/openrouter; Max-Age=600; HttpOnly; SameSite=Lax$/)
  const stateCookie = stateCookieHeader.split(';')[0]
  const auth = new URL(started.headers.get('location')!)
  assert.equal(auth.origin + auth.pathname, 'https://openrouter.ai/auth')
  const cb = new URL(auth.searchParams.get('callback_url')!)
  assert.equal(cb.origin + cb.pathname, 'http://127.0.0.1:2590/settings/models/openrouter')
  const orState = cb.searchParams.get('state')!
  assert.equal(stateCookie, `languid_openrouter_state=${orState}`)
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  const challenge = auth.searchParams.get('code_challenge')!

  // A cross-site GET without the matching state does not cancel the in-progress sign-in.
  assert.equal((await get('/settings/models/openrouter?code=bad', stateCookie)).status, 400)
  assert.equal(exchanges.length, 0)
  assert.equal((await get(`/settings/models/openrouter?code=bad&state=${orState}`)).status, 400)
  assert.equal(exchanges.length, 0)

  // A refused code with the matching state and cookie fails the sign-in, which must then be started again.
  const refused = await get(`/settings/models/openrouter?code=bad&state=${orState}`, stateCookie)
  assert.equal(refused.status, 400)
  assert.match(await refused.text(), /didn’t finish connecting/)
  assert.equal(openrouter.has('alice'), false)

  const started2 = await connect()
  const stateCookie2 = (started2.headers.get('set-cookie') ?? '').split(';')[0]
  const orState2 = new URL(new URL(started2.headers.get('location')!).searchParams.get('callback_url')!).searchParams.get('state')!
  const back = await get(`/settings/models/openrouter?code=good&state=${orState2}`, stateCookie2)
  assert.equal(back.status, 303)
  assert.equal(back.headers.get('location'), '/settings/models')
  assert.match(back.headers.get('set-cookie') ?? '', /^languid_openrouter_state=; Path=\/settings\/models\/openrouter; Max-Age=0;/)
  const last = exchanges.at(-1)
  assert.equal(last.code_challenge_method, 'S256')
  assert.notEqual(last.code_verifier, challenge)
  assert.equal(alice.keys.get(OPENROUTER), OR_KEY)
  const after = await (await get('/settings/models')).text()
  assert.match(after, /key ending <code>cd34<\/code>/i)
  assert.doesNotMatch(after, /cd34cd34/)
})

test('Model connections still loads when the plan check fails, and a failed form says nothing changed', async (t) => {
  withSecretKey(t)
  const dir = tmp(t)
  const claude = new ClaudeConnections({ dir: (did) => path.join(dir, did), check: async () => 'ok' })
  const broken = async (): Promise<never> => { throw new Error('runtime broke') }
  const chatgpt = { runtime: broken, status: broken, close: async () => undefined } as unknown as ServeOptions['chatgpt']
  const token = 'lgs_' + 'c'.repeat(43)
  const sessions = { [hashToken(token)]: { did: 'alice', handle: 'alice.test', kind: 'web', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
  const service = createService({
    host: '127.0.0.1', port: 0, token: 'unused', url: 'http://127.0.0.1:2590',
    state: () => ({ agents: {}, runners: {}, sessions }) as unknown as ReturnType<NonNullable<ServeOptions['state']>>,
    oauth: { metadata: () => ({}), forget: async () => undefined } as unknown as ServeOptions['oauth'],
    chatgpt, claude, wakeups: false, limits: false,
  })
  const server = await service.listen()
  t.after(() => service.close())
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/settings/models`
  const cookie = `languid_session=${token}`
  const page = await fetch(url, { headers: { cookie } })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Model connections/)
  const post = (origin: string, body: Record<string, string>) => fetch(url, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body),
  })
  const elsewhere = await post('https://evil.test', { action: 'claude-remove' })
  assert.equal(elsewhere.status, 403)
  assert.match(await elsewhere.text(), /nothing was changed/)
  const broke = await post('http://127.0.0.1:2590', { action: 'claude-remove' })
  assert.equal(broke.status, 500)
  const html = await broke.text()
  assert.match(html, /nothing was changed/)
  assert.doesNotMatch(html, /runtime broke/)
})
