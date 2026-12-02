import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contexts, usable } from '../scripts/blip-ft/contexts.ts'
import { allPass, balance, contaminated, toChat } from '../scripts/blip-ft/dataset.ts'

const OWNER = 'did:plc:3jw2qiqupgaw4rnnmknv44y2'

test('a trial’s trajectory as a chat: system prompt, seeded history, native tool calls and results, final reply', () => {
  const ex = toChat({
    agent: { tool_definitions: [{ type: 'function', function: { name: 'block_read', description: 'Read a block', parameters: { type: 'object' } } }] },
    steps: [
      { source: 'system', message: 'You are Blip.' },
      { source: 'user', message: 'earlier', extra: { is_copied_context: true } },
      { source: 'agent', message: 'earlier reply', extra: { is_copied_context: true } },
      { source: 'user', message: 'What do you know about me?' },
      { source: 'agent', message: '', model_name: 'languid/inkling-2-small', reasoning_content: 'check memory', tool_calls: [{ tool_call_id: 'c1', function_name: 'block_read', arguments: { call_intention: 'look', label: 'owner' } }], observation: { results: [{ source_call_id: 'c1', content: 'Cameron makes music' }] } },
      { source: 'agent', message: 'You make music.', model_name: 'languid/inkling-2-small' },
    ],
  })!
  assert.equal(ex.prompt, 'What do you know about me?')
  assert.deepEqual(ex.models, ['languid/inkling-2-small'])
  assert.deepEqual(ex.messages.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'tool', 'assistant'])
  assert.deepEqual(ex.messages[4].tool_calls, [{ id: 'c1', type: 'function', function: { name: 'block_read', arguments: '{"call_intention":"look","label":"owner"}' } }])
  assert.equal(ex.messages[4].content, null)
  assert.equal(ex.messages[4].reasoning_content, 'check memory')
  assert.deepEqual(ex.messages[5], { role: 'tool', tool_call_id: 'c1', content: 'Cameron makes music' })
  assert.equal(ex.tools.length, 1)
  // No final text reply (it stopped on a tool call), or no system prompt: not an example.
  assert.equal(toChat({ agent: {}, steps: [{ source: 'system', message: 's' }, { source: 'user', message: 'u' }, { source: 'agent', message: '', tool_calls: [{ tool_call_id: 'x', function_name: 'f', arguments: {} }] }] }), undefined)
  assert.equal(toChat({ agent: {}, steps: [{ source: 'user', message: 'u' }, { source: 'agent', message: 'r' }] }), undefined)
})

test('decontamination: a shared 8-gram or the same message', () => {
  const held = ['What does a reverse proxy actually do in a typical web setup?', 'hi there']
  assert.ok(contaminated('so what does a reverse proxy actually do in a typical web setup, roughly', held))
  assert.ok(contaminated('Hi there!', held))
  assert.ok(!contaminated('How do I configure nginx as a proxy?', held))
  assert.ok(allPass({ a: true, b: true }))
  assert.ok(!allPass({ a: true, b: undefined }))
})

test('trace contexts: a person’s messages, history only from the owner and Inkling', () => {
  const step = (source: string, message: string, extra: Record<string, unknown> = {}, model_name?: string) => ({ source, message, extra: { record: `x/${Math.random().toString(36).slice(2)}`, ...extra }, ...(model_name ? { model_name } : {}) })
  const owner = { author: OWNER, via: 'web' }
  const cases = contexts([
    { session_id: 't1', steps: [step('user', 'What should I practice on piano this week?', owner), step('agent', 'Scales.', {}, 'openai-codex/gpt-6.1-sol'), step('user', 'And what about sight reading practice?', owner)] },
    { session_id: 't2', steps: [step('user', 'Tell me about the telegram bot setup', owner), step('agent', 'It runs on the host.', {}, 'languid/inkling-2-small'), step('user', 'How could we improve it next week?', owner)] },
    { session_id: 't3', steps: [step('user', 'a message from a guest in discord', { author: 'did:plc:guest', via: 'discord' }), step('user', 'wake up and review', { author: OWNER, wakeup: 'x' })] },
  ], 10)
  const turns = cases.map((c) => (c.value.steps as { turns: string[] }[])[0].turns[0]).sort()
  // t1's follow-up has a GPT reply in its history: left out. t2's is all Inkling: kept, with history.
  assert.deepEqual(turns, ['How could we improve it next week?', 'Tell me about the telegram bot setup', 'What should I practice on piano this week?'])
  const followUp = cases.find((c) => (c.value.steps as { turns: string[] }[])[0].turns[0].startsWith('How could'))!
  assert.equal((followUp.value.seed as unknown[]).length, 3)
  assert.ok(!usable('ok'))
  assert.ok(!usable('```\nlog output\n```'))
})

test('balance: a few examples per case, sampled first, and no family over its share', () => {
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => ({ source: 'p1', family: 'questions', origin: i < 2 ? 'rewrite' : 'sampled' })),
    ...Array.from({ length: 4 }, (_, i) => ({ source: `p${i + 2}`, family: 'questions', origin: 'rewrite' })),
    ...Array.from({ length: 2 }, (_, i) => ({ source: `d${i}`, family: 'dashes', origin: 'sampled' })),
    ...Array.from({ length: 2 }, (_, i) => ({ source: `c${i}`, family: 'trace-context', origin: 'sampled' })),
  ]
  const kept = balance(rows, 3, 0.5)
  const p1 = kept.filter((r) => r.source === 'p1')
  assert.ok(p1.length <= 3 && p1.every((r) => r.origin === 'sampled'))
  const questions = kept.filter((r) => r.family === 'questions').length
  assert.ok(questions <= kept.length * 0.5, `${questions} of ${kept.length}`)
  // The cut spreads across cases rather than keeping one case's examples.
  assert.ok(new Set(kept.filter((r) => r.family === 'questions').map((r) => r.source)).size >= 3)
})
