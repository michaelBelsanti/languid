import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { busyStretches, describeStretch, StallProfiler, type CpuProfile } from '../src/stall-profile.ts'

const frame = (functionName: string, url = '') => ({ functionName, url, lineNumber: 9 })
const profile: CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame('(root)'), children: [2, 3] },
    { id: 2, callFrame: frame('(idle)') },
    { id: 3, callFrame: frame('handle', 'file:///app/src/server.ts'), children: [4] },
    { id: 4, callFrame: frame('parse', 'file:///app/node_modules/x/index.js') },
  ],
  // idle, then 1.2s busy (mostly parse), idle, then 0.3s busy.
  samples: [2, 3, 4, 4, 2, 4, 2],
  timeDeltas: [0, 10_000, 200_000, 500_000, 500_000, 10_000, 300_000],
}

test('busy stretches name the functions that held the loop', () => {
  const [s, ...rest] = busyStretches(profile, 1000)
  assert.equal(rest.length, 0)
  assert.equal(s.ms, 1200)
  assert.deepEqual(s.self[0], ['parse node_modules/x/index.js:10', 1000])
  assert.deepEqual(s.app[0], ['handle src/server.ts:10', 1200])
  assert.match(describeStretch(s), /^the event loop was busy for 1\.2s: parse node_modules\/x\/index\.js:10 1000ms; handle src\/server\.ts:10 200ms \(from handle src\/server\.ts:10 1200ms\)$/)
  assert.equal(busyStretches(profile, 100).length, 2)
})

test('the profiler reports a blocked loop and keeps the profile', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-'))
  const reports: string[] = []
  const p = new StallProfiler({ dir, log: () => undefined, report: (m) => reports.push(m), minMs: 150, windowMs: 400, intervalUs: 1000 })
  await p.start()
  const until = Date.now() + 300
  while (Date.now() < until) void 0
  await new Promise((r) => setTimeout(r, 600))
  p.stop()
  assert.equal(reports.length, 1, reports.join('\n'))
  assert.match(reports[0], /the event loop was busy for 0\.\ds: .*stall-profile\.test\.ts/)
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.cpuprofile')).length, 1)
  fs.rmSync(dir, { recursive: true })
})
