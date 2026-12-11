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

// Andy's self-host trial (2026-12-03): a Qwen model on a llama.cpp-style server wrote its <tool_call> block inline with
// prose around it; the block was shown as the reply and no routine was made.
const ROUTINE = ['routine', 'xrpc', 'web_fetch']

test('inline <tool_call> blocks with prose around them become calls, and the prose stays', () => {
  const text = 'Setting that up now.\n<tool_call>\n{"name": "routine", "arguments": {"every": "10m", "prompt": "check in"}}\n</tool_call>'
  const m = withTextToolCall(reply(text), ROUTINE)
  assert.equal(m.stopReason, 'toolUse')
  assert.deepEqual(m.content.map((c) => c.type), ['text', 'toolCall'])
  assert.equal((m.content[0] as { text: string }).text, 'Setting that up now.')
  assert.deepEqual((m.content[1] as ToolCall).arguments, { every: '10m', prompt: 'check in' })
  // Two calls in one reply, and a closing tag the server dropped.
  const two = withTextToolCall(reply('<tool_call>{"name":"xrpc","arguments":{"a":1}}</tool_call>\n<tool_call>{"name":"web_fetch","arguments":{"url":"http://x"}}'), ROUTINE)
  assert.deepEqual(two.content.map((c) => (c as ToolCall).name), ['xrpc', 'web_fetch'])
})

test('Qwen3-Coder <function=…> and Mistral [TOOL_CALLS] markup become calls', () => {
  const coder = withTextToolCall(reply('<tool_call>\n<function=routine>\n<parameter=every>\n10m\n</parameter>\n<parameter=count>\n3\n</parameter>\n</function>\n</tool_call>'), ROUTINE)
  assert.equal(coder.stopReason, 'toolUse')
  assert.deepEqual((coder.content[0] as ToolCall).arguments, { every: '10m', count: 3 })
  const bare = withTextToolCall(reply('<function=xrpc><parameter=nsid>a.b.c</parameter></function>'), ROUTINE)
  assert.deepEqual(bare.content[0], { ...(bare.content[0] as ToolCall), name: 'xrpc', arguments: { nsid: 'a.b.c' } })
  const array = withTextToolCall(reply('[TOOL_CALLS][{"name":"routine","arguments":{"every":"1h"}},{"name":"xrpc","arguments":{}}]'), ROUTINE)
  assert.deepEqual(array.content.map((c) => (c as ToolCall).name), ['routine', 'xrpc'])
  const args = withTextToolCall(reply('[TOOL_CALLS]routine[ARGS]{"every":"1h"}[TOOL_CALLS]xrpc[CALL_ID]abc123[ARGS]{}'), ROUTINE)
  assert.deepEqual(args.content.map((c) => [(c as ToolCall).name, (c as ToolCall).arguments]), [['routine', { every: '1h' }], ['xrpc', {}]])
})

test('call markup that does not parse fails the reply with an error, never shows as text', () => {
  for (const text of ['<tool_call>\n{"name": "routine", "arguments": {"every": </tool_call>', 'Sure.\n<tool_call>not json</tool_call>', '[TOOL_CALLS]{oops', '<function=routine><junk/></function>']) {
    const m = withTextToolCall(reply(text, { content: [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text }] as AssistantMessage['content'] }), ROUTINE)
    assert.equal(m.stopReason, 'error', text)
    assert.match(m.errorMessage!, /tool call as text that Languid couldn't read/)
    assert.deepEqual(m.content, [{ type: 'thinking', thinking: 'plan' }, { type: 'text', text: '' }])
  }
})

test('markup inside code is text: an agent explaining the format is left alone', () => {
  for (const text of ['Hermes models write `<tool_call>` tags.', 'Like this:\n```\n<tool_call>{"name":"x"}\n```\nThat is all.']) {
    const m = reply(text)
    assert.equal(withTextToolCall(m, ROUTINE), m, text)
  }
})
