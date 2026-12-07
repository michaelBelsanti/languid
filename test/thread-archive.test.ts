import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'
import { APP_NAV, APP_RAIL, NAV_JS, agentNest, appNav, appRail, chatPage, CHAT_JS, page as renderPage, type ChatView } from '../src/web.ts'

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
test('the sidebar archives with undo, and the chat page\'s ⌘K palette finds a thread and opens it', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = new Date().toISOString()
  const threads = [{ rkey: 'a', title: 'Deploy lock', name: 'Deploy lock', preview: '', updatedAt: now }, { rkey: 'b', title: 'Berlin trip', name: 'Berlin trip', preview: '', updatedAt: now }]
  const agents = [{ name: 'scout', handle: 'scout.test' }]
  // The chat page has the rail; another app page (here /memory) keeps the sidebar, with the agent's threads in it.
  const render = (thread: string | undefined) =>
    String(chatPage({ agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread, threads, items: [], hidden: 0 } as ChatView).body)
      .replace(APP_RAIL, () => appRail({ handle: 'me.test', agents, path: '/agents/scout', agent: 'scout' }))
  const body = render('a')
  const fresh = render(undefined)
  const nest = agentNest('scout', threads, null)
  const side = String(renderPage(200, 'Memory · Languid', '<h1>Memory</h1>', { app: true }).body).replace(APP_NAV, () => appNav({ handle: 'me.test', agents, path: '/agents/scout/memory', agent: 'scout', nest }))
  assert.ok(nest.includes('class="archive"') && nest.includes('data-find'))
  const posts: { thread: string; archived: boolean }[] = []
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await page.route('http://chat.test/**', async (route) => {
    const u = new URL(route.request().url())
    if (u.pathname === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: u.searchParams.has('new') ? fresh : body })
    if (u.pathname === '/agents/scout/memory') return route.fulfill({ contentType: 'text/html', body: side })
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
  await page.goto('http://chat.test/agents/scout/memory')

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

  // On the chat page, ⌘K: recent threads under Threads, then Go to (New thread, Inbox, Switch agent); a search narrows both,
  // with nothing in bold, and Enter opens the thread.
  await page.goto('http://chat.test/agents/scout?thread=a')
  await page.keyboard.press('Control+k')
  await page.waitForSelector('.find-dlg[open] .find-list [role=option]')
  assert.deepEqual(await page.locator('.find-list .find-group').allTextContents(), ['Threads', 'Go to'])
  assert.deepEqual(await page.locator('.find-list [role=option] .t').allTextContents(), ['Deploy lock', 'Berlin trip', 'New thread', 'Inbox', 'Switch agent'])
  assert.deepEqual(await page.locator('.find-list kbd.m').allTextContents(), ['⌘N', '⌘I', '⌘J'])
  assert.deepEqual(await page.locator('.find-foot span').allTextContents(), ['↑↓ Move', '↵ Open', 'esc Close'])
  await page.keyboard.type('hotel')
  await page.waitForFunction(() => document.querySelectorAll('.find-list [role=option]').length === 1)
  assert.equal(await page.locator('.find-list b').count(), 0)
  await page.keyboard.press('Enter')
  await page.waitForURL(/thread=b/)

  // No match: Enter starts a new thread with the words in the box.
  await page.keyboard.press('Control+k')
  await page.keyboard.type('zzz')
  await page.waitForFunction(() => document.querySelector('.find-list')?.textContent?.includes('New thread: “zzz”'))
  await page.keyboard.press('Enter')
  await page.waitForURL(/new/)
  assert.equal(await page.inputValue('textarea[name=text]'), 'zzz')
  assert.ok(!page.url().includes('text='), 'the words leave the address')
})
