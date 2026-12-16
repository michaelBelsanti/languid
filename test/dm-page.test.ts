// The Direct messages page (src/dm-page.ts): who can message and who wakes the agent as two sets of rows, Accept on a
// sender who isn't accepted, Wake on an accepted one while wakes are on, the memory row where wakes are on, views and pages.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dmPage, type DmRulesView, type DmSender } from '../src/dm-page.ts'

const none: DmRulesView = { follows: false, mutuals: false, colleagues: false, allow: [], domains: [] }
const base = { agent: 'Scout', base: '/agents/scout', inbox: 'at:space/did:plc:a/ai.languid.space.inbox/self' }

test('two sets of rules, each sender with their state and the one action it takes, the inbox address', () => {
  const senders: DmSender[] = [
    { did: 'did:plc:out', handle: 'out.test', lastAt: Date.parse('2026-12-16T18:00:00Z'), state: 'not-accepted' },
    { did: 'did:plc:in', handle: 'in.test', unread: 3, state: 'accepted' },
    { did: 'did:plc:wakes', state: 'wakes' },
  ]
  const html = dmPage({
    ...base,
    accept: { ...none, mutuals: true, colleagues: true, allow: [{ value: 'in.test' }, { value: 'did:plc:x', handle: 'x.test' }], domains: ['*.languid.ai'] },
    wake: { ...none, on: true, allow: [{ value: 'did:plc:wakes' }] },
    senders,
    total: 3,
    notAccepted: 1,
    show: 'all',
    pageNo: 1,
    pages: 1,
  }).body
  assert.match(html, /<h1>Direct messages<\/h1>/)
  assert.match(html, /Who can message Scout[\s\S]*Who wakes Scout[\s\S]*Senders[\s\S]*Inbox/)
  assert.match(html, /name="scope" value="accept"><input type="hidden" name="mutuals" value="off"><button type="submit" class="k-sw" role="switch" aria-checked="true" aria-label="Bluesky mutuals"/)
  assert.match(html, /aria-checked="true" aria-label="Your other agents"/)
  assert.match(html, /name="scope" value="wake"><input type="hidden" name="on" value="off"><button type="submit" class="k-sw" role="switch" aria-checked="true" aria-label="Wake Scout"/)
  assert.match(html, /When a message wakes Scout, Scout can read their memory and reply on their own\./)
  // Not accepted: Accept puts their DID on who can message.
  assert.match(html, /out\.test[\s\S]*?Not accepted[\s\S]*?value="accept"><input type="hidden" name="action" value="add-account"><input type="hidden" name="value" value="did:plc:out"><button type="submit">Accept</)
  assert.match(html, /2026-12-16 18:00 UTC/)
  // Accepted, wakes on: Wake puts them on who wakes the agent. Their unread count shows.
  assert.match(html, /in\.test[\s\S]*?3 unread[\s\S]*?Accepted[\s\S]*?value="wake"><input type="hidden" name="action" value="add-account"><input type="hidden" name="value" value="did:plc:in"><button type="submit">Wake</)
  assert.match(html, /did:plc:wakes<\/span>[\s\S]*?Wakes/)
  assert.match(html, /x\.test/)
  assert.match(html, /data-suggest="\/agents\/scout\/settings\/messages\/suggest"/)
  assert.match(html, /aria-label="Copy the inbox address"/)
  assert.match(html, /All 3[\s\S]*Not accepted 1/)
})

test('wakes off: one switch, no wake rules, no memory row, no Wake button', () => {
  const html = dmPage({ ...base, accept: { ...none, mutuals: true }, wake: { ...none, on: false }, senders: [{ did: 'did:plc:in', state: 'accepted' }], total: 1, notAccepted: 0, show: 'all', pageNo: 1, pages: 1 }).body
  assert.match(html, /aria-checked="false" aria-label="Wake Scout"/)
  assert.doesNotMatch(html, /dm-suggest-wake/)
  assert.doesNotMatch(html, /read their memory/)
  assert.doesNotMatch(html, />Wake</)
  assert.match(html, /Wakes off/)
})

test('an empty inbox says so; Not accepted is its own view; pages page', () => {
  const v = { ...base, accept: none, wake: { ...none, on: false }, senders: [] as DmSender[] }
  assert.match(dmPage({ ...v, total: 0, notAccepted: 0, show: 'all', pageNo: 1, pages: 1 }).body, /<p class="k-empty">No messages yet<\/p>/)
  assert.match(dmPage({ ...v, total: 4, notAccepted: 0, show: 'not-accepted', pageNo: 1, pages: 1 }).body, /Everyone who wrote is accepted/)
  const paged = dmPage({ ...v, total: 120, notAccepted: 120, show: 'not-accepted', pageNo: 2, pages: 3 }).body
  assert.match(paged, /href="\/agents\/scout\/settings\/messages\?show=not-accepted">Newer<\/a><span>2 of 3<\/span><a href="\/agents\/scout\/settings\/messages\?show=not-accepted(&amp;|&#38;)page=3">Older/)
})
