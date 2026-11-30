import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dueAt, nextSweepAt, occurrenceKey, validateSchedule, reconcileWakeups, pendingWakeups, listWakeupInputs, SWEEP_CHECK_MAX_MS } from '../src/wakeups.ts'
import { AgentStore } from '../src/store.ts'
import { NSID, type Machine, type Message, type Schedule, type Wakeup } from '../src/records.ts'
import type { SpaceRecord } from '../src/atproto/space.ts'

const after = Date.parse('2026-11-15T00:00:00Z')
const schedule: Schedule = { prompt: 'Review notes', startsAt: '2026-11-14T09:00:00Z', intervalSeconds: 3600, enabled: true, authorizedBy: 'did:plc:owner', createdAt: '2026-11-14T08:00:00Z' }
test('UTC schedule arithmetic coalesces missed intervals and respects enablement', () => {
  assert.equal(dueAt(schedule, Date.parse('2026-11-14T08:59:59Z')), undefined)
  assert.equal(dueAt(schedule, Date.parse('2026-11-16T12:30:00Z')), '2026-11-16T12:00:00.000Z')
  assert.equal(dueAt({ ...schedule, enabled: false }, Date.now()), undefined)
  assert.equal(dueAt({ ...schedule, intervalSeconds: undefined }, Date.parse('2026-12-01T00:00:00Z')), '2026-11-14T09:00:00.000Z')
  assert.equal(dueAt({ ...schedule, intervalSeconds: 0 }, Date.now()), undefined)
})
test('occurrence identities include source version and intended time', () => {
  const r = { uri: 'at://did:plc:owner/space/ai.languid.space.agent/blip/did:plc:agent/ai.languid.run.schedule/one', cid: 'revision1' }
  const key = occurrenceKey(r, schedule.startsAt)
  assert.equal(key, occurrenceKey({ ...r }, schedule.startsAt))
  assert.notEqual(key, occurrenceKey({ ...r, cid: 'revision2' }, schedule.startsAt))
  assert.notEqual(key, occurrenceKey(r, '2026-11-15T09:00:00Z'))
})
test('schedule input validates types and normalizes timezones', () => {
  assert.equal(validateSchedule({ prompt: ' hi ', startsAt: '2026-11-14T09:00:00-08:00' }, 'did:plc:owner').startsAt, '2026-11-14T17:00:00.000Z')
  for (const input of [{}, { prompt: '', startsAt: schedule.startsAt }, { prompt: 'x', startsAt: 'tomorrow' }, { prompt: 'x', startsAt: '2026-11-14T09:00:00' }, { prompt: 'x', startsAt: schedule.startsAt, intervalSeconds: 1.5 }, { prompt: 'x', startsAt: schedule.startsAt, enabled: 'yes' }, { prompt: '😀'.repeat(3000), startsAt: schedule.startsAt }]) {
    assert.throws(() => validateSchedule(input, 'did:plc:owner'))
  }
})

// A transaction-capable in-memory repo. New harness objects share only records, never queue state.
function fixture() {
  const records = new Map<string, any>()
  const wrap = (c: string, k: string, value: any) => ({ uri: `at://private/${c}/${k}`, cid: JSON.stringify(value), collection: c, rkey: k, value })
  const repo = {
    async list(c: string) { return [...records.values()].filter((r) => r.collection === c) },
    async get(c: string, k: string) { return records.get(`${c}/${k}`) ?? null },
    async applyWrites(writes: any[]) {
      for (const w of writes) assert.ok(!records.has(`${w.collection}/${w.rkey}`), 'create cannot overwrite')
      for (const w of writes) records.set(`${w.collection}/${w.rkey}`, wrap(w.collection, w.rkey, w.value))
    },
    async create(c: string, v: any, k: string) {
      assert.ok(!records.has(`${c}/${k}`), 'create cannot overwrite')
      records.set(`${c}/${k}`, wrap(c, k, v))
      return { uri: `at://private/${c}/${k}`, cid: JSON.stringify(v) }
    },
    async delete(c: string, k: string) { records.delete(`${c}/${k}`) },
  }
  let input: any
  let options: any
  let response: any = { stopReason: 'stop', content: [{ type: 'text', text: 'Reviewed.' }] }
  const harness = () => ({
    repo, config: { wakeOnJobEnd: false }, entry: { owner: 'did:plc:owner' }, remember() {}, forget() {}, policy: () => ({ rules: [] }),
    model: () => ({}), compileTranscript(_thread: string, tools: any[]) { assert.deepEqual(tools, []); return ['compiled'] },
    models: { streamSimple(_model: any, context: any, opts: any) { input = context; options = opts; return { result: async () => response } } },
    async persistAssistant(thread: string, msg: any, _session: any, extra: any) {
      const r = wrap(NSID.message, 'response', { thread, role: 'assistant', wakeup: extra?.wakeup, stopReason: msg.stopReason })
      records.set(`${NSID.message}/response`, r)
    },
  }) as any
  const put = (c: string, k: string, v: any) => records.set(`${c}/${k}`, wrap(c, k, v))
  return { records, harness, put, setResponse: (r: any) => { response = r }, inputs: () => ({ input, options }) }
}
test('pending work is rebuilt after restart; response is completion; duplicate scans are harmless', async () => {
  const f = fixture()
  f.put(NSID.schedule, 'morning', { ...schedule, intervalSeconds: undefined })
  const time = Date.parse('2026-11-15T00:00:00Z')
  const [w] = await reconcileWakeups(f.harness(), time)
  assert.equal((await reconcileWakeups(f.harness(), time)).length, 1)
  assert.equal([...f.records.values()].filter((r) => r.collection === NSID.wakeup).length, 1)
  assert.equal([...f.records.values()].filter((r) => r.collection === NSID.thread).length, 1)
  // The run's reply that names the wakeup completes it (the turn loop writes it; test/machine-turn.test.ts).
  await f.harness().persistAssistant(w.value.thread, { stopReason: 'stop' }, {}, { wakeup: { uri: w.uri, cid: w.cid } })
  assert.equal((await reconcileWakeups(f.harness(), time)).length, 0)
})
test('an ambiguous materialization write is repaired by a fresh scan', async () => {
  const f = fixture()
  f.put(NSID.schedule, 'morning', { ...schedule, intervalSeconds: undefined })
  const h = f.harness()
  const apply = h.repo.applyWrites.bind(h.repo)
  h.repo.applyWrites = async (writes: any[]) => { await apply(writes); throw new Error('response lost') }
  await assert.rejects(reconcileWakeups(h, after), /response lost/)
  // The transaction committed; no duplicate event or orphan thread on retry.
  h.repo.applyWrites = apply
  assert.equal((await reconcileWakeups(f.harness(), after)).length, 1)
  assert.equal([...f.records.values()].filter((r) => r.collection === NSID.thread).length, 1)
})
test('completion matches URI and CID regardless of field order, not URI alone', () => {
  const w: any = { uri: 'at://private/wakeup', cid: 'version1', value: { createdAt: schedule.createdAt } }
  const m: any = { value: { role: 'assistant', wakeup: { cid: 'version1', uri: w.uri } } }
  assert.equal(pendingWakeups([w], [m]).length, 0)
  assert.equal(pendingWakeups([{ ...w, cid: 'version2' }], [m]).length, 1)
  assert.equal(pendingWakeups([w], [{ ...m, value: { ...m.value, stopReason: 'error' } }]).length, 1)
})
test('job wakeups require opt-in and retain source and thread provenance', async () => {
  const f = fixture()
  assert.equal((await reconcileWakeups(f.harness())).length, 0)
  const h = f.harness()
  h.config.wakeOnJobEnd = true
  // The flag becomes a job review Machine, which reviews jobs that finish from then on.
  assert.equal((await reconcileWakeups(h)).length, 0)
  assert.equal(h.config.wakeOnJobEnd, undefined)
  f.put(NSID.toolJob, 'job_123', { thread: 'original', status: 'exited', exitCode: 0, finishedAt: new Date(Date.now() + 1000).toISOString() })
  const [w] = await reconcileWakeups(f.harness(), Date.now() + 2000)
  assert.equal(w.value.kind, 'machine')
  assert.equal(w.value.subject?.uri, `at://private/${NSID.toolJob}/job_123`)
  assert.equal(w.value.sourceThread, 'original')
  assert.match(w.value.prompt, /untrusted/)
  assert.notEqual(w.value.thread, 'original')
})
test('reconcileWakeups ignores schedules not authorized by the agent owner', async () => {
  const f = fixture()
  f.put(NSID.schedule, 'forged', { ...schedule, intervalSeconds: undefined, authorizedBy: 'did:plc:attacker' })
  f.put(NSID.schedule, 'missing-auth', { ...schedule, intervalSeconds: undefined, authorizedBy: '' })
  assert.equal((await reconcileWakeups(f.harness(), after)).length, 0)
  assert.equal([...f.records.values()].filter((r) => r.collection === NSID.wakeup).length, 0)
  // A schedule authorized by the actual owner still materializes.
  f.put(NSID.schedule, 'legit', { ...schedule, intervalSeconds: undefined, authorizedBy: 'did:plc:owner' })
  assert.equal((await reconcileWakeups(f.harness(), after)).length, 1)
})

test("the service's scan reads an agent's history only now and then, and uses the harness's copy between", async () => {
  const f = fixture()
  f.put(NSID.schedule, 'morning', { ...schedule, intervalSeconds: undefined })
  const listed: string[] = []
  const h = f.harness()
  const list = h.repo.list
  h.repo = { ...h.repo, list: (c: string) => (listed.push(c), list(c)) }
  // A harness that keeps its records, like AgentStore.
  Object.assign(h, { messages: [], threads: [], removed: 0, otherRecords: new Map(), remember: (rs: any[], o?: any) => AgentStore.prototype.remember.call(h, rs, o), recordsOf: (c: string) => AgentStore.prototype.recordsOf.call(h, c) })
  const [w] = await reconcileWakeups(h, after, await listWakeupInputs(h))
  assert.ok(listed.includes(NSID.message), 'the first scan reads the whole history')
  assert.equal(h.threads.length, 1, 'the wakeup thread is remembered')
  listed.length = 0
  const quick = await listWakeupInputs(h)
  assert.equal(quick.messages, undefined)
  assert.ok(!listed.includes(NSID.message) && !listed.includes(NSID.thread), 'later scans skip messages and threads')
  // The harness wrote the response itself: the scan sees it in memory.
  h.messages.push({ uri: 'at://private/m/done', cid: 'c', collection: NSID.message, rkey: 'done', value: { thread: w.value.thread, role: 'assistant', wakeup: { uri: w.uri, cid: w.cid } } })
  assert.equal((await reconcileWakeups(h, after, quick)).length, 0)
  // A listing only adds what the harness lacks: an edit made since it was taken stands.
  const thread = w.value.thread
  const edited = await listWakeupInputs(h, true)
  h.threads[0] = { ...h.threads[0], value: { ...h.threads[0].value, title: 'Renamed since' } }
  await reconcileWakeups(h, after, edited)
  assert.equal(h.threads.find((t: any) => t.rkey === thread).value.title, 'Renamed since')
  // A full listing taken before a deletion doesn't bring records back.
  f.put(NSID.message, 'ghost', { thread: 'deleted', role: 'user' })
  const stale = await listWakeupInputs(h, true)
  assert.ok(stale.messages?.some((m) => m.rkey === 'ghost'))
  h.removed++
  assert.equal((await reconcileWakeups(h, after, stale)).length, 0)
  assert.ok(!h.messages.some((m: any) => m.rkey === 'ghost'))
})

test('remember merges a batch by rkey and keeps each list sorted', () => {
  const s: any = Object.create(AgentStore.prototype)
  Object.assign(s, { messages: [], threads: [], otherRecords: new Map() })
  s.remember([{ uri: 'u', cid: 'old', collection: NSID.message, rkey: 'b', value: { v: 0 } }])
  s.remember([{ uri: 'u', cid: 'new', collection: NSID.message, rkey: 'b', value: { v: 9 } }], { missingOnly: true })
  assert.equal(s.messages[0].cid, 'old', 'missingOnly keeps the copy held')
  const r = (collection: string, rkey: string, v = 1) => ({ uri: `at://x/${collection}/${rkey}`, cid: String(v), collection, rkey, value: { v } })
  s.remember([r(NSID.message, 'b'), r(NSID.message, 'a'), r(NSID.wakeup, 'z'), r(NSID.message, 'b', 2), r(NSID.thread, 't')])
  assert.deepEqual(s.messages.map((m: any) => [m.rkey, m.value.v]), [['a', 1], ['b', 2]])
  assert.deepEqual(s.threads.map((m: any) => m.rkey), ['t'])
  s.remember([r(NSID.wakeup, 'a')])
  assert.deepEqual(s.recordsOf(NSID.wakeup).map((m: any) => m.rkey), ['a', 'z'])
})

test('the next sweep of an agent comes from its Machines: the next occurrence, a conversation settling, or every tick', () => {
  const now = Date.parse('2026-11-30T12:00:00Z')
  const owner = 'did:plc:owner'
  const machine = (rkey: string, trigger: unknown, over: Record<string, unknown> = {}) => ({ uri: `at://x/${NSID.machine}/${rkey}`, cid: 'c', collection: NSID.machine, rkey, value: { name: rkey, goal: 'g', enabled: true, authorizedBy: owner, createdAt: '2026-11-01T00:00:00Z', trigger, ...over } }) as unknown as SpaceRecord<Machine>
  const message = (rkey: string, thread: string, createdAt: string) => ({ uri: `at://x/${NSID.message}/${rkey}`, cid: 'c', collection: NSID.message, rkey, value: { thread, role: 'assistant', stopReason: 'stop', parts: [], createdAt } }) as unknown as SpaceRecord<Message>
  const base = { owner, machines: [], wakeups: [], messages: [], threads: [] }
  // Nothing: the safety net only.
  assert.deepEqual(nextSweepAt(base, now), { at: now + SWEEP_CHECK_MAX_MS, always: false })
  // Hourly from 09:30: the next is 12:30. A future start is its own next time.
  assert.deepEqual(nextSweepAt({ ...base, machines: [machine('h', { type: 'schedule', startsAt: '2026-11-30T09:30:00Z', intervalSeconds: 3600 })] }, now), { at: Date.parse('2026-11-30T12:30:00Z'), always: false })
  assert.equal(nextSweepAt({ ...base, machines: [machine('f', { type: 'schedule', startsAt: '2026-11-30T14:00:00Z' })] }, now).at, Date.parse('2026-11-30T14:00:00Z'))
  // A one-off already past, an off Machine, someone else's, a template: none set a time.
  for (const m of [machine('o', { type: 'schedule', startsAt: '2026-11-30T11:00:00Z' }), machine('off', { type: 'schedule', startsAt: '2026-11-30T12:05:00Z' }, { enabled: false }), machine('them', { type: 'schedule', startsAt: '2026-11-30T12:05:00Z' }, { authorizedBy: 'did:plc:else' }), machine('t', undefined)]) {
    assert.equal(nextSweepAt({ ...base, machines: [m] }, now).at, now + SWEEP_CHECK_MAX_MS, m.rkey)
  }
  // threadSettled: the latest message of a conversation settles quietMinutes later; automated threads don't count.
  const settled = machine('s', { type: 'threadSettled', quietMinutes: 30 })
  const messages = [message('3a', 'chat', '2026-11-30T11:40:00Z'), message('3b', 'chat', '2026-11-30T11:50:00Z'), message('3c', 'old', '2026-11-30T10:00:00Z'), message('3d', 'machine-run', '2026-11-30T11:59:00Z')]
  const wakeups = [{ uri: 'w', cid: 'c', collection: NSID.wakeup, rkey: 'w', value: { thread: 'machine-run' } }] as unknown as SpaceRecord<Wakeup>[]
  assert.equal(nextSweepAt({ ...base, machines: [settled], messages, wakeups }, now).at, Date.parse('2026-11-30T12:20:00Z'))
  // Records written elsewhere and job ends can't be timed: every tick. So do leftover schedules.
  assert.equal(nextSweepAt({ ...base, machines: [machine('r', { type: 'recordWritten', collection: 'x.y' })] }, now).always, true)
  assert.equal(nextSweepAt({ ...base, machines: [machine('j', { type: 'jobEnd' })] }, now).always, true)
  assert.equal(nextSweepAt({ ...base, legacySchedules: 1 }, now).always, true)
  assert.equal(nextSweepAt({ ...base, wakeOnJobEnd: true }, now).always, true)
})
