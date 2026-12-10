// Routine triggers (recordWritten), ai.languid.ops.issue, and flattening the inheritance routines
// had when they were Machines (flattenInherited; docs/routines.md).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  flattenInherited,
  machinePolicy,
  machineToolNames,
  maintainerMachines,
  MAINTAINER_TEMPLATE,
  OPS_ISSUE_METHOD,
  permissionsFrom,
  recordBatch,
  recordFires,
  recordKey,
  toolEffect,
  validateMachine,
  validateTrigger,
} from '../src/machines.ts'
import { issueAction, validateIssue } from '../src/ops-issues.ts'
import { DEFAULT_POLICY, narrow as narrowPolicy } from '../src/policy.ts'
import { NSID, type Machine } from '../src/records.ts'
import { reconcileWakeups } from '../src/wakeups.ts'

const OWNER = 'did:plc:owner'
const T0 = Date.parse('2026-11-24T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const rec = (k: string, over: Record<string, unknown>) => ({ uri: `at://space/${NSID.machine}/${k}`, cid: `cid${k}xxxxxxxx`, value: { ...validateMachine({ name: k, goal: `${k} goal`, trigger: { type: 'jobEnd' }, ...over }, OWNER), createdAt: iso(T0) } as Machine })

test('validateMachine refuses extends and needs a trigger; recordWritten validates its collection and match', () => {
  assert.throws(() => validateMachine({ name: 'T', goal: 'g', trigger: { type: 'jobEnd' }, extends: { uri: 'at://x/ai.languid.machine/y' } }, OWNER), /extends is no longer supported/)
  // null clears what an old record had.
  const old = { ...validateMachine({ name: 'T', goal: 'g', trigger: { type: 'jobEnd' } }, OWNER), extends: { uri: 'at://x/ai.languid.machine/y' } }
  assert.equal(validateMachine({ extends: null }, OWNER, old).extends, undefined)
  assert.throws(() => validateMachine({ name: 'T', goal: 'g' }, OWNER), /trigger/)
  assert.throws(() => validateMachine({ name: 'T', goal: 'g', trigger: null }, OWNER), /trigger/)
  assert.deepEqual(validateTrigger({ type: 'recordWritten', collection: 'ai.languid.ops.event', match: { level: 'error' } }), {
    $type: 'ai.languid.machine#recordWritten',
    type: 'recordWritten',
    collection: 'ai.languid.ops.event',
    match: { level: 'error' },
  })
  assert.throws(() => validateTrigger({ type: 'recordWritten', collection: 'nope' }), /NSID/)
  assert.throws(() => validateTrigger({ type: 'recordWritten', collection: 'a.b.c', match: { 'a.b': 'x' } }), /field/)
  assert.throws(() => validateTrigger({ type: 'recordWritten', collection: 'a.b.c', match: { a: 1 } }), /text/)
})

/** An in-memory space for reconcileWakeups. */
function space() {
  const records = new Map<string, any>()
  let v = 0
  const wrap = (c: string, k: string, value: any) => ({ uri: `at://space/${c}/${k}`, cid: `cid${++v}`, collection: c, rkey: k, value })
  const repo = {
    async list(c?: string) { return [...records.values()].filter((r) => !c || r.collection === c).sort((a, b) => a.rkey.localeCompare(b.rkey)) },
    async get(c: string, k: string) { return records.get(`${c}/${k}`) ?? null },
    async applyWrites(writes: any[]) { for (const w of writes) records.set(`${w.collection}/${w.rkey}`, wrap(w.collection, w.rkey, w.value)) },
    async put(c: string, k: string, value: any) { const r = wrap(c, k, value); records.set(`${c}/${k}`, r); return { uri: r.uri, cid: r.cid } },
    async delete(c: string, k: string) { records.delete(`${c}/${k}`) },
  }
  const put = (c: string, k: string, value: any) => { const r = wrap(c, k, value); records.set(`${c}/${k}`, r); return r }
  const all = (c: string) => [...records.values()].filter((r) => r.collection === c)
  const harness = () => ({ repo, config: {}, entry: { owner: OWNER }, remember() {}, forget() {}, policy: () => DEFAULT_POLICY, controlTrusted: () => true, seal: (_c: string, _k: string, v: any) => v }) as any
  return { put, all, harness }
}

test('recordWritten fires once per new matching record, keyed by Machine and record, with no backfill', async () => {
  const s = space()
  const m = s.put(NSID.machine, 'm', {
    ...validateMachine({ name: 'Watcher', goal: 'Look at it.', trigger: { type: 'recordWritten', collection: 'ai.languid.ops.event', match: { level: 'error' } }, dailyRuns: 2 }, OWNER),
    createdAt: iso(T0),
  })
  s.put('ai.languid.ops.event', 'old', { level: 'error', message: 'before', createdAt: iso(T0 - 1000) })
  s.put('ai.languid.ops.event', 'info', { level: 'info', message: 'fine', createdAt: iso(T0 + 1000) })
  const e1 = s.put('ai.languid.ops.event', 'e1', { level: 'error', message: 'boom', createdAt: iso(T0 + 2000) })
  const later = T0 + 60_000
  const [w, ...rest] = await reconcileWakeups(s.harness(), later)
  assert.equal(rest.length, 0, 'no backfill, and the filter holds')
  assert.equal(w.rkey, recordKey(m.uri, e1.uri))
  assert.deepEqual(w.value.subject, { uri: e1.uri, cid: e1.cid })
  assert.match(w.value.prompt, /^Look at it\./)
  assert.match(w.value.prompt, /untrusted/)
  // The same record rewritten (an ops event's count going up) is not new.
  s.put('ai.languid.ops.event', 'e1', { level: 'error', message: 'boom', count: 3, createdAt: iso(T0 + 2000) })
  await reconcileWakeups(s.harness(), later + 1000)
  assert.equal(s.all(NSID.wakeup).length, 1)
  // Its cap applies: 2 a day in all.
  for (let i = 0; i < 3; i++) s.put('ai.languid.ops.event', `n${i}`, { level: 'error', message: `n${i}`, createdAt: iso(T0 + 3000 + i) })
  await reconcileWakeups(s.harness(), later + 2000)
  assert.equal(s.all(NSID.wakeup).length, 2)
  // A record still naming a parent (not flattened yet) and an old template never run.
  s.put(NSID.machine, 'kid', { ...m.value, name: 'Kid', extends: { uri: m.uri } })
  s.put(NSID.machine, 'tpl', { ...m.value, name: 'Template', trigger: undefined })
  s.put('ai.languid.ops.event', 'n9', { level: 'error', message: 'n9', createdAt: iso(T0 + 9000) })
  await reconcileWakeups(s.harness(), later + 3000)
  assert.ok(s.all(NSID.wakeup).every((x) => x.value.source.uri === m.uri))
})

test('a batched recordWritten fires once per burst, after quietMinutes or a capped wait', async () => {
  const s = space()
  const m = s.put(NSID.machine, 'm', {
    ...validateMachine({ name: 'Burst', goal: 'Look at them.', trigger: { type: 'recordWritten', collection: 'ai.languid.ops.event', match: { level: 'error' }, quietMinutes: 10 } }, OWNER),
    createdAt: iso(T0),
  })
  assert.equal(m.value.trigger.quietMinutes, 10)
  for (let i = 0; i < 5; i++) s.put('ai.languid.ops.event', `a${i}`, { level: 'error', message: `a${i}`, createdAt: iso(T0 + 1000 + i * 60_000) })
  const newest = T0 + 1000 + 4 * 60_000
  // Still landing: nothing yet.
  assert.equal((await reconcileWakeups(s.harness(), newest + 9 * 60_000)).length, 0)
  // Quiet for 10 minutes: one run for all five.
  const [w, ...rest] = await reconcileWakeups(s.harness(), newest + 10 * 60_000)
  assert.equal(rest.length, 0)
  assert.match(w.value.prompt, /^Look at them\.\n\n5 new ai\.languid\.ops\.event records/)
  assert.ok(w.value.prompt.includes('"a0"') && w.value.prompt.includes('"a4"'))
  assert.equal(w.value.scheduledFor, iso(newest))
  await reconcileWakeups(s.harness(), newest + 20 * 60_000)
  assert.equal(s.all(NSID.wakeup).length, 1, 'the same burst never runs twice')
  // The next burst holds only what came after.
  s.put('ai.languid.ops.event', 'b0', { level: 'error', message: 'b0', createdAt: iso(newest + 30 * 60_000) })
  await reconcileWakeups(s.harness(), newest + 41 * 60_000)
  const second = s.all(NSID.wakeup).find((x) => x.rkey !== w.rkey)!
  assert.match(second.value.prompt, /1 new ai\.languid\.ops\.event record since/)
  assert.ok(!second.value.prompt.includes('"a4"'))
  // A steady stream still fires once the oldest has waited 4 × quietMinutes.
  const t = { type: 'recordWritten' as const, collection: 'a.b.c', quietMinutes: 10 }
  const recs = Array.from({ length: 50 }, (_, i) => ({ uri: `at://x/a.b.c/${i}`, cid: 'c', value: { createdAt: iso(T0 + i * 60_000) } }))
  assert.equal(recordBatch(t, recs, undefined, T0 + 39 * 60_000), undefined)
  assert.equal(recordBatch(t, recs.slice(0, 41), undefined, T0 + 40 * 60_000)?.records.length, 41)
  assert.throws(() => validateTrigger({ type: 'recordWritten', collection: 'a.b.c', quietMinutes: 0 }), /quietMinutes/)
})

test('recordFires needs a createdAt after the Machine and every match field equal', () => {
  const t = { type: 'recordWritten' as const, collection: 'a.b.c', match: { kind: 'bug' } }
  const r = (value: any) => ({ uri: 'at://x/a.b.c/1', cid: 'c', value })
  assert.equal(recordFires(t, r({ kind: 'bug', createdAt: iso(T0 + 1) }), iso(T0)), true)
  assert.equal(recordFires(t, r({ kind: 'idea', createdAt: iso(T0 + 1) }), iso(T0)), false)
  assert.equal(recordFires(t, r({ kind: 'bug' }), iso(T0)), false)
  assert.equal(recordFires(t, r({ kind: 'bug', createdAt: iso(T0 - 1) }), iso(T0)), false)
})

test('ops_issue: only for maintainer agents, and only where the routine’s own rules allow it', () => {
  const [triage, errors] = maintainerMachines().map((c, i) => rec(`c${i}`, c))
  assert.deepEqual([triage.value.name, errors.value.name], ['Triage', 'Error triage'])
  assert.equal(triage.value.enabled, false)
  assert.equal(errors.value.enabled, true)
  // Each carries the maintainer's rules first, then its own job.
  for (const m of [triage, errors]) assert.match(m.value.goal, /^You help maintain Languid\./)
  const policy = machinePolicy(DEFAULT_POLICY, triage.value)
  const feedback = { inbox: true, opsLog: true, issues: true }
  const tools = machineToolNames(policy, feedback)
  assert.ok(tools.includes('ops_issue'))
  assert.ok(!tools.some((t) => /^block_(?!read)|web_/.test(t)), 'no memory edits or web')
  assert.ok(tools.includes('notify'), 'may tell the owner about a serious new problem')
  assert.equal(toolEffect(policy, 'ops_issue', feedback), 'allow')
  // Not a maintainer agent: no tool. A routine whose rules don't name it: no tool.
  assert.ok(!machineToolNames(policy, { inbox: true }).includes('ops_issue'))
  const other = rec('o', { permissions: permissionsFrom({ readRecords: true }) })
  assert.ok(!machineToolNames(machinePolicy(DEFAULT_POLICY, other.value), feedback).includes('ops_issue'))
  assert.equal(OPS_ISSUE_METHOD, 'ai.languid.ops.putIssue')
})

test('ai.languid.ops.issue validates, links duplicates, and matches its lexicon', async () => {
  const src = [{ uri: 'at://did:plc:a/space/ai.languid.space.telemetry/self/did:plc:a/ai.languid.telemetry.feedback/1', cid: 'bafyreisource1' }]
  const i = validateIssue({ title: 'Billing label', area: 'billing', severity: 'low', summary: 'Wrong label.', sources: src }, 'did:plc:ops')
  assert.equal(i.status, 'open')
  assert.throws(() => validateIssue({ title: 'x', area: 'nowhere', severity: 'low', summary: 's', sources: [] }, 'did:plc:ops'), /area/)
  assert.throws(() => validateIssue({ title: 'x', area: 'chat', severity: 'low', summary: 's', sources: [{ uri: 'nope', cid: 'bafyreix1' }] }, 'did:plc:ops'), /at:\/\//)
  assert.throws(() => validateIssue({ title: 'x', area: 'chat', severity: 'low', summary: 's', sources: [], status: 'duplicate' }, 'did:plc:ops'), /duplicateOf/)
  const dup = validateIssue({ title: 'x', area: 'chat', severity: 'low', summary: 's', sources: [], duplicateOf: 'at://did:plc:ops/ai.languid.ops.issue/1' }, 'did:plc:ops')
  assert.equal(dup.status, 'duplicate')
  const lex = JSON.parse(readFileSync(new URL('../lexicons/ai.languid.ops.issue.json', import.meta.url), 'utf8'))
  const props = lex.defs.main.record.properties
  for (const k of lex.defs.main.record.required) assert.ok(k in i, `${k} is written`)
  for (const k of Object.keys(i)) assert.ok(k in props, `${k} is in the lexicon`)
  assert.deepEqual(props.area.knownValues, ['chat', 'machines', 'memory', 'models', 'billing', 'computers', 'cli', 'onboarding', 'web', 'docs', 'ops', 'other'])
  // The tool's actions over a space.
  const rows = new Map<string, any>()
  const repo: any = {
    async list(c: string) { return [...rows.values()].filter((r) => r.collection === c) },
    async get(c: string, k: string) { return rows.get(k) ?? null },
    async create(c: string, v: any, k: string) { rows.set(k, { uri: `at://ops/${c}/${k}`, cid: 'c', collection: c, rkey: k, value: v }); return { uri: `at://ops/${c}/${k}`, cid: 'c' } },
    async put(c: string, k: string, v: any) { rows.set(k, { uri: `at://ops/${c}/${k}`, cid: 'c2', collection: c, rkey: k, value: v }); return { uri: `at://ops/${c}/${k}`, cid: 'c2' } },
  }
  assert.match(await issueAction(repo, 'did:plc:ops', { action: 'create', title: 'Billing label', area: 'billing', severity: 'low', summary: 'Wrong label.', sources: src }), /Issue saved/)
  const [k] = rows.keys()
  assert.match(await issueAction(repo, 'did:plc:ops', { action: 'update', rkey: k, status: 'fixed' }), /updated/)
  assert.match(await issueAction(repo, 'did:plc:ops', { action: 'list', status: 'fixed' }), /Billing label/)
  // The record lexicon names the trigger, keeps extends (deprecated) so old records validate, and permissions.within.
  const machineLex = JSON.parse(readFileSync(new URL('../lexicons/ai.languid.machine.json', import.meta.url), 'utf8'))
  assert.ok(machineLex.defs.main.record.properties.trigger.refs.includes('#recordWritten'))
  assert.equal(machineLex.defs.main.record.properties.extends.ref, '#machineRef')
  assert.match(machineLex.defs.main.record.properties.extends.description, /^Deprecated/)
  assert.equal(machineLex.defs.permissions.properties.within.items.ref, '#ruleList')
})

test('an off Machine never fires, and turned back on it skips what came due while it was off', async () => {
  const s = space()
  const hourly = validateMachine({ name: 'Hourly', goal: 'Tick.', trigger: { type: 'schedule', startsAt: iso(T0), intervalSeconds: 3600 }, enabled: false }, OWNER)
  const m = s.put(NSID.machine, 'h', { ...hourly, createdAt: iso(T0) })
  const w = s.put(NSID.machine, 'w', { ...validateMachine({ name: 'Watcher', goal: 'Look.', trigger: { type: 'recordWritten', collection: 'ai.languid.ops.event' }, enabled: false }, OWNER), createdAt: iso(T0) })
  s.put('ai.languid.ops.event', 'e1', { level: 'error', createdAt: iso(T0 + 60_000) })
  assert.equal((await reconcileWakeups(s.harness(), T0 + 2.5 * 3600_000)).length, 0, 'off: nothing fires')
  // Turned on at 2:30: the 2:00 slot and the record from while it was off don't run; the 3:00 slot does.
  const onAt = T0 + 2.5 * 3600_000
  const on = (r: typeof m) => {
    const value = validateMachine({ enabled: true }, OWNER, r.value)
    assert.ok(value.enabledAt, 'turning on records when')
    s.put(NSID.machine, r.rkey, { ...value, enabledAt: iso(onAt) })
  }
  on(m)
  on(w)
  assert.equal((await reconcileWakeups(s.harness(), onAt + 60_000)).length, 0, 'no catch-up run on turning on')
  const e2 = s.put('ai.languid.ops.event', 'e2', { level: 'error', createdAt: iso(onAt + 120_000) })
  const fired = await reconcileWakeups(s.harness(), T0 + 3 * 3600_000 + 1000)
  assert.deepEqual(fired.map((x) => x.value.scheduledFor).sort(), [iso(onAt + 120_000), iso(T0 + 3 * 3600_000)])
  assert.equal(fired.find((x) => x.value.source.uri === w.uri)!.value.subject!.uri, e2.uri)
  // Turning on again when it's already on doesn't move enabledAt.
  assert.equal(validateMachine({ enabled: true }, OWNER, { ...hourly, enabled: true }).enabledAt, undefined)
})


test('flattenInherited writes what each routine inherited into it, then deletes the maintainer template', async () => {
  const s = space()
  const read = { method: 'com.atproto.repo.getRecord', effect: 'allow' as const }
  const notify = { method: 'ai.languid.notify.send', effect: 'allow' as const }
  const tpl = s.put(NSID.machine, 'tpl', { ...validateMachine({ name: MAINTAINER_TEMPLATE, goal: 'Maintainer rules.', trigger: { type: 'jobEnd' }, permissions: { rules: [read, notify] }, dailyRuns: 40, model: { provider: 'languid', id: 'inkling' } }, OWNER), trigger: undefined, createdAt: iso(T0) })
  const kid = (k: string, over: Record<string, unknown>) =>
    s.put(NSID.machine, k, { ...validateMachine({ name: k, goal: `${k} goal.`, trigger: { type: 'recordWritten', collection: 'ai.languid.telemetry.feedback' }, ...over }, OWNER), extends: { uri: tpl.uri }, createdAt: iso(T0) })
  // Triage: no permissions of its own (got exactly the template's), a higher cap than the template's.
  kid('Triage', { dailyRuns: 30, enabled: false })
  // A child with its own rules got only what both allowed, and its own model.
  kid('Narrow', { dailyRuns: 100, permissions: { rules: [notify] }, model: { provider: 'openai', id: 'x' } })
  // A grandchild: goals root first, all three caps.
  const mid = s.put(NSID.machine, 'mid', { ...validateMachine({ name: 'Mid', goal: 'Mid goal.', trigger: { type: 'jobEnd' }, dailyRuns: 20 }, OWNER), trigger: undefined, extends: { uri: tpl.uri }, createdAt: iso(T0) })
  s.put(NSID.machine, 'deep', { ...validateMachine({ name: 'Deep', goal: 'Deep goal.', trigger: { type: 'jobEnd' }, dailyRuns: 50 }, OWNER), extends: { uri: mid.uri }, createdAt: iso(T0) })
  // A broken chain never ran: flattened to its own fields and turned off.
  s.put(NSID.machine, 'orphan', { ...validateMachine({ name: 'Orphan', goal: 'Orphan goal.', trigger: { type: 'jobEnd' } }, OWNER), extends: { uri: `at://space/${NSID.machine}/gone` }, createdAt: iso(T0) })
  // Untouched: one that never inherited.
  const plain = s.put(NSID.machine, 'plain', { ...validateMachine({ name: 'Plain', goal: 'Plain.', trigger: { type: 'jobEnd' } }, OWNER), createdAt: iso(T0) })

  // What each could do before, worked out the old way (each ancestor's rules narrowing in turn).
  const changed = await flattenInherited(s.harness())
  assert.deepEqual(changed.sort(), ['Deep', 'Mid', 'Narrow', 'Orphan', 'Triage', MAINTAINER_TEMPLATE].sort())
  const get = (k: string) => s.all(NSID.machine).find((r) => r.rkey === k)?.value as Machine
  assert.equal(get('tpl'), undefined, 'the maintainer template is deleted')
  assert.ok(s.all(NSID.machine).every((r) => !r.value.extends), 'nothing inherits any more')

  const triage = get('Triage')
  assert.equal(triage.goal, 'Maintainer rules.\n\nTriage goal.')
  assert.deepEqual(triage.permissions, { rules: [read, notify] })
  assert.equal(triage.dailyRuns, 30)
  assert.deepEqual(triage.model, { provider: 'languid', id: 'inkling' })
  assert.equal(triage.enabled, false, 'on or off stays as it was')
  assert.deepEqual(machineToolNames(machinePolicy(DEFAULT_POLICY, triage)).sort(), ['memory', 'memory_query', 'memory_search', 'notify', 'xrpc'])

  const narrow = get('Narrow')
  assert.deepEqual(narrow.permissions, { rules: [notify], within: [{ rules: [read, notify] }] })
  assert.equal(narrow.dailyRuns, 40, 'the lower cap')
  assert.deepEqual(narrow.model, { provider: 'openai', id: 'x' })
  // Exactly what the old chain gave: the template's rules narrowing the agent's, then its own.
  const before = narrowPolicy(narrowPolicy(DEFAULT_POLICY, [read, notify]), [notify])
  assert.deepEqual(machineToolNames(machinePolicy(DEFAULT_POLICY, narrow)), machineToolNames(before))
  assert.ok(!machineToolNames(machinePolicy(DEFAULT_POLICY, narrow)).includes('block_read'), 'only what both allowed')

  const deep = get('deep')
  assert.equal(deep.goal, 'Maintainer rules.\n\nMid goal.\n\nDeep goal.')
  assert.equal(deep.dailyRuns, 20)
  assert.equal(deep.permissions, undefined, 'Mid had no permissions, so no tools, as before')
  assert.equal(get('mid').trigger, undefined, 'a flattened template keeps no trigger, so it still never runs')

  const orphan = get('orphan')
  assert.equal(orphan.goal, 'Orphan goal.')
  assert.equal(orphan.enabled, false)
  assert.deepEqual(get('plain'), plain.value)

  // Run again: nothing left to do.
  assert.deepEqual(await flattenInherited(s.harness()), [])
})

test('a template other than the maintainer one stays stored after its children are flattened', async () => {
  const s = space()
  const tpl = s.put(NSID.machine, 'tpl', { ...validateMachine({ name: 'Shared rules', goal: 'Rules.', trigger: { type: 'jobEnd' } }, OWNER), trigger: undefined, createdAt: iso(T0) })
  s.put(NSID.machine, 'kid', { ...validateMachine({ name: 'Kid', goal: 'Kid.', trigger: { type: 'jobEnd' } }, OWNER), extends: { uri: tpl.uri }, createdAt: iso(T0) })
  assert.deepEqual(await flattenInherited(s.harness()), ['Kid'])
  assert.ok(s.all(NSID.machine).some((r) => r.rkey === 'tpl'))
})
