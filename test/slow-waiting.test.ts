// A Slow turn as a client follows it (src/client.ts runToCompletion): the run ends with the service's waiting words,
// the client says them once, then follows the run that takes the answer when it starts, or reads the reply from the
// thread when that run came and went between two looks.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LanguidClient, type RunStatus } from '../src/client.ts'
import { WAITING_SHOWN } from '../src/speed.ts'

const status = (run: string, extra: Partial<RunStatus>): RunStatus => ({ run, agent: 'a', thread: 't', status: 'done', events: [], next: 0, startedAt: '', ...extra })

test('a client says Waiting for compute once, then streams the reply of the run that takes the answer', async () => {
  const c = new LanguidClient('http://x', 'tok', 'a')
  let looks = 0
  Object.assign(c, {
    run: async () => ({ run: 'r1', thread: 't', since: 0 }),
    getRun: async (run: string) => (run === 'r1' ? status('r1', { waiting: { ...WAITING_SHOWN } }) : status('r2', { events: [{ type: 'text', text: 'A quiet week.' }] as never, next: 1 })),
    threadItems: async () => (++looks < 3 ? { items: [], hidden: 0, waiting: { ...WAITING_SHOWN, speed: 'slow' } } : { items: [], hidden: 0, run: 'r2' }),
  })
  const said: string[] = []
  const waits: string[] = []
  const r = await c.runToCompletion('Summarize the week.', { onEvent: (e) => e.type === 'text' && said.push(e.text), onWaiting: (w) => waits.push(`${w.label} · ${w.tag}`), waitPollMs: 1 })
  assert.deepEqual(waits, ['Waiting for compute · Slow'])
  assert.deepEqual(said, ['A quiet week.'])
  assert.equal(r.run, 'r2')
  assert.equal(looks, 3)
})

test('a reply whose run came and went between looks is read from the thread', async () => {
  const c = new LanguidClient('http://x', 'tok', 'a')
  Object.assign(c, {
    run: async () => ({ run: 'r1', thread: 't', since: 0 }),
    getRun: async () => status('r1', { waiting: { ...WAITING_SHOWN } }),
    threadItems: async () => ({ items: [{ kind: 'you', text: 'hi', at: '' }, { kind: 'reply', text: 'Hello.', at: '', steps: 0, calls: [] }], hidden: 0 }),
  })
  const said: string[] = []
  const r = await c.runToCompletion('hi', { onEvent: (e) => e.type === 'text' && said.push(e.text), waitPollMs: 1 })
  assert.deepEqual(said, ['Hello.'])
  assert.equal(r.waiting, undefined)
})
