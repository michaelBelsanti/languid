import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { CHAT_JS } from '../src/web.ts'

// The reply is not streamed into the thread. While a run works, one quiet line
// ("… is working") holds the place the reply will land; tool-call and approval
// cards still appear live. Languid does not type.

test('chat script parses', () => {
  assert.doesNotThrow(() => new vm.Script(CHAT_JS))
})

test('no partial-token streaming into the log', () => {
  assert.doesNotMatch(CHAT_JS, /showPartial/)
  assert.doesNotMatch(CHAT_JS, /msg assistant live/)
})

test('a working placeholder holds the reply’s place and is cleared by the final text', () => {
  assert.match(CHAT_JS, /msg assistant working/)
  assert.match(CHAT_JS, /function ensurePending\(/)
  assert.match(CHAT_JS, /function clearPending\(/)
  // The final text path clears the placeholder before rendering the reply.
  assert.match(CHAT_JS, /clearPending\(\)\s*\n\s*fadeIn\(add\(render\(el\('div', 'msg assistant'\)/)
})
