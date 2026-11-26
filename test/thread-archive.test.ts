import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'
import { APP_NAV, NAV_JS, NAV_NEST, agentNest, appNav, chatPage, CHAT_JS, type ChatView } from '../src/web.ts'

function fakeStore() {
  const store = Object.create(AgentStore.prototype) as AgentStore
  Object.assign(store, { otherRecords: new Map(), repo: { put: async (collection: string, rkey: string) => ({ uri: `at://x/${collection}/${rkey}`, cid: 'c' }) } })
  const thread = (rkey: string, title: string) => ({ collection: NSID.thread, rkey, uri: `at://x/${NSID.thread}/${rkey}`, cid: '', value: { createdAt: '2026-11-01T00:00:00Z', title, named: true } })
  const msg = (rkey: string, th: string, role: 'user' | 'assistant', text: string, at: string) => ({ collection: NSID.message, rkey, uri: `at://x/m/${rkey}`, cid: '', value: { thread: th, role, parts: [{ type: 'text', text }], createdAt: at } })
  Object.assign(store, { threads: [thread('a', 'Deploy lock'), thread('b', 'Berlin trip'), thread('c', 'Weekly notes')] })
  Object.assign(store, { messages: [
    msg('1', 'a', 'user', 'the deploy hangs on cumulus', '2026-11-20T00:00:00Z'),
    msg('2', 'b', 'user', 'find a hotel near the river Spree for three nights', '2026-11-21T00:00:00Z'),
    msg('3', 'c', 'assistant', 'Notes for the week: ship the switcher', '2026-11-22T00:00:00Z'),
  ] })
  return store
}

test('an archived thread leaves the lists until something new is said in it, and can come back', async () => {
  const store = fakeStore()
  assert.deepEqual(store.threadList().map((t) => t.rkey), ['c', 'b', 'a'])
  await store.setThreadArchived('c', true)
  assert.deepEqual(store.threadList().map((t) => t.rkey), ['b', 'a'])
  const all = store.threadList({ archived: true })
  assert.equal(all.find((t) => t.rkey === 'c')?.archived, true)
  // A new message after the archive brings it back on its own.
  store.messages.push({ collection: NSID.message, rkey: '4', uri: 'at://x/m/4', cid: '', value: { thread: 'c', role: 'user', parts: [{ type: 'text', text: 'one more' }], createdAt: '2099-01-01T00:00:00Z' } } as AgentStore['messages'][number])
  assert.deepEqual(store.threadList().map((t) => t.rkey), ['c', 'b', 'a'])
  await store.setThreadArchived('b', true)
  await store.setThreadArchived('b', false)
  assert.equal(store.threads.find((t) => t.rkey === 'b')?.value.archivedAt, undefined)
  await assert.rejects(store.setThreadArchived('nope', true), /unknown thread/)
})

test('search matches every word in a name or the messages, with an excerpt, and finds archived threads too', async () => {
  const store = fakeStore()
  await store.setThreadArchived('b', true)
  // Nothing typed: recent threads, archived ones left out.
  assert.deepEqual(store.searchThreads('').map((t) => t.rkey), ['c', 'a'])
  // A name match needs no excerpt.
  assert.deepEqual(store.searchThreads('deploy').map((t) => [t.rkey, t.excerpt]), [['a', '']])
  // A message match: the excerpt shows where; an archived thread says so.
  const hotel = store.searchThreads('HOTEL spree')
  assert.equal(hotel.length, 1)
  assert.equal(hotel[0].rkey, 'b')
  assert.equal(hotel[0].archived, true)
  assert.match(hotel[0].excerpt, /hotel near the river Spree/)
  // Every word must match somewhere in the thread.
  assert.deepEqual(store.searchThreads('hotel deploy'), [])
})

// Run with CHROME=/path/to/chromium node --test test/thread-archive.test.ts.
test('the sidebar archives with undo, and ⌘K finds a thread and opens it', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = new Date().toISOString()
  const threads = [{ rkey: 'a', title: 'Deploy lock', name: 'Deploy lock', preview: '', updatedAt: now }, { rkey: 'b', title: 'Berlin trip', name: 'Berlin trip', preview: '', updatedAt: now }]
  const render = (thread: string | undefined) => {
    let body = String(chatPage({ agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread, threads, items: [], hidden: 0 } as ChatView).body)
    const nest = body.slice(body.indexOf(NAV_NEST[0]) + NAV_NEST[0].length, body.indexOf(NAV_NEST[1]))
    body = body.slice(0, body.indexOf(NAV_NEST[0])) + body.slice(body.indexOf(NAV_NEST[1]) + NAV_NEST[1].length)
    return { nest, body: body.replace(APP_NAV, () => appNav({ handle: 'me.test', agents: [{ name: 'scout', handle: 'scout.test' }], path: '/agents/scout', agent: 'scout', nest })) }
  }
  const { nest, body } = render('a')
  const fresh = render(undefined).body
  assert.ok(nest.includes('class="archive"') && agentNest('scout', threads, 'a').includes('data-find'))
  const posts: { thread: string; archived: boolean }[] = []
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await page.route('http://chat.test/**', async (route) => {
    const u = new URL(route.request().url())
    if (u.pathname === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: u.searchParams.has('new') ? fresh : body })
    if (u.pathname.startsWith('/nav.js')) return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
    if (u.pathname.startsWith('/chat.js')) return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    if (u.pathname === '/agents/scout/threads/archive') {
      posts.push(JSON.parse(route.request().postData() ?? '{}'))
      return route.fulfill({ contentType: 'application/json', body: '{}' })
    }
    if (u.pathname === '/agents/scout/threads/search') {
      const q = u.searchParams.get('q') ?? ''
      const found = q ? [{ thread: 'b', name: 'Berlin trip', updatedAt: now, archived: false, excerpt: 'a hotel near the river' }] : threads.map((x) => ({ thread: x.rkey, name: x.name, updatedAt: now, archived: false, excerpt: '' }))
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ threads: q === 'zzz' ? [] : found }) })
    }
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto('http://chat.test/agents/scout?thread=a')

  // Archive: the row goes, Undo puts it back.
  await page.hover('.app-nav .threads li:nth-child(2)')
  await page.click('.app-nav .threads li:nth-child(2) button.archive')
  await page.waitForSelector('.nav-undo')
  assert.equal(await page.locator('.app-nav .threads li').count(), 1)
  assert.match(await page.textContent('.nav-undo span') ?? '', /Archived “Berlin trip”/)
  await page.click('.nav-undo button')
  await page.waitForSelector('.nav-undo', { state: 'detached' })
  assert.equal(await page.locator('.app-nav .threads li').count(), 2)
  assert.deepEqual(posts, [{ thread: 'b', archived: true }, { thread: 'b', archived: false }])

  // ⌘K: recent threads, then a search with the match in bold, Enter opens it.
  await page.keyboard.press('Control+k')
  await page.waitForSelector('.find-dlg[open] .find-list [role=option]')
  assert.equal(await page.locator('.find-list [role=option]').count(), 2)
  await page.keyboard.type('hotel')
  await page.waitForFunction(() => document.querySelectorAll('.find-list [role=option]').length === 1)
  assert.equal(await page.innerHTML('.find-list .x b'), 'hotel')
  await page.keyboard.press('Enter')
  await page.waitForURL(/thread=b/)

  // No match: Enter starts a new thread with the words in the box.
  await page.keyboard.press('Control+k')
  await page.keyboard.type('zzz')
  await page.waitForFunction(() => document.querySelector('.find-list')?.textContent?.includes('New thread'))
  await page.keyboard.press('Enter')
  await page.waitForURL(/new/)
  assert.equal(await page.inputValue('textarea[name=text]'), 'zzz')
  assert.ok(!page.url().includes('text='), 'the words leave the address')
})
