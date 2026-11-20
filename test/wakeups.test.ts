import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dueAt, occurrenceKey, validateSchedule, reconcileWakeups, pendingWakeups } from '../src/wakeups.ts'
import { performMachine } from '../src/machines.ts'
import { NSID, type Schedule } from '../src/records.ts'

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

const machineOf = (f: any, w: any) => [...f.records.values()].find((r: any) => r.uri === w.value.source.uri)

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
  await performMachine(f.harness(), w, machineOf(f, w))
  assert.equal(f.inputs().options.maxTokens, 1024)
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
test('a committed response with a lost acknowledgement is not retried', async () => {
  const f = fixture()
  f.put(NSID.schedule, 'morning', { ...schedule, intervalSeconds: undefined })
  const h = f.harness()
  const [w] = await reconcileWakeups(h, after)
  const persist = h.persistAssistant.bind(h)
  h.persistAssistant = async (...args: any[]) => { await persist(...args); throw new Error('acknowledgement lost') }
  await assert.rejects(performMachine(h, w, machineOf(f, w)), /acknowledgement lost/)
  assert.equal((await reconcileWakeups(f.harness(), after)).length, 0)
})
test('completion matches URI and CID regardless of field order, not URI alone', () => {
  const w: any = { uri: 'at://private/wakeup', cid: 'version1', value: { createdAt: schedule.createdAt } }
  const m: any = { value: { role: 'assistant', wakeup: { cid: 'version1', uri: w.uri } } }
  assert.equal(pendingWakeups([w], [m]).length, 0)
  assert.equal(pendingWakeups([{ ...w, cid: 'version2' }], [m]).length, 1)
  assert.equal(pendingWakeups([w], [{ ...m, value: { ...m.value, stopReason: 'error' } }]).length, 1)
})
test('an aborted step remains pending without invoking inference', async () => {
  const f = fixture()
  f.put(NSID.schedule, 'morning', { ...schedule, intervalSeconds: undefined })
  const h = f.harness()
  const [w] = await reconcileWakeups(h, after)
  await assert.rejects(performMachine(h, w, machineOf(f, w), AbortSignal.abort()), /abort/i)
  assert.equal(f.inputs().input, undefined)
  assert.equal((await reconcileWakeups(f.harness(), after)).length, 1)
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
test('errors and unsolicited tool calls do not complete work or execute anything', async () => {
  const f = fixture()
  f.put(NSID.schedule, 'morning', { ...schedule, intervalSeconds: undefined })
  const h = f.harness()
  const [w] = await reconcileWakeups(h, after)
  f.setResponse({ stopReason: 'error', errorMessage: 'offline', content: [] })
  await assert.rejects(performMachine(h, w, machineOf(f, w)), /offline/)
  f.setResponse({ stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'bash' }] })
  await assert.rejects(performMachine(h, w, machineOf(f, w)), /does not execute tools/)
  assert.equal((await reconcileWakeups(f.harness(), after)).length, 1)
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
