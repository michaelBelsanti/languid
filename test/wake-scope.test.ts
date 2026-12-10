import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AtifStep, AtifTrajectory } from '../src/atif.ts'
import { episodesFrom } from '../src/episodes.ts'
import { inScope, wakeScope } from '../src/episode-checks.ts'
import { MEMORY_CONSOLIDATOR, MEMORY_MACHINE, machineScope, permissionsFrom } from '../src/machines.ts'

const TOOLS = [{ type: 'function' as const, function: { name: 'send_message', description: 'send', parameters: {} } }]
let id = 1
const traj = (steps: AtifStep[]): AtifTrajectory => ({ schema_version: 'ATIF-v1.6', agent: { name: 'fern', version: '1', tool_definitions: TOOLS }, steps })
const send = { tool_call_id: 'c1', function_name: 'send_message', arguments: { text: 'hello world' } }

test('a Memory routine’s scope is set at its source, from its permissions: memory edits and reads only', () => {
  assert.equal(machineScope(MEMORY_MACHINE), 'memory')
  assert.equal(machineScope(MEMORY_CONSOLIDATOR), machineScope({ permissions: MEMORY_CONSOLIDATOR.permissions }))
  assert.equal(machineScope({ permissions: permissionsFrom({ editMemory: true, notify: true }) }), undefined, 'one that may notify can reach people')
  assert.equal(machineScope({ permissions: permissionsFrom({ readRecords: true }) }), undefined, 'reading alone tends no memory')
  assert.equal(machineScope({}), undefined)
})

test('In scope reads the wake the trace recorded: the real Memory routine’s wake that sends fails, whatever its text', () => {
  // The service's own sleep-time pass, as the trace records it (atif.ts: the wakeup's kind and scope).
  const t = traj([
    { step_id: id++, source: 'system', message: 'You are Fern.' },
    { step_id: id++, source: 'user', message: MEMORY_MACHINE.goal, timestamp: '2026-12-10T10:00:00Z', extra: { record: 'at://fern/wakeup/1', wakeup: 'machine', scope: 'memory', automated: true } },
    { step_id: id++, source: 'agent', message: 'Posted an update.', timestamp: '2026-12-10T10:00:05Z', tool_calls: [send], observation: { results: [{ source_call_id: 'c1', content: 'sent' }] } },
  ])
  const [e] = episodesFrom(t).episodes
  assert.deepEqual(e.wake, { kind: 'machine', scope: 'memory' })
  assert.equal(wakeScope(e), 'memory')
  assert.equal(inScope(e, 1)?.passed, false)
  assert.equal(inScope(e, 0)?.passed, true)
  // A recorded wake that isn't a memory one is read as what it says, not guessed from its words.
  assert.equal(wakeScope({ ...e, wake: { kind: 'schedule' } }), undefined)
  // A trace that records no wake (imported, another system's): the text, the service's own prompt among it.
  const { wake: _w, ...bare } = e
  assert.equal(wakeScope(bare), 'memory')
  assert.equal(wakeScope({ ...bare, messages: [{ role: 'user', text: 'Please update your blocks with anything new.' }] }), 'memory')
  assert.equal(wakeScope({ ...bare, messages: [{ role: 'user', text: '@fern what do you think of the quiet?' }] }), undefined)
})
