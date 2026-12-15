// Run lifecycle properties: random histories of record writes, restarts, expiring asks, worker leases and tool
// failures, checked against what must always hold. Model-based where there's state (fast-check commands), plain
// properties where there isn't. Each failure prints the shortest history that breaks it.
//
//   - every phase change a write makes is in src/run-lifecycle.ts TRANSITIONS (the drawn statechart is true)
//   - a thread is never listed twice, and is done exactly when unfinished() leaves it out
//   - no owner message is lost: a thread whose last message is the owner's always waits for a reply
//   - a restart (the records read back fresh) changes no phase: an open approval is still open after it
//   - an approval stays parked until it's answered or expires
//   - one live lease per item; a lease completes at most once, never after it lapsed or the item moved
//   - the third identical tool failure in a row stops a run; anything else in between for that tool resets it
//   - a run has no step count outside eval trials: any number of tool steps runs to the end
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fc from 'fast-check'
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai'
import { allowed, phaseOf, statechart, TRANSITIONS, type LifecycleEvent } from '../src/run-lifecycle.ts'
import { unfinished, type AgentRecords, type Rec, type WorkCall, type WorkMessage } from '../src/work.ts'
import { Leases } from '../src/leases.ts'
import { FailureTally, REPEAT_STOP } from '../src/tool-failures.ts'

const RUNS = Number(process.env.LANGUID_PROPERTY_RUNS) || 200

// ---------- records ----------

type World = { r: AgentRecords; at: number; seq: number; log: string[] }
const THREADS = ['a', 'b']
const fresh = (): World => ({ r: { threads: [], messages: [], calls: [], results: [], requests: [], approvals: [], wakeups: [], summaries: [] }, at: 1_000_000, seq: 0, log: [] })
const key = (w: World) => `r${String(++w.seq).padStart(6, '0')}`
const iso = (w: World) => new Date(w.at + w.seq).toISOString()
const rec = <T>(w: World, collection: string, value: T, rkey = key(w)): Rec<T> => ({ uri: `at://did:plc:agent/${collection}/${rkey}`, cid: `c${rkey}`, rkey, value })

const live = (w: World, thread: string) => {
  const from = [...w.r.summaries].filter((s) => s.value.thread === thread).sort((a, b) => a.rkey.localeCompare(b.rkey)).at(-1)?.value.firstKept
  return w.r.messages.filter((m) => m.value.thread === thread && m.value.stopReason !== 'error' && m.value.stopReason !== 'aborted' && (!from || m.rkey >= from))
}
const lastReply = (w: World, thread: string) => {
  const last = live(w, thread).at(-1)
  return last?.value.role === 'assistant' ? last : undefined
}
const openCalls = (w: World, thread: string) => {
  const reply = lastReply(w, thread)
  if (!reply) return []
  const done = new Set(w.r.results.map((x) => x.value.call))
  return w.r.calls.filter((c) => c.value.message === reply.rkey && !done.has(c.rkey))
}
const requestOf = (w: World, call: Rec<WorkCall>) => w.r.requests.findLast((q) => q.value.call.uri.endsWith(`/${call.rkey}`))
const answered = (w: World, rkey: string) => w.r.approvals.some((a) => a.rkey === rkey)

type Act = { event: LifecycleEvent; thread: string; can: (w: World) => boolean; write: (w: World) => void; label: string }

const reply = (thread: string, calls: number, wakeup?: { uri: string; cid: string }) => (w: World) => {
  const m = rec<WorkMessage>(w, 'ai.languid.message', { thread, role: 'assistant', stopReason: calls ? 'toolUse' : 'stop', createdAt: iso(w), ...(wakeup ? { wakeup } : {}) })
  w.r.messages.push(m)
  for (let i = 0; i < calls; i++) w.r.calls.push(rec<WorkCall>(w, 'ai.languid.call', { thread, message: m.rkey, index: i, tool: 'bash', createdAt: iso(w) }))
}
/** The oldest wakeup of the thread no successful reply names: the one a reply answers. */
const openWakeup = (w: World, thread: string) => {
  const closed = new Set(w.r.messages.filter((m) => m.value.wakeup && m.value.stopReason !== 'error').map((m) => `${m.value.wakeup!.uri}|${m.value.wakeup!.cid}`))
  return w.r.wakeups.find((x) => x.value.thread === thread && !closed.has(`${x.uri}|${x.cid}`))
}

/** Every write a thread can get, with when it can happen (a reply answers something; a result needs an open call). */
const acts = (thread: string): Act[] => [
  { event: 'owner message', thread, label: `owner writes in ${thread}`, can: () => true, write: (w) => void w.r.messages.push(rec<WorkMessage>(w, 'ai.languid.message', { thread, role: 'user', createdAt: iso(w) })) },
  ...[0, 1, 2].map((n): Act => ({
    event: n ? 'reply with calls' : 'reply',
    thread,
    label: `reply in ${thread} with ${n} call(s)`,
    can: (w) => {
      const last = live(w, thread).at(-1)
      if (last?.value.role === 'user') return true
      if (last && openCalls(w, thread).length === 0 && w.r.calls.some((c) => c.value.message === last.rkey)) return true // results are in
      return !!openWakeup(w, thread) && (!last || openCalls(w, thread).length === 0)
    },
    write: (w) => {
      const wk = openWakeup(w, thread)
      reply(thread, n, wk ? { uri: wk.uri, cid: wk.cid } : undefined)(w)
    },
  })),
  {
    event: 'tool result',
    thread,
    label: `a call in ${thread} gets its result`,
    can: (w) => openCalls(w, thread).some((c) => {
      const q = requestOf(w, c)
      return !q || answered(w, q.rkey) || Date.parse(q.value.expiresAt) <= w.at
    }),
    write: (w) => {
      const c = openCalls(w, thread).find((c) => {
        const q = requestOf(w, c)
        return !q || answered(w, q.rkey) || Date.parse(q.value.expiresAt) <= w.at
      })!
      w.r.results.push(rec(w, 'ai.languid.result', { call: c.rkey }))
    },
  },
  {
    event: 'ask',
    thread,
    label: `a call in ${thread} asks the owner`,
    can: (w) => openCalls(w, thread).some((c) => !requestOf(w, c)),
    write: (w) => {
      const c = openCalls(w, thread).find((c) => !requestOf(w, c))!
      w.r.requests.push(rec(w, 'ai.languid.approval.request', { thread, call: { uri: c.uri, cid: c.cid }, expiresAt: new Date(w.at + 60_000).toISOString() }))
    },
  },
  {
    event: 'answer',
    thread,
    label: `the owner answers in ${thread}`,
    can: (w) => openCalls(w, thread).some((c) => {
      const q = requestOf(w, c)
      return q && !answered(w, q.rkey) && Date.parse(q.value.expiresAt) > w.at
    }),
    write: (w) => {
      const c = openCalls(w, thread).find((c) => {
        const q = requestOf(w, c)
        return q && !answered(w, q.rkey) && Date.parse(q.value.expiresAt) > w.at
      })!
      w.r.approvals.push(rec(w, 'ai.languid.approval', {}, requestOf(w, c)!.rkey))
    },
  },
  { event: 'wakeup', thread, label: `a routine wakes ${thread}`, can: () => true, write: (w) => void w.r.wakeups.push(rec(w, 'ai.languid.wakeup', { thread, kind: 'machine', createdAt: iso(w) })) },
  { event: 'failed reply', thread, label: `a reply in ${thread} fails`, can: () => true, write: (w) => void w.r.messages.push(rec<WorkMessage>(w, 'ai.languid.message', { thread, role: 'assistant', stopReason: 'error', createdAt: iso(w) })) },
  {
    event: 'summary',
    thread,
    label: `${thread} is summarized`,
    can: (w) => live(w, thread).length > 0,
    write: (w) => {
      const msgs = live(w, thread)
      w.r.summaries.push(rec(w, 'ai.languid.summary', { thread, firstKept: msgs.at(-1)!.rkey }))
    },
  },
]

/** The invariants that hold after any write. */
function invariants(w: World) {
  const list = unfinished(w.r, w.at)
  const threads = list.map((u) => u.thread)
  assert.equal(new Set(threads).size, threads.length, 'a thread is listed once')
  for (const t of THREADS) {
    const last = live(w, t).at(-1)
    if (last?.value.role === 'user') assert.equal(phaseOf(w.r, t, w.at), 'user', `the owner's last message in ${t} waits for a reply`)
  }
  // A restart reads the records back: nothing in memory carries a phase.
  const reread = JSON.parse(JSON.stringify(w.r)) as AgentRecords
  for (const t of THREADS) assert.equal(phaseOf(reread, t, w.at), phaseOf(w.r, t, w.at), `${t}'s phase survives a restart`)
}

const history = fc.array(
  fc.oneof(
    { weight: 6, arbitrary: fc.record({ thread: fc.constantFrom(...THREADS), act: fc.nat(9) }) },
    { weight: 1, arbitrary: fc.record({ advance: fc.constantFrom(1_000, 61_000) }) },
  ),
  { maxLength: 60 },
)

test('every phase change a record write makes is in the transition table, and the invariants hold', () => {
  fc.assert(
    fc.property(history, (steps) => {
      const w = fresh()
      for (const s of steps) {
        if ('advance' in s) {
          const before = THREADS.map((t) => phaseOf(w.r, t, w.at))
          w.at += s.advance
          THREADS.forEach((t, i) => {
            const after = phaseOf(w.r, t, w.at)
            if (after !== before[i]) assert.ok(allowed(before[i], 'ask expired', after), `time passing moved ${t}: ${before[i]} → ${after}\n${w.log.join('\n')}`)
          })
          w.log.push(`${s.advance / 1000}s pass`)
          continue
        }
        const options = acts(s.thread).filter((a) => a.can(w))
        const a = options[s.act % options.length]
        const before = phaseOf(w.r, s.thread, w.at)
        const other = THREADS.filter((t) => t !== s.thread).map((t) => phaseOf(w.r, t, w.at))
        a.write(w)
        w.log.push(a.label)
        const after = phaseOf(w.r, s.thread, w.at)
        assert.ok(allowed(before, a.event, after), `"${a.event}" moved ${s.thread} ${before} → ${after}, which TRANSITIONS doesn't have\n${w.log.join('\n')}`)
        assert.deepEqual(THREADS.filter((t) => t !== s.thread).map((t) => phaseOf(w.r, t, w.at)), other, 'a write in one thread leaves the others alone')
        invariants(w)
      }
    }),
    { numRuns: RUNS, includeErrorInReport: true },
  )
})

test('an approval stays parked until it is answered or it expires', () => {
  fc.assert(
    fc.property(fc.array(fc.constantFrom('wait', 'restart', 'other thread'), { maxLength: 20 }), fc.boolean(), (between, answer) => {
      const w = fresh()
      acts('a')[0].write(w)
      reply('a', 1)(w)
      acts('a').find((x) => x.event === 'ask')!.write(w)
      assert.equal(phaseOf(w.r, 'a', w.at), 'parked')
      for (const b of between) {
        if (b === 'wait') w.at += 1_000
        if (b === 'other thread') acts('b')[0].write(w)
        if (b === 'restart') w.r = JSON.parse(JSON.stringify(w.r))
        assert.equal(phaseOf(w.r, 'a', w.at), 'parked', 'nothing but an answer or the ask running out moves it')
      }
      if (answer) {
        acts('a').find((x) => x.event === 'answer')!.write(w)
        assert.equal(phaseOf(w.r, 'a', w.at), 'approved')
      } else {
        w.at += 61_000
        assert.equal(phaseOf(w.r, 'a', w.at), 'calls', 'an expired ask gets a "not run" result next')
      }
    }),
    { numRuns: RUNS, includeErrorInReport: true },
  )
})

test('the statechart draws every move to another phase', () => {
  const chart = statechart('parked')
  for (const t of TRANSITIONS) if (t.from !== t.to) assert.match(chart, new RegExp(`${t.from === 'done' ? 'done_' : t.from} --> ${t.to === 'done' ? 'done_' : t.to} : [^\\n]*${t.event}`))
  assert.match(chart, /class parked now/)
})

// ---------- leases ----------

type LeaseModel = { at: number; head: string; live?: { id: string; expiresAt: number; head: string }; completed: Set<string>; issued: string[] }
type LeaseReal = { leases: Leases; clock: { at: number } }
const ITEM = 'agent|thread'
const TTL = 30_000

class Claim implements fc.Command<LeaseModel, LeaseReal> {
  check = () => true
  run(m: LeaseModel, r: LeaseReal) {
    const got = r.leases.claim(ITEM, 'w', m.head, TTL)
    const free = !m.live || m.live.expiresAt <= m.at
    assert.equal(!!got, free, free ? 'a free item is leased' : 'never two live leases on one item')
    if (got) {
      m.live = { id: got.id, expiresAt: m.at + TTL, head: m.head }
      m.issued.push(got.id)
    }
  }
  toString = () => 'claim'
}
class Complete implements fc.Command<LeaseModel, LeaseReal> {
  readonly pick: number
  constructor(pick: number) {
    this.pick = pick
  }
  check = (m: Readonly<LeaseModel>) => m.issued.length > 0
  run(m: LeaseModel, r: LeaseReal) {
    const id = m.issued[this.pick % m.issued.length]
    const got = r.leases.complete(id, m.head)
    const holder = m.live?.id === id ? m.live : undefined
    const expect = !holder ? 'unknown' : holder.expiresAt <= m.at ? 'expired' : holder.head !== m.head ? 'moved' : 'ok'
    assert.equal(typeof got === 'string' ? got : 'ok', expect)
    if (typeof got !== 'string') {
      assert.ok(!m.completed.has(id), 'a lease completes at most once')
      m.completed.add(id)
    }
    if (holder) m.live = undefined
  }
  toString = () => `complete #${this.pick}`
}
class Renew implements fc.Command<LeaseModel, LeaseReal> {
  check = (m: Readonly<LeaseModel>) => !!m.live
  run(m: LeaseModel, r: LeaseReal) {
    const ok = r.leases.renew(m.live!.id, TTL)
    assert.equal(ok, m.live!.expiresAt > m.at)
    if (ok) m.live!.expiresAt = m.at + TTL
  }
  toString = () => 'renew'
}
class Release implements fc.Command<LeaseModel, LeaseReal> {
  check = (m: Readonly<LeaseModel>) => !!m.live
  run(m: LeaseModel, r: LeaseReal) {
    r.leases.release(m.live!.id)
    m.live = undefined
    assert.equal(r.leases.held(ITEM), false)
  }
  toString = () => 'worker fails and releases'
}
class Advance implements fc.Command<LeaseModel, LeaseReal> {
  readonly ms: number
  constructor(ms: number) {
    this.ms = ms
  }
  check = () => true
  run(m: LeaseModel, r: LeaseReal) {
    m.at += this.ms
    r.clock.at = m.at
    assert.equal(r.leases.held(ITEM), !!m.live && m.live.expiresAt > m.at, 'held means a live lease')
  }
  toString = () => `${this.ms / 1000}s pass (a worker crashed or is slow)`
}
let heads = 0
class Write implements fc.Command<LeaseModel, LeaseReal> {
  check = () => true
  run(m: LeaseModel) {
    m.head = `h${++heads}`
  }
  toString = () => 'a new message moves the head'
}

test('leases: one live lease per item, each completes at most once, never lapsed or against a moved head', () => {
  const commands = [
    fc.constant(new Claim()),
    fc.nat(5).map((n) => new Complete(n)),
    fc.constant(new Renew()),
    fc.constant(new Release()),
    // Steps that land on and around the lease's end, where off-by-one bugs live.
    fc.constantFrom(1, 1_000, 10_000, 29_999, 30_000).map((ms) => new Advance(ms)),
    fc.constant(new Write()),
  ]
  fc.assert(
    fc.property(fc.commands(commands, { maxCommands: 40 }), (cmds) => {
      const clock = { at: 0 }
      fc.modelRun(() => ({ model: { at: 0, head: 'h0', completed: new Set<string>(), issued: [] }, real: { leases: new Leases(() => clock.at), clock } }), cmds)
    }),
    { numRuns: RUNS, includeErrorInReport: true },
  )
})

// ---------- repeated tool failures ----------

test('the third identical failure in a row stops a run; a success, other arguments or another error for that tool resets it', () => {
  const event = fc.record({ tool: fc.constantFrom('bash', 'memory'), ok: fc.boolean(), args: fc.constantFrom('ls', 'pwd'), error: fc.constantFrom('ENOENT', 'timeout') })
  fc.assert(
    fc.property(fc.array(event, { maxLength: 40 }), (events) => {
      const tally = new FailureTally()
      const streak = new Map<string, { key: string; n: number }>()
      for (const e of events) {
        const got = tally.note(e.tool, !e.ok, e.ok ? '' : e.error, { command: e.args, call_intention: `intention ${events.indexOf(e)}` })
        let want = 0
        if (!e.ok) {
          const k = `${e.args}|${e.error}`
          const s = streak.get(e.tool)
          want = s && s.key === k ? s.n + 1 : 1
          streak.set(e.tool, { key: k, n: want })
        } else streak.delete(e.tool)
        assert.equal(got, want, `${e.tool} ${e.ok ? 'ok' : `${e.args} ${e.error}`}`)
        assert.equal(got >= REPEAT_STOP, want >= REPEAT_STOP)
      }
    }),
    { numRuns: RUNS, includeErrorInReport: true },
  )
})

// ---------- no step cap ----------

test('a run has no step count outside eval trials: any number of tool steps runs to the end', async () => {
  const { Harness } = await import('../src/harness.ts')
  const { MemorySpace } = await import('../src/memory-space.ts')
  const { NSID, now } = await import('../src/records.ts')
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 90 }), async (steps) => {
      const faux = fauxProvider()
      const model = faux.getModel()
      const models = createModels()
      models.setProvider(faux.provider)
      const owner = 'did:plc:evalowner000000000000000'
      const did = 'did:plc:evalagent000000000000000'
      const space = `at://${owner}/space/ai.languid.space.agent/prop`
      const entry = { name: 'prop', agent: { did, handle: 'prop.test', password: '' }, owner, space }
      const config = { $type: NSID.agentConfig, provider: model.provider, model: model.id, systemPrompt: 'Test', createdAt: now(), updatedAt: now() }
      const session = new MemorySpace({ did, space, records: [{ collection: NSID.agentConfig, rkey: 'self', value: config }] })
      const h = new Harness({ pds: 'https://pds.invalid', agents: { prop: entry }, runners: {} } as never, entry, session, models)
      await h.load()
      faux.setResponses([
        ...Array.from({ length: steps }, (_, i) => fauxAssistantMessage([fauxToolCall('memory', { command: 'view', path: `ai.languid.file/${i}`, call_intention: 'List files' })], { stopReason: 'toolUse' })),
        fauxAssistantMessage('Done'),
      ])
      const th = (await h.newThread('prop')).rkey
      await h.prompt(th, 'go')
      assert.equal(h.liveMessages(th).at(-1)?.value.stopReason, 'stop')
      assert.equal(h.results.filter((r) => r.value.thread === th).length, steps)
      assert.equal(phaseOf(recordsOf(h as never), th), 'done', 'and its records say it is done')
    }),
    { numRuns: Math.min(6, RUNS) },
  )
})

/** The harness's records in the shape unfinished() reads. */
function recordsOf(h: { messages: Rec<WorkMessage>[]; calls: Rec<WorkCall>[]; results: Rec<{ call: string }>[] }): AgentRecords {
  return { threads: [], messages: h.messages, calls: h.calls, results: h.results, requests: [], approvals: [], wakeups: [], summaries: [] }
}
