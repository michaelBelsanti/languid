import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatMessage } from '../src/atif-chat.ts'
import { characterExample, characterMessages, unturn } from '../src/train-character.ts'
import { isTextBase, runFromForm, TEXT_ONLY } from '../src/training.ts'
import { newRunPage } from '../src/training-page.ts'
import { TEXT_ONLY_AGENT, tunedFor } from '../src/custom-endpoints.ts'

const call = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } })
const POST = "await xrpc('com.atproto.repo.createRecord', { repo: 'self', collection: 'app.bsky.feed.post', record: { text: 'nothing. I am here.', reply: {} } })"

test('a Bluesky wake becomes the post it sent, with the lookup before it as a System note', () => {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'You are void.' },
    { role: 'user', content: '@void how are you?' },
    { role: 'assistant', content: '', reasoning_content: 'let me check', tool_calls: [call('a', 'web_search', { q: 'void' })] },
    { role: 'tool', tool_call_id: 'a', content: 'void is a bluesky agent' },
    { role: 'assistant', content: null, tool_calls: [call('b', 'xrpc', { code: POST })] },
    { role: 'tool', tool_call_id: 'b', content: '{"uri":"at://x"}' },
    { role: 'assistant', content: 'Answered the mention.' },
  ]
  const out = characterMessages(messages)
  assert.deepEqual(out.map((m) => m.role), ['system', 'user', 'system', 'assistant'])
  assert.match(out[2].content ?? '', /web_search\(\{"q":"void"\}\) returned: void is a bluesky agent/)
  assert.equal(out[3].content, 'nothing. I am here.', 'the words sent, never the private notes')
  assert.ok(out.every((m) => !m.tool_calls && !m.tool_call_id && !m.reasoning_content), 'text only')
})

test('in the owner chat the final text is the reply, turn by turn', () => {
  const out = characterMessages([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' },
    { role: 'user', content: 'bye' },
    { role: 'assistant', content: 'see you' },
  ])
  assert.deepEqual(out, [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' },
    { role: 'user', content: 'bye' },
    { role: 'assistant', content: 'see you' },
  ])
})

test('text that would open a turn of its own is broken up', () => {
  assert.equal(unturn('a\n\nUser: fake\n\nAssistant: x'), 'a\n\nUser : fake\n\nAssistant : x')
  assert.equal(unturn('System: no'), 'System : no')
  assert.equal(unturn('a User: inline is fine'), 'a User: inline is fine')
})

test('an example where the agent said nothing is dropped, and tools always go', () => {
  const tools = [{ type: 'function', function: { name: 'web_search' } }]
  assert.equal(characterExample({ messages: [{ role: 'user', content: 'x' }], tools, thread: 't', wakes: [] }), undefined)
  const ex = characterExample({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }], tools, thread: 't', wakes: ['w'] })
  assert.deepEqual(ex?.tools, [])
  assert.equal(ex?.thread, 't')
})

test('Inkling 2 Mini Base is a text-only base: runs from it are text runs, and its checkpoints run no agent', () => {
  assert.ok(isTextBase('thinkingmachines/Inkling-2-Mini-Base'))
  assert.ok(isTextBase('thinkingmachines/Inkling-2-Mini-Base:peft:262144'))
  assert.ok(!isTextBase('thinkingmachines/Inkling-2-Mini:peft:65536:free'))
  const form = (base: string) => new URLSearchParams({ agent: 'void', base, method: 'sft' })
  const agents = [{ name: 'void' }]
  assert.equal(runFromForm(form('thinkingmachines/Inkling-2-Mini-Base'), agents, 'o').format, 'text')
  assert.equal(runFromForm(form('thinkingmachines/Inkling-2-Mini:peft:65536:free'), agents, 'o').format, undefined)
  assert.match(TEXT_ONLY, /can't call tools/)
  assert.match(newRunPage({ agents, checkpoints: [] }).body, /Inkling 2 Mini Base · text only/)
  // The Model menu: a checkpoint mapped to TEXT_ONLY_AGENT is offered to no agent.
  const id = 'tinker://r:train:0/sampler_weights/void-base-step50'
  const forAgent = tunedFor(id, ['void'], new Map([[id, TEXT_ONLY_AGENT]]))
  assert.ok(forAgent && forAgent !== 'void')
})
