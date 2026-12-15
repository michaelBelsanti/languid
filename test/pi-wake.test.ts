// pi shows what the agent answers in its thread while idle (a finished task waking it), without the
// owner typing first, once per run, and not again when a send waited on the same run.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunStatus } from '../src/client.ts'
import { type ThreadActivity, WakeWatcher } from '../src/pi-wake.ts'
import { waitFor } from './wait.ts'

const status = (s: Partial<RunStatus>): RunStatus => ({ run: 'r1', agent: 'blip', thread: 't1', status: 'done', events: [], next: 0, startedAt: '', ...s })
const until = async (what: string, ok: () => boolean) => {
  await waitFor(() => ok(), { label: 'ok()', timeoutMs: 30_000 })
  assert.ok(ok(), `timed out waiting for ${what}`)
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

function rig(opts: { resumed?: string; idle?: () => boolean } = {}) {
  let act: ThreadActivity = { pending: 0, run: '', last: '' }
  const runs = new Map<string, RunStatus[]>()
  const shown: { text: string; run: string }[] = []
  let asks = 0
  const w = new WakeWatcher({
    thread: () => 't1',
    resumed: opts.resumed,
    activity: async () => {
      asks++
      return act
    },
    getRun: async (run, since) => {
      const seq = runs.get(run) ?? [status({ run })]
      const st = seq.length > 1 ? seq.shift()! : seq[0]
      return { ...st, events: st.events.filter((e) => e.seq >= since) }
    },
    idle: opts.idle ?? (() => true),
    show: (text, st) => shown.push({ text, run: st.run }),
    fastMs: 5,
    slowMs: 5,
    runPollMs: 1,
  })
  return { w, shown, runs, set: (a: Partial<ThreadActivity>) => (act = { ...act, ...a }), asks: () => asks }
}

test('an idle session shows the reply of a run a finished task started, once', async (t) => {
  const r = rig()
  t.after(() => r.w.stop())
  r.runs.set('wake1', [
    status({ run: 'wake1', status: 'running', events: [{ seq: 0, type: 'text', text: 'Half' }], next: 1 }),
    status({ run: 'wake1', status: 'done', events: [{ seq: 1, type: 'text', text: 'The task found 42.' }], next: 2 }),
  ])
  r.set({ pending: 1 })
  r.w.start()
  await pause(20)
  assert.equal(r.shown.length, 0, 'nothing to show while the task runs')
  r.set({ pending: 0, run: 'wake1', last: 'wake1' })
  await until('the reply', () => r.shown.length > 0)
  assert.deepEqual(r.shown, [{ text: 'The task found 42.', run: 'wake1' }])
  r.set({ run: '' })
  await pause(30)
  assert.equal(r.shown.length, 1, 'the same run is not shown again while it stays the latest')
})

test('a run that started and ended between two checks is still shown', async (t) => {
  const r = rig()
  t.after(() => r.w.stop())
  r.runs.set('quick', [status({ run: 'quick', events: [{ seq: 0, type: 'text', text: 'Done already.' }], next: 1 })])
  r.set({ run: '', last: 'quick' })
  r.w.start()
  await until('the reply', () => r.shown.length > 0)
  assert.equal(r.shown[0].text, 'Done already.')
})

test('a resumed thread does not replay the answer it ended with before this session', async (t) => {
  const r = rig({ resumed: 't1' })
  t.after(() => r.w.stop())
  r.runs.set('old', [status({ run: 'old', events: [{ seq: 0, type: 'text', text: 'Old news.' }], next: 1 })])
  r.runs.set('new', [status({ run: 'new', events: [{ seq: 0, type: 'text', text: 'Fresh.' }], next: 1 })])
  r.set({ last: 'old' })
  r.w.start()
  await until('a few checks', () => r.asks() >= 3)
  assert.equal(r.shown.length, 0)
  r.set({ last: 'new' })
  await until('the new reply', () => r.shown.length > 0)
  assert.deepEqual(r.shown.map((s) => s.text), ['Fresh.'])
})

test("a run a waiting send claimed isn't shown by the watcher, and nothing is asked during pi's own turn", async (t) => {
  let idle = false
  const r = rig({ idle: () => idle })
  t.after(() => r.w.stop())
  r.runs.set('busy', [status({ run: 'busy', events: [{ seq: 0, type: 'text', text: 'x' }], next: 1 })])
  r.set({ run: 'busy', last: 'busy' })
  r.w.start()
  await pause(30)
  assert.equal(r.asks(), 0, 'no checks while pi runs a turn')
  assert.equal(r.w.claim('busy'), true, 'the send claims it first')
  assert.equal(r.w.claim('busy'), false)
  idle = true
  await until('a check', () => r.asks() > 0)
  await pause(20)
  assert.equal(r.shown.length, 0)
})

test('failures back off and a stopped watcher asks no more', async () => {
  let asks = 0
  const w = new WakeWatcher({
    thread: () => 't1',
    activity: async () => {
      asks++
      throw new Error('offline')
    },
    getRun: async () => status({}),
    idle: () => true,
    show: () => assert.fail('nothing to show'),
    fastMs: 2,
    slowMs: 2,
    maxBackoffMs: 40,
  })
  w.start()
  await pause(120)
  w.stop()
  // Without backoff, 2 ms apart would be ~60 asks.
  assert.ok(asks > 1 && asks < 15, `asked ${asks} times`)
  const seen = asks
  await pause(60)
  assert.equal(asks, seen)
})

test('a Slow turn waiting at Sail: pi shows the service’s one line while it waits, clears it, and shows the reply', async () => {
  let act: ThreadActivity = { pending: 0, run: '', last: '', waiting: { label: 'Waiting for compute', tag: 'Slow' } }
  const lines: (string | undefined)[] = []
  const shown: string[] = []
  const w = new WakeWatcher({
    thread: () => 't1',
    activity: async () => act,
    getRun: async (run) => status({ run, events: [{ seq: 0, type: 'text', text: 'A quiet week.' }] as RunStatus['events'], next: 1 }),
    idle: () => true,
    show: (text) => shown.push(text),
    waiting: (x) => lines.push(x ? `${x.label} · ${x.tag}` : undefined),
    fastMs: 5,
    slowMs: 5,
    runPollMs: 1,
  })
  w.start()
  await until('the waiting line', () => lines.length === 1)
  await pause(40)
  assert.deepEqual(lines, ['Waiting for compute · Slow'], 'said once, not on every look')
  act = { pending: 0, run: 'r2', last: 'r2' }
  await until('the reply', () => shown.length === 1)
  assert.deepEqual(lines, ['Waiting for compute · Slow', undefined], 'cleared when the answer’s run starts')
  assert.deepEqual(shown, ['A quiet week.'])
  w.stop()
})
