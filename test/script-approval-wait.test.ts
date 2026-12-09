// A script that asks the owner waits for their answer however long it takes (Cameron, 2026-12-03:
// "This shouldn't time out"): its time limit counts only the time it runs, not the wait. A restart
// while it waits is in test/approval-records.test.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runScript, ScriptClock, scriptLimits } from '../src/codemode.ts'
import { DEFAULT_POLICY } from '../src/policy.ts'
import { NSID } from '../src/records.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A store whose owner answers after `wait` ms. */
function slowOwner(wait: number, answer: true | string = true) {
  const created: unknown[] = []
  // Enough of an AgentStore for one script.
  const store = {
    entry: { name: 'scout', agent: { did: 'did:plc:agent', handle: 'scout.test' } },
    policy: () => DEFAULT_POLICY,
    recordsOf: (c: string) => (c === NSID.machine ? [] : []),
    approveScriptCall: async (_id: string | undefined, _n: number, _method: string, _intention: string, _args: unknown, signal: AbortSignal) => {
      await sleep(wait)
      return signal.aborted ? 'stopped' : answer
    },
    machineHost: { create: async (input: unknown) => (created.push(input), { machine: { rkey: 'm2', value: input } }) },
  } as unknown as Parameters<typeof runScript>[0]
  return { store, created }
}

const create = `return await tools.ai_languid_machine_create({ name: 'Digest', goal: 'Summarize.', trigger: { type: 'jobEnd' } })`

test("an approval longer than the script's time limit isn't cut off, and the allowed call runs", async (t) => {
  const saved = { ...scriptLimits }
  // Room for the script's own work while the full suite loads the machine (300 ms timed out there); the owner
  // still answers well after the limit, which is what this test is about.
  scriptLimits.ms = scriptLimits.askingMs = 1500
  t.after(() => Object.assign(scriptLimits, saved))
  const { store, created } = slowOwner(4000)
  const out = await runScript(store, create, undefined, undefined, 'call1')
  assert.equal(out.isError, false, out.text)
  assert.equal(created.length, 1, 'the call ran once the owner said yes')
  assert.equal(out.calls[0].status, 'ok')
  assert.doesNotMatch(out.text, /timed out|stopped before/)
})

test('a script that runs past its limit outside the wait still stops', async (t) => {
  const saved = { ...scriptLimits }
  scriptLimits.ms = scriptLimits.askingMs = 300
  t.after(() => Object.assign(scriptLimits, saved))
  const { store } = slowOwner(10)
  const out = await runScript(store, 'while (true) {}', undefined, undefined, 'call1')
  assert.equal(out.isError, true)
  assert.match(out.text, /timeout error: Execution timed out after 300 ms/)
})

test('a run that stops while the owner is asked still withdraws the question', async () => {
  const { store, created } = slowOwner(500)
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 100)
  const out = await runScript(store, create, stop.signal, undefined, 'call1')
  assert.equal(out.isError, true)
  assert.equal(created.length, 0)
})

test('the script clock stops while it waits, and goes on after', async () => {
  const clock = new ScriptClock(200)
  await sleep(100)
  const resume = clock.pause()
  await sleep(300)
  assert.equal(clock.signal.aborted, false, 'the wait does not count')
  resume()
  resume()
  await sleep(50)
  assert.equal(clock.signal.aborted, false, 'about 150 ms of 200 used')
  await sleep(150)
  assert.equal(clock.signal.aborted, true)
  assert.equal(clock.expired, true)
  clock.stop()
})
