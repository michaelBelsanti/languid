// The onboarding block every new agent starts with, and the languid-system block's text. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { onboardingMemory, ONBOARDING_DESCRIPTION, languidSystemMemory, SYSTEM_DESCRIPTION } from '../src/records.ts'

test('the onboarding block walks through connecting a computer, then unpins itself', () => {
  const v = onboardingMemory({ origin: 'https://languid.ai', install: 'curl -fsSL https://languid.ai/install | sh', sandboxes: true })
  assert.match(v, /curl -fsSL https:\/\/languid\.ai\/install \| sh/)
  assert.match(v, /Connect this computer\?/, 'quotes the installer’s real question')
  assert.match(v, /languid computer setup/)
  assert.match(v, /cloud sandbox/)
  assert.match(v, /https:\/\/languid\.ai\/docs\/computers/)
  assert.match(v, /change "pinned: true" to "pinned: false" in the frontmatter of ai\.languid\.file\/onboarding\.md/, 'says exactly how to unpin')
  assert.match(v, /first agent/)
  assert.doesNotMatch(v, /getProfile|getAuthorFeed|look before I ask/)
  assert.match(v, /only look up their profile, posts or feed when their request calls for it/)
  assert.match(ONBOARDING_DESCRIPTION, /pinned: false in its frontmatter/)
  assert.ok(v.length <= 5000, 'fits the block limit')
  assert.doesNotMatch(onboardingMemory({ origin: 'https://x.test', sandboxes: false }), /sandbox/, 'no sandbox where none is offered')
  assert.match(onboardingMemory({ origin: 'https://x.test', sandboxes: false }), /curl -fsSL https:\/\/x\.test\/install \| sh/)
})

test('a later agent checks whether setup is done before offering it', () => {
  const v = onboardingMemory({ origin: 'https://languid.ai', sandboxes: true, first: false })
  assert.doesNotMatch(v, /first agent/)
  assert.match(v, /already has other agents/)
  assert.match(v, /unpin this file straight away/)
  assert.ok(v.length <= 5000, 'fits the block limit')
})

test('the languid-system block covers the ops desk, feedback, docs and setup', () => {
  const v = languidSystemMemory({ origin: 'https://languid.ai' })
  assert.match(v, /ops desk/i)
  assert.match(v, /feedback tool/)
  assert.match(v, /feedback_share/)
  assert.match(v, /https:\/\/languid\.ai\/docs\/<page>\.md/)
  assert.match(v, /https:\/\/languid\.ai\/llms\.txt/)
  assert.match(v, /ai\.languid\.routines\.create/)
  assert.match(v, /https:\/\/languid\.ai\/docs\/routines\.md/)
  assert.match(SYSTEM_DESCRIPTION, /pinned: false in its frontmatter/)
  assert.ok(v.length <= 5000, `fits the block limit (${v.length})`)
})
