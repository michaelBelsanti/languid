// A failing routine's wakeup hold survives a restart (host.sqlite), so a deploy doesn't start its count over
// (2026-12-14: an unfunded model key's routine failed again after each of about twenty deploys).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { HostStore } from '../src/host-store.ts'
import { MAX_BACKOFF_MS, nextBackoff, WakeupBackoff } from '../src/wakeup-backoff.ts'

test('nextBackoff: 1, 2, 4… minutes from a 30s base, at most an hour; none with base 0', () => {
  let b = nextBackoff(undefined, 0, 30_000)
  assert.deepEqual(b, { failures: 1, after: 60_000 })
  b = nextBackoff(b, 0, 30_000)
  assert.deepEqual(b, { failures: 2, after: 120_000 })
  for (let i = 0; i < 20; i++) b = nextBackoff(b, 0, 30_000)
  assert.equal(b.after, MAX_BACKOFF_MS)
  assert.deepEqual(nextBackoff(b, 5, 0), { failures: 23, after: 0 })
})

test('WakeupBackoff: the hold and its count survive reopening the host store; delete starts over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-wakeup-backoff-'))
  const file = path.join(dir, 'host.sqlite')
  // host-store.ts refuses a test that opens host.sqlite without a home of its own.
  const home = process.env.LANGUID_HOME
  process.env.LANGUID_HOME = dir
  try {
    const now = Date.parse('2026-12-14T08:00:00Z')
    let hs = new HostStore(file)
    let b = new WakeupBackoff(() => hs)
    assert.equal(b.fail('falcon', 30_000, now), 1)
    assert.equal(b.fail('falcon', 30_000, now), 2)
    assert.equal(b.holding('falcon', now + 60_000), true)
    hs.close()

    // The next process (a deploy): the same agent is still held back, and its next failure is the third.
    hs = new HostStore(file)
    b = new WakeupBackoff(() => hs)
    assert.equal(b.holding('falcon', now + 60_000), true)
    assert.equal(b.holding('falcon', now + 120_001), false)
    assert.equal(b.holding('other', now), false)
    assert.equal(b.fail('falcon', 30_000, now), 3)

    b.delete('falcon')
    b.delete('never-failed')
    hs.close()
    hs = new HostStore(file)
    b = new WakeupBackoff(() => hs)
    assert.equal(b.get('falcon'), undefined)
    assert.equal(b.fail('falcon', 30_000, now), 1)
    hs.close()
  } finally {
    if (home === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = home
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('WakeupBackoff: without a host store it keeps the hold in memory', () => {
  const b = new WakeupBackoff(() => undefined)
  assert.equal(b.fail('a', 30_000, 0), 1)
  assert.equal(b.holding('a', 1), true)
  b.delete('a')
  assert.equal(b.holding('a', 1), false)
})
