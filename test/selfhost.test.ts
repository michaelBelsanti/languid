import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selfHostFlag, selfHosted } from '../src/selfhost.ts'
import { trialsPaused } from '../src/evals.ts'

test('a self-hosted install is the flag, or a public address other than languid.ai', () => {
  assert.equal(selfHosted({ LANGUID_SELFHOST: '1' }), true)
  assert.equal(selfHosted({ LANGUID_SELFHOST: 'true' }), true)
  assert.equal(selfHosted({ LANGUID_URL: 'https://agents.example.com' }), true)
  assert.equal(selfHosted({ LANGUID_URL: 'https://languid.ai' }), false)
  assert.equal(selfHosted({ LANGUID_URL: 'http://127.0.0.1:2590' }), false)
  assert.equal(selfHosted({}), false)
  assert.equal(selfHosted({ LANGUID_SELFHOST: '0', LANGUID_URL: 'https://agents.example.com' }), false)
  // What loosens security never turns on from the address alone.
  assert.equal(selfHostFlag({ LANGUID_URL: 'https://agents.example.com' }), false)
  assert.equal(selfHostFlag({ LANGUID_SELFHOST: 'yes' }), true)
})

test("trials are paused only on languid.ai's Fly app, not on a self-host on Fly", () => {
  assert.equal(trialsPaused({ FLY_APP_NAME: 'languid-host', LANGUID_URL: 'https://languid.ai' }), true)
  assert.equal(trialsPaused({ FLY_APP_NAME: 'languid-host', LANGUID_URL: 'https://languid.ai', LANGUID_TRIALS: 'on' }), false)
  assert.equal(trialsPaused({ FLY_APP_NAME: 'your-languid', LANGUID_SELFHOST: '1' }), false)
  assert.equal(trialsPaused({}), false)
})
