// Agents setting up their own Machines (docs/machines.md): the ai.languid.machine.* script methods
// ask the owner once per change with the Machine in words, list without asking, and do nothing
// when the owner says no or no one is there to ask.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runScript } from '../src/codemode.ts'
import { machineQuestion, permissionsFrom, triggerWords, validateTrigger } from '../src/machines.ts'
import { decide, DEFAULT_POLICY, narrow, visible } from '../src/policy.ts'
import { NSID } from '../src/records.ts'

/** Enough of a store for scripts: the default policy, one Machine, and a host that records calls. */
function fakeStore(answer: true | string | null = true) {
  const asked: { method: string; intention: string; args: any }[] = []
  const done: [string, ...unknown[]][] = []
  const store: any = {
    entry: { name: 'scout', agent: { did: 'did:plc:agent', handle: 'scout.test' } },
    policy: () => DEFAULT_POLICY,
    recordsOf: (c: string) => (c === NSID.machine ? [{ rkey: 'm1', uri: 'at://x/ai.languid.machine/m1', value: { name: 'Morning digest' } }] : []),
    approveScriptCall: async (_id: string | undefined, _n: number, method: string, intention: string, args: unknown) => {
      if (answer === null) return 'needs owner approval, which is not available in this session'
      asked.push({ method, intention, args })
      return answer
    },
    machineHost: {
      list: async () => (done.push(['list']), [{ rkey: 'm1', value: { name: 'Morning digest' }, runsToday: 2 }]),
      create: async (input: any) => (done.push(['create', input]), { machine: { rkey: 'm2', value: input } }),
      update: async (rkey: string, input: any) => (done.push(['update', rkey, input]), { machine: { rkey, value: input } }),
      delete: async (rkey: string) => (done.push(['delete', rkey]), {}),
    },
  }
  return { store, asked, done }
}

const run = (store: any, code: string) => runScript(store, code, undefined, undefined, 'call1')

test('the default policy lists Machines freely and asks before any change', () => {
  const req = (method: string, write = true) => ({ method, repo: 'self' as const, collection: NSID.machine, write })
  assert.equal(decide(DEFAULT_POLICY, req('ai.languid.machine.listMachines', false)).effect, 'allow')
  for (const m of ['create', 'update', 'delete']) assert.equal(decide(DEFAULT_POLICY, req(`ai.languid.machine.${m}`)).effect, 'approve', m)
  assert.equal(decide(DEFAULT_POLICY, { method: 'ai.languid.machine.create', repo: 'network', collection: NSID.machine, write: true }).effect, 'deny', 'only its own')
  // The generic record path stays closed: Machines change only through the service's checks.
  assert.equal(decide(DEFAULT_POLICY, { method: 'com.atproto.repo.createRecord', repo: 'self', collection: NSID.machine, write: true }).effect, 'deny')
  // A Machine run can't set up Machines on its own: with no rule of its own for them they're hidden.
  assert.equal(visible(narrow(DEFAULT_POLICY, permissionsFrom({ editMemory: true, readRecords: true })!.rules), 'ai.languid.machine.create'), false)
})

test('an agent sets up a Machine after one approval that shows it in words', async () => {
  const { store, asked, done } = fakeStore()
  const out = await run(
    store,
    `return await tools.ai_languid_machine_create({ name: 'Morning digest', goal: 'Summarize yesterday.', trigger: { type: 'schedule', startsAt: '2026-11-21T08:00:00-08:00', intervalSeconds: 86400 }, permissions: { rules: [{ method: 'ai.languid.memory.*Block', effect: 'approve' }] } })`,
  )
  assert.equal(out.isError, false, out.text)
  assert.equal(asked.length, 1)
  assert.equal(asked[0].method, 'ai.languid.machine.create')
  assert.equal(asked[0].intention, 'set up the routine "Morning digest"')
  const { kind, fields, ...words } = asked[0].args
  assert.deepEqual(words, { name: 'Morning digest', goal: 'Summarize yesterday.', runs: 'every day from 2026-11-21T16:00:00.000Z', may: 'edit memory (asks you first)' })
  // The chat draws it as a Machine card from these (src/machine-card.ts).
  assert.equal(kind, 'machine')
  assert.equal(fields.trigger.intervalSeconds, 86400)
  assert.deepEqual(fields.may, { editMemory: true, askMemory: true, readRecords: false, searchWeb: false, notify: false })
  assert.equal(done[0][0], 'create')
  assert.equal((done[0][1] as any).name, 'Morning digest')
})

test('changes and deletes name the Machine; listing never asks', async () => {
  const { store, asked, done } = fakeStore()
  assert.equal((await run(store, `return await tools.ai_languid_machine_listMachines({})`)).isError, false)
  assert.equal(asked.length, 0)
  assert.equal((await run(store, `return await tools.ai_languid_machine_update({ rkey: 'm1', enabled: false })`)).isError, false)
  const { kind, fields, ...words } = asked.at(-1)!.args
  assert.deepEqual({ ...asked.at(-1), args: words }, { method: 'ai.languid.machine.update', intention: 'change the routine "Morning digest"', args: { enabled: false } })
  assert.equal(kind, 'machine')
  assert.equal(fields.of, 'Morning digest')
  assert.deepEqual(done.at(-1), ['update', 'm1', { enabled: false }])
  assert.equal((await run(store, `return await tools.ai_languid_machine_delete({ rkey: 'm1' })`)).isError, false)
  assert.equal(asked.at(-1)!.intention, 'delete the routine "Morning digest"')
  assert.deepEqual(done.at(-1), ['delete', 'm1'])
})

test('nothing changes when the owner says no, or no one is there to ask', async () => {
  for (const answer of ['the owner denied it', null] as const) {
    const { store, done } = fakeStore(answer)
    const out = await run(store, `return await tools.ai_languid_machine_create({ name: 'x', goal: 'y', trigger: { type: 'jobEnd' } })`)
    assert.equal(out.isError, true)
    assert.match(out.text, /not approved/)
    assert.deepEqual(done, [])
  }
})

test('the approval question puts triggers, models and permissions in words', () => {
  assert.equal(triggerWords(validateTrigger({ type: 'threadSettled' })), 'after a conversation goes quiet for 30 minutes')
  assert.equal(triggerWords(validateTrigger({ type: 'jobEnd' })), 'when a background job finishes')
  assert.equal(triggerWords(validateTrigger({ type: 'schedule', startsAt: '2026-11-21T08:00:00Z' })), 'once, at 2026-11-21T08:00:00.000Z')
  assert.equal(triggerWords(validateTrigger({ type: 'schedule', startsAt: '2026-11-21T08:00:00Z', intervalSeconds: 7200 })), 'every 2 hours from 2026-11-21T08:00:00.000Z')
  assert.deepEqual(machineQuestion({ model: null, permissions: null }), { model: "the agent's own model", may: 'nothing: no tools' })
  assert.deepEqual(machineQuestion({ model: { provider: 'together', id: 'inkling-2-small' } }), { model: 'together/inkling-2-small' })
  const other = [{ method: 'com.atproto.repo.createRecord', collection: 'app.bsky.feed.post', effect: 'approve' as const }]
  assert.deepEqual(machineQuestion({ permissions: { rules: other } }), { may: 'only the rules below', rules: other })
  // Input the service will refuse is shown as it came; the call fails after the answer.
  assert.deepEqual(machineQuestion({ trigger: { type: 'hourly' } }), { trigger: { type: 'hourly' } })
})
