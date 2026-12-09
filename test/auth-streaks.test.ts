// Repeated sign-in failures per owner and provider reach the ops log once per streak (src/auth-streaks.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { AUTH_STREAK, AuthStreaks } from '../src/auth-streaks.ts'

const refused = { stopReason: 'error' as const, errorMessage: 'Your authentication token has expired. Please try signing in again. (401)' }

test('three sign-in failures in a row fire once; success, other errors and other providers keep apart', () => {
  const fired: string[] = []
  const s = new AuthStreaks((owner, provider, count) => fired.push(`${owner} ${provider} ${count}`))
  for (let i = 0; i < AUTH_STREAK - 1; i++) s.observe('did:a', 'openai-codex', refused)
  s.observe('did:a', 'anthropic', refused)
  s.observe('did:b', 'openai-codex', refused)
  assert.deepEqual(fired, [])
  s.observe('did:a', 'openai-codex', { stopReason: 'aborted' })
  s.observe('did:a', 'openai-codex', refused)
  assert.deepEqual(fired, ['did:a openai-codex 3'])
  for (let i = 0; i < 5; i++) s.observe('did:a', 'openai-codex', refused)
  assert.equal(fired.length, 1, 'once per streak')
  s.observe('did:a', 'openai-codex', { stopReason: 'stop' })
  s.observe('did:b', 'openai-codex', { stopReason: 'error', errorMessage: 'overloaded (529)' })
  for (let i = 0; i < AUTH_STREAK; i++) s.observe('did:a', 'openai-codex', { stopReason: 'error', errorMessage: 'Incorrect API key provided' })
  assert.equal(fired.length, 2, 'a success starts a new streak')
  assert.equal(s.observe('did:b', 'openai-codex', refused), undefined)
  assert.equal(fired.length, 2, 'a different error broke did:b’s streak')
})

test('watch passes calls through and observes streams and completes', async () => {
  const fired: string[] = []
  const s = new AuthStreaks((owner, provider) => fired.push(`${owner} ${provider}`))
  type M = { provider: string }
  const models = {
    getAvailable: async () => ['x'],
    streamSimple(model: M, _c: object) {
      const out = createAssistantMessageEventStream()
      queueMicrotask(() => {
        const error = { role: 'assistant', content: [], api: 'x', provider: model.provider, model: 'm', usage: {}, stopReason: 'error', errorMessage: refused.errorMessage, timestamp: 0 }
        out.push({ type: 'error', reason: 'error', error } as unknown as Parameters<typeof out.push>[0])
        out.end()
      })
      return out
    },
    async completeSimple(_m: M, _c: object): Promise<never> {
      throw new Error('401 Unauthorized')
    },
  }
  const w = s.watch(models as unknown as Parameters<typeof s.watch>[0], 'did:a') as unknown as typeof models
  assert.deepEqual(await w.getAvailable(), ['x'])
  for (let i = 0; i < 2; i++) for await (const _ of w.streamSimple({ provider: 'openai-codex' }, {})) void _
  await assert.rejects(() => w.completeSimple({ provider: 'openai-codex' }, {}), /401/)
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(fired, ['did:a openai-codex'])
})

test("OpenAI's invalidated ChatGPT token counts as a sign-in failure, and ChatGPT renewal treats it as refused", async () => {
  const { AUTH_FAILURE } = await import('../src/auth-streaks.ts')
  const { REFUSED } = await import('../src/chatgpt.ts')
  const msg = 'Encountered invalidated oauth token for user, failing request'
  assert.match(msg, AUTH_FAILURE)
  assert.match(msg, REFUSED)
  assert.doesNotMatch('the context window was exceeded', AUTH_FAILURE)
})
