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

test("a self-hosted install leaves out languid.ai's own news and sells no plans", async () => {
  const { NEWS, newsFor } = await import('../src/news-page.ts')
  const { plansOpen } = await import('../src/billing.ts')
  const own = newsFor({ LANGUID_SELFHOST: '1' })
  assert.ok(own.length < NEWS.length && own.every((e) => !e.hosted))
  assert.ok(!own.some((e) => /supporter plans|paid plans/i.test(e.title)))
  assert.equal(newsFor({}).length, NEWS.length)
  const before = process.env.LANGUID_SELFHOST
  process.env.LANGUID_SELFHOST = '1'
  try {
    assert.equal(plansOpen(), false)
  } finally {
    if (before === undefined) delete process.env.LANGUID_SELFHOST
    else process.env.LANGUID_SELFHOST = before
  }
  assert.equal(plansOpen(), process.env.LANGUID_PLANS !== 'paused')
})
