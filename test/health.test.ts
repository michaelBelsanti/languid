import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { alertFileStore, cpuShare, Gate, Health, parseProcStat, slowByDesign, type HealthEvent } from '../src/health.ts'
import { routeOf } from '../src/discord/gateway.ts'

const stat = (user: number, system: number, idle: number, steal: number) => `cpu  ${user} 0 ${system} ${idle} 0 0 0 ${steal} 0 0\ncpu0 1 2 3 4\n`

function rig(extra: { lastAlert?: { read: () => number | undefined; write: (at: number) => void }; start?: number } = {}) {
  let now = extra.start ?? Date.parse('2026-11-22T00:00:00Z')
  const events: HealthEvent[] = []
  const alerts: string[] = []
  let text = stat(0, 0, 0, 0)
  let loop: { p99Ms: number; maxMs: number } | undefined
  const h = new Health({ event: (e) => events.push(e), alert: (t) => alerts.push(t), clock: () => now, readStat: () => text, loopDelay: () => loop, lastAlert: extra.lastAlert })
  h.start()
  h.stop() // tests tick by hand
  return {
    h,
    events,
    alerts,
    advance: (ms: number) => (now += ms),
    setStat: (s: string) => (text = s),
    setLoop: (maxMs: number, p99Ms = 40) => (loop = { maxMs, p99Ms }),
    now: () => now,
  }
}

test('/proc/stat parses into busy, steal and total, and shares come from deltas', () => {
  const a = parseProcStat(stat(100, 50, 800, 50))!
  assert.deepEqual(a, { busy: 150, steal: 50, total: 1000 })
  const b = parseProcStat(stat(110, 50, 1700, 140))!
  const s = cpuShare(a, b)!
  assert.equal(Math.round(s.userSysPct), 1)
  assert.equal(Math.round(s.stealPct), 9)
  assert.equal(parseProcStat('intr 1 2 3'), undefined)
  assert.equal(cpuShare(b, b), undefined)
})

test('a gate passes once per key per gap', () => {
  let now = 0
  const g = new Gate(1000, () => now)
  assert.ok(g.allow('a'))
  assert.ok(!g.allow('a'))
  assert.ok(g.allow('b'))
  now = 1000
  assert.ok(g.allow('a'))
})

test('lock waits and slow calls trip once per five minutes, and say how many were held back', () => {
  const r = rig()
  r.h.lockWait('blip', 4000)
  assert.equal(r.events.length, 0, 'under the threshold')
  r.h.lockWait('blip', 28_000)
  r.h.lockWait('blip', 9000)
  r.h.lockWait('blip', 7000)
  assert.equal(r.events.length, 1)
  assert.equal(r.events[0].kind, 'stall')
  assert.equal(r.events[0].subject, 'blip')
  assert.match(r.events[0].message, /^lock: a request waited 28s for agent blip's lock$/)
  r.advance(5 * 60_000)
  r.h.lockWait('blip', 6000)
  assert.match(r.events[1].message, /and 2 more since the last report/)
  // Slow by design: long-polls and remote commands don't count.
  r.h.request('ai.languid.runner.poll', 60_000)
  r.h.request('ai.languid.tool.execute', 11_000)
  r.h.request('ai.languid.message.record', 4000)
  assert.equal(r.events.length, 2)
  r.h.request('ai.languid.message.record', 28_000)
  assert.equal(r.events.length, 3)
  assert.equal(r.events[2].method, 'ai.languid.message.record')
  assert.ok(slowByDesign('ai.languid.model.stream') && slowByDesign('ai.languid.web.search') && !slowByDesign('ai.languid.agent.getContext'))
})

test('the owner hears of stalls at most once an hour, and never of the CPU average alone', () => {
  const r = rig()
  r.h.lockWait('a', 6000)
  r.h.request('ai.languid.agent.getContext', 6000)
  assert.equal(r.events.length, 2, 'two signals, two events')
  assert.equal(r.alerts.length, 1, 'one note')
  r.advance(30 * 60_000)
  r.h.lockWait('a', 6000)
  assert.equal(r.alerts.length, 1)
  r.advance(31 * 60_000)
  r.h.lockWait('a', 6000)
  assert.equal(r.alerts.length, 2)
})

test('each minute: steal over 30% and a high 15-minute CPU average trip; quiet minutes do not', () => {
  const r = rig()
  // A quiet minute: 1% busy, no steal.
  let user = 0
  let idle = 0
  let steal = 0
  const minute = (busyPct: number, stealPct: number) => {
    r.advance(60_000)
    user += busyPct * 60
    steal += stealPct * 60
    idle += (100 - busyPct - stealPct) * 60
    r.setStat(stat(user, 0, idle, steal))
    r.h.tick()
  }
  minute(1, 0)
  assert.equal(r.events.length, 0)
  assert.equal(r.h.minutes().at(-1)!.userSysPct, 1)
  assert.equal(r.h.minutes().at(-1)!.stealPct, 0)
  minute(7, 90)
  assert.equal(r.events.length, 1)
  assert.match(r.events[0].message, /^steal: the host took 90% of the CPU over a minute/)
  for (let i = 0; i < 14; i++) minute(8, 0)
  assert.equal(r.events.filter((e) => e.message.startsWith('cpu:')).length, 1, 'fifteen minutes averaging over 5%')
  assert.equal(r.alerts.length, 1, 'only the steal was sent')
  assert.ok(r.h.minutes().length <= 60)
})

test('Discord: a slow first answer and API failures trip; 429 retries are only counted', () => {
  const r = rig()
  r.h.discordReply('Blip', 3000, 2500)
  assert.equal(r.events.length, 0)
  r.h.discordReply('Blip', 31_000, 29_000, 200)
  assert.match(r.events[0].message, /^discord: bot Blip took 31s to start answering \(run started at 29s\)$/)
  r.h.discordApi('retry', 'POST /channels/:id/typing')
  assert.equal(r.events.length, 1)
  r.h.discordApi('failure', 'POST /channels/:id/messages timed out after 20s')
  assert.equal(r.events.length, 2)
  assert.equal(r.h.current().discordApiRetries, 1)
  assert.equal(routeOf('POST', '/channels/123456789012345678/messages'), 'POST /channels/:id/messages')
  assert.equal(routeOf('POST', '/interactions/123456789012345678/secret-token/callback'), 'POST /interactions/:id/:token/callback')
})

test('client retries are one event per client and route per five minutes, counted in between, and capped', () => {
  const r = rig()
  const retry = (subject: string, attempts = 3) => r.h.clientRetry({ client: 'cli (darwin) client-6.1', method: 'ai.languid.agent.describe', route: 'ai.languid.model.stream', attempts, waitMs: 12_000, subject })
  r.h.clientRetry({ client: 'cli', method: 'x', attempts: 1, waitMs: 0 })
  assert.equal(r.events.length, 0, 'one attempt is not a retry')
  retry('did:plc:a')
  assert.equal(r.events.length, 1)
  assert.equal(r.events[0].kind, 'client-retry')
  assert.equal(r.events[0].method, 'ai.languid.model.stream')
  assert.match(r.events[0].message, /cli \(darwin\) client-6\.1 got through to ai\.languid\.model\.stream after 3 tries over 12s/)
  retry('did:plc:a', 5)
  retry('did:plc:a', 2)
  assert.equal(r.events.length, 1, 'held back')
  r.advance(5 * 60_000)
  r.h.tick()
  assert.equal(r.events.length, 2)
  assert.match(r.events[1].message, /\(2 times; the most 5 tries, 12s\)/)
  for (let i = 0; i < 40; i++) retry(`did:plc:${i}x`)
  assert.equal(r.events.filter((e) => e.kind === 'client-retry').length, 20, 'at most 20 an hour')
})

test('a blocked loop in the first minute after boot is logged but not sent; later ones are sent', () => {
  const r = rig()
  r.setLoop(3000)
  r.advance(60_000)
  r.h.tick()
  assert.equal(r.events.length, 1)
  assert.match(r.events[0].message, /^loop: the event loop was blocked for 3\.0s \(p99 40ms\) while the service was starting$/)
  assert.equal(r.alerts.length, 0, 'boot work is not news')
  r.setLoop(200)
  r.advance(60_000)
  r.h.tick()
  assert.equal(r.events.length, 1, 'a quiet minute')
  r.advance(5 * 60_000)
  r.setLoop(2500)
  r.h.tick()
  assert.equal(r.events.length, 2)
  assert.doesNotMatch(r.events[1].message, /starting/)
  assert.equal(r.alerts.length, 1)
})

test('the hour between notes survives a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-'))
  try {
    const store = alertFileStore(path.join(dir, 'health-alert.json'))
    assert.equal(store.read(), undefined, 'no file yet')
    const a = rig({ lastAlert: store })
    a.h.lockWait('x', 9000)
    assert.equal(a.alerts.length, 1)
    assert.equal(store.read(), a.now())
    // A deploy ten minutes later: a new process, the same file.
    const b = rig({ lastAlert: store, start: a.now() + 10 * 60_000 })
    b.h.lockWait('x', 9000)
    assert.equal(b.events.length, 1, 'still logged')
    assert.equal(b.alerts.length, 0, 'not sent again within the hour')
    const c = rig({ lastAlert: store, start: a.now() + 61 * 60_000 })
    c.h.lockWait('x', 9000)
    assert.equal(c.alerts.length, 1)
    fs.writeFileSync(path.join(dir, 'health-alert.json'), 'not json')
    assert.equal(store.read(), undefined, 'a broken file is no note')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
