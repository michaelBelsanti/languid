import assert from 'node:assert/strict'
import test from 'node:test'
import { appHistory, type AppMessage, type AppRunEnd, type AppStep } from '../src/app-view.ts'

const at = (s: number) => new Date(s * 1000).toISOString()
const you = (n: number): AppMessage => ({ kind: 'you', text: 'Check', at: at(n) })
const step: AppStep = { what: 'Read notes', where: 'read', call: 'notes.md', status: 'done', output: 'One page' }
const progress: AppMessage = { kind: 'assistant', text: 'Checking.', at: at(3), calls: [step], stopReason: 'toolUse' }
const failed: AppMessage = { kind: 'assistant', text: '', at: at(4), calls: [], stopReason: 'error', errorMessage: 'UND_ERR_SOCKET private detail' }
const limit: AppRunEnd = { status: 'error', error: 'model error: Reached the 40-step limit', startedAt: at(2), finishedAt: at(5) }
const answer: AppMessage = { kind: 'assistant', text: 'One page.', at: at(9), calls: [], stopReason: 'stop' }
const done: AppRunEnd = { status: 'done', startedAt: at(8), finishedAt: at(10) }
const tail = { kind: 'reply', text: '', at: at(3), steps: 1, calls: [step], stepsTitle: 'Read notes', stepsLabel: '1 step' }

test('an end on a tool keeps its steps and the matching failure, with or without a failed message', () => {
  const log = [you(1), progress]
  const error = { error: 'Reached the 40-step limit', errorTone: 'quiet' }
  const stopped = appHistory(log, [limit], false)
  assert.deepEqual(stopped, [you(1), { kind: 'reply', text: 'Checking.', at: at(3), steps: 0, calls: [] }, { ...tail, ...error }])
  assert.deepEqual(appHistory([...log, failed], [limit], false).slice(2), [{ ...tail, at: at(4), ...error }])
  assert.deepEqual(appHistory([...log, you(7)], [limit], true), [...stopped, you(7)])
  assert.deepEqual(appHistory([...log, you(7), answer], [done, limit], false), [
    ...stopped, you(7), { kind: 'reply', text: 'One page.', at: at(9), steps: 0, calls: [] },
  ])
  assert.deepEqual(appHistory([...log, you(7)], [], false).slice(2), [tail, you(7)])
})

test('live and recovered turns omit failed attempts without losing work', () => {
  const log = [you(1), progress, failed, { ...failed, at: at(5) }]
  assert.deepEqual(appHistory(log, [limit], true).slice(2), [{ ...tail, at: at(5) }])
  const resumed = appHistory([...log, answer], [limit, done], false)
  assert.deepEqual(resumed.slice(2), [{ ...tail, at: at(9), text: 'One page.' }])
  assert.deepEqual(appHistory([...log, answer], [limit], false), resumed)
  assert.deepEqual(appHistory([you(1), progress], [done], false).at(-1), tail)
  assert.deepEqual(appHistory([you(7)], [limit], false), [you(7)])
})

test('return only safe words, including for a stored message alone and failure before any reply', () => {
  const history = appHistory([you(1), failed], [], false)
  assert.deepEqual(history[1], { kind: 'reply', text: '', at: at(4), steps: 0, calls: [], error: 'Connection dropped', errorTone: 'quiet' })
  const early = { kind: 'reply', text: '', at: at(1), steps: 0, calls: [] }
  assert.deepEqual(appHistory([you(1)], [{ ...limit, error: '401 private detail' }], false).at(-1), { ...early, error: 'Model sign-in failed', errorTone: 'action', errorLink: { href: '/settings/models', text: 'Model connections' } })
  const error = { ...failed, provider: 'openrouter', errorMessage: '402 private detail' }
  for (const ends of [[], [{ ...limit, error: 'model error: 402 private detail' }]]) {
    assert.deepEqual(appHistory([you(1), error], ends, false).at(-1), {
      ...early, at: at(4), error: 'Not enough OpenRouter credit', errorTone: 'action', errorLink: { href: 'https://openrouter.ai/settings/credits', text: 'OpenRouter credits' },
    })
  }
  assert.deepEqual(appHistory([you(1)], [{ ...limit, status: 'stopped' }], false).at(-1), { ...early, error: 'Stopped', errorTone: 'quiet' })
  assert.deepEqual(appHistory([you(1), { ...failed, text: 'Partial', stopReason: 'aborted' }], [], false).at(-1),
    { ...early, text: 'Partial', at: at(4), error: 'Stopped', errorTone: 'quiet' })
})
