import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Api, AssistantMessage, AssistantMessageEvent, Context, Model, Models } from '@earendil-works/pi-ai'
import { stallGuard, stallMessage } from '../src/stall-guard.ts'

const model = { api: 'openai-codex-responses', provider: 'openai-codex', id: 'gpt-6.3-astra' } as unknown as Model<Api>
const ctx = { messages: [] } as unknown as Context
const ev = (e: object) => e as AssistantMessageEvent
const msg = (content: AssistantMessage['content'] = []): AssistantMessage =>
  ({ role: 'assistant', content, api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() }) as AssistantMessage

/** Models whose stream yields `events` with `gapMs` between them, then (if `hang`) waits until aborted. */
function fake(events: AssistantMessageEvent[], opts: { gapMs?: number; hang?: boolean; seen?: { signal?: AbortSignal } } = {}): Models {
  return {
    streamSimple(_m: unknown, _c: unknown, o: { signal?: AbortSignal }) {
      if (opts.seen) opts.seen.signal = o.signal
      return (async function* () {
        for (const e of events) {
          await new Promise((r) => setTimeout(r, opts.gapMs ?? 1))
          yield e
        }
        // A real upstream that goes quiet still holds its socket open, which keeps the process up (the guard's own timer doesn't).
        if (opts.hang) {
          await new Promise((r) => {
            const socket = setInterval(() => undefined, 1000)
            o.signal?.addEventListener('abort', () => r(clearInterval(socket)), { once: true })
          })
        }
      })()
    },
  } as unknown as Models
}

test('a stream that goes quiet mid tool call ends with an error and aborts the upstream call (2026-12-15 pi hang)', async () => {
  const seen: { signal?: AbortSignal } = {}
  const partial = msg([{ type: 'toolCall', id: 'c1', name: 'memory', arguments: {} }])
  const models = stallGuard(fake([{ type: 'start', partial: msg() }, ev({ type: 'toolcall_start', contentIndex: 0, partial })], { hang: true, seen }), { outputMs: 40, thinkMs: 5_000 })
  const s = models.streamSimple(model, ctx, {})
  const types: string[] = []
  for await (const e of s) types.push(e.type)
  const r = await s.result()
  assert.deepEqual(types, ['start', 'toolcall_start', 'error'])
  assert.equal(r.stopReason, 'error')
  assert.equal(r.errorMessage, stallMessage(40))
  assert.equal(r.content.length, 0, 'a half-written tool call is dropped')
  assert.equal(seen.signal?.aborted, true)
})

test('before the reply starts, a long think gets the longer limit; a stream that keeps going is untouched', async () => {
  const done = msg([{ type: 'text', text: 'hi' }])
  const models = stallGuard(fake([{ type: 'start', partial: msg() }, ev({ type: 'thinking_delta', contentIndex: 0, delta: '…', partial: msg() }), { type: 'done', reason: 'stop', message: done }], { gapMs: 60 }), { outputMs: 20, thinkMs: 500 })
  const r = await models.streamSimple(model, ctx, {}).result()
  assert.equal(r.stopReason, 'stop')
  assert.equal(r.content[0]?.type, 'text')
})

test('the caller aborting still aborts the call, and other methods pass through', async () => {
  const ctl = new AbortController()
  const seen: { signal?: AbortSignal } = {}
  const base = Object.assign(fake([{ type: 'start', partial: msg() }], { hang: true, seen }), { getAvailable: async () => ['x'] })
  const models = stallGuard(base, { outputMs: 5_000, thinkMs: 5_000 })
  assert.deepEqual(await models.getAvailable(), ['x'])
  const s = models.streamSimple(model, ctx, { signal: ctl.signal })
  setTimeout(() => ctl.abort(), 20)
  const r = await s.result()
  assert.equal(r.stopReason, 'aborted')
  assert.equal(seen.signal?.aborted, true)
})
