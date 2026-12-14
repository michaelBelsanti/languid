// Idle threads keep only stubs of their records in memory; hydrate() reads the bodies back from the PDS.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'

const T0 = Date.parse('2026-11-30T10:00:00Z')
const HOUR = 3600_000

/** A store over an in-memory space: records by collection and rkey, read with get() and page() only. */
function fixture(perThread: Record<string, number>) {
  const space = new Map<string, Map<string, { rkey: string; cid: string; value: unknown }>>()
  const put = (collection: string, rkey: string, value: unknown) => {
    const c = space.get(collection) ?? new Map()
    c.set(rkey, { rkey, cid: `cid-${rkey}`, value })
    space.set(collection, c)
  }
  const reads = { get: 0, page: 0 }
  const store = new AgentStore({} as never, { name: 'blip', agent: { did: 'did:plc:agent', handle: 'blip.test' }, space: 'private' } as never, { did: 'did:plc:agent' } as never)
  store.repo.get = (async (collection: string, rkey: string) => {
    reads.get++
    const r = space.get(collection)?.get(rkey)
    return r ? { uri: `at://x/${collection}/${rkey}`, collection, ...structuredClone(r) } : null
  }) as never
  store.repo.page = (async (collection: string, cursor?: string, limit = 500) => {
    reads.page++
    const all = [...(space.get(collection)?.values() ?? [])].sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).filter((r) => !cursor || r.rkey < cursor)
    const records = all.slice(0, limit).map((r) => ({ uri: `at://x/${collection}/${r.rkey}`, collection, ...structuredClone(r) }))
    return { records, ...(all.length > limit ? { cursor: records.at(-1)!.rkey } : {}) }
  }) as never
  let n = 0
  for (const [thread, count] of Object.entries(perThread)) {
    store.threads.push({ uri: `at://x/${NSID.thread}/${thread}`, cid: 'c', rkey: thread, value: { createdAt: new Date(T0).toISOString() } } as never)
    for (let i = 0; i < count; i++) {
      const rkey = `3k${String(++n).padStart(6, '0')}`
      const at = new Date(T0 + n * 1000).toISOString()
      const msg = { thread, role: i % 2 ? 'assistant' : 'user', author: 'did:plc:owner', parts: [{ type: 'text', text: `${thread} says ${'x'.repeat(200)} #${i}` }], stopReason: i % 2 ? 'stop' : undefined, createdAt: at }
      const call = { thread, message: rkey, callId: `call-${rkey}`, index: 0, tool: 'bash', argumentsJson: JSON.stringify({ command: `echo ${i}` }), createdAt: at }
      const result = { thread, call: `${rkey}c`, callId: `call-${rkey}`, tool: 'bash', output: `output ${i} ${'y'.repeat(300)}`, isError: false, startedAt: at, finishedAt: at }
      put(NSID.message, rkey, msg)
      put(NSID.toolCall, `${rkey}c`, call)
      put(NSID.toolResult, `${rkey}r`, result)
      store.messages.push({ uri: `at://x/${NSID.message}/${rkey}`, collection: NSID.message, cid: `cid-${rkey}`, rkey, value: structuredClone(msg) } as never)
      store.calls.push({ uri: `at://x/${NSID.toolCall}/${rkey}c`, collection: NSID.toolCall, cid: `cid-${rkey}c`, rkey: `${rkey}c`, value: structuredClone(call) } as never)
      store.results.push({ uri: `at://x/${NSID.toolResult}/${rkey}r`, collection: NSID.toolResult, cid: `cid-${rkey}r`, rkey: `${rkey}r`, value: structuredClone(result) } as never)
    }
  }
  return { store, reads }
}

test('idle threads become stubs: bodies go, pointers stay; a busy or recently used thread keeps its bodies', () => {
  const { store } = fixture({ quiet: 4, busy: 4, used: 4 })
  store.messages[1].value.blocks = [{ label: 'human', cid: 'bafy-block' }]
  store.touchThread('used', T0 + 2 * HOUR)
  const stubbed = store.stubIdle(HOUR, (t) => t === 'busy', T0 + 2 * HOUR)
  assert.equal(stubbed, 1)
  assert.deepEqual(store.stubbedThreads(), ['quiet'])
  const quiet = store.messages.filter((m) => m.value.thread === 'quiet')
  assert.ok(quiet.every((m) => m.value.role && m.value.createdAt && m.value.author), 'pointers kept')
  assert.equal(quiet[1].value.blocks, undefined, 'the blocks each reply saw are dropped too')
  // The first message and first reply keep the start of their text (thread lists preview it); the rest keep none.
  assert.deepEqual(quiet.map((m) => m.value.parts.length), [1, 1, 0, 0])
  assert.equal(store.threadList().find((t) => t.rkey === 'quiet')?.preview, `quiet says ${'x'.repeat(200)}`.slice(0, 80))
  assert.ok(store.calls.filter((c) => c.value.thread === 'quiet').every((c) => c.value.argumentsJson === '' && c.value.callId))
  assert.ok(store.results.filter((r) => r.value.thread === 'quiet').every((r) => r.value.output === '' && r.value.call))
  assert.ok(store.messages.filter((m) => m.value.thread !== 'quiet').every((m) => m.value.parts.length === 1), 'the others keep bodies')
  // A model call on a stubbed thread refuses rather than send empty turns.
  assert.throws(() => store.compileMessages('quiet'), /prepareThread\(\) first/)
  assert.equal(store.stubIdle(HOUR, () => false, T0 + 2 * HOUR + 1), 1, 'busy no more: stubbed next time')
  assert.equal(store.stubIdle(HOUR, () => false, T0 + 3 * HOUR), 1, 'used no more')
  assert.equal(store.stubIdle(HOUR, () => false, T0 + 4 * HOUR), 0, 'nothing left')
})

test('hydrate reads a short thread back record by record, and a long one by paging back from the newest', async () => {
  const { store, reads } = fixture({ short: 3, long: 40, other: 30 })
  const whole = structuredClone({ m: store.messages, c: store.calls, r: store.results })
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  assert.equal(store.stubbedThreads().length, 3)
  await Promise.all([store.hydrate('short'), store.hydrate('short')])
  assert.equal(reads.get, 9, 'one read per record, shared by concurrent calls')
  assert.equal(reads.page, 0)
  assert.equal(store.isStubbed('short'), false)
  await store.hydrate('long')
  assert.equal(reads.get, 9)
  assert.ok(reads.page >= 3 && reads.page <= 6, `paged (${reads.page})`)
  assert.equal(store.isStubbed('long'), false)
  assert.equal(store.isStubbed('other'), true)
  type Recs = { value: { thread: string } }[]
  const byThread = (x: { m: Recs; c: Recs; r: Recs }, t: string) => JSON.stringify([x.m, x.c, x.r].map((l) => l.filter((r) => r.value.thread === t).map((r) => r.value)))
  assert.equal(byThread({ m: store.messages, c: store.calls, r: store.results }, 'short'), byThread(whole, 'short'))
  assert.equal(byThread({ m: store.messages, c: store.calls, r: store.results }, 'long'), byThread(whole, 'long'))
  assert.equal(store.compileMessages('long').length > 0, true)
  // Hydrated means used just now: not stubbed again until idle again.
  assert.equal(store.stubIdle(HOUR, () => false, Date.now() + 1000), 0)
})

test('search reads stubbed threads from the PDS; block calls keep their label; a Machine run brings its source thread', async () => {
  const { store } = fixture({ chat: 4, run: 2 })
  // A memory edit in the chat, and a Machine run in "run" that reviews the chat.
  const call = store.calls.find((c) => c.value.thread === 'chat')!
  call.value = { ...call.value, tool: 'block_replace', argumentsJson: JSON.stringify({ label: 'human', old: 'secret old text', new: 'secret new text' }) }
  const reviewed = store.messages.find((m) => m.value.thread === 'chat')!
  ;(store as never as { otherRecords: Map<string, unknown[]> }).otherRecords.set(NSID.wakeup, [{ uri: 'at://x/w/1', cid: 'c', rkey: 'w1', value: { thread: 'run', kind: 'machine', sourceThread: 'chat', subject: { uri: reviewed.uri, cid: reviewed.cid } } }])
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  assert.deepEqual(JSON.parse(store.calls.find((c) => c.rkey === call.rkey)!.value.argumentsJson), { label: 'human' }, 'the label, not the text')
  // "#3" is only in a message the stub dropped.
  assert.deepEqual(store.searchThreads('#3').map((t) => t.rkey), [], 'in memory alone, a stub has no text')
  assert.deepEqual((await store.searchAllThreads('chat #3')).map((t) => t.rkey), ['chat'])
  assert.deepEqual(store.stubbedThreads().sort(), ['chat', 'run'])
  await store.prepareThread('run')
  assert.deepEqual(store.stubbedThreads(), [], 'the run and the conversation it reviews')
})

test('a long thread is whole after hydrate even if the PDS pages out of order, and records deleted meanwhile leave memory', async () => {
  const { store } = fixture({ long: 40 })
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  // Pages oldest first (the order the code mustn't rely on), and one message deleted on the PDS.
  const oldest = store.messages[0].rkey
  store.repo.page = (async () => ({ records: [] })) as never
  const realGet = store.repo.get.bind(store.repo)
  store.repo.get = (async (collection: string, rkey: string) => (collection === NSID.message && rkey === oldest ? null : realGet(collection, rkey))) as never
  await store.hydrate('long')
  assert.equal(store.isStubbed('long'), false)
  assert.equal(store.messages.some((m) => m.rkey === oldest), false, 'gone from the PDS, gone from memory')
  assert.ok(store.messages.every((m) => m.value.parts.length === 1), 'every message whole')
  assert.ok(store.calls.every((c) => c.value.argumentsJson.startsWith('{"command"')))
  assert.ok(store.results.every((r) => r.value.output.startsWith('output')))
})

test("an agent's own record reads make the records whole first", async () => {
  const { store } = fixture({ a: 3, b: 3 })
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  const call = store.calls.find((c) => c.value.thread === 'b')!
  await store.hydrateRecords(NSID.toolCall, call.rkey)
  assert.deepEqual(store.stubbedThreads(), ['a'], 'one record: its thread')
  await store.hydrateRecords(NSID.agentConfig)
  assert.deepEqual(store.stubbedThreads(), ['a'], 'not a collection stubs touch')
  await store.hydrateRecords(NSID.message)
  assert.deepEqual(store.stubbedThreads(), [], 'a listing: every thread')
})

test('loading pages the history newest first and keeps quiet threads as stubs from the start, with their heads', async () => {
  const { store } = fixture({ quiet: 6, active: 4, asked: 4 })
  const whole = { m: structuredClone(store.messages), c: structuredClone(store.calls), r: structuredClone(store.results) }
  // "active" spoke a minute ago; "asked" is quiet but has a question open (kept whole).
  const now = T0 + 2 * HOUR
  for (const m of store.messages) if (m.value.thread === 'active') m.value.createdAt = new Date(now - 60_000).toISOString()
  // What the PDS holds: the records as they are now.
  const pds = { m: structuredClone(store.messages), c: structuredClone(store.calls), r: structuredClone(store.results) }
  const lists = new Map<string, typeof pds.m>([[NSID.message, pds.m], [NSID.toolCall, pds.c as never], [NSID.toolResult, pds.r as never]])
  let pages = 0
  store.repo.page = (async (collection: string, cursor?: string) => {
    pages++
    const all = [...(lists.get(collection) ?? [])].sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).filter((r) => !cursor || r.rkey < cursor)
    const records = all.slice(0, 5)
    return { records: structuredClone(records), ...(all.length > 5 ? { cursor: records.at(-1)!.uri.split('/').pop() } : {}) }
  }) as never
  const b = await (store as never as { loadBodies: (q: number, w: Set<string>, at: number) => Promise<{ messages: typeof whole.m; calls: typeof whole.c; results: typeof whole.r }> }).loadBodies(HOUR, new Set(['asked']), now)
  assert.ok(pages > 6, 'paged')
  assert.deepEqual(store.stubbedThreads(), ['quiet'])
  const quiet = b.messages.filter((m) => m.value.thread === 'quiet').sort((x, y) => (x.rkey < y.rkey ? -1 : 1))
  // The first user message and first reply keep their heads; later ones keep nothing.
  assert.deepEqual(quiet.map((m) => m.value.parts.length), [1, 1, 0, 0, 0, 0])
  assert.ok(b.calls.filter((c) => c.value.thread === 'quiet').every((c) => c.value.argumentsJson === ''))
  assert.ok(b.results.filter((r) => r.value.thread === 'quiet').every((r) => r.value.output === ''))
  for (const t of ['active', 'asked']) {
    assert.ok(b.messages.filter((m) => m.value.thread === t).every((m) => m.value.parts.length === 1), t)
    assert.ok(b.calls.filter((c) => c.value.thread === t).every((c) => c.value.argumentsJson.startsWith('{')), t)
  }
})

test('a thread in use keeps only its history before the latest summary as stubs; a turn reads back only the tail', async () => {
  const { store, reads } = fixture({ long: 10 })
  const msgs = store.messages.filter((m) => m.value.thread === 'long')
  const cut = msgs[6].rkey
  store.summaries.push({ uri: 'at://x/s/1', cid: 'c', rkey: '3s0001', value: { thread: 'long', firstKept: cut, summary: 'earlier: the long chat', messageCount: 6, tokensBefore: 1000, trigger: 'threshold', provider: 'p', model: 'm', createdAt: new Date(T0 + HOUR).toISOString() } } as never)
  // In use (a turn a minute ago), but nobody has looked at its whole history.
  store.touchThread('long', T0 + 2 * HOUR - 60_000)
  assert.equal(store.stubIdle(HOUR, () => false, T0 + 2 * HOUR), 0, 'not quiet: nothing stubbed whole')
  assert.deepEqual([...store.partlyStubbed()], [['long', cut]])
  const parts = store.messages.filter((m) => m.value.thread === 'long').map((m) => m.value.parts.length)
  assert.deepEqual(parts, [1, 1, 0, 0, 0, 0, 1, 1, 1, 1], 'before the cut: heads only; from it on: whole')
  assert.ok(store.calls.filter((c) => c.value.thread === 'long').every((c) => (c.rkey < cut ? c.value.argumentsJson === '' : c.value.argumentsJson !== '')))
  assert.ok(store.results.filter((r) => r.value.thread === 'long').every((r) => (r.value.call < cut ? r.value.output === '' : r.value.output !== '')))
  // A turn compiles the summary and what follows it: no read needed.
  const compiled = JSON.stringify(store.compileMessages('long'))
  assert.match(compiled, /earlier: the long chat/)
  assert.match(compiled, /long says x+ #9/)
  await store.hydrateTail('long')
  assert.equal(reads.get + reads.page, 0, 'the tail is in memory already')
  // Quiet now: all stubbed. A turn brings back only the tail (from the cut on), not the history.
  assert.equal(store.stubIdle(HOUR, () => false, Date.now() + 2 * HOUR), 1)
  await store.hydrateTail('long')
  assert.equal(store.isStubbed('long'), false)
  assert.deepEqual([...store.partlyStubbed()], [['long', cut]])
  assert.equal(reads.get, 12, 'four messages, their calls and results')
  assert.match(JSON.stringify(store.compileMessages('long')), /long says x+ #6/)
  // Scrollback reads all of it.
  await store.hydrate('long')
  assert.deepEqual([...store.partlyStubbed()], [])
  assert.ok(store.messages.every((m) => m.value.parts.length === 1))
})

test('a turn refuses a thread whose cut is past its latest summary (history it would need is stubs)', () => {
  const { store } = fixture({ t: 6 })
  const msgs = store.messages
  store.summaries.push({ uri: 'at://x/s/1', cid: 'c', rkey: '3s0001', value: { thread: 't', firstKept: msgs[4].rkey, summary: 's', messageCount: 4, tokensBefore: 1, trigger: 'threshold', provider: 'p', model: 'm', createdAt: new Date(T0).toISOString() } } as never)
  store.touchThread('t', T0 + 2 * HOUR)
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  assert.ok(store.compileMessages('t').length > 0)
  // The summary is gone (deleted): compiling would need the stubbed history.
  store.summaries.length = 0
  assert.throws(() => store.compileMessages('t'), /hydrate\(\) first/)
})

test("when the history starts at a reply, the cut is the newest message that reply's context had; full and tail reads together leave no cut", async () => {
  const { store } = fixture({ c: 8 })
  const msgs = store.messages
  // msgs[5] (a reply) answered with msgs[3] the newest in its context; msgs[4] came in meanwhile and sorts after it: live.
  msgs[5].value.contextEnd = msgs[3].rkey
  store.summaries.push({ uri: 'at://x/s/1', cid: 'c', rkey: '3s0001', value: { thread: 'c', firstKept: msgs[5].rkey, summary: 's', messageCount: 3, tokensBefore: 1, trigger: 'threshold', provider: 'p', model: 'm', createdAt: new Date(T0).toISOString() } } as never)
  store.touchThread('c', T0 + 2 * HOUR)
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  assert.deepEqual([...store.partlyStubbed()], [['c', msgs[3].rkey]])
  assert.deepEqual(store.messages.map((m) => m.value.parts.length), [1, 1, 0, 1, 1, 1, 1, 1], 'msgs[3] and msgs[4] stay whole')
  // Quiet; then a full and a tail read at once: the end state is all whole, no cut left behind.
  store.stubIdle(HOUR, () => false, Date.now() + 2 * HOUR)
  assert.deepEqual(store.stubbedThreads(), ['c'])
  await Promise.all([store.hydrate('c'), store.hydrateTail('c')])
  assert.deepEqual(store.stubbedThreads(), [])
  assert.deepEqual([...store.partlyStubbed()], [])
  assert.ok(store.messages.every((m) => m.value.parts.length === 1))
})

test('record listings read back only their page of archived threads, and at most a few threads at a time', async () => {
  const perThread = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`t${String(i).padStart(2, '0')}`, 3]))
  const { store } = fixture(perThread)
  // Which thread each stored record belongs to, to count the threads being read back at once.
  const threadOf = new Map([...store.messages, ...store.calls, ...store.results].map((r) => [r.rkey, (r.value as { thread: string }).thread]))
  const inFlight = new Map<string, number>()
  let most = 0
  const get = store.repo.get.bind(store.repo)
  store.repo.get = (async (collection: string, rkey: string) => {
    const t = threadOf.get(rkey)!
    inFlight.set(t, (inFlight.get(t) ?? 0) + 1)
    most = Math.max(most, inFlight.size)
    await new Promise((r) => setTimeout(r, 2))
    try {
      return await get(collection, rkey)
    } finally {
      if (inFlight.get(t) === 1) inFlight.delete(t)
      else inFlight.set(t, inFlight.get(t)! - 1)
    }
  }) as never
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  assert.equal(store.stubbedThreads().length, 20)
  const { METHODS } = await import('../src/methods.ts')
  const method = (nsid: string) => METHODS.find((m) => m.nsid === nsid)!
  const ctx = { store, allowed: () => true } as never

  // The newest 5 messages: t19's 3 and t18's last 2. Only those two threads are read back, and they come back whole.
  const listed = (await method('com.atproto.repo.listRecords').run({ collection: NSID.message, limit: 5 }, ctx)) as { records: { value: { parts: unknown[]; thread: string } }[]; cursor?: string }
  assert.equal(listed.records.length, 5)
  assert.ok(listed.records.every((r) => r.value.parts.length === 1), 'whole records')
  assert.deepEqual([...new Set(listed.records.map((r) => r.value.thread))], ['t19', 't18'])
  assert.equal(store.stubbedThreads().length, 18, 'the other 18 stay stubs')
  assert.ok(listed.cursor)

  // A `where` on a field stubs keep is answered from stubs too: only the page's threads are read back.
  const users = (await method('ai.languid.memory.searchRecords').run({ collection: NSID.message, where: { role: 'user' }, limit: 5 }, ctx)) as { records: { value: { parts: unknown[]; role: string } }[] }
  // t19 and t18 have two user messages each, so the fifth is t17's newest.
  assert.equal(users.records.length, 5)
  assert.ok(users.records.every((r) => r.value.role === 'user' && r.value.parts.length === 1))
  assert.equal(store.stubbedThreads().length, 17)

  // Text is only in bodies: every archived thread is read back, but never more than HYDRATE_THREADS_AT_ONCE at once.
  const { HYDRATE_THREADS_AT_ONCE } = await import('../src/store.ts')
  most = 0
  const found = (await method('ai.languid.memory.searchRecords').run({ text: 't03 says', collection: NSID.message }, ctx)) as { records: unknown[] }
  assert.equal(found.records.length, 3)
  assert.deepEqual(store.stubbedThreads(), [])
  assert.ok(most > 1 && most <= HYDRATE_THREADS_AT_ONCE, `at most ${HYDRATE_THREADS_AT_ONCE} threads at once, saw ${most}`)
})

test('a text search in one named thread reads back only that thread; one over everything stops reading at its deadline, newest first, and says so', async () => {
  const perThread = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`t${String(i).padStart(2, '0')}`, 3]))
  const { store } = fixture(perThread)
  store.stubIdle(HOUR, () => false, T0 + 2 * HOUR)
  assert.equal(store.stubbedThreads().length, 12)
  const { METHODS } = await import('../src/methods.ts')
  const search = METHODS.find((m) => m.nsid === 'ai.languid.memory.searchRecords')!
  const ctx = { store, allowed: () => true } as never

  const inOne = (await search.run({ text: 't03 says', where: { thread: 't03' }, collection: NSID.message }, ctx)) as { records: unknown[]; note?: string }
  assert.equal(inOne.records.length, 3)
  assert.equal(inOne.note, undefined)
  assert.equal(store.stubbedThreads().length, 11, 'only t03 was read back')

  // A deadline already past: nothing more is read, the newest threads are what a slower read would have reached first.
  assert.equal(await store.hydrateRecords(NSID.message, undefined, { deadlineMs: Date.now() - 1 }), false)
  assert.equal(store.stubbedThreads().length, 11)
  assert.equal(await store.hydrateRecords(NSID.message, undefined, { deadlineMs: Date.now() + 60_000 }), true)
  assert.deepEqual(store.stubbedThreads(), [])
})
