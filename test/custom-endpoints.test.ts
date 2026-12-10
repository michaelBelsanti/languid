import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import {
  authHeaders,
  CustomEndpoints,
  discoverModels,
  EndpointError,
  endpointFetch,
  endpointStream,
  errorText,
  localCustomCalls,
  messageToSse,
  type Reply,
  normalizeBaseUrl,
  parseModelIds,
  allowLocalUrls,
} from '../src/custom-endpoints.ts'
import { REMOTE_OK } from '../src/remote-steps.ts'
import type { Api, Model } from '@earendil-works/pi-ai'

/** A request body as the fake server reads it. */
interface Sent {
  stream?: boolean
  max_tokens?: number
  model?: string
  thinking?: unknown
  tools?: { strict?: unknown; eager_input_streaming?: unknown; input_schema: { required: string[] } }[]
}
type Ctx = Parameters<ModelRuntime["streamSimple"]>[1] & Parameters<ReturnType<typeof endpointStream>>[1]
const ctx = (c: object) => c as unknown as Ctx

const KEY = 'test-key-' + 'z9'.repeat(12)

test('local model server addresses can be allowed on a self-hosted service, never on Fly', () => {
  assert.equal(allowLocalUrls({}), false)
  assert.equal(allowLocalUrls({ LANGUID_ALLOW_LOCAL_MODEL_URLS: '1' }), true)
  assert.equal(allowLocalUrls({ LANGUID_ALLOW_LOCAL_MODEL_URLS: '1', FLY_APP_NAME: 'languid-nimbus' }), false)
})

test('server addresses: /v1 and /v1/messages come off, https and public names only on the hosted service', () => {
  assert.equal(normalizeBaseUrl('https://models.example.com'), 'https://models.example.com')
  assert.equal(normalizeBaseUrl('https://models.example.com/'), 'https://models.example.com')
  assert.equal(normalizeBaseUrl('https://models.example.com/v1'), 'https://models.example.com')
  assert.equal(normalizeBaseUrl('https://models.example.com/v1/'), 'https://models.example.com')
  assert.equal(normalizeBaseUrl('https://models.example.com/v1/messages'), 'https://models.example.com')
  assert.equal(normalizeBaseUrl(' https://gw.example.com/anthropic/v1/messages '), 'https://gw.example.com/anthropic')
  assert.throws(() => normalizeBaseUrl('http://models.example.com'), EndpointError)
  assert.throws(() => normalizeBaseUrl('https://127.0.0.1/v1'), /private/)
  assert.throws(() => normalizeBaseUrl('https://169.254.169.254'), /private/)
  assert.throws(() => normalizeBaseUrl('https://[::1]'), /private/)
  assert.throws(() => normalizeBaseUrl('https://10.0.0.5'), /private/)
  assert.throws(() => normalizeBaseUrl('https://localhost:8000'), /local name/)
  assert.throws(() => normalizeBaseUrl('https://gpu.internal'), /local name/)
  assert.throws(() => normalizeBaseUrl('https://user:pw@models.example.com'), /user name/)
  assert.throws(() => normalizeBaseUrl('https://models.example.com/v1?key=1'), /\?/)
  assert.throws(() => normalizeBaseUrl('https://languid.ai', { selfOrigins: ['https://languid.ai'] }), /Languid itself/)
  assert.throws(() => normalizeBaseUrl('ftp://models.example.com'), /https/)
  assert.throws(() => normalizeBaseUrl('not a url'), /web address/)
  // Self-hosting allows http:// and the local network.
  assert.equal(normalizeBaseUrl('http://localhost:8000/v1', { allowLocal: true }), 'http://localhost:8000')
  assert.equal(normalizeBaseUrl('http://192.168.1.20:4000/v1/messages', { allowLocal: true }), 'http://192.168.1.20:4000')
})

test('the key goes in x-api-key or Authorization: Bearer, never both', () => {
  assert.deepEqual(authHeaders('x-api-key', 'k'), { 'x-api-key': 'k' })
  assert.deepEqual(authHeaders('bearer', 'k'), { authorization: 'Bearer k' })
})

test('model ids: commas, spaces or lines between them; no junk', () => {
  assert.deepEqual(parseModelIds('a, b\nc  a'), ['a', 'b', 'c'])
  assert.deepEqual(parseModelIds(''), [])
  assert.deepEqual(parseModelIds('thinkingmachines/Inkling-2-Small'), ['thinkingmachines/Inkling-2-Small'])
  assert.throws(() => parseModelIds('ok\u0000bad'), EndpointError)
})

test('error text from a server is short and never holds the key', () => {
  assert.equal(errorText(401, JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: `bad key ${KEY}` } }), KEY), '401: bad key …')
  assert.equal(errorText(500, 'x'.repeat(400), KEY).length, 306)
  assert.equal(errorText(404, '', KEY), '404')
})

test('the hosted fetch goes nowhere private', async () => {
  const f = endpointFetch({})
  await assert.rejects(f('http://127.0.0.1:9/v1/models'), /https/)
  await assert.rejects(f('https://127.0.0.1:9/v1/models'), /private/)
})

/** A fake Messages API server. `reply` answers each POST /v1/messages; every request is kept. */
async function fakeServer(t: { after: (fn: () => void) => void }, o: { models?: unknown; reply?: (body: Sent, n: number) => { status?: number; type?: string; body: string } }) {
  const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: Sent }[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body })
      if (req.method === 'GET' && req.url?.startsWith('/v1/models')) {
        if (!o.models) {
          res.writeHead(404, { 'content-type': 'application/json' })
          return res.end('{"type":"error","error":{"type":"not_found_error","message":"no"}}')
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(o.models))
      }
      if (req.method === 'POST' && req.url?.split('?')[0] === '/v1/messages') {
        const r = o.reply!(body, seen.filter((s) => s.method === 'POST').length)
        res.writeHead(r.status ?? 200, { 'content-type': r.type ?? 'application/json' })
        return res.end(r.body)
      }
      res.writeHead(404)
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

const message = (content: NonNullable<Reply['content']>, stop = 'end_turn') => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'm',
  content,
  stop_reason: stop,
  stop_sequence: null,
  usage: { input_tokens: 12, output_tokens: 5 },
})

/** A stream: true request answered as an SSE stream, the way Anthropic does. */
const streamed = (content: NonNullable<Reply['content']>, stop = 'end_turn') => ({ type: 'text/event-stream', body: messageToSse(message(content, stop)) })

function secretKey(t: { after: (fn: () => void) => void }) {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  t.after(() => {
    if (before === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = before
  })
}

async function runtime(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-rt-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return ModelRuntime.create({ authPath: path.join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false })
}

const tool = {
  name: 'lookup',
  description: 'Look something up',
  parameters: { type: 'object', properties: { call_intention: { type: 'string' }, q: { type: 'string' } }, required: ['call_intention', 'q'] },
}

test('a server with its own model list: saved sealed, listed for the owner, text and tool turns stream through pi', async (t) => {
  secretKey(t)
  const srv = await fakeServer(t, {
    models: { data: [{ type: 'model', id: 'inkling-custom', display_name: 'Inkling Custom' }], has_more: false },
    reply: (body, n) => {
      if (!body.stream) return { body: JSON.stringify(message([{ type: 'text', text: 'OK' }])) }
      if (n === 2) return streamed([{ type: 'text', text: 'Hello there' }])
      return streamed([{ type: 'tool_use', id: 'toolu_1', name: 'lookup', input: { call_intention: 'find it', q: 'x' } }], 'tool_use')
    },
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const endpoints = new CustomEndpoints({ dir: (did) => path.join(dir, did), allowLocal: true })
  const rt = await runtime(t)
  const saved = await endpoints.save('alice', { name: 'Home GPU', baseUrl: `${srv.url}/v1/messages`, key: KEY, auth: 'x-api-key' }, rt)
  assert.equal(saved.baseUrl, srv.url)
  assert.deepEqual(saved.models, [{ id: 'inkling-custom', name: 'Inkling Custom' }])
  assert.equal(saved.hint, KEY.slice(-4))
  assert.equal('key' in saved, false)
  const disk = fs.readFileSync(path.join(dir, 'alice', 'custom-endpoints.json'), 'utf8')
  assert.doesNotMatch(disk, /z9z9z9/)
  assert.deepEqual(endpoints.providers('alice'), [saved.provider])
  assert.deepEqual(endpoints.providers('bob'), [])

  // The test call: tiny, with the key in x-api-key and the API version.
  const test1 = srv.seen.find((s) => s.method === 'POST')!
  assert.equal(test1.body.max_tokens, 16)
  assert.equal(test1.headers['x-api-key'], KEY)
  assert.equal(test1.headers['anthropic-version'], '2023-06-01')
  assert.equal(test1.headers.authorization, undefined)

  const available = await rt.getAvailable(saved.provider)
  assert.deepEqual(available.map((m) => m.id), ['inkling-custom'])
  const model = rt.getModel(saved.provider, 'inkling-custom')!
  assert.equal(model.cost.input, 0)

  const text = await rt.streamSimple(model, ctx({ systemPrompt: 'Be brief.', messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] })).result()
  assert.equal(text.stopReason, "stop", text.errorMessage ?? "")
  assert.deepEqual(text.content, [{ type: 'text', text: 'Hello there' }])
  const sent = srv.seen.filter((s) => s.method === 'POST')[1]
  assert.equal(sent.headers['x-api-key'], KEY)
  assert.equal(sent.headers.authorization, undefined)
  assert.equal(sent.headers['anthropic-beta'], undefined)
  assert.equal(sent.body.stream, true)
  assert.equal(sent.body.thinking, undefined)

  const call = await rt.streamSimple(model, ctx({ messages: [{ role: 'user', content: 'look it up', timestamp: Date.now() }], tools: [tool] })).result()
  assert.equal(call.stopReason, "toolUse", call.errorMessage ?? "")
  const tc = call.content.find((c) => c.type === 'toolCall') as { name: string; arguments: unknown }
  assert.equal(tc.name, 'lookup')
  assert.deepEqual(tc.arguments, { call_intention: 'find it', q: 'x' })
  const withTools = srv.seen.filter((s) => s.method === 'POST')[2]
  assert.equal(withTools.headers['anthropic-beta'], undefined)
  const sentTool = withTools.body.tools![0]
  assert.equal(sentTool.strict, undefined)
  assert.equal(sentTool.eager_input_streaming, undefined)
  assert.deepEqual(sentTool.input_schema.required, ['call_intention', 'q'])

  // Gone from disk and from the runtime.
  assert.equal(await endpoints.remove('alice', saved.id, rt), true)
  assert.deepEqual(endpoints.providers('alice'), [])
  assert.equal(rt.getModel(saved.provider, 'inkling-custom'), undefined)
})

test('a server without /v1/models uses the typed ids; Bearer style sends only Authorization', async (t) => {
  secretKey(t)
  const srv = await fakeServer(t, { reply: () => ({ body: JSON.stringify(message([{ type: 'text', text: 'OK' }])) }) })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const endpoints = new CustomEndpoints({ dir: (did) => path.join(dir, did), allowLocal: true })
  const rt = await runtime(t)
  await assert.rejects(endpoints.save('alice', { name: 'Gw', baseUrl: srv.url, key: KEY, auth: 'bearer' }, rt), /Type the model ids/)
  const saved = await endpoints.save('alice', { name: 'Gw', baseUrl: `${srv.url}/v1`, key: KEY, auth: 'bearer', models: 'a-model, b-model', contextWindow: '1048576', maxTokens: '65536', reasoning: true }, rt)
  assert.deepEqual(saved.models.map((m) => m.id), ['a-model', 'b-model'])
  assert.equal(saved.contextWindow, 1_048_576)
  const test1 = srv.seen.filter((s) => s.method === 'POST').at(-1)!
  assert.equal(test1.body.model, 'a-model')
  assert.equal(test1.headers.authorization, `Bearer ${KEY}`)
  assert.equal(test1.headers['x-api-key'], undefined)

  // The server ignores stream: true and answers with plain JSON: still a reply.
  const model = rt.getModel(saved.provider, 'b-model')!
  assert.equal(model.reasoning, true)
  const r = await rt.streamSimple(model, ctx({ messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] })).result()
  assert.equal(r.stopReason, "stop", r.errorMessage ?? "")
  assert.deepEqual(r.content, [{ type: 'text', text: 'OK' }])
  const sent = srv.seen.filter((s) => s.method === 'POST').at(-1)!
  assert.equal(sent.headers.authorization, `Bearer ${KEY}`)
  assert.equal(sent.headers['x-api-key'], undefined)
  assert.equal(sent.headers['anthropic-beta'], undefined)
})

test('a failing test message shows the server’s words and saves nothing', async (t) => {
  secretKey(t)
  const srv = await fakeServer(t, { reply: () => ({ status: 404, body: JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'model: nope' } }) }) })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const endpoints = new CustomEndpoints({ dir: (did) => path.join(dir, did), allowLocal: true })
  const rt = await runtime(t)
  await assert.rejects(endpoints.save('alice', { name: 'X', baseUrl: srv.url, key: KEY, models: 'nope' }, rt), /test message to nope failed: 404: model: nope/)
  assert.deepEqual(endpoints.list('alice'), [])
  // The hosted service takes only https:// public servers.
  const hosted = new CustomEndpoints({ dir: (did) => path.join(dir, did), allowLocal: false })
  await assert.rejects(hosted.save('alice', { name: 'X', baseUrl: srv.url, key: KEY, models: 'm' }, rt), /https/)
  await assert.rejects(hosted.save('alice', { name: 'X', baseUrl: 'https://10.1.2.3', key: KEY, models: 'm' }, rt), /private/)
})

test('discovery that fails gives undefined', async (t) => {
  const srv = await fakeServer(t, { models: { nope: true } })
  assert.equal(await discoverModels(srv.url, 'x-api-key', KEY, endpointFetch({ allowLocal: true })), undefined)
})

test('a server that rejects cache_control gets the request once more without it', async (t) => {
  const srv = await fakeServer(t, {
    reply: (body, n) => n === 1
      ? { status: 400, body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'cache_control: Extra inputs are not permitted' } }) }
      : streamed([{ type: 'text', text: 'fine' }]),
  })
  const stream = endpointStream('x-api-key', () => KEY, endpointFetch({ allowLocal: true }))
  const model = { id: 'm', name: 'm', api: 'anthropic-messages', provider: 'custom-abc', baseUrl: srv.url, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100, compat: { supportsEagerToolInputStreaming: false } } as unknown as Model<Api>
  const r = await stream(model, ctx({ systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }), { maxRetries: 0 }).result()
  assert.equal(r.stopReason, "stop", r.errorMessage ?? "")
  const posts = srv.seen.filter((s) => s.method === 'POST')
  assert.equal(posts.length, 2)
  assert.match(JSON.stringify(posts[0].body), /cache_control/)
  assert.doesNotMatch(JSON.stringify(posts[1].body), /cache_control/)
})

test('calls to own servers never go to remote step workers', () => {
  const calls: unknown[] = []
  const models = localCustomCalls({ streamSimple: (_m: unknown, _c: unknown, o: unknown) => calls.push(o) })
  models.streamSimple({ provider: 'custom-abc' }, {}, { [REMOTE_OK]: 'now', maxTokens: 5 })
  models.streamSimple({ provider: 'openrouter' }, {}, { [REMOTE_OK]: 'now' })
  assert.deepEqual(calls[0], { maxTokens: 5 })
  assert.deepEqual(calls[1], { [REMOTE_OK]: 'now' })
})

test('saving with an id changes that server: same provider id, key kept unless a new one is typed, test message sent again', async (t) => {
  secretKey(t)
  const srv = await fakeServer(t, { reply: (body) => body.model === 'broken' ? { status: 404, body: '{"type":"error","error":{"message":"no such model"}}' } : { body: JSON.stringify(message([{ type: 'text', text: 'OK' }])) } })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const endpoints = new CustomEndpoints({ dir: (did) => path.join(dir, did), allowLocal: true })
  const rt = await runtime(t)
  const first = await endpoints.save('alice', { name: 'Gw', baseUrl: srv.url, key: KEY, models: 'a-model' }, rt)
  const edited = await endpoints.save('alice', { name: 'Gateway', baseUrl: srv.url, key: '', auth: 'bearer', models: 'b-model', maxTokens: '4096', images: true }, rt, first.id)
  assert.equal(edited.provider, first.provider)
  assert.equal(edited.name, 'Gateway')
  assert.equal(edited.hint, KEY.slice(-4))
  assert.equal(edited.addedAt, first.addedAt)
  assert.equal(endpoints.list('alice').length, 1)
  const sent = srv.seen.filter((s) => s.method === 'POST').at(-1)!
  assert.equal(sent.body.model, 'b-model')
  assert.equal(sent.headers.authorization, `Bearer ${KEY}`)
  assert.equal(rt.getModel(first.provider, 'a-model'), undefined)
  assert.equal(rt.getModel(first.provider, 'b-model')?.maxTokens, 4096)
  assert.deepEqual(rt.getModel(first.provider, 'b-model')?.input, ['text', 'image'])
  // A failed test message leaves the saved server as it was.
  await assert.rejects(endpoints.save('alice', { name: 'Gateway', baseUrl: srv.url, models: 'broken' }, rt, first.id), /no such model/)
  assert.deepEqual(endpoints.list('alice')[0].models.map((m) => m.id), ['b-model'])
  await assert.rejects(endpoints.save('alice', { name: 'X', baseUrl: srv.url, models: 'a' }, rt, 'gone'), /isn’t saved/)
  // The saved key never follows the server to a new address.
  const posts = srv.seen.length
  await assert.rejects(endpoints.save('alice', { name: 'Gateway', baseUrl: srv.url.replace('127.0.0.1', 'localhost'), models: 'b-model' }, rt, first.id), /Paste the key again/)
  assert.equal(srv.seen.length, posts, 'nothing was sent to the new address')
  assert.equal(endpoints.find('alice', 'gateway')?.id, first.id)
  assert.equal(endpoints.find('alice', first.provider)?.id, first.id)
})

test('the Model connections page and the CLI methods add, change and remove a server without showing its key', async (t) => {
  secretKey(t)
  const { createService } = await import('../src/server.ts')
  const { hashToken } = await import('../src/hub.ts')
  const srv = await fakeServer(t, { models: { data: [{ id: 'inkling-custom', display_name: 'Inkling Custom' }] }, reply: () => ({ body: JSON.stringify(message([{ type: 'text', text: 'OK' }])) }) })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const rt = await runtime(t)
  const customEndpoints = new CustomEndpoints({ dir: (did) => path.join(dir, did), allowLocal: true })
  const chatgpt = { runtime: async () => rt, status: async () => ({ status: 'disconnected' }), has: () => false, close: async () => undefined } as unknown as NonNullable<Parameters<typeof createService>[0]['chatgpt']>
  const web = 'lgs_' + 'c'.repeat(43)
  const cli = 'lgs_' + 'd'.repeat(43)
  const expiresAt = new Date(Date.now() + 60_000).toISOString()
  const sessions = { [hashToken(web)]: { did: 'alice', handle: 'alice.test', kind: 'web', expiresAt }, [hashToken(cli)]: { did: 'alice', handle: 'alice.test', expiresAt } }
  const service = createService({
    host: '127.0.0.1', port: 0, token: 'unused', url: 'http://127.0.0.1:2590',
    state: () => ({ agents: {}, runners: {}, sessions }) as unknown as ReturnType<NonNullable<Parameters<typeof createService>[0]['state']>>,
    oauth: { metadata: () => ({}), forget: async () => undefined } as unknown as NonNullable<Parameters<typeof createService>[0]['oauth']>,
    chatgpt, customEndpoints, wakeups: false, limits: false,
  })
  const server = await service.listen()
  t.after(() => service.close())
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const cookie = `languid_session=${web}`
  const post = (body: Record<string, string>, path = '/settings/models/own-server') => fetch(`${base}${path}`, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin: 'http://127.0.0.1:2590', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body),
  })
  const get = (path: string) => fetch(`${base}${path}`, { redirect: 'manual', headers: { cookie } })
  const page = async (path = '/settings/models') => (await get(path)).text()

  let html = await page()
  // The last row of the one list, with Add opening its own page, also with no servers yet.
  assert.match(html, /<li id="own-server"><div class="k-row"><span class="k-main"><span class="k-title">Your own server<\/span>[^]*?<a class="k-btn" href="\/settings\/models\/own-server">Add<\/a>/)
  const addPage = await get('/settings/models/own-server')
  assert.equal(addPage.status, 200)
  assert.match(await addPage.text(), /<h1[^>]*>Your own server<\/h1>[^]*value="custom-save"/)
  assert.equal((await get('/settings/models/own-server/nope')).status, 404)
  assert.equal((await get('/settings/models/nope')).status, 404)
  // A failed add stays on the add page, with the error and what was typed.
  const badAdd = await post({ action: 'custom-save', name: 'Box', baseUrl: 'ftp://nope', key: KEY })
  assert.equal(badAdd.status, 400)
  const badAddHtml = await badAdd.text()
  assert.match(badAddHtml, /<h1[^>]*>Your own server<\/h1>[^]*role="alert">The address must start with https[^]*value="Box"/)
  const added = await post({ action: 'custom-save', name: 'Home GPU', baseUrl: `${srv.url}/v1`, key: KEY, auth: 'x-api-key' })
  assert.equal(added.status, 303)
  assert.equal(added.headers.get('location'), '/settings/models')
  const saved = customEndpoints.list('alice')[0]
  html = await page()
  assert.doesNotMatch(html, new RegExp(KEY))
  assert.match(html, new RegExp(`<span class="k-title">Home GPU</span><span class="k-sub">127\\.0\\.0\\.1:\\d+ · inkling-custom</span></span><span class="k-do"><a class="k-quiet" href="/settings/models/own-server/${saved.id}">Edit</a>`))
  html = await page(`/settings/models/own-server/${saved.id}`)
  assert.match(html, /<h1[^>]*>Home GPU<\/h1>/)
  assert.match(html, /key ending <code>z9z9<\/code>/)
  assert.ok(html.includes(`<code>${saved.provider}/inkling-custom</code>`))
  assert.match(html, /placeholder="Ends z9z9"/)
  assert.doesNotMatch(html, new RegExp(KEY))

  // A failed edit stays on that server's page with the error and what was typed.
  const editAt = `/settings/models/own-server/${saved.id}`
  const failed = await post({ action: 'custom-edit', id: saved.id, name: 'Renamed', baseUrl: 'ftp://nope', key: '' }, editAt)
  assert.equal(failed.status, 400)
  html = await failed.text()
  assert.match(html, /<h1[^>]*>Home GPU<\/h1>[^]*?role="alert">The address must start with https/)
  assert.match(html, /value="Renamed"/)
  assert.equal((await post({ action: 'custom-edit', id: saved.id, name: 'Renamed', baseUrl: srv.url, key: '', auth: 'bearer', models: 'inkling-custom' }, editAt)).status, 303)
  assert.equal(customEndpoints.list('alice')[0].name, 'Renamed')
  assert.equal(customEndpoints.list('alice')[0].provider, saved.provider)

  // The CLI's methods: list with servers, change one by name, remove it.
  const xrpc = (nsid: string, body?: unknown) => fetch(`${base}/xrpc/${nsid}`, body === undefined
    ? { headers: { authorization: `Bearer ${cli}` } }
    : { method: 'POST', headers: { authorization: `Bearer ${cli}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const listed = await xrpc("ai.languid.connection.list")
  const list = await listed.json()
  assert.equal(listed.status, 200, JSON.stringify(list))
  assert.equal(list.servers[0].name, 'Renamed')
  assert.equal(list.servers[0].hint, 'z9z9')
  assert.equal(list.servers[0].models[0].value, `${saved.provider}/inkling-custom`)
  assert.doesNotMatch(JSON.stringify(list), new RegExp(KEY))
  const changed = await xrpc('ai.languid.connection.saveServer', { server: 'renamed', maxTokens: '2048', reasoning: true })
  assert.equal(changed.status, 200, await changed.clone().text())
  const body = await changed.json()
  assert.equal(body.server.maxTokens, 2048)
  assert.equal(body.server.reasoning, true)
  assert.equal(body.server.auth, 'bearer')
  const missing = await xrpc('ai.languid.connection.saveServer', { server: 'nope' })
  assert.equal(missing.status, 400)
  assert.equal((await xrpc('ai.languid.connection.removeServer', { server: 'Renamed' })).status, 200)
  assert.deepEqual(customEndpoints.list('alice'), [])
})

test('Tinker models by name, and a checkpoint only for the agent it was trained for', async () => {
  const { modelName, tunedFor } = await import('../src/custom-endpoints.ts')
  const ckpt = 'tinker://5f151fdf-ee23-5c3f-9a5c-5fc1599c7428:train:0/sampler_weights/void-neutral-v0-step150'
  assert.equal(modelName(ckpt), 'void-neutral-v0 · step 150')
  assert.equal(modelName('tinker://4aeeb863:train:0/sampler_weights/blip-mini-style'), 'blip-mini-style')
  assert.equal(modelName('thinkingmachines/Inkling-2-Mini:peft:65536:free'), 'Inkling 2 Mini (free)')
  assert.equal(modelName('thinkingmachines/Inkling-2-Small'), 'Inkling 2 Small')
  assert.equal(modelName('qwen3-coder'), 'qwen3-coder')
  assert.equal(tunedFor(ckpt, ['fern', 'void']), 'void')
  assert.equal(tunedFor(ckpt, ['fern', 'voi']), undefined, 'a name prefix must end at a dash')
  assert.equal(tunedFor(ckpt, ['fern', 'void'], new Map([[ckpt, 'fern']])), 'fern', 'a training run says best')
  assert.equal(tunedFor('thinkingmachines/Inkling-2-Mini:peft:65536:free', ['fern']), undefined, 'a base model is for everyone')
})

test('continuing a reply: only a Tinker server, sent with the chat template continuing the last message', async (t) => {
  secretKey(t)
  const { seal } = await import('../src/secrets.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const seen: { url: string; auth?: string; body: Record<string, unknown> }[] = []
  const fetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    seen.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) })
    return new Response(JSON.stringify({ choices: [{ message: { content: ' and that is all.' } }] }), { status: 200 })
  }) as never
  const stored = (id: string, baseUrl: string) => ({ id, name: id, baseUrl, auth: 'bearer', key: seal(KEY), hint: '', models: [{ id: 'm' }], contextWindow: 1000, maxTokens: 100 })
  fs.mkdirSync(path.join(dir, 'alice'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'alice', 'custom-endpoints.json'), JSON.stringify([stored('tk', 'https://tinker.thinkingmachines.dev/services/tinker-prod/anthropic/api'), stored('gw', 'https://gw.example.com')]))
  const endpoints = new CustomEndpoints({ dir: (did) => path.join(dir, did), fetch })
  assert.equal(endpoints.canContinue('alice', 'custom-tk'), true)
  assert.equal(endpoints.canContinue('alice', 'custom-gw'), false, 'not a Tinker server')
  assert.equal(endpoints.canContinue('alice', 'anthropic'), false, 'closed providers: no')
  const msgs = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Well' }]
  assert.equal(await endpoints.continueChat('alice', 'custom-tk', 'tinker://run/sampler/1', msgs), ' and that is all.')
  assert.equal(seen[0].url, 'https://tinker.thinkingmachines.dev/services/tinker-prod/oai/api/v1/chat/completions')
  assert.equal(seen[0].auth, `Bearer ${KEY}`)
  assert.deepEqual([seen[0].body.continue_final_message, seen[0].body.add_generation_prompt, seen[0].body.messages], [true, false, msgs])
  await assert.rejects(endpoints.continueChat('alice', 'custom-gw', 'm', msgs), /Tinker server/)
})
