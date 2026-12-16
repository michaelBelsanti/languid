import { test } from 'node:test'
import assert from 'node:assert/strict'
import { notificationPage, notificationsPage } from '../src/notifications-page.ts'

const now = Date.parse('2026-11-24T05:00:00Z')
const msgs = [
  { rkey: 'b', title: 'The service stalled', body: 'Blocked for **12 s**. See [control](/admin/control).', createdAt: '2026-11-24T04:00:00Z' },
  { rkey: 'a', title: 'Billing is live', body: 'Add credit.', createdAt: '2026-11-23T04:00:00Z' },
]

test('the Inbox\'s Updates is one list of rows: sender, subject, a plain line and the time; unread in medium weight with a dot', () => {
  const p = notificationsPage({ messages: msgs, read: (k) => k === 'a', archivedCount: 2, now, unread: 1 })
  const html = String(p.body)
  assert.match(html, /<title>Inbox · Languid<\/title>/)
  assert.match(html, /<h1(?: class="dup")?>Inbox<\/h1>/)
  assert.match(html, /href="\/inbox"[^>]*>Waiting<\/a>/, 'Waiting | Updates sit at the head')
  assert.match(html, /href="\/inbox\?view=updates"[^>]*aria-current[^>]*>Updates 1<\/a>/, 'Updates is current, with its unread count')
  assert.match(html, /<li class="unread"><a class="row" href="\/notifications\/b"><span class="dot" title="Unread"><\/span><span class="from">Languid<\/span><span class="line"><span class="subj">The service stalled<\/span><span class="pv"> · Blocked for 12 s\. See control\.<\/span><\/span><time[^>]*>1h<\/time><\/a>/)
  assert.match(html, /<li><a class="row" href="\/notifications\/a">/)
  assert.match(html, /<input type="hidden" name="action" value="archive"><input type="hidden" name="message" value="b"><button aria-label="Archive: The service stalled"/)
  assert.match(html, /href="\/inbox\?view=updates&archived">Archived \(2\)<\/a>/)
  assert.match(String(notificationsPage({ messages: [], read: () => true, now }).body), /<p class="nt-empty">No notifications\.<\/p>/)
  const archived = String(notificationsPage({ messages: msgs, read: () => false, archived: true, now }).body)
  assert.doesNotMatch(archived, /class="unread"|value="archive"/)
  assert.match(archived, /<a class="back" href="\/inbox\?view=updates">← Updates<\/a>/)
})

test('a message opens on its own, as Markdown, with Archive (or Move back when archived)', () => {
  const html = String(notificationPage(msgs[0], { archived: false, from: 'ops.languid.ai' }).body)
  assert.match(html, /<h1(?: class="dup")?>The service stalled<\/h1><div class="body"><p>Blocked for <strong>12 s<\/strong>\. See <a href="\/admin\/control">control<\/a>\.<\/p>/)
  assert.match(html, /<a class="back" href="\/inbox\?view=updates">← Updates<\/a>/)
  assert.match(html, /value="archive">[^]*?<button>Archive<\/button>/)
  assert.match(String(notificationPage(msgs[0], { archived: true }).body), /<a class="back" href="\/inbox\?view=updates&archived">← Archived<\/a>/)
  assert.match(String(notificationPage(msgs[0], { archived: true }).body), /value="restore">[^]*?Move back to Updates/)
  assert.doesNotMatch(String(notificationPage({ ...msgs[0], body: '<script>x</script>' }, { archived: false }).body), /<script>x/)
})
