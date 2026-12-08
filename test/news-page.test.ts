// What's new: newest first, a dot in the sidebar until the owner has seen the latest entry.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LATEST_NEWS, NEWS, newsPage, newsUnread } from '../src/news-page.ts'
import { appRail, settingsNav } from '../src/web.ts'
import fs from 'node:fs'
import { docAt, renderDoc, docRedirect } from '../src/docs.ts'

test('entries are newest first with unique, rising numbers', () => {
  const ns = NEWS.map((e) => e.n)
  assert.deepEqual(ns, [...ns].sort((a, b) => b - a))
  assert.equal(new Set(ns).size, ns.length)
  assert.equal(LATEST_NEWS, ns[0])
  for (const e of NEWS) assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/)
})

test('the dot shows until the latest entry is seen', () => {
  assert.equal(newsUnread(undefined), true)
  assert.equal(newsUnread('garbage'), true)
  assert.equal(newsUnread(String(LATEST_NEWS - 1)), true)
  assert.equal(newsUnread(String(LATEST_NEWS)), false)
  const nav = (news: boolean) => settingsNav('/settings', { news })
  // The dot sits next to What's new in Settings, not on the rail's Settings button.
  assert.match(nav(true), /What’s new<span class="dot"/)
  assert.doesNotMatch(nav(false), /class="dot"/)
  assert.doesNotMatch(appRail({ handle: 'me.test', agents: [], path: '/' }), /class="dot"/)
})

test('the page lists every entry', () => {
  const body = newsPage().body
  for (const e of NEWS) assert.ok(body.includes(e.title.replace(/'/g, '&#39;')), e.title)
})

test('every entry links to a docs section that exists, or a page in the app', () => {
  for (const e of NEWS) {
    if (!e.href.startsWith('/docs')) {
      assert.match(e.href, /^\/[a-z]/, e.title)
      continue
    }
    const [path, id] = e.href.split('#')
    // A page that moved (Machines became Routines): the old link redirects to the new page; its old headings are gone.
    const moved = docRedirect(path)
    if (moved) {
      assert.ok(docAt(moved), `${e.title}: ${path} redirects to ${moved}, which isn't a page`)
      continue
    }
    const doc = docAt(path)?.doc
    assert.ok(doc, `${e.title}: no docs page at ${path}`)
    if (id) assert.ok(renderDoc(fs.readFileSync(doc!.file, 'utf8')).html.includes(`id="${id}"`), `${e.title}: no #${id} on ${path}`)
  }
  assert.match(newsPage().body, /<h2><a href="\/docs\/agents#send-images-to-your-agent" target="_blank"/)
})
