// The Direct messages page (src/dm-page.ts): the list as rows, Allow on a held sender, Remove on a listed one, views and pages.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dmPage, type DmSender } from '../src/dm-page.ts'

const base = { agent: 'Scout', base: '/agents/scout', inbox: 'at:space/did:plc:a/ai.languid.space.inbox/self', follows: false, mutuals: true }

test('the list, each sender with their state and the one action it takes, the inbox address', () => {
  const senders: DmSender[] = [
    { did: 'did:plc:held', handle: 'held.test', lastAt: Date.parse('2026-12-16T18:00:00Z'), state: 'held' },
    { did: 'did:plc:listed', handle: 'listed.test', state: 'listed' },
    { did: 'did:plc:mutual', state: 'mutuals' },
  ]
  const html = dmPage({ ...base, allow: [{ value: 'listed.test' }, { value: 'did:plc:x', handle: 'x.test' }], domains: ['*.languid.ai'], senders, total: 3, held: 1, show: 'all', pageNo: 1, pages: 1 }).body
  assert.match(html, /<h1>Direct messages<\/h1>/)
  assert.match(html, /Who wakes Scout/)
  assert.match(html, /role="switch" aria-checked="true" aria-label="Bluesky mutuals"/)
  assert.match(html, /role="switch" aria-checked="false" aria-label="Accounts Scout follows"/)
  // A held sender: Allow adds their DID to the list.
  assert.match(html, /held\.test[\s\S]*?Held[\s\S]*?name="action" value="add-account"><input type="hidden" name="value" value="did:plc:held"><button type="submit">Allow</)
  assert.match(html, /2026-12-16 18:00 UTC/)
  // A listed one: Remove takes them off, by DID and by the handle they may be listed under.
  assert.match(html, /value="remove-account"><input type="hidden" name="value" value="did:plc:listed"><input type="hidden" name="handle" value="listed\.test">/)
  // A sender with no handle shows their DID.
  assert.match(html, /did:plc:mutual[\s\S]*?Mutual/)
  assert.match(html, /x\.test/)
  assert.match(html, /\*\.languid\.ai/)
  assert.match(html, /data-suggest="\/agents\/scout\/settings\/messages\/suggest"/)
  assert.match(html, /aria-label="Copy the inbox address"/)
  assert.match(html, /All 3[\s\S]*Held 1/)
  assert.doesNotMatch(html, /\bits?\b(?![^<]*>)/i)
})

test('an empty inbox says so; Held is its own view; pages page', () => {
  assert.match(dmPage({ ...base, allow: [], domains: [], senders: [], total: 0, held: 0, show: 'all', pageNo: 1, pages: 1 }).body, /<p class="k-empty">No messages yet<\/p>/)
  assert.match(dmPage({ ...base, allow: [], domains: [], senders: [], total: 4, held: 0, show: 'held', pageNo: 1, pages: 1 }).body, /No held messages/)
  const paged = dmPage({ ...base, allow: [], domains: [], senders: [], total: 120, held: 0, show: 'held', pageNo: 2, pages: 3 }).body
  assert.match(paged, /href="\/agents\/scout\/settings\/messages\?show=held">Newer<\/a><span>2 of 3<\/span><a href="\/agents\/scout\/settings\/messages\?show=held(&amp;|&#38;)page=3">Older/)
})
