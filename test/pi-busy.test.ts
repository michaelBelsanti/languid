// pi waits out a service-side run that holds the thread instead of dropping the typed message.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { XrpcError } from '../src/atproto/xrpc.ts'
import type { RunStatus } from '../src/client.ts'
import { busyRun, recordWhenFree } from '../src/pi-busy.ts'

const busy = (run?: string) => new XrpcError('ai.languid.message.record', 409, 'ThreadBusy', run ? `a service-side run (${run}) is active on thread t1` : 'a previous run is waiting to resume on thread t1')
const status = (s: Partial<RunStatus>): RunStatus => ({ run: 'r1', agent: 'blip', thread: 't1', status: 'running', events: [], next: 0, startedAt: '', ...s })

test('busyRun names the run in a ThreadBusy refusal, and nothing for other errors', () => {
  assert.equal(busyRun(busy('run_abc')), 'run_abc')
  assert.equal(busyRun(busy()), '')
  assert.equal(busyRun(new XrpcError('x', 409, 'ToolBusy', 'no')), undefined)
  assert.equal(busyRun(new Error('network')), undefined)
})

test('a message refused while a task result is answered is recorded once that run ends', async () => {
  let tries = 0
  const polls: number[] = []
  const said: string[] = []
  const out = await recordWhenFree(async () => {
    if (++tries === 1) throw busy('r1')
    return 'recorded'
  }, {
    pollMs: 1,
    getRun: async (run, since) => {
      assert.equal(run, 'r1')
      polls.push(since)
      return polls.length < 3
        ? status({ events: [{ seq: since, type: 'text', text: `part ${polls.length}` }], next: since + 1 })
        : status({ status: 'done', events: [{ seq: since, type: 'text', text: 'The task finished: 3 files.' }], next: since + 1 })
    },
    onWait: (run) => said.push(`wait ${run}`),
    onRunEnd: (_s, text) => said.push(`end ${text}`),
  })
  assert.equal(out, 'recorded')
  assert.equal(tries, 2)
  assert.deepEqual(polls, [0, 1, 2])
  assert.deepEqual(said, ['wait r1', 'end The task finished: 3 files.'])
})

test('other errors are thrown at once, and the wait gives up after maxMs', async () => {
  await assert.rejects(recordWhenFree(async () => { throw new Error('offline') }, { getRun: async () => assert.fail('no poll') }), /offline/)
  let tries = 0
  await assert.rejects(recordWhenFree(async () => { tries++; throw busy() }, { pollMs: 1, maxMs: 30, getRun: async () => assert.fail('no run to poll') }), /ThreadBusy/)
  assert.ok(tries > 1)
})
