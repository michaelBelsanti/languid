// A tool call the model wrote as its reply's text (Inkling 2 Small, 2026-12-03: void.comind.network answered
// "share the feedback please" with the JSON below, shown as the reply) runs as the call it spells out.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai'
import { parseTextToolCall, withTextToolCall } from '../src/text-tool-call.ts'

const SEEN = '{"name":"feedback","args":{"call_intention":"Share error reports space with Languid maintainer"}}'
const TOOLS = ['feedback', 'feedback_share', 'bash']

const reply = (text: string, extra: Partial<AssistantMessage> = {}): AssistantMessage =>
  ({ role: 'assistant', content: [{ type: 'text', text }], api: 'openai-completions', provider: 'together', model: 'm', usage: {} as AssistantMessage['usage'], stopReason: 'stop', timestamp: 0, ...extra }) as AssistantMessage

test('the reply Inkling wrote becomes a feedback call', () => {
  const m = withTextToolCall(reply(SEEN), TOOLS)
  assert.equal(m.stopReason, 'toolUse')
  assert.equal(m.content.length, 1)
  const call = m.content[0] as ToolCall
  assert.equal(call.type, 'toolCall')
  assert.equal(call.name, 'feedback')
  assert.deepEqual(call.arguments, { call_intention: 'Share error reports space with Languid maintainer' })
  assert.match(call.id, /^text_[0-9a-f]{24}$/)
})

test('fences, tags and the other argument keys are taken too', () => {
  const want = { name: 'feedback_share', arguments: { call_intention: 'Share' } }
  assert.deepEqual(parseTextToolCall('```json\n{"name":"feedback_share","arguments":{"call_intention":"Share"}}\n```', TOOLS), want)
  assert.deepEqual(parseTextToolCall('<tool_call>\n{"name":"feedback_share","parameters":{"call_intention":"Share"}}\n</tool_call>', TOOLS), want)
  assert.deepEqual(parseTextToolCall('  {"name":"feedback_share","arguments":"{\\"call_intention\\":\\"Share\\"}"}  ', TOOLS), want)
  assert.deepEqual(parseTextToolCall('{"type":"function","function":{"name":"functions.feedback_share","arguments":{"call_intention":"Share"}}}', TOOLS), want)
})

test("a name that isn't a tool is still a call, so its result says so and the model tries again", () => {
  assert.deepEqual(parseTextToolCall('{"name":"share_feedback","args":{}}', TOOLS), { name: 'share_feedback', arguments: {} })
  assert.equal(parseTextToolCall('{"name":"Ada Lovelace, mathematician","args":{}}', TOOLS), undefined)
})

test('anything else stays a reply', () => {
  for (const text of [
    'Sure: {"name":"feedback","args":{}}',
    '{"name":"feedback","args":{},"note":"x"}',
    '{"name":"feedback"}',
    '{"name":"feedback","args":[1]}',
    '{"name":"feedback","args":"not json"}',
    '[{"name":"feedback","args":{}}]',
    '{"name":"feedback","args":{}',
    'Done.',
  ]) {
    const m = reply(text)
    assert.equal(withTextToolCall(m, TOOLS), m, text)
  }
  // A reply that called a tool already, or was cut off, is left as it was.
  const called = reply(SEEN, { content: [{ type: 'text', text: SEEN }, { type: 'toolCall', id: 'a', name: 'bash', arguments: {} }] as AssistantMessage['content'], stopReason: 'toolUse' })
  assert.equal(withTextToolCall(called, TOOLS), called)
  const cut = reply(SEEN, { stopReason: 'length' })
  assert.equal(withTextToolCall(cut, TOOLS), cut)
})

test('thinking stays with the call', () => {
  const m = withTextToolCall(reply(SEEN, { content: [{ type: 'thinking', thinking: 'they asked' }, { type: 'text', text: SEEN }] as AssistantMessage['content'] }), TOOLS)
  assert.deepEqual(m.content.map((c) => c.type), ['thinking', 'toolCall'])
})
