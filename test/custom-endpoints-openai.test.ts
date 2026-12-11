// Own model servers in OpenAI's Chat Completions format (src/custom-endpoints.ts): Ollama, vLLM, LM Studio,
// llama.cpp, Together, Groq, co/core. A fake server here speaks the format the way Ollama does (checked
// against Ollama 0.40.22 on 2026-12-11: tool calls, reasoning, usage with cached tokens in a last chunk).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Api, Model } from '@earendil-works/pi-ai'
import { chatToSse, CustomEndpoints, splitThinkTags, endpointFetch, endpointStream, formatFromUrl, formatOf, normalizeBaseUrl, OPENAI_COMPAT } from '../src/custom-endpoints.ts'
import { addServerPage, editServerPage, ownServerRows } from '../src/own-server-section.ts'

type Ctx = Parameters<ModelRuntime['streamSimple']>[1] & Parameters<ReturnType<typeof endpointStream>>[1]
const ctx = (c: object) => c as unknown as Ctx
const KEY = 'test-key-' + 'q7'.repeat(12)

interface Body {
  model?: string
  stream?: boolean
  stream_options?: unknown
  store?: unknown
  max_tokens?: number
  max_completion_tokens?: number
  prompt_cache_key?: unknown
  reasoning_effort?: unknown
  tools?: { type: string; function: { name: string; strict?: unknown } }[]
  tool_choice?: unknown
  messages?: { role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: string }[]
}
type Reply = { status?: number; type?: string; body: string }

const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
const usageChunk = (u: object) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: u })}\n\n`
const sse = (...parts: string[]) => ({ type: 'text/event-stream', body: `${parts.join('')}data: [DONE]\n\n` })
const completion = (message: object, finish = 'stop', usage: object = { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 }) =>
  JSON.stringify({ id: 'c1', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }], usage })

/** A fake Chat Completions server: GET /v1/models lists `models`; `reply` answers each POST /v1/chat/completions. */
async function fakeServer(t: { after: (fn: () => void) => void }, o: { models?: unknown; reply: (body: Body, n: number) => Reply }) {
  const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: Body }[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body })
      if (req.method === 'GET' && req.url?.split('?')[0] === '/v1/models') {
        res.writeHead(o.models ? 200 : 404, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(o.models ?? { error: { message: 'not found' } }))
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const r = o.reply(body, seen.filter((s) => s.method === 'POST').length)
        res.writeHead(r.status ?? 200, { 'content-type': r.type ?? 'application/json' })
        return res.end(r.body)
      }
      res.writeHead(404)
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, posts: () => seen.filter((s) => s.method === 'POST') }
}

function secretKey(t: { after: (fn: () => void) => void }) {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  t.after(() => {
    if (before === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = before
  })
}

async function setup(t: { after: (fn: () => void) => void }) {
  secretKey(t)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-custom-oai-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const endpoints = new CustomEndpoints({ dir: (did) => path.join(dir, did), allowLocal: true })
  const rt = await ModelRuntime.create({ authPath: path.join(dir, 'auth.json'), modelsPath: null, refreshOnCreate: false })
  return { dir, endpoints, rt }
}

const tool = { name: 'lookup', description: 'Look something up', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } }

test('addresses: /v1/chat/completions comes off, and names the OpenAI format', () => {
  assert.equal(normalizeBaseUrl('https://cocore.dev/v1/chat/completions'), 'https://cocore.dev')
  assert.equal(normalizeBaseUrl('https://api.groq.com/openai/v1'), 'https://api.groq.com/openai')
  assert.equal(normalizeBaseUrl('http://localhost:11434/v1/chat/completions/', { allowLocal: true }), 'http://localhost:11434')
  assert.equal(formatFromUrl('https://cocore.dev/v1/chat/completions'), 'openai')
  assert.equal(formatFromUrl('https://models.example.com/v1/messages'), 'anthropic')
  assert.equal(formatFromUrl('https://models.example.com/v1'), undefined)
  assert.equal(formatFromUrl('not a url'), undefined)
  // Servers saved before formats existed speak Anthropic's.
  assert.equal(formatOf({}), 'anthropic')
})

test('an OpenAI-format server: listed models, a test message with a tool, then text and tool turns through pi with nothing a plain server rejects', async (t) => {
  const { dir, endpoints, rt } = await setup(t)
  const srv = await fakeServer(t, {
    models: { object: 'list', data: [{ id: 'qwen3:8b', object: 'model', owned_by: 'library', max_model_len: 40960 }] },
    reply: (body, n) => {
      if (!body.stream) return { body: completion({ content: 'OK' }) }
      if (n === 2) return sse(chunk({ role: 'assistant', content: '' }), chunk({ reasoning: 'Thinking it over.' }), chunk({ content: 'Hello ' }), chunk({ content: 'there' }), chunk({}, 'stop'), usageChunk({ prompt_tokens: 120, completion_tokens: 7, total_tokens: 127, prompt_tokens_details: { cached_tokens: 100 } }))
      if (n === 3) return sse(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '' } }] }), chunk({ tool_calls: [{ index: 0, function: { arguments: '{"q":"x"}' } }] }), chunk({}, 'tool_calls'))
      return sse(chunk({ content: 'Found it.' }), chunk({}, 'stop'))
    },
  })
  const saved = await endpoints.save('alice', { name: 'Home Ollama', baseUrl: `${srv.url}/v1/chat/completions`, key: KEY, auth: 'x-api-key', reasoning: true }, rt)
  assert.equal(saved.format, 'openai')
  assert.equal(saved.auth, 'bearer')
  assert.equal(saved.baseUrl, srv.url)
  assert.deepEqual(saved.models, [{ id: 'qwen3:8b', name: 'qwen3:8b', contextWindow: 40960 }])
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'alice', 'custom-endpoints.json'), 'utf8'), /q7q7q7/)

  const list = srv.seen.find((s) => s.method === 'GET')!
  assert.equal(list.url, '/v1/models')
  assert.equal(list.headers.authorization, `Bearer ${KEY}`)
  const probe = srv.posts()[0]
  assert.equal(probe.headers.authorization, `Bearer ${KEY}`)
  assert.equal(probe.headers['x-api-key'], undefined)
  assert.equal(probe.headers['anthropic-version'], undefined)
  assert.equal(probe.body.max_tokens, 16)
  assert.deepEqual(probe.body.tools?.map((x) => x.function.name), ['ping'])

  const model = rt.getModel(saved.provider, 'qwen3:8b')!
  assert.equal(model.api, 'openai-completions')
  assert.equal(model.baseUrl, `${srv.url}/v1`)
  assert.equal(model.contextWindow, 40960)

  const text = await rt.streamSimple(model, ctx({ systemPrompt: 'Be brief.', messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }), { reasoning: 'low', sessionId: 'thread-1' }).result()
  assert.equal(text.stopReason, 'stop', text.errorMessage ?? '')
  assert.deepEqual(text.content.filter((c) => c.type === 'text'), [{ type: 'text', text: 'Hello there' }])
  assert.equal((text.content.find((c) => c.type === 'thinking') as { thinking: string }).thinking, 'Thinking it over.')
  assert.equal(text.usage.input, 20)
  assert.equal(text.usage.cacheRead, 100)
  assert.equal(text.usage.output, 7)
  const sent = srv.posts()[1]
  assert.equal(sent.headers.authorization, `Bearer ${KEY}`)
  assert.equal(sent.body.stream, true)
  assert.deepEqual(sent.body.stream_options, { include_usage: true })
  assert.equal(sent.body.store, undefined)
  assert.equal(sent.body.prompt_cache_key, undefined)
  assert.equal(sent.body.max_completion_tokens, undefined)
  assert.equal(typeof sent.body.max_tokens, 'number')
  assert.equal(sent.body.reasoning_effort, 'low')
  assert.equal(sent.body.messages?.[0].role, 'system')
  assert.equal(sent.headers['x-session-affinity'], undefined)

  const call = await rt.streamSimple(model, ctx({ messages: [{ role: 'user', content: 'look it up', timestamp: Date.now() }], tools: [tool] })).result()
  assert.equal(call.stopReason, 'toolUse', call.errorMessage ?? '')
  const tc = call.content.find((c) => c.type === 'toolCall') as { id: string; name: string; arguments: unknown }
  assert.equal(tc.name, 'lookup')
  assert.deepEqual(tc.arguments, { q: 'x' })
  const withTools = srv.posts()[2]
  assert.equal(withTools.body.tools?.[0].function.strict, undefined)

  // The tool's result goes back as a tool message, and the model answers.
  const after = await rt.streamSimple(model, ctx({
    messages: [
      { role: 'user', content: 'look it up', timestamp: Date.now() },
      call,
      { role: 'toolResult', toolCallId: tc.id, toolName: 'lookup', content: [{ type: 'text', text: 'x is 42' }], isError: false, timestamp: Date.now() },
    ],
    tools: [tool],
  })).result()
  assert.equal(after.stopReason, 'stop', after.errorMessage ?? '')
  const replay = srv.posts()[3].body.messages!
  assert.ok(replay.some((m) => m.role === 'assistant' && Array.isArray(m.tool_calls)))
  assert.ok(replay.some((m) => m.role === 'tool' && m.tool_call_id === 'call_1'))
})

test('a keyless OpenAI-format server sends no Authorization anywhere', async (t) => {
  const { dir, endpoints, rt } = await setup(t)
  const srv = await fakeServer(t, {
    models: { data: [{ id: 'llama3.2' }] },
    reply: (body) => (body.stream ? sse(chunk({ content: 'hey' }), chunk({}, 'stop')) : { body: completion({ content: 'OK' }) }),
  })
  // Anthropic's format needs a key.
  await assert.rejects(endpoints.save('alice', { name: 'Box', baseUrl: srv.url, format: 'anthropic' }, rt), /API key/)
  const saved = await endpoints.save('alice', { name: 'Box', baseUrl: srv.url, format: 'openai' }, rt)
  assert.equal(saved.hint, '')
  assert.match(fs.readFileSync(path.join(dir, 'alice', 'custom-endpoints.json'), 'utf8'), /"key":""/)
  const r = await rt.streamSimple(rt.getModel(saved.provider, 'llama3.2')!, ctx({ messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] })).result()
  assert.equal(r.stopReason, 'stop', r.errorMessage ?? '')
  for (const s of srv.seen) assert.equal(s.headers.authorization, undefined, `${s.method} ${s.url}`)
  // Editing keeps the format and the (missing) key; a changed address needs no key either.
  const edited = await endpoints.save('alice', { name: 'Box 2', baseUrl: srv.url.replace('127.0.0.1', 'localhost') }, rt, saved.id)
  assert.equal(edited.format, 'openai')
  assert.equal(edited.provider, saved.provider)
})

test('a model that refuses tools fails at connect time, saying agents need them', async (t) => {
  const { endpoints, rt } = await setup(t)
  const srv = await fakeServer(t, {
    reply: () => ({ status: 400, body: JSON.stringify({ error: { message: 'registry.ollama.ai/library/gemma3:270m does not support tools', type: 'invalid_request_error' } }) }),
  })
  await assert.rejects(endpoints.save('alice', { name: 'G', baseUrl: srv.url, format: 'openai', models: 'gemma3:270m' }, rt), /doesn’t take tools, and agents need them \(400: .*does not support tools\)/)
  assert.deepEqual(endpoints.list('alice'), [])
})

test('a server that ignores stream: true and answers with JSON still streams through pi, tool calls and usage included', async (t) => {
  const { endpoints, rt } = await setup(t)
  const srv = await fakeServer(t, {
    reply: (body, n) => n === 1
      ? { body: completion({ content: 'OK' }) }
      : { body: completion({ content: null, reasoning_content: 'Need a lookup.', tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'lookup', arguments: '{"q":"y"}' } }] }, 'tool_calls', { prompt_tokens: 50, completion_tokens: 8, total_tokens: 58 }) },
  })
  const saved = await endpoints.save('alice', { name: 'J', baseUrl: srv.url, format: 'openai', key: KEY, models: 'm', reasoning: true }, rt)
  const r = await rt.streamSimple(rt.getModel(saved.provider, 'm')!, ctx({ messages: [{ role: 'user', content: 'find y', timestamp: Date.now() }], tools: [tool] })).result()
  assert.equal(r.stopReason, 'toolUse', r.errorMessage ?? '')
  assert.deepEqual((r.content.find((c) => c.type === 'toolCall') as { arguments: unknown }).arguments, { q: 'y' })
  assert.equal((r.content.find((c) => c.type === 'thinking') as { thinking: string }).thinking, 'Need a lookup.')
  assert.equal(r.usage.input, 50)
  assert.equal(r.usage.output, 8)
})

test('chatToSse: one chunk per part, the finish reason, then usage and [DONE]', () => {
  const out = chatToSse(JSON.parse(completion({ content: 'hi', tool_calls: [{ id: 'a', type: 'function', function: { name: 'f', arguments: '{}' } }] }, 'tool_calls')))
  const events = out.trim().split('\n\n').map((l) => l.replace(/^data: /, ''))
  assert.equal(events.at(-1), '[DONE]')
  const parsed = events.slice(0, -1).map((e) => JSON.parse(e))
  assert.ok(parsed.every((p) => p.object === 'chat.completion.chunk'))
  assert.equal(parsed.find((p) => p.choices[0]?.delta?.content)?.choices[0].delta.content, 'hi')
  assert.equal(parsed.find((p) => p.choices[0]?.delta?.tool_calls)?.choices[0].delta.tool_calls[0].function.name, 'f')
  assert.equal(parsed.find((p) => p.choices[0]?.finish_reason)?.choices[0].finish_reason, 'tool_calls')
  assert.deepEqual(parsed.at(-1).usage, { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 })
  // No finish reason given: tool_calls when there are calls, else stop.
  assert.match(chatToSse({ choices: [{ message: { content: 'x' } }] }), /"finish_reason":"stop"/)
})

test('a server that rejects stream_options gets the request once more without it', async (t) => {
  const srv = await fakeServer(t, {
    reply: (body, n) => n === 1
      ? { status: 400, body: JSON.stringify({ error: { message: 'Unrecognized request argument supplied: stream_options' } }) }
      : sse(chunk({ content: 'fine' })),
  })
  const stream = endpointStream('bearer', () => KEY, endpointFetch({ allowLocal: true }))
  const model = { id: 'm', name: 'm', api: 'openai-completions', provider: 'custom-abc', baseUrl: `${srv.url}/v1`, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100, compat: OPENAI_COMPAT } as unknown as Model<Api>
  const r = await stream(model, ctx({ messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }), { maxRetries: 0 }).result()
  // The stream ended without a finish_reason: read as a stop.
  assert.equal(r.stopReason, 'stop', r.errorMessage ?? '')
  assert.deepEqual(r.content, [{ type: 'text', text: 'fine' }])
  const posts = srv.posts()
  assert.equal(posts.length, 2)
  assert.deepEqual(posts[0].body.stream_options, { include_usage: true })
  assert.equal(posts[1].body.stream_options, undefined)
})

test('the page offers the format, and shows an OpenAI-format or keyless server as such', () => {
  const add = addServerPage()
  assert.match(add, /name="format"/)
  assert.match(add, /<option value="openai">OpenAI Chat Completions/)
  assert.doesNotMatch(add, /id="own-key"[^>]*required/)
  const view = { id: 'abc123', provider: 'custom-abc123', name: 'Box', baseUrl: 'https://box.example.com', format: 'openai' as const, auth: 'bearer' as const, hint: '', models: [{ id: 'm', name: 'm' }], contextWindow: 128_000, maxTokens: 8192, reasoning: false, images: false, addedAt: '' }
  assert.match(editServerPage(view), /<option value="openai" selected>/)
  assert.match(editServerPage(view), /no key/)
  assert.match(ownServerRows([view]), /OpenAI format/)
})

test('thinking written into the text (<think> tags, or a lone </think> as Qwen 3.5 on co/core sends) ends up as thinking', async (t) => {
  assert.deepEqual(splitThinkTags({ content: [{ type: 'text', text: 'Plan it.\n</think>\n\nHello there.' }] }).content, [{ type: 'thinking', thinking: 'Plan it.' }, { type: 'text', text: 'Hello there.' }])
  assert.deepEqual(splitThinkTags({ content: [{ type: 'text', text: '<think>Hmm</think>Hi' }] }).content, [{ type: 'thinking', thinking: 'Hmm' }, { type: 'text', text: 'Hi' }])
  // Cut off while thinking: all thinking.
  assert.deepEqual(splitThinkTags({ content: [{ type: 'text', text: '<think>still going' }] }).content, [{ type: 'thinking', thinking: 'still going' }])
  // Plain text and tool calls are left alone.
  const plain = { content: [{ type: 'text', text: 'Use <think> tags like this' }, { type: 'toolCall', id: 'a', name: 'f', arguments: {} }] }
  assert.equal(splitThinkTags(plain), plain)

  const { endpoints, rt } = await setup(t)
  const srv = await fakeServer(t, {
    reply: (body) => (body.stream ? sse(chunk({ content: 'The user wants a greeting.\n' }), chunk({ content: '</think>\n\nHello!' }), chunk({}, 'stop')) : { body: completion({ content: 'OK' }) }),
  })
  const saved = await endpoints.save('alice', { name: 'Mlx', baseUrl: srv.url, format: 'openai', key: KEY, models: 'qwen3.5' }, rt)
  const r = await rt.streamSimple(rt.getModel(saved.provider, 'qwen3.5')!, ctx({ messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] })).result()
  assert.deepEqual(r.content, [{ type: 'thinking', thinking: 'The user wants a greeting.' }, { type: 'text', text: 'Hello!' }])
})
