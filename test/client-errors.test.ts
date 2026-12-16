// Browser error reports: aborted view transitions are browser noise, dropped by the page script and the intake (src/client-errors.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { BROWSER_NOISE, CLIENT_ERRORS_JS, clientErrorEvent } from '../src/client-errors.ts'

const NOISE = [
  'Transition was aborted because of invalid state',
  'InvalidStateError: Transition was aborted because of invalid state',
  'AbortError: Transition was skipped',
  'Skipping view transition because document visibility state is hidden.',
  'Old view transition aborted by new view transition.',
]

test('the intake drops aborted view transitions and keeps real errors', () => {
  for (const message of NOISE) {
    assert.ok(BROWSER_NOISE.test(message), message)
    assert.equal(clientErrorEvent({ message, route: '/agents/:name' }, 'did:plc:robin'), undefined, message)
  }
  for (const message of ['TypeError: x is undefined', 'AbortError: The user aborted a request.', 'InvalidStateError: The object is in an invalid state.']) {
    assert.equal(clientErrorEvent({ message }, 'did:plc:robin')?.message, message)
  }
})

test('the page script never sends an aborted view transition', () => {
  const sent: string[] = []
  const listeners: Record<string, (e: unknown) => void> = {}
  const context = {
    document: { currentScript: { dataset: { route: '/agents/:name' } } },
    fetch: (_url: string, init: { body: string }) => (sent.push(JSON.parse(init.body).message), Promise.resolve()),
    addEventListener: (type: string, f: (e: unknown) => void) => { listeners[type] = f },
    JSON,
    String,
  }
  vm.runInNewContext(CLIENT_ERRORS_JS, context)
  listeners.unhandledrejection({ reason: { name: 'InvalidStateError', message: 'Transition was aborted because of invalid state' } })
  listeners.error({ message: 'Uncaught AbortError: Transition was skipped' })
  listeners.error({ message: 'TypeError: boom', error: { stack: 'at f' } })
  assert.deepEqual(sent, ['TypeError: boom'])
})
