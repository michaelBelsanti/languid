// A script call a restart cut off runs again only from arguments its approval request kept whole (src/codemode.ts
// replaysFromApproval): a site or tile publish kept only its file list, and replaying that failed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replaysFromApproval } from '../src/codemode.ts'
import { METHODS } from '../src/methods.ts'

test('a publish whose approval showed a summary is not replayed from it', () => {
  assert.equal(replaysFromApproval('ai.languid.site.publish'), false)
  assert.equal(replaysFromApproval('ai.languid.account.publishTile'), false)
  assert.equal(replaysFromApproval('ai.languid.no.such'), false)
})

test('calls whose approval shows their arguments whole are replayed', () => {
  assert.equal(replaysFromApproval('ai.languid.site.delete'), true)
  assert.equal(replaysFromApproval('ai.languid.routines.delete'), true)
  const plain = METHODS.find((m) => !m.approval)!
  assert.equal(replaysFromApproval(plain.nsid), true)
})
