// Modal (src/custom-endpoints.ts, preset modal): an OpenAI-format server on the owner's own Modal account, such as
// vLLM's OpenAI-compatible server behind @modal.web_server. A Modal proxy auth token goes as Modal-Key / Modal-Secret
// on every request; the secret is sealed; the check before saving can run in the background (begin) for cold starts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { CustomEndpoints, EndpointError, isModal, MAX_CHECK_RESUMES, MODAL_WAIT_MS, modalName, normalizeBaseUrl, proxyHeaders, withHeaders } from '../src/custom-endpoints.ts'
import { modalPage, modalWaitingPage, ownServerRows } from '../src/own-server-section.ts'
import { welcomePage } from '../src/web.ts'
import { waitFor } from './wait.ts'

const KEY = 'vllm-key-' + 'z9'.repeat(12)
const TOKEN = 'wk-' + 'a1'.repeat(10)
const SECRET = 'ws-' + 'b2'.repeat(12)

const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

/** A fake vLLM on Modal: every request needs the proxy token when `proxy` is set (Modal answers 401 without it). */
async function fakeModal(t: { after: (fn: () => void) => void }, o: { proxy?: boolean; models?: string[]; hold?: Promise<void> } = {}) {
  const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: { model?: string; stream?: boolean; tools?: unknown[] } }[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : {} })
      if (o.proxy && (req.headers['modal-key'] !== TOKEN || req.headers['modal-secret'] !== SECRET)) {
        res.writeHead(401, { 'content-type': 'text/plain' })
        return res.end('missing or invalid Modal-Key / Modal-Secret')
      }
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ object: 'list', data: (o.models ?? ['Qwen/Qwen3-8B']).map((id) => ({ id, object: 'model', max_model_len: 32768 })) }))
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const body = seen.at(-1)!.body
        // A cold start: the first test message waits until the test lets it go.
        if (o.hold && !body.stream && seen.filter((s) => s.method === 'POST').length === 1) return void o.hold.then(() => res.destroy())
        if (!body.stream) {
          res.writeHead(200, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }))
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        return res.end(`${chunk({ role: 'assistant', content: 'Hi' })}${chunk({}, 'stop')}data: [DONE]\n\n`)
      }
      res.writeHead(404)
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

async function setup(t: { after: (fn: () => void) => void }, allowLocal = true) {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  t.after(() => {
    if (before === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = before
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-modal-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const make = () => new CustomEndpoints({ dir: (did) => path.join(dir, did), checksDir: path.join(dir, 'checks'), allowLocal })
  const endpoints = make()
  const rt = await ModelRuntime.create({ authPath: path.join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false })
  return { dir, endpoints, rt, make }
}

test('Modal addresses: names from the app, /v1 comes off, *.modal.run waits for a cold start', () => {
  assert.equal(modalName('https://cameron--vllm-inference-serve.modal.run'), 'Modal vllm-inference-serve')
  assert.equal(modalName('https://models.example.com'), 'Modal')
  assert.equal(normalizeBaseUrl('https://ws--app.modal.run/v1'), 'https://ws--app.modal.run')
  assert.equal(isModal({ baseUrl: 'https://ws--app.modal.run' }), true)
  assert.equal(isModal({ baseUrl: 'https://models.example.com' }), false)
  assert.equal(isModal({ baseUrl: 'https://models.example.com', preset: 'modal' }), true)
  assert.equal(MODAL_WAIT_MS, 300_000)
  assert.deepEqual(proxyHeaders(TOKEN, SECRET), { 'Modal-Key': TOKEN, 'Modal-Secret': SECRET })
  assert.deepEqual(proxyHeaders(TOKEN, ''), {})
})

test('withHeaders adds literal headers over what the request carries', async () => {
  let got: Headers | undefined
  const f = withHeaders(async (_input, init) => {
    got = new Headers(init?.headers)
    return new Response('')
  }, { 'Modal-Key': '$HOME', 'Modal-Secret': '!id' })
  await f('https://x.modal.run/v1/models', { headers: { authorization: 'Bearer k', 'modal-key': 'old' } })
  assert.equal(got?.get('authorization'), 'Bearer k')
  // Literal: never expanded as pi would expand a provider header ($ENV, !cmd).
  assert.equal(got?.get('modal-key'), '$HOME')
  assert.equal(got?.get('modal-secret'), '!id')
})

test('a Modal endpoint: OpenAI format, Modal-Key/Modal-Secret on the listing, the test and every chat call; the secret sealed and never shown', async (t) => {
  const { dir, endpoints, rt } = await setup(t)
  const srv = await fakeModal(t, { proxy: true })
  const saved = await endpoints.save('alice', { preset: 'modal', baseUrl: `${srv.url}/v1`, key: KEY, proxyKey: TOKEN, proxySecret: SECRET }, rt)
  assert.equal(saved.format, 'openai')
  assert.equal(saved.auth, 'bearer')
  assert.equal(saved.preset, 'modal')
  assert.equal(saved.name, 'Modal')
  assert.equal(saved.proxyKey, TOKEN)
  assert.equal(saved.proxy, true)
  assert.equal((saved as Record<string, unknown>).proxySecret, undefined)
  assert.deepEqual(saved.models, [{ id: 'Qwen/Qwen3-8B', name: 'Qwen/Qwen3-8B', contextWindow: 32768 }])
  const disk = fs.readFileSync(path.join(dir, 'alice', 'custom-endpoints.json'), 'utf8')
  assert.doesNotMatch(disk, /b2b2b2/)
  assert.doesNotMatch(disk, /z9z9z9/)

  for (const s of srv.seen) {
    assert.equal(s.headers['modal-key'], TOKEN)
    assert.equal(s.headers['modal-secret'], SECRET)
    assert.equal(s.headers.authorization, `Bearer ${KEY}`)
  }
  const probe = srv.seen.find((s) => s.method === 'POST')!
  assert.equal(probe.url, '/v1/chat/completions')
  assert.equal(probe.body.model, 'Qwen/Qwen3-8B')
  assert.equal(probe.body.tools?.length, 1)

  // A chat turn through the owner's runtime carries the token too.
  const model = rt.getModel(saved.provider, 'Qwen/Qwen3-8B')!
  assert.equal(model.api, 'openai-completions')
  const before = srv.seen.length
  const reply = await rt.completeSimple(model, { messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }] })
  assert.equal(reply.stopReason, 'stop', String(reply.errorMessage))
  const call = srv.seen.slice(before).find((s) => s.method === 'POST')!
  assert.equal(call.headers['modal-key'], TOKEN)
  assert.equal(call.headers['modal-secret'], SECRET)

  // The page shows the token id but never the secret or the key.
  const html = modalPage({ server: saved })
  assert.doesNotMatch(html, /b2b2b2|z9z9z9/)
  assert.match(html, /placeholder="Saved"/)
  assert.match(ownServerRows([saved]), /href="\/settings\/models\/modal\/[0-9a-f]{6}">Edit/)
  assert.match(ownServerRows([saved]), / · Modal · Qwen\/Qwen3-8B/)
})

test('Modal: without the token the check fails; a keyless endpoint saves; editing keeps the secret for the same address only', async (t) => {
  const { endpoints, rt } = await setup(t)
  const srv = await fakeModal(t, { proxy: true })
  await assert.rejects(endpoints.save('alice', { preset: 'modal', baseUrl: srv.url, models: 'm' }, rt), (e) => e instanceof EndpointError && /401/.test(e.message))
  await assert.rejects(endpoints.save('alice', { preset: 'modal', baseUrl: srv.url, proxyKey: TOKEN }, rt), /token secret too/)
  await assert.rejects(endpoints.save('alice', { preset: 'modal', baseUrl: srv.url, proxySecret: SECRET }, rt), /token id too/)

  const saved = await endpoints.save('alice', { preset: 'modal', name: 'GPU box', baseUrl: srv.url, proxyKey: TOKEN, proxySecret: SECRET }, rt)
  assert.equal(saved.hint, '')
  assert.equal(saved.name, 'GPU box')
  // No secret typed: the saved one is used.
  const edited = await endpoints.save('alice', { baseUrl: srv.url, name: 'GPU box', models: 'Qwen/Qwen3-8B' }, rt, saved.id)
  assert.equal(edited.preset, 'modal')
  assert.equal(edited.proxy, true)
  const other = await fakeModal(t, { proxy: true })
  await assert.rejects(endpoints.save('alice', { baseUrl: other.url, name: 'GPU box' }, rt, saved.id), /Modal-Secret again/)
  // Clearing the token id drops the token.
  const open = await fakeModal(t)
  const cleared = await endpoints.save('alice', { baseUrl: open.url, name: 'GPU box', proxyKey: '' }, rt, saved.id)
  assert.equal(cleared.proxy, undefined)
  assert.equal(open.seen[0].headers['modal-key'], undefined)
})

test('Modal on the hosted service: private addresses are refused before any request', async (t) => {
  const { endpoints, rt } = await setup(t, false)
  await assert.rejects(endpoints.save('alice', { preset: 'modal', baseUrl: 'https://127.0.0.1/v1', models: 'm' }, rt), /can’t reach that address/)
  await assert.rejects(endpoints.save('alice', { preset: 'modal', baseUrl: 'http://ws--app.modal.run' }, rt), /can’t reach that address|https/)
})

test('begin: the check runs in the background, then says how it ended (without the secrets)', async (t) => {
  const { endpoints, rt } = await setup(t)
  const srv = await fakeModal(t, { proxy: true })
  assert.equal(endpoints.begin('alice', { preset: 'modal', baseUrl: srv.url, key: KEY, proxyKey: TOKEN, proxySecret: SECRET }, rt), true)
  assert.equal(endpoints.check('alice')?.state, 'checking')
  // One at a time per owner.
  assert.equal(endpoints.begin('alice', { preset: 'modal', baseUrl: srv.url }, rt), false)
  await waitFor(() => !(endpoints.check('alice')?.state === 'checking'), { label: "!(endpoints.check('alice')?.state === 'checking')" })
  const done = endpoints.check('alice')
  assert.equal(done?.state, 'done')
  endpoints.clearCheck('alice')
  assert.equal(endpoints.check('alice'), undefined)

  endpoints.begin('bob', { preset: 'modal', baseUrl: srv.url, key: KEY, proxyKey: TOKEN, proxySecret: 'ws-wrong' }, rt)
  await waitFor(() => !(endpoints.check('bob')?.state === 'checking'), { label: "!(endpoints.check('bob')?.state === 'checking')" })
  const failed = endpoints.check('bob')
  assert.equal(failed?.state, 'failed')
  if (failed?.state !== 'failed') return
  assert.match(failed.error, /401/)
  assert.equal(failed.input.proxyKey, TOKEN)
  assert.equal((failed.input as Record<string, unknown>).proxySecret, undefined)
  assert.equal((failed.input as Record<string, unknown>).key, undefined)
})

test('the welcome card: a Modal tile, its form, and a waiting state that looks again', () => {
  const tiles = welcomePage({ name: '', creditStep: true, openrouter: true })
  // Modal and Self-host share the last row. With no OpenRouter, Self-host fills the odd row.
  assert.match(String(tiles.body), /<li><a class="wl-prov" href="\/\?connect=modal"><svg[^>]*>.*?<\/svg><span><b>Modal<\/b><small>Your endpoint<\/small>/)
  assert.match(String(tiles.body), /<li><a class="wl-prov" href="\/docs\/self-host">/)
  const fewer = String(welcomePage({ name: '', creditStep: true }).body)
  assert.match(fewer, /<li><a class="wl-prov" href="\/\?connect=modal">/)
  assert.match(fewer, /<li class="wide"><a class="wl-prov" href="\/docs\/self-host">/)

  const form = String(welcomePage({ name: '', creditStep: true, connecting: { provider: 'modal', error: 'A test message failed', values: { baseUrl: 'https://ws--app.modal.run', proxyKey: TOKEN } } }).body)
  assert.match(form, /name="action" value="modal-save"/)
  assert.match(form, /name="baseUrl"[^>]*value="https:\/\/ws--app\.modal\.run"/)
  assert.match(form, /name="proxyKey"[^>]*value="wk-a1/)
  assert.match(form, /role="alert">A test message failed/)

  const waiting = welcomePage({ name: '', creditStep: true, connecting: { provider: 'modal', waiting: true } })
  assert.equal(waiting.headers.refresh, '3; url=/?connect=modal')
  assert.match(String(waiting.body), /role="status">Waiting for Modal</)
  assert.match(modalWaitingPage(), /role="status">Waiting for Modal</)
})

test('a check outlives a restart: kept sealed on disk, resumed by the next process, a deploy not counted', async (t) => {
  const { dir, endpoints, rt, make } = await setup(t)
  let release!: () => void
  const hold = new Promise<void>((r) => (release = r))
  const srv = await fakeModal(t, { proxy: true, hold })
  endpoints.begin('alice', { preset: 'modal', baseUrl: srv.url, key: KEY, proxyKey: TOKEN, proxySecret: SECRET }, rt)
  await waitFor(() => srv.seen.some((s) => s.method === 'POST'), { label: "srv.seen.some((s) => s.method === 'POST')" })
  const kept = fs.readFileSync(fs.readdirSync(path.join(dir, 'checks')).map((n) => path.join(dir, 'checks', n))[0], 'utf8')
  assert.doesNotMatch(kept, /b2b2b2|z9z9z9/)
  // A deploy: the first process stops cleanly mid-check, and its cut-off call is an interruption, not a result.
  endpoints.markCleanStop()
  release()
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(endpoints.check('alice')?.state, 'checking')

  const next = make()
  assert.equal(next.check('alice')?.state, 'checking')
  assert.equal(await next.resumeChecks(async () => rt), 1)
  await waitFor(() => !(next.check('alice')?.state === 'checking'), { label: "!(next.check('alice')?.state === 'checking')" })
  const done = next.check('alice')
  assert.equal(done?.state, 'done')
  if (done?.state !== 'done') return
  assert.equal(done.server.proxy, true)
  assert.equal(next.list('alice').length, 1)
  const file = JSON.parse(fs.readFileSync(fs.readdirSync(path.join(dir, 'checks')).map((n) => path.join(dir, 'checks', n))[0], 'utf8'))
  assert.equal(file.resumed, undefined)
  assert.equal(file.input.key, undefined)
  assert.equal(file.input.proxySecret, undefined)
})

test('a check that keeps coming back from crashes ends as failed', async (t) => {
  const { endpoints, rt, make } = await setup(t)
  let release!: () => void
  const srv = await fakeModal(t, { hold: new Promise<void>((r) => (release = r)) })
  endpoints.begin('alice', { preset: 'modal', baseUrl: srv.url }, rt)
  await waitFor(() => srv.seen.some((s) => s.method === 'POST'), { label: "srv.seen.some((s) => s.method === 'POST')" })
  // Crashes: each new process starts with no clean stop before it (resumed runs wait on the same held server).
  for (let i = 0; i < MAX_CHECK_RESUMES - 1; i++) await make().resumeChecks(async () => rt)
  const last = make()
  assert.equal(await last.resumeChecks(async () => rt), 0)
  const c = last.check('alice')
  assert.equal(c?.state, 'failed')
  if (c?.state === 'failed') assert.match(c.error, /kept stopping/)
  // Let the held calls end before the test's folder goes.
  release()
  await new Promise((r) => setTimeout(r, 200))
})
