import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { checkEnv, ENV, getEnv, processEnv, setEnv } from '../src/config.ts'

test('checkEnv names each malformed variable, never its value, and lets unset and empty ones be', () => {
  assert.deepEqual(checkEnv({}), [])
  assert.deepEqual(checkEnv({ LANGUID_DRAIN_MS: '', LANGUID_PDS: ' ', LANGUID_TRIALS: '' }), [])
  assert.deepEqual(checkEnv({ LANGUID_DRAIN_MS: '15000', LANGUID_PDS: 'https://pds.languid.ai', LANGUID_TRIALS: 'on', LANGUID_PLANS: 'paused', LANGUID_REMOTE_STEPS: 'modal', LANGUID_SECRET_KEY: 'anything at all' }), [])
  const problems = checkEnv({ LANGUID_DRAIN_MS: '15s', LANGUID_PDS: 'pds.languid.ai', LANGUID_BSKY_LISTEN: 'maybe', LANGUID_PLANS: 'shut' })
  assert.deepEqual(problems.map((p) => p.split(' ')[0]).sort(), ['LANGUID_BSKY_LISTEN', 'LANGUID_DRAIN_MS', 'LANGUID_PDS', 'LANGUID_PLANS'])
  for (const p of problems) assert.doesNotMatch(p, /15s|pds\.languid\.ai|maybe|shut/, 'no values in the message')
})

test('getEnv and setEnv read and write the process environment at call time', () => {
  const before = getEnv('LANGUID_DEBUG')
  try {
    setEnv('LANGUID_DEBUG', '1')
    assert.equal(getEnv('LANGUID_DEBUG'), '1')
    assert.equal(processEnv().LANGUID_DEBUG, '1')
    setEnv('LANGUID_DEBUG', undefined)
    assert.equal(getEnv('LANGUID_DEBUG'), undefined)
  } finally {
    setEnv('LANGUID_DEBUG', before)
  }
})

test('every variable in ENV is read somewhere in src/ (no stale entries)', () => {
  const root = path.join(import.meta.dirname, '..', 'src')
  const text = (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && f !== 'config.ts')
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8'))
    .join('\n')
  const unread = Object.keys(ENV).filter((n) => !new RegExp(`\\b${n}\\b`).test(text))
  assert.deepEqual(unread, [])
})
