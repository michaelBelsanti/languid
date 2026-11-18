// The onboarding block an owner's first agent starts with: the setup steps, and how it ends. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { onboardingMemory, ONBOARDING_DESCRIPTION } from '../src/records.ts'

test('the onboarding block walks through connecting a computer, then unpins itself', () => {
  const v = onboardingMemory({ origin: 'https://languid.ai', install: 'curl -fsSL https://languid.ai/install | sh', sandboxes: true })
  assert.match(v, /curl -fsSL https:\/\/languid\.ai\/install \| sh/)
  assert.match(v, /Set up this computer for your agents\?/, 'quotes the installer’s real question')
  assert.match(v, /languid computer setup/)
  assert.match(v, /cloud sandbox/)
  assert.match(v, /https:\/\/languid\.ai\/docs\/computers/)
  assert.match(v, /block_pin/)
  assert.match(ONBOARDING_DESCRIPTION, /block_pin/)
  assert.ok(v.length <= 5000, 'fits the block limit')
  assert.doesNotMatch(onboardingMemory({ origin: 'https://x.test', sandboxes: false }), /sandbox/, 'no sandbox where none is offered')
  assert.match(onboardingMemory({ origin: 'https://x.test', sandboxes: false }), /curl -fsSL https:\/\/x\.test\/install \| sh/)
})
