// What's new: newest first, a dot in the sidebar until the owner has seen the latest entry.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LATEST_NEWS, NEWS, newsPage, newsUnread } from '../src/news-page.ts'
import { appNav } from '../src/web.ts'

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
  const nav = (news: boolean) => appNav({ handle: 'me.test', agents: [], path: '/', news })
  assert.match(nav(true), /href="\/whats-new"[^>]*>.*?<span class="dot"/)
  assert.doesNotMatch(nav(false), /class="dot"/)
})

test('the page lists every entry', () => {
  const body = newsPage().body
  for (const e of NEWS) assert.ok(body.includes(e.title.replace(/'/g, '&#39;')), e.title)
})
