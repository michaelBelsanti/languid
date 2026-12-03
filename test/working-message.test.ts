import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerToolIntentStatus } from '../packages/pi-languid/working-message.ts'

function fixture() {
  const handlers = new Map<string, Function>()
  const messages: (string | undefined)[] = []
  let attached = true
  const ctx = { hasUI: true, ui: { setWorkingMessage: (message?: string) => messages.push(message) } }
  registerToolIntentStatus({ on: (name: string, handler: Function) => handlers.set(name, handler) } as any, () => attached)
  return {
    messages, ctx,
    detach: () => { attached = false },
    emit: (name: string, event = {}) => handlers.get(name)!(event, ctx),
    start: (id: string, intention?: string) => handlers.get('tool_execution_start')!({ toolCallId: id, args: { call_intention: intention } }, ctx),
    end: (id: string, isError = false) => handlers.get('tool_execution_end')!({ toolCallId: id, isError }, ctx),
  }
}

test('tool intent replaces Working, stays on the latest step between steps, and clears when the run ends', () => {
  const f = fixture()
  f.start('a', 'Read the log')
  f.end('a')
  f.start('b', 'Run tests')
  f.end('b', true)
  assert.deepEqual(f.messages, ['Read the log', 'Run tests'])
  f.emit('agent_end')
  assert.deepEqual(f.messages, ['Read the log', 'Run tests', undefined])
})

test('parallel calls show the newest running intent, then the latest step', () => {
  const f = fixture()
  f.start('a', 'Read files')
  f.start('b', 'Check tests')
  f.end('b')
  assert.deepEqual(f.messages, ['Read files', 'Check tests', 'Read files'])
  f.end('a')
  assert.equal(f.messages.at(-1), 'Check tests', 'with none running, the latest step started')
  f.start('c', 'Older call')
  f.start('d', 'Newer call')
  f.end('c')
  assert.equal(f.messages.at(-1), 'Newer call')
  f.end('d')
  assert.equal(f.messages.at(-1), 'Newer call')
})

for (const event of ['agent_end', 'session_start', 'session_shutdown']) {
  test(`${event} clears stale intent, including interrupted calls`, () => {
    const f = fixture()
    f.start('a', 'Run command')
    f.emit(event)
    f.end('a')
    f.emit(event)
    assert.deepEqual(f.messages, ['Run command', undefined])
  })
}

test('ordinary pi sessions, missing intent and headless clients are unaffected', () => {
  const f = fixture()
  f.start('a')
  f.end('a')
  f.detach()
  f.start('b', 'Not attached')
  f.end('b')
  assert.deepEqual(f.messages, [])
  const headless = fixture()
  headless.ctx.hasUI = false
  headless.start('a', 'Read log')
  headless.end('a')
  assert.deepEqual(headless.messages, [])
})

test('intent is kept short and on one line', () => {
  const f = fixture()
  f.start('a', '  Check\n the\tlogs  ')
  assert.equal(f.messages.at(-1), 'Check the logs')
  f.start('b', 'x'.repeat(500))
  assert.equal(f.messages.at(-1)?.length, 160)
})
