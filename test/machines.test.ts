// Machines (src/machines.ts): trigger identity and coalescing, the daily cap, schedule migration,
// permission narrowing, and a run that parks on the owner's answer and resumes from records.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  machinePolicy,
  machineToolNames,
  machineTools,
  mayOf,
  MAX_STEPS,
  MEMORY_KEEPER,
  migrateLegacy,
  NEVER_EXPIRES,
  parked,
  performMachine,
  permissionsFrom,
  settledKey,
  toolEffect,
  validateMachine,
} from '../src/machines.ts'
import { METHODS } from '../src/methods.ts'
import { decide, DEFAULT_POLICY, narrow } from '../src/policy.ts'
import { NSID } from '../src/records.ts'
import { reconcileWakeups } from '../src/wakeups.ts'

const OWNER = 'did:plc:owner'
const T0 = Date.parse('2026-11-19T10:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

/** An in-memory space: records by collection/rkey, CIDs that change with the value. */
function space() {
  const records = new Map<string, any>()
  let version = 0
  const wrap = (c: string, k: string, value: any) => ({ uri: `at://space/${c}/${k}`, cid: `cid${++version}`, collection: c, rkey: k, value })
  const repo = {
    async list(c?: string) { return [...records.values()].filter((r) => !c || r.collection === c).sort((a, b) => a.rkey.localeCompare(b.rkey)) },
    async get(c: string, k: string) { return records.get(`${c}/${k}`) ?? null },
    async create(c: string, v: any, k: string) {
      assert.ok(!records.has(`${c}/${k}`), `create cannot overwrite ${c}/${k}`)
      const r = wrap(c, k, v)
      records.set(`${c}/${k}`, r)
      return { uri: r.uri, cid: r.cid }
    },
    async put(c: string, k: string, v: any) {
      const r = wrap(c, k, v)
      records.set(`${c}/${k}`, r)
      return { uri: r.uri, cid: r.cid }
    },
    async delete(c: string, k: string) { records.delete(`${c}/${k}`) },
    async applyWrites(writes: any[]) {
      for (const w of writes) assert.ok(!records.has(`${w.collection}/${w.rkey}`), 'create cannot overwrite')
      for (const w of writes) records.set(`${w.collection}/${w.rkey}`, wrap(w.collection, w.rkey, w.value))
    },
  }
  const put = (c: string, k: string, v: any) => {
    const r = wrap(c, k, v)
    records.set(`${c}/${k}`, r)
    return r
  }
  const all = (c: string) => [...records.values()].filter((r) => r.collection === c)
  const harness = (config: any = {}) => ({ repo, config, entry: { owner: OWNER }, remember() {}, forget() {}, policy: () => DEFAULT_POLICY }) as any
  return { records, repo, put, all, harness }
}

const machine = (over: any = {}) => ({ ...validateMachine({ ...MEMORY_KEEPER, ...over }, OWNER), createdAt: iso(T0), ...over })
const reply = (thread: string, at: number, over: any = {}) => ({ thread, role: 'assistant', author: 'did:plc:agent', parts: [{ type: 'text', text: 'ok' }], stopReason: 'stop', createdAt: iso(at), ...over })
const ask = (thread: string, at: number) => ({ thread, role: 'user', author: OWNER, parts: [{ type: 'text', text: 'hi' }], createdAt: iso(at) })

test('a settled conversation fires once per last message, coalesced, and only after the Machine exists', async () => {
  const s = space()
  const m = s.put(NSID.machine, 'mk', machine())
  // Settled before the Machine existed: no backfill.
  s.put(NSID.message, '0001', reply('old', T0 - 3 * 3600_000))
  // Two replies in one conversation while it's busy: only the last one counts.
  s.put(NSID.message, '0002', ask('chat', T0 + 60_000))
  s.put(NSID.message, '0003', reply('chat', T0 + 120_000))
  s.put(NSID.message, '0004', ask('chat', T0 + 180_000))
  s.put(NSID.message, '0005', reply('chat', T0 + 240_000))
  // Not a finished reply: waiting on a tool, failed, or the owner spoke last.
  s.put(NSID.message, '0006', reply('tools', T0 + 60_000, { stopReason: 'toolUse' }))
  s.put(NSID.message, '0007', ask('mine', T0 + 60_000))
  const quiet = T0 + 240_000 + 30 * 60_000
  assert.equal((await reconcileWakeups(s.harness(), quiet - 1000)).length, 0, 'not quiet long enough yet')
  const [w, ...rest] = await reconcileWakeups(s.harness(), quiet)
  assert.equal(rest.length, 0)
  assert.equal(w.value.kind, 'machine')
  assert.equal(w.value.source.uri, m.uri)
  assert.equal(w.value.subject?.uri, `at://space/${NSID.message}/0005`)
  assert.equal(w.rkey, settledKey(m.uri, w.value.subject!.uri))
  assert.equal(w.value.sourceThread, 'chat')
  // Scanning again, or after editing the goal (a new CID), doesn't run the same conversation again.
  assert.equal(s.all(NSID.wakeup).length, 1)
  await reconcileWakeups(s.harness(), quiet + 60_000)
  s.put(NSID.machine, 'mk', { ...m.value, goal: 'A new goal.' })
  await reconcileWakeups(s.harness(), quiet + 120_000)
  assert.equal(s.all(NSID.wakeup).length, 1)
  // The Machine's own thread never counts, even once it has a finished reply.
  s.put(NSID.message, '0008', reply(w.value.thread, quiet + 1000, { wakeup: { uri: w.uri, cid: w.cid } }))
  s.put(NSID.message, '0009', reply('ephemeral', quiet, {}))
  s.put(NSID.thread, 'ephemeral', { title: 'x', ephemeral: true, createdAt: iso(T0) })
  await reconcileWakeups(s.harness(), quiet + 3 * 3600_000)
  assert.equal(s.all(NSID.wakeup).length, 1)
  // The conversation goes on: its new last message is new to the Machine.
  s.put(NSID.message, '0010', ask('chat', quiet + 3600_000))
  s.put(NSID.message, '0011', reply('chat', quiet + 3600_000 + 1000))
  await reconcileWakeups(s.harness(), quiet + 3 * 3600_000)
  assert.equal(s.all(NSID.wakeup).length, 2)
})

test('dailyRuns caps what a Machine starts each UTC day; the rest wait for tomorrow', async () => {
  const s = space()
  s.put(NSID.machine, 'mk', machine({ dailyRuns: 2 }))
  for (let i = 0; i < 4; i++) s.put(NSID.message, `000${i}`, reply(`chat${i}`, T0 + i * 1000))
  const later = T0 + 3600_000
  await reconcileWakeups(s.harness(), later)
  assert.equal(s.all(NSID.wakeup).length, 2)
  await reconcileWakeups(s.harness(), later + 60_000)
  assert.equal(s.all(NSID.wakeup).length, 2, 'the cap holds within the day')
  // Wakeups record when they were made; the fake clock moves the day on by their createdAt.
  for (const w of s.all(NSID.wakeup)) w.value.createdAt = iso(T0 - 86_400_000)
  await reconcileWakeups(s.harness(), later + 86_400_000)
  assert.equal(s.all(NSID.wakeup).length, 4)
  // A Machine that's off makes nothing.
  s.put(NSID.machine, 'off', machine({ enabled: false }))
  s.put(NSID.message, '0009', reply('chat9', T0 + 9000))
  const before = s.all(NSID.wakeup).filter((w) => w.value.source.uri.endsWith('/off')).length
  await reconcileWakeups(s.harness(), later + 86_400_000)
  assert.equal(s.all(NSID.wakeup).filter((w) => w.value.source.uri.endsWith('/off')).length, before)
})

test('schedules become tool-free Machines under the same key, once, keeping their history', async () => {
  const s = space()
  const sched = s.put(NSID.schedule, '3abc', { prompt: 'Review notes', startsAt: '2026-11-14T09:00:00.000Z', enabled: true, authorizedBy: OWNER, createdAt: '2026-11-14T08:00:00.000Z' })
  const hourly = s.put(NSID.schedule, '3abd', { prompt: 'Hourly', startsAt: '2026-11-14T09:00:00.000Z', intervalSeconds: 3600, enabled: false, authorizedBy: OWNER, createdAt: '2026-11-14T08:00:00.000Z' })
  // The one-off already ran as a schedule.
  s.put(NSID.wakeup, 'old', { source: { uri: sched.uri, cid: sched.cid }, kind: 'schedule', scheduledFor: '2026-11-14T09:00:00.000Z', prompt: 'Review notes', thread: 't', createdAt: '2026-11-14T09:00:01.000Z' })
  const h = s.harness({ wakeOnJobEnd: true })
  h.updateConfig = async (patch: any) => Object.assign(h.config, patch)
  // A crash after the Machine was written but before the schedule went: the next go only deletes.
  const del = s.repo.delete
  s.repo.delete = async () => { throw new Error('crash') }
  await assert.rejects(migrateLegacy(h), /crash/)
  s.repo.delete = del
  await migrateLegacy(h)
  await migrateLegacy(h)
  assert.equal(s.all(NSID.schedule).length, 0)
  const ms = s.all(NSID.machine)
  assert.deepEqual(ms.map((m) => m.rkey).filter((k) => k.startsWith('3ab')).sort(), ['3abc', '3abd'])
  const one = s.records.get(`${NSID.machine}/3abc`).value
  assert.equal(one.goal, 'Review notes')
  assert.deepEqual(one.trigger, { $type: 'ai.languid.machine#schedule', type: 'schedule', startsAt: '2026-11-14T09:00:00.000Z' })
  assert.equal(one.permissions, undefined, 'no tools, as schedules had')
  assert.equal(one.migratedFrom.uri, sched.uri)
  assert.equal(s.records.get(`${NSID.machine}/3abd`).value.enabled, false)
  assert.equal(ms.filter((m) => m.value.trigger.type === 'jobEnd').length, 1, 'wakeOnJobEnd became one job review Machine')
  assert.equal(h.config.wakeOnJobEnd, undefined)
  // The one-off doesn't run again under its new name, and editing it doesn't either.
  await reconcileWakeups(h, Date.parse('2026-11-20T00:00:00Z'))
  assert.equal(s.all(NSID.wakeup).length, 1)
  s.put(NSID.machine, '3abc', { ...one, name: 'Renamed' })
  await reconcileWakeups(h, Date.parse('2026-11-20T00:00:00Z'))
  assert.equal(s.all(NSID.wakeup).length, 1)
  assert.equal(hourly.value.enabled, false)
})

test('a schedule Machine coalesces missed intervals and an edit does not repeat an occurrence', async () => {
  const s = space()
  s.put(NSID.machine, 'mk', machine({ trigger: { type: 'schedule', startsAt: '2026-11-19T09:00:00Z', intervalSeconds: 3600 }, permissions: undefined }))
  const at = Date.parse('2026-11-19T12:30:00Z')
  const [w] = await reconcileWakeups(s.harness(), at)
  assert.equal(w.value.scheduledFor, '2026-11-19T12:00:00.000Z')
  const m = s.records.get(`${NSID.machine}/mk`)
  s.put(NSID.machine, 'mk', { ...m.value, goal: 'Edited' })
  await reconcileWakeups(s.harness(), at)
  assert.equal(s.all(NSID.wakeup).length, 1)
  await reconcileWakeups(s.harness(), Date.parse('2026-11-19T13:00:00Z'))
  assert.equal(s.all(NSID.wakeup).length, 2)
})

test('validation: goal bytes, triggers, permissions parse strictly', () => {
  const m = validateMachine({ name: ' Keeper ', goal: ' Keep. ', trigger: { type: 'threadSettled' } }, OWNER)
  assert.equal(m.name, 'Keeper')
  assert.equal(m.dailyRuns, 50)
  assert.equal(m.enabled, true)
  assert.deepEqual(m.trigger, { $type: 'ai.languid.machine#threadSettled', type: 'threadSettled', quietMinutes: 30 })
  for (const bad of [
    { name: '', goal: 'x', trigger: { type: 'jobEnd' } },
    { name: 'x', goal: '😀'.repeat(2001), trigger: { type: 'jobEnd' } },
    { name: 'x', goal: 'x', trigger: { type: 'cron' } },
    { name: 'x', goal: 'x', trigger: { type: 'schedule', startsAt: '2026-11-19T09:00:00' } },
    { name: 'x', goal: 'x', trigger: { type: 'threadSettled', quietMinutes: 0 } },
    { name: 'x', goal: 'x', trigger: { type: 'jobEnd' }, permissions: { rules: [{ method: 'x', effect: 'maybe' }] } },
    { name: 'x', goal: 'x', trigger: { type: 'jobEnd' }, dailyRuns: 0 },
  ]) assert.throws(() => validateMachine(bad, OWNER), Error, JSON.stringify(bad))
  // Update keeps what isn't named and stamps updatedAt.
  const u = validateMachine({ enabled: false, model: { provider: 'p', id: 'm' } }, OWNER, m)
  assert.equal(u.name, 'Keeper')
  assert.equal(u.enabled, false)
  assert.deepEqual(u.model, { provider: 'p', id: 'm' })
  assert.ok(u.updatedAt)
  assert.equal(validateMachine({ model: null }, OWNER, u).model, undefined)
})

test("permissions only narrow the agent's policy, and agent scripts can't make Machines", () => {
  const keeper = { permissions: permissionsFrom({ editMemory: true, readRecords: true }) }
  const p = machinePolicy(DEFAULT_POLICY, keeper)
  assert.deepEqual(machineToolNames(p), ['block_append', 'block_replace', 'block_rewrite', 'block_create', 'block_pin', 'xrpc'])
  assert.deepEqual(mayOf(keeper), { editMemory: true, askMemory: false, readRecords: true, other: false })
  // Nothing granted: no tools at all, as schedules had.
  assert.deepEqual(machineToolNames(machinePolicy(DEFAULT_POLICY, {})), [])
  // Edit memory only: block tools, no scripts.
  assert.deepEqual(machineToolNames(machinePolicy(DEFAULT_POLICY, { permissions: permissionsFrom({ editMemory: true }) })), ['block_append', 'block_replace', 'block_rewrite', 'block_create', 'block_pin'])
  // A Machine can't grant what the agent's policy doesn't: here the agent may not edit memory.
  const strict = { rules: [{ method: 'com.atproto.repo.getRecord', effect: 'allow' as const }] }
  assert.deepEqual(machineToolNames(machinePolicy(strict, keeper)), ['xrpc'])
  assert.equal(toolEffect(machinePolicy(strict, keeper), 'block_append'), 'deny')
  // Asking wins over allowing, from either side; generic writes stay refused by the floor.
  assert.equal(toolEffect(machinePolicy(DEFAULT_POLICY, { permissions: permissionsFrom({ editMemory: true, askMemory: true }) }), 'block_append'), 'approve')
  const asksAgent = { rules: [{ method: 'ai.languid.memory.*', effect: 'approve' as const }] }
  assert.equal(toolEffect(machinePolicy(asksAgent, keeper), 'block_rewrite'), 'approve')
  const wide = narrow(DEFAULT_POLICY, [{ method: '*', effect: 'allow' }])
  assert.equal(decide(wide, { method: 'com.atproto.repo.createRecord', repo: 'self', collection: 'app.bsky.feed.post', write: true }).effect, 'approve', 'the agent asks first, so the Machine does too')
  assert.equal(decide(wide, { method: 'com.atproto.repo.putRecord', repo: 'self', collection: NSID.machine, write: true }).effect, 'deny')
  for (const tool of ['bash', 'send_message', 'discord_channels', 'feedback', 'job_stop']) assert.equal(toolEffect(wide, tool), 'deny', tool)
  assert.ok(!METHODS.some((m) => m.nsid.startsWith('ai.languid.machine')), 'no script method reaches Machines')
})

test('Machines with tools may send feedback, the maintainer\'s may read the inbox, and none may share', () => {
  const memory = machinePolicy(DEFAULT_POLICY, { permissions: permissionsFrom({ editMemory: true }) })
  const blocks = ['block_append', 'block_replace', 'block_rewrite', 'block_create', 'block_pin']
  const sink = {}
  const maintainer = { inbox: async () => '' }
  assert.deepEqual(machineToolNames(memory, sink), [...blocks, 'feedback'])
  assert.deepEqual(machineToolNames(memory, maintainer), [...blocks, 'feedback', 'feedback_inbox'])
  assert.deepEqual(machineTools(memory, maintainer).map((t) => t.name).filter((n) => n.startsWith('feedback')), ['feedback', 'feedback_inbox'])
  assert.equal(toolEffect(memory, 'feedback', sink), 'allow')
  assert.equal(toolEffect(memory, 'feedback_inbox', sink), 'deny')
  assert.equal(toolEffect(memory, 'feedback_inbox', maintainer), 'allow')
  assert.equal(toolEffect(memory, 'feedback_share', maintainer), 'deny')
  // Without feedback on the service, nothing changes; a Machine granted nothing stays tool-free.
  assert.equal(toolEffect(memory, 'feedback'), 'deny')
  assert.deepEqual(machineToolNames(machinePolicy(DEFAULT_POLICY, {}), maintainer), [])
  assert.equal(toolEffect(machinePolicy(DEFAULT_POLICY, {}), 'feedback', maintainer), 'deny')
})

test('a Machine run sends feedback through executeTool', async () => {
  const x = host([{ stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'f', name: 'feedback', arguments: { call_intention: 'Report the bug', kind: 'bug', text: 'it broke' } }] }, done], undefined)
  x.h.feedback = {}
  assert.equal(await performMachine(x.h, x.wakeup as any, x.machineRec as any), 'done')
  assert.deepEqual(x.ran, ['feedback:f'])
  assert.equal(x.requests.length, 0, 'nobody is asked')
})

/** A harness for the worker: records in memory, a scripted model, block tools that note their calls. */
function host(responses: any[], permissions = permissionsFrom({ editMemory: true, askMemory: true })) {
  const messages: any[] = []
  const calls: any[] = []
  const results: any[] = []
  const requests: any[] = []
  const answers = new Map<string, any>()
  const ran: string[] = []
  let n = 0
  const key = () => String(++n).padStart(4, '0')
  const machineRec = { uri: 'at://space/ai.languid.machine/mk', cid: 'cidM', rkey: 'mk', collection: NSID.machine, value: { ...machine(), permissions } }
  const wakeup = { uri: 'at://space/ai.languid.run.wakeup/w', cid: 'cidW', rkey: 'w', collection: NSID.wakeup, value: { source: { uri: machineRec.uri, cid: 'cidM' }, kind: 'machine', scheduledFor: iso(T0), prompt: 'Keep.', thread: 'th', createdAt: iso(T0) } }
  let modelCalls = 0
  const h: any = {
    config: {},
    calls,
    results,
    policy: () => DEFAULT_POLICY,
    model: () => ({ provider: 'faux', id: 'f' }),
    models: { streamSimple: () => ({ result: async () => { modelCalls++; const r = responses.shift(); assert.ok(r, 'no more scripted responses'); return r } }) },
    compileTranscript: () => [],
    liveMessages: (th: string) => messages.filter((m) => m.value.thread === th && m.value.stopReason !== 'error'),
    async persistAssistant(thread: string, msg: any, _s: any, extra: any = {}) {
      const rec = { uri: `at://space/m/${key()}`, cid: 'c', rkey: key(), value: { thread, role: 'assistant', stopReason: msg.stopReason, ...(extra.wakeup ? { wakeup: extra.wakeup } : {}) } }
      messages.push(rec)
      for (const [index, tc] of msg.content.filter((c: any) => c.type === 'toolCall').entries()) {
        calls.push({ uri: `at://space/c/${tc.id}`, cid: 'c', rkey: `call-${tc.id}`, value: { thread, message: rec.rkey, callId: tc.id, index, tool: tc.name, argumentsJson: JSON.stringify(tc.arguments) } })
      }
    },
    async persistToolResult(thread: string, msg: any) {
      results.push({ value: { thread, call: calls.find((c) => c.value.callId === msg.toolCallId).rkey, output: msg.content[0].text, isError: msg.isError } })
    },
    async executeTool(name: string, id: string) {
      ran.push(`${name}:${id}`)
      return { text: 'appended', isError: false }
    },
    requestFor: (callRkey: string) => requests.find((r) => r.value.call.uri.endsWith(`/${callRkey.replace('call-', '')}`)),
    approvalOf: (rkey: string) => answers.get(rkey),
    async writeApprovalRequest(value: any) {
      requests.push({ uri: `at://space/req/${requests.length}`, cid: 'r', rkey: `req${requests.length}`, value })
    },
    turnRecords: () => new Set(),
  }
  return { h, wakeup, machineRec, requests, answers, ran, results, messages, modelCalls: () => modelCalls }
}
const toolCall = (id: string, name = 'block_append') => ({ type: 'toolCall', id, name, arguments: { call_intention: 'Note it down', label: 'notes', text: 'x' } })
const done = { stopReason: 'stop', content: [{ type: 'text', text: 'Noted.' }] }

test('a call that asks parks the run with no deadline; the answer resumes it from records', async () => {
  const x = host([{ stopReason: 'toolUse', content: [toolCall('a')] }, done])
  assert.equal(await performMachine(x.h, x.wakeup as any, x.machineRec as any), 'parked')
  assert.equal(x.requests.length, 1)
  assert.equal(x.requests[0].value.expiresAt, NEVER_EXPIRES)
  assert.equal(x.requests[0].value.machine.uri, x.machineRec.uri)
  assert.equal(x.requests[0].value.intention, 'Note it down')
  assert.ok(parked(x.h, 'th'))
  // Swept again before an answer: still parked, no model call, nothing ran, no second request.
  assert.equal(await performMachine(x.h, x.wakeup as any, x.machineRec as any), 'parked')
  assert.equal(x.modelCalls(), 1)
  assert.equal(x.requests.length, 1)
  assert.deepEqual(x.ran, [])
  x.answers.set('req0', { value: { approved: true } })
  assert.ok(!parked(x.h, 'th'))
  assert.equal(await performMachine(x.h, x.wakeup as any, x.machineRec as any), 'done')
  assert.deepEqual(x.ran, ['block_append:a'])
  const final = x.messages.at(-1)
  assert.deepEqual(final.value.wakeup, { uri: x.wakeup.uri, cid: x.wakeup.cid }, 'only the last reply completes the wakeup')
  assert.equal(x.messages.filter((m) => m.value.wakeup).length, 1)
})

test('a declined call gets an error result and the run goes on; denied tools never run', async () => {
  const x = host([{ stopReason: 'toolUse', content: [toolCall('a'), toolCall('b', 'bash')] }, done])
  assert.equal(await performMachine(x.h, x.wakeup as any, x.machineRec as any), 'parked')
  assert.match(x.results.find((r) => r.value.call === 'call-b').value.output, /may not use bash/)
  x.answers.set('req0', { value: { approved: false } })
  assert.equal(await performMachine(x.h, x.wakeup as any, x.machineRec as any), 'done')
  assert.deepEqual(x.ran, [])
  assert.match(x.results.find((r) => r.value.call === 'call-a').value.output, /Declined/)
})

test('a run stops after MAX_STEPS model calls, across goes', async () => {
  const many = Array.from({ length: MAX_STEPS }, (_, i) => ({ stopReason: 'toolUse', content: [toolCall(`c${i}`)] }))
  const x = host(many, permissionsFrom({ editMemory: true }))
  assert.equal(await performMachine(x.h, x.wakeup as any, x.machineRec as any), 'done')
  assert.equal(x.modelCalls(), MAX_STEPS)
  assert.equal(x.ran.length, MAX_STEPS)
  assert.match(JSON.stringify(x.messages.at(-1).value), /wakeup/)
})
