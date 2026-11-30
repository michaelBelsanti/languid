// Machine inheritance (extends), the recordWritten trigger, and ai.languid.ops.issue (docs/machines.md).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  cacheTemplate,
  extendsProblem,
  machinePolicy,
  machineToolNames,
  maintainerMachines,
  MAINTAINER_TEMPLATE,
  OPS_ISSUE_METHOD,
  permissionsFrom,
  recordBatch,
  recordFires,
  recordKey,
  resolveMachine,
  toolEffect,
  validateMachine,
  validateTrigger,
} from '../src/machines.ts'
import { issueAction, validateIssue } from '../src/ops-issues.ts'
import { decide, DEFAULT_POLICY } from '../src/policy.ts'
import { NSID, type Machine } from '../src/records.ts'
import { reconcileWakeups } from '../src/wakeups.ts'

const OWNER = 'did:plc:owner'
const T0 = Date.parse('2026-11-24T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const uri = (k: string) => `at://did:plc:owner/space/ai.languid.space.agent/a/did:plc:agent/ai.languid.machine/${k}`
const rec = (k: string, over: any) => ({ uri: uri(k), cid: `cid${k}xxxxxxxx`, value: { ...validateMachine({ name: k, goal: `${k} goal`, trigger: { type: 'jobEnd' }, ...over }, OWNER), createdAt: iso(T0), ...(over.extends ? { extends: over.extends } : {}) } as Machine })

test('a child gets its ancestors’ goals first, the lowest cap, and its own model or the nearest one', () => {
  const root = rec('root', { trigger: null, dailyRuns: 10, model: { provider: 'together', id: 'inkling' } })
  const mid = rec('mid', { trigger: null, extends: { uri: root.uri }, dailyRuns: 40 })
  const leaf = rec('leaf', { extends: { uri: mid.uri }, dailyRuns: 30 })
  const all = [root, mid, leaf]
  const { machine, error } = resolveMachine(leaf, all)
  assert.equal(error, undefined)
  assert.equal(machine.goal, 'root goal\n\nmid goal\n\nleaf goal')
  assert.equal(machine.dailyRuns, 10)
  assert.deepEqual(machine.model, { provider: 'together', id: 'inkling' })
  assert.deepEqual(machine.parents?.map((p) => p.name), ['mid', 'root'])
  // Its own model wins.
  const own = rec('own', { extends: { uri: root.uri }, model: { provider: 'openai', id: 'x' } })
  assert.deepEqual(resolveMachine(own, [...all, own]).machine.model, { provider: 'openai', id: 'x' })
  // A Machine that extends nothing is itself.
  assert.equal(resolveMachine(root, all).machine, root.value)
  // Changing the parent changes the child's next resolution.
  root.value.goal = 'new root goal'
  assert.match(resolveMachine(leaf, all).machine.goal, /^new root goal/)
})

test('cycles, chains deeper than 4 and missing parents are refused', () => {
  const a = rec('a', { extends: { uri: uri('b') } })
  const b = rec('b', { extends: { uri: uri('a') } })
  assert.match(resolveMachine(a, [a, b]).error!, /loop/)
  assert.match(extendsProblem(a.uri, a.value, [b])!, /loop/)
  assert.match(extendsProblem(a.uri, { ...a.value, extends: { uri: a.uri } }, [])!, /itself/)
  const chain = [rec('m0', { trigger: null })]
  for (let i = 1; i <= 5; i++) chain.push(rec(`m${i}`, { extends: { uri: chain[i - 1].uri } }))
  assert.equal(resolveMachine(chain[4], chain).error, undefined, 'four levels up is fine')
  assert.match(resolveMachine(chain[5], chain).error!, /more than 4/)
  assert.match(resolveMachine(rec('orphan', { extends: { uri: uri('gone') } }), []).error!, /gone/)
  // A template in another repo: unread until fetched, then used at its pinned CID.
  const remote = { uri: 'at://did:plc:other/ai.languid.machine/tpl', cid: 'bafyreitemplate1' }
  const child = rec('child', { extends: remote })
  assert.match(resolveMachine(child, [child]).error!, /could not be read/)
  assert.equal(extendsProblem(child.uri, child.value, []), undefined, 'saving waits for the fetch')
  cacheTemplate(remote, { ...rec('tpl', { trigger: null }).value, goal: 'shared goal' })
  assert.match(resolveMachine(child, [child]).machine.goal, /^shared goal\n\nchild goal$/)
})

test('rules are the intersection: a child can only narrow what its parent allows', () => {
  const read = { method: 'com.atproto.repo.getRecord', effect: 'allow' as const }
  const parent = rec('p', { trigger: null, permissions: { rules: [read, { method: 'ai.languid.memory.*Block', effect: 'approve' }] } })
  const widen = rec('w', { extends: { uri: parent.uri }, permissions: permissionsFrom({ editMemory: true, notify: true }) })
  const policy = machinePolicy(DEFAULT_POLICY, resolveMachine(widen, [parent, widen]).machine)
  const req = (method: string, collection?: string) => ({ method, repo: 'self' as const, collection, write: true })
  // The child says allow, the parent says ask: it asks. The parent never allowed notify: denied.
  assert.equal(decide(policy, req('ai.languid.memory.appendBlock', NSID.block)).effect, 'approve')
  assert.equal(decide(policy, req('ai.languid.notify.send')).effect, 'deny')
  // The child allows no reads, so none.
  assert.equal(decide(policy, { method: 'com.atproto.repo.getRecord', repo: 'self', write: false }).effect, 'deny')
  // A child with no rules of its own gets exactly what it inherits.
  const plain = rec('plain', { extends: { uri: parent.uri } })
  const p2 = machinePolicy(DEFAULT_POLICY, resolveMachine(plain, [parent, plain]).machine)
  assert.equal(decide(p2, { method: 'com.atproto.repo.getRecord', repo: 'self', write: false }).effect, 'allow')
  // A parent with no permissions leaves its children no tools.
  const bare = rec('bare', { trigger: null })
  const kid = rec('kid', { extends: { uri: bare.uri }, permissions: permissionsFrom({ readRecords: true }) })
  assert.deepEqual(machineToolNames(machinePolicy(DEFAULT_POLICY, resolveMachine(kid, [bare, kid]).machine)), [])
})

test('validateMachine takes extends and template triggers; recordWritten validates its collection and match', () => {
  const t = validateMachine({ name: 'T', goal: 'g', trigger: null, extends: uri('x') }, OWNER)
  assert.equal(t.trigger, undefined)
  assert.deepEqual(t.extends, { uri: uri('x') })
  assert.equal(validateMachine({ extends: null }, OWNER, t).extends, undefined)
  assert.throws(() => validateMachine({ name: 'T', goal: 'g', trigger: { type: 'jobEnd' }, extends: 'https://example.com' }, OWNER), /extends/)
  assert.throws(() => validateMachine({ name: 'T', goal: 'g' }, OWNER), /trigger/)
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
  }
  const put = (c: string, k: string, value: any) => { const r = wrap(c, k, value); records.set(`${c}/${k}`, r); return r }
  const all = (c: string) => [...records.values()].filter((r) => r.collection === c)
  const harness = () => ({ repo, config: {}, entry: { owner: OWNER }, remember() {}, forget() {}, policy: () => DEFAULT_POLICY }) as any
  return { put, all, harness }
}

test('recordWritten fires once per new matching record, keyed by Machine and record, with no backfill', async () => {
  const s = space()
  const parent = s.put(NSID.machine, 'p', { ...validateMachine({ name: 'Parent', goal: 'Parent rules.', trigger: null, dailyRuns: 2 }, OWNER), createdAt: iso(T0) })
  const m = s.put(NSID.machine, 'm', {
    ...validateMachine({ name: 'Watcher', goal: 'Look at it.', trigger: { type: 'recordWritten', collection: 'ai.languid.ops.event', match: { level: 'error' } }, extends: { uri: parent.uri } }, OWNER),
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
  assert.match(w.value.prompt, /^Parent rules\.\n\nLook at it\./, 'inherited goal first')
  assert.match(w.value.prompt, /untrusted/)
  // The same record rewritten (an ops event's count going up) is not new.
  s.put('ai.languid.ops.event', 'e1', { level: 'error', message: 'boom', count: 3, createdAt: iso(T0 + 2000) })
  await reconcileWakeups(s.harness(), later + 1000)
  assert.equal(s.all(NSID.wakeup).length, 1)
  // The parent's lower cap applies: 2 a day in all.
  for (let i = 0; i < 3; i++) s.put('ai.languid.ops.event', `n${i}`, { level: 'error', message: `n${i}`, createdAt: iso(T0 + 3000 + i) })
  await reconcileWakeups(s.harness(), later + 2000)
  assert.equal(s.all(NSID.wakeup).length, 2)
  // The template itself never runs.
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

test('ops_issue: only for maintainer agents, and only where the Machine’s own rules allow it', () => {
  const { parent, children } = maintainerMachines()
  const p = rec('maint', parent)
  const [triage] = children(p.uri).map((c, i) => rec(`c${i}`, c))
  assert.equal(p.value.name, MAINTAINER_TEMPLATE)
  assert.equal(p.value.trigger, undefined)
  assert.equal(triage.value.enabled, false)
  const policy = machinePolicy(DEFAULT_POLICY, resolveMachine(triage, [p, triage]).machine)
  const feedback = { inbox: true, opsLog: true, issues: true }
  const tools = machineToolNames(policy, feedback)
  assert.ok(tools.includes('ops_issue'))
  assert.ok(!tools.some((t) => /^block_(?!read)|web_/.test(t)), 'no memory edits or web')
  assert.ok(tools.includes('notify'), 'may tell the owner about a serious new problem')
  assert.equal(toolEffect(policy, 'ops_issue', feedback), 'allow')
  // Not a maintainer agent: no tool. A Machine whose rules don't name it: no tool.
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
  // The machine lexicon names the new trigger and extends.
  const machineLex = JSON.parse(readFileSync(new URL('../lexicons/ai.languid.machine.json', import.meta.url), 'utf8'))
  assert.ok(machineLex.defs.main.record.properties.trigger.refs.includes('#recordWritten'))
  assert.ok(!machineLex.defs.main.record.required.includes('trigger'))
  assert.equal(machineLex.defs.main.record.properties.extends.ref, '#machineRef')
})

// Copy rule (docs/context/copy.md, Cameron 2026-11-24): never "it"/"its" for an agent, and for
// Machines and templates the copy names the thing or addresses the reader. No contrastive phrasing.
test('the inheritance copy never says "it" or "its"', async () => {
  const { machinePage, machinesPage } = await import('../src/machines-page.ts')
  const { NEWS } = await import('../src/news-page.ts')
  const pronoun = /\b(it|its|it's)\b/i
  const contrastive = /\b(instead of|rather than)\b|, not /i
  const root = rec('root', { trigger: null, permissions: { rules: [{ method: 'com.atproto.repo.getRecord', effect: 'allow' }, { method: 'x.y.z', effect: 'allow' }] } })
  const kid = rec('kid', { extends: { uri: root.uri }, trigger: { type: 'recordWritten', collection: 'ai.languid.ops.event', match: { level: 'error' } } })
  const row = (r: any) => ({ ...r, rkey: r.uri.split('/').pop(), runsToday: 0 })
  const view = { agent: 'ops', handle: 'ops.languid.ai', agentModel: 'm/x', models: [], zone: 'UTC', now: T0 }
  const strings: string[] = [
    resolveMachine(rec('a', { extends: { uri: uri('b') } }), [rec('b', { extends: { uri: uri('a') } })]).error!,
    resolveMachine(rec('orphan', { extends: { uri: uri('gone') } }), []).error!,
    resolveMachine(rec('far', { extends: { uri: 'at://did:plc:x/ai.languid.machine/t', cid: 'bafyreinothere1' } }), []).error!,
    extendsProblem(root.uri, { ...root.value, extends: { uri: root.uri } }, [])!,
  ]
  const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>|<textarea[\s\S]*?<\/textarea>/g, '').replace(/<[^>]+>/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean)
  const list = text(machinesPage({ ...view, machines: [row(root), row(kid)] as any }).body)
  const page = text(machinePage({ ...view, machine: row(kid) as any, runs: [], family: [row(root), row(kid)] as any, inheritedGoal: 'root goal' }).body)
  const tpl = text(machinePage({ ...view, machine: row(root) as any, runs: [], family: [row(root), row(kid)] as any, broken: 'the parent Machine is gone' }).body)
  for (const s of [...list, ...page, ...tpl]) if (/inherit|template|Machine|ops event|Background work/i.test(s)) strings.push(s)
  strings.push(NEWS.find((e) => e.title === 'Machines that inherit')!.body)
  // The ops agent's maintainer family: owners see these names and goals on the Machines tab.
  const family = maintainerMachines()
  for (const m of [family.parent, ...family.children(root.uri)]) strings.push(m.name, m.goal)
  const docs = readFileSync(new URL('../docs/site/machines.md', import.meta.url), 'utf8')
  strings.push(docs.slice(docs.indexOf('## Machines that inherit'), docs.indexOf('## What a Machine may do')))
  for (const s of strings.filter(Boolean)) {
    assert.doesNotMatch(s, pronoun, s)
    assert.doesNotMatch(s, contrastive, s)
  }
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

test('deleting a Machine others inherit from names them in the question, since they stop running', async () => {
  const { inheritors, stopsOnDelete } = await import('../src/machines.ts')
  const { machinePage } = await import('../src/machines-page.ts')
  const { MACHINE_METHODS } = await import('../src/methods.ts')
  const root = rec('root', { trigger: null })
  const a = rec('Triage', { extends: { uri: root.uri } })
  const b = rec('Error triage', { extends: { uri: root.uri } })
  const grandchild = rec('deep', { extends: { uri: a.uri } })
  const all = [root, a, b, grandchild]
  assert.deepEqual(inheritors(root.uri, all).map((m) => m.value.name), ['Triage', 'Error triage'])
  assert.equal(stopsOnDelete(['Triage', 'Error triage']), 'Triage and Error triage inherit from this Machine and will stop running.')
  assert.equal(stopsOnDelete(['Triage']), 'Triage inherits from this Machine and will stop running.')
  assert.equal(stopsOnDelete([]), undefined)

  // The web page's delete question.
  const row = (r: typeof root) => ({ ...r, rkey: r.uri.split('/').pop()!, runsToday: 0 })
  const view = { agent: 'ops', handle: 'ops.languid.ai', agentModel: 'm/x', models: [], zone: 'UTC', now: T0 }
  const ask = machinePage({ ...view, machine: row(root), runs: [], family: all.map(row), confirm: true }).body
  assert.match(ask, /Delete root for good\? Triage and Error triage inherit from this Machine and will stop running\./)
  const lone = machinePage({ ...view, machine: row(b), runs: [], family: all.map(row), confirm: true }).body
  assert.match(lone, /Delete Error triage for good\?<\/span>/)

  // The agent's delete asks with the same words.
  const del = MACHINE_METHODS.find((m) => m.nsid === 'ai.languid.machine.delete')!
  const store = { recordsOf: () => all.map(row) } as unknown as Parameters<NonNullable<typeof del.approval>>[1]
  assert.deepEqual((await del.approval!({ rkey: 'root' }, store)).args, { rkey: 'root', warning: 'Triage and Error triage inherit from this Machine and will stop running.' })
  assert.deepEqual((await del.approval!({ rkey: 'Triage' }, store)).args, { rkey: 'Triage', warning: 'deep inherits from this Machine and will stop running.' })
  assert.deepEqual((await del.approval!({ rkey: 'deep' }, store)).args, { rkey: 'deep' })
})
