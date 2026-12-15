// Writes a restart can't break (src/durable.ts): a process killed mid-write leaves the old file or the
// new one, whole, never an empty or half-written one; leftover temp files are swept at boot; an eval
// run a crash left `running` shows as stopped.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fsyncDir, sweepTempFiles, writeFileAtomic } from '../src/durable.ts'
import { shownEvalRun, EVAL_RUN_STALE_MS } from '../src/evals.ts'
import { scaled, sleep } from './wait.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

test('writeFileAtomic replaces a file whole, with its mode, and leaves no temp file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-durable-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'sub', 'state.json')
  assert.throws(() => writeFileAtomic(file, '{}'), /ENOENT/, 'no folder, no mkdir: throws')
  writeFileAtomic(file, '{"a":1}', { mkdir: true })
  writeFileAtomic(file, new TextEncoder().encode('{"a":2}'))
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":2}')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json'])
  fsyncDir(path.join(dir, 'missing')) // never throws
})

test('a process killed mid-write leaves the old file or the new one, never a broken one', { timeout: scaled(60_000) }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-durable-kill-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'state.json')
  writeFileAtomic(file, JSON.stringify({ n: -1, pad: '' }))
  // A writer that rewrites a ~2 MB file as fast as it can, so a kill lands mid-write nearly every time.
  const script = `
    import { writeFileAtomic } from ${JSON.stringify(path.join(ROOT, 'src/durable.ts'))}
    const pad = 'x'.repeat(2_000_000)
    process.send('ready')
    for (let n = 0; ; n++) writeFileAtomic(${JSON.stringify(file)}, JSON.stringify({ n, pad }))
  `
  let last = -1
  for (let i = 0; i < 12; i++) {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    await once(child, 'message')
    await sleep(20 + Math.random() * 80)
    child.kill('SIGKILL')
    await once(child, 'exit')
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(typeof v.n, 'number')
    assert.ok(v.n === -1 || v.pad.length === 2_000_000, 'whole')
    last = v.n
  }
  assert.ok(last >= 0, 'the writers got some writes in')
  // What the kills left behind: temp files, swept once they're a minute old (not ones being written now).
  const temps = () => fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))
  const left = temps().length
  assert.equal(sweepTempFiles(dir), 0, 'fresh temp files are left alone')
  assert.equal(sweepTempFiles(dir, { now: Date.now() + 120_000 }), left)
  assert.deepEqual(temps(), [])
})

test('sweepTempFiles looks only at write temp files, folders down to depth', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-durable-sweep-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true })
  for (const f of ['state.json.123.abcdef012345.tmp', 'groups.json.77.tmp', 'notes.tmp', 'state.json', 'a/x.json.9.0123456789ab.tmp', 'a/b/y.json.9.0123456789ab.tmp']) fs.writeFileSync(path.join(dir, f), '')
  const later = { now: Date.now() + 120_000 }
  assert.equal(sweepTempFiles(dir, { ...later, depth: 1 }), 3)
  assert.equal(sweepTempFiles(dir, { ...later, depth: 2 }), 1)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a', 'notes.tmp', 'state.json'])
})

test('an eval run left running by a dead process shows as stopped once stale', () => {
  const now = Date.parse('2026-12-09T20:00:00Z')
  const run = { status: 'running', createdAt: new Date(now - 60_000).toISOString() }
  assert.equal(shownEvalRun(run, now), run, 'a recent one is still running')
  const old = { status: 'running', createdAt: new Date(now - EVAL_RUN_STALE_MS - 1).toISOString() }
  assert.deepEqual(shownEvalRun(old, now), { ...old, status: 'error', error: 'stopped before it finished, likely by a restart' })
  const done = { status: 'completed', createdAt: old.createdAt }
  assert.equal(shownEvalRun(done, now), done)
})
