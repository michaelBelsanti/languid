import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { loadState, peekState, saveState } from '../src/state.ts'

test('peekState parses the file once per save, and sees every save', () => {
  const prior = process.env.LANGUID_HOME
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-peek-'))
  try {
    assert.deepEqual(peekState().runners, {}, 'no file yet')
    const s = loadState()
    s.runners = { a: { name: 'laptop', tokenHash: 'h1' } as any }
    saveState(s)
    const first = peekState()
    assert.equal(first.runners.a.name, 'laptop')
    assert.equal(peekState(), first, 'the same parse while the file is unchanged')
    s.runners.b = { name: 'desktop', tokenHash: 'h2' } as any
    saveState(s)
    const second = peekState()
    assert.notEqual(second, first)
    assert.deepEqual(Object.keys(second.runners).sort(), ['a', 'b'])
    delete s.runners.a
    saveState(s)
    assert.deepEqual(Object.keys(peekState().runners), ['b'], 'a removed computer is gone at once')
  } finally {
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    if (prior === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = prior
  }
})
