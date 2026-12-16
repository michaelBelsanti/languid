// Pausing an agent (src/agent-pause.ts): pause turns off its routines that are on and remembers which; resume turns on
// only those; the owner's own changes while paused stand; nothing is left in state after a resume.
import test from 'node:test'
import assert from 'node:assert/strict'
import { addPausedRoutines, agentPauseOf, dropPausedRoutines, isPaused, pauseAgent, resumeAgent, type PauseDeps } from '../src/agent-pause.ts'
import type { State } from '../src/state.ts'

function fixture(routines: Record<string, boolean>, fail: { off?: string; on?: string } = {}) {
  const s = { pds: 'http://pds.invalid', runners: {}, agents: {} } as unknown as State
  const live = new Map(Object.entries(routines))
  const deps: PauseDeps = {
    view: () => s,
    edit: (fn) => fn(s),
    routines: async () => [...live].map(([rkey, enabled]) => ({ rkey, value: { enabled } })),
    setEnabled: async (rkey, enabled) => {
      if ((enabled ? fail.on : fail.off) === rkey) throw new Error(`${rkey} refused`)
      live.set(rkey, enabled)
    },
  }
  return { s, live, deps }
}

test('pause turns off the routines that are on; resume turns on only those', async () => {
  const { s, live, deps } = fixture({ a: true, b: false, c: true })
  const now = new Date('2026-12-16T10:00:00Z')
  assert.deepEqual(await pauseAgent('scout', deps, 'did:plc:owner', now), { already: false, turnedOff: 2, failed: [] })
  assert.equal(isPaused(s, 'scout'), true)
  assert.deepEqual(agentPauseOf(s, 'scout'), { at: now.toISOString(), by: 'did:plc:owner', routines: ['a', 'c'] })
  assert.deepEqual([...live.values()], [false, false, false])

  // A routine turned on while paused is turned off by pausing again, and joins the list; the first pause's time stays.
  live.set('b', true)
  assert.deepEqual(await pauseAgent('scout', deps, 'did:plc:other'), { already: true, turnedOff: 1, failed: [] })
  assert.deepEqual(agentPauseOf(s, 'scout'), { at: now.toISOString(), by: 'did:plc:owner', routines: ['a', 'c', 'b'] })

  // The owner turned c on and off again themselves: their choice stands.
  dropPausedRoutines(s, 'scout', ['c'])
  live.delete('b')
  assert.deepEqual(await resumeAgent('scout', deps), { wasPaused: true, turnedOn: 1, failed: [] })
  assert.deepEqual(Object.fromEntries(live), { a: true, c: false })
  assert.equal(isPaused(s, 'scout'), false)
  assert.equal(s.agentPauses, undefined, 'nothing left behind')
  assert.deepEqual(await resumeAgent('scout', deps), { wasPaused: false, turnedOn: 0, failed: [] })
})

test('a routine that fails to turn back on keeps the agent paused with only that one listed', async () => {
  const { s, live, deps } = fixture({ a: true, b: true }, { on: 'b' })
  await pauseAgent('scout', deps)
  const r = await resumeAgent('scout', deps)
  assert.equal(r.turnedOn, 1)
  assert.deepEqual(r.failed.map((f) => f.rkey), ['b'])
  assert.deepEqual(agentPauseOf(s, 'scout')?.routines, ['b'])
  assert.equal(live.get('a'), true)
})

test('a routine that fails to turn off stays listed, so resume or pausing again deals with it', async () => {
  const { s, deps } = fixture({ a: true, b: true }, { off: 'a' })
  const r = await pauseAgent('scout', deps)
  assert.equal(r.turnedOff, 1)
  assert.deepEqual(r.failed.map((f) => f.rkey), ['a'])
  assert.deepEqual(agentPauseOf(s, 'scout')?.routines, ['a', 'b'])
})

test('routines added for resume only land on a paused agent', () => {
  const { s } = fixture({})
  addPausedRoutines(s, 'scout', ['x'])
  assert.equal(s.agentPauses, undefined)
  s.agentPauses = { scout: { at: 'now', routines: ['a'] } }
  addPausedRoutines(s, 'scout', ['x', 'a'])
  assert.deepEqual(s.agentPauses.scout!.routines, ['a', 'x'])
})
