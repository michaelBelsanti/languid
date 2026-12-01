// Wake-ups were Machines: the agent's methods are ai.languid.wakeups.* now, the old
// ai.languid.machine.* names work the same, and a policy rule for either name covers both.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_OWN, machinesContext, MEMORY_MACHINE } from '../src/machines.ts'
import { MACHINE_METHODS } from '../src/methods.ts'
import { decide, DEFAULT_POLICY, visible } from '../src/policy.ts'

const req = (method: string) => ({ method, repo: 'self' as const, collection: 'ai.languid.machine', write: !method.endsWith('list') && !method.endsWith('listMachines') })

test('the default policy and old rules cover both names', () => {
  assert.equal(decide(DEFAULT_POLICY, req('ai.languid.wakeups.list')).effect, 'allow')
  for (const m of ['create', 'update', 'delete']) assert.equal(decide(DEFAULT_POLICY, req(`ai.languid.wakeups.${m}`)).effect, 'approve')
  // A policy an owner wrote before the rename, naming only the old methods.
  const old = { rules: [{ method: 'ai.languid.machine.*', effect: 'allow' as const }] }
  assert.equal(decide(old, req('ai.languid.wakeups.create')).effect, 'allow')
  assert.ok(visible(old, 'ai.languid.wakeups.update'))
  // And one naming only the new ones covers the old.
  const fresh = { rules: [{ method: 'ai.languid.wakeups.*', effect: 'deny' as const }, { method: '*', effect: 'allow' as const }] }
  assert.equal(decide(fresh, req('ai.languid.machine.create')).effect, 'deny')
  assert.equal(decide(fresh, req('ai.languid.memory.appendBlock')).effect, 'allow')
})

test('both names are methods; the new create gives a wake-up what the agent may, the old keeps no tools', async () => {
  const names = MACHINE_METHODS.map((m) => m.nsid)
  for (const n of ['ai.languid.wakeups.list', 'ai.languid.wakeups.create', 'ai.languid.wakeups.update', 'ai.languid.wakeups.delete', 'ai.languid.machine.listMachines', 'ai.languid.machine.create', 'ai.languid.machine.update', 'ai.languid.machine.delete']) assert.ok(names.includes(n), n)
  const made: unknown[] = []
  const ctx = { store: { machineHost: { create: async (input: unknown) => made.push(input), update: async (_r: string, input: unknown) => made.push(input) }, getCall: () => undefined } } as never
  const byName = (n: string) => MACHINE_METHODS.find((m) => m.nsid === n)!
  const input = { name: 'Brief', goal: 'Brief me.', trigger: { type: 'schedule', startsAt: '2030-01-01T08:00:00Z' } }
  await byName('ai.languid.wakeups.create').run(input, ctx)
  await byName('ai.languid.machine.create').run(input, ctx)
  await byName('ai.languid.wakeups.update').run({ rkey: 'k', permissions: null }, ctx)
  await byName('ai.languid.machine.update').run({ rkey: 'k', permissions: null }, ctx)
  assert.deepEqual(made, [{ ...input, permissions: AGENT_OWN }, input, { permissions: AGENT_OWN }, { permissions: null }])
  // The card's question says wake-up.
  const asked = await byName('ai.languid.wakeups.create').approval!(input, {} as never)
  assert.equal(asked.intention, 'set up the wake-up "Brief"')
})

test('the prompt block says wake-ups, names the new methods, and leaves out memory after conversations', () => {
  const block = machinesContext(DEFAULT_POLICY, [
    { ...MEMORY_MACHINE, enabled: true },
    { name: 'Brief', trigger: { type: 'schedule', startsAt: '2030-01-01T08:00:00.000Z', intervalSeconds: 86400 }, enabled: true },
  ])!
  assert.match(block, /^<wakeups>\n/)
  assert.match(block, /ai\.languid\.wakeups\.create/)
  assert.match(block, /- "Brief": runs every day from/)
  assert.doesNotMatch(block, /"Memory"|Machine/)
  assert.match(block, /At most one suggestion per thread, and never in the middle of a task/)
  assert.match(block, /When your owner says not now, don't suggest a wake-up again in this thread\./)
  // An agent that may not set them up gets no block.
  assert.equal(machinesContext({ rules: [{ method: 'ai.languid.machine.*', effect: 'deny' }, { method: '*', effect: 'allow' }] }, []), undefined)
})
