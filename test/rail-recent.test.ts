import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'
import { APP_RAIL, appRail, CHAT_JS, chatPage, FONT_FILES, NAV_JS, NAV_JS_HREF, STYLE_CSS, STYLE_HREF } from '../src/web.ts'

// The phone drawer's Recent threads (Cameron, 2026-12-13: jump straight to a thread from the menu).

const recent = [
  { title: 'Fix the deploy lock on cumulus', href: '/agents/scout?thread=a', current: true },
  { title: 'Berlin trip: hotels near the river Spree for three nights in March', href: '/agents/scout?thread=b' },
  { title: 'Weekly notes', href: '/agents/scout?thread=c' },
]

test('the rail lists recent threads under the pages, the open one marked, and nothing when there are none', () => {
  const rail = appRail({ handle: 'me.test', agents: [{ name: 'scout', handle: 'scout.test' }], path: '/agents/scout', training: true, recent })
  assert.match(rail, /<nav class="rail-recent" aria-label="Recent threads"><h2>Recent<\/h2>/)
  // After the pages (Training last), before the foot.
  assert.ok(rail.indexOf('data-nav="training"') < rail.indexOf('rail-recent') && rail.indexOf('rail-recent') < rail.indexOf('rail-foot'))
  assert.match(rail, /<a href="\/agents\/scout\?thread=a" title="Fix the deploy lock on cumulus" data-nav="recent" aria-current="page"><span>Fix the deploy lock on cumulus<\/span><\/a>/)
  assert.equal(rail.match(/data-nav="recent"/g)?.length, 3)
  assert.equal(rail.match(/data-nav="recent"[^>]*aria-current/g)?.length, 1)
  // Titles are escaped.
  assert.match(appRail({ handle: 'me.test', agents: [], path: '/', recent: [{ title: '<b>x</b>', href: '/agents/scout?thread=x' }] }), /<span>&#60;b&#62;x&#60;\/b&#62;<\/span>/)
  // No threads: no section, no label.
  for (const r of [undefined, []]) assert.doesNotMatch(appRail({ handle: 'me.test', agents: [{ name: 'scout', handle: 'scout.test' }], path: '/', recent: r }), /rail-recent|>Recent</)
})

test('recentThreads is the newest listed threads, kept until a message or thread changes', async () => {
  const store = Object.create(AgentStore.prototype) as AgentStore
  Object.assign(store, { otherRecords: new Map(), repo: { put: async (collection: string, rkey: string) => ({ uri: `at://x/${collection}/${rkey}`, cid: `c-${rkey}-${Math.random()}` }) } })
  const thread = (rkey: string, title: string) => ({ collection: NSID.thread, rkey, uri: `at://x/${NSID.thread}/${rkey}`, cid: `t${rkey}`, value: { createdAt: '2026-11-01T00:00:00Z', title, named: true } })
  const msg = (rkey: string, th: string, at: string) => ({ collection: NSID.message, rkey, uri: `at://x/m/${rkey}`, cid: `m${rkey}`, value: { thread: th, role: 'user', parts: [{ type: 'text', text: 'hi' }], createdAt: at } })
  Object.assign(store, { threads: [thread('a', 'Deploy lock'), thread('b', 'Berlin trip'), thread('c', 'Weekly notes')] })
  Object.assign(store, { messages: [msg('1', 'a', '2026-11-20T00:00:00Z'), msg('2', 'b', '2026-11-21T00:00:00Z'), msg('3', 'c', '2026-11-22T00:00:00Z')] })
  assert.deepEqual(store.recentThreads(2), [{ rkey: 'c', name: 'Weekly notes' }, { rkey: 'b', name: 'Berlin trip' }])
  // Asked again with nothing changed: the same answer, not worked out again.
  assert.equal(store.recentThreads(2), store.recentThreads(2))
  // A new message moves its thread to the top.
  store.messages.push(msg('4', 'a', '2026-11-23T00:00:00Z') as AgentStore['messages'][number])
  assert.deepEqual(store.recentThreads(2).map((t) => t.rkey), ['a', 'c'])
  // An archived thread leaves.
  await store.setThreadArchived('a', true)
  assert.deepEqual(store.recentThreads(2).map((t) => t.rkey), ['c', 'b'])
})

// Run with CHROME=/path/to/chromium node --test test/rail-recent.test.ts.
test('on a phone the drawer lists recent threads in 44px rows that scroll while the foot stays put; the desktop rail hides them', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = '2026-12-13T00:00:00Z'
  const view = chatPage({ agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 'a', threads: [], items: [{ role: 'user', text: 'hi', at: now }], hidden: 0 })
  const many = Array.from({ length: 8 }, (_, i) => ({ title: `${i ? 'Thread' : 'A very long thread title that should be cut off with an ellipsis on a phone'} ${i}`, href: `/agents/scout?thread=t${i}`, ...(i === 0 ? { current: true } : {}) }))
  const rail = appRail({ handle: 'me.test', agents: [{ name: 'scout', handle: 'scout.test' }], path: '/agents/scout', training: true, recent: many })
  const html = String(view.body).replace(APP_RAIL, () => rail)
  for (const size of [{ width: 390, height: 844, mobile: true }, { width: 390, height: 600, mobile: true }, { width: 1280, height: 800, mobile: false }]) {
    for (const scheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, hasTouch: size.mobile, colorScheme: scheme })
      await page.route('http://chat.test/**', async (route) => {
        const req = route.request()
        const path = new URL(req.url()).pathname
        if (req.url().includes(STYLE_HREF) || path === STYLE_HREF.split('?')[0]) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
        if (path === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: html })
        if (path === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
        if (path === NAV_JS_HREF.split('?')[0]) return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
        const font = FONT_FILES[path]
        if (font) return route.fulfill({ contentType: font.type, body: font.data })
        return route.fulfill({ status: 404 })
      })
      await page.goto('http://chat.test/agents/scout?thread=t0')
      const where = `${size.width}x${size.height} ${scheme}`
      if (!size.mobile) {
        assert.equal(await page.locator('.rail-recent').isVisible(), false, `hidden on the desktop rail (${where})`)
        await page.close()
        continue
      }
      await page.locator('.nav-toggle').first().tap()
      await page.locator('.rail-recent a').first().waitFor({ state: 'visible' })
      const m = await page.evaluate(() => {
        const nav = document.querySelector('.app-nav.rail')!
        const list = document.querySelector('.rail-recent')!
        const rows = [...list.querySelectorAll('a')]
        const first = rows[0]
        const span = first.querySelector('span')!
        const foot = document.querySelector('.rail-foot')!.getBoundingClientRect()
        const page = document.querySelector('.rail-items .rb')!
        const cs = (e: Element) => getComputedStyle(e)
        return {
          heights: rows.map((r) => r.getBoundingClientRect().height),
          ellipsed: span.scrollWidth > span.clientWidth && cs(span).textOverflow === 'ellipsis',
          current: cs(first).backgroundColor, other: cs(rows[1]).backgroundColor, currentColor: cs(first).color, pageCurrent: cs(document.querySelector('.rail .rb[aria-current]') ?? page).backgroundColor,
          fontSize: cs(first).fontSize, pageFont: cs(page).fontSize, opacity: cs(first).opacity,
          footBottom: foot.bottom, navBottom: nav.getBoundingClientRect().bottom, navScroll: nav.scrollHeight - nav.clientHeight,
          listScroll: list.scrollHeight - list.clientHeight, listBottom: list.getBoundingClientRect().bottom, footTop: foot.top,
          rowRight: first.getBoundingClientRect().right, navRight: nav.getBoundingClientRect().right,
        }
      })
      assert.ok(m.heights.every((h) => h === 44), `44px rows (${where}): ${m.heights}`)
      assert.ok(m.ellipsed, `a long title is cut with an ellipsis (${where})`)
      assert.notEqual(m.current, m.other, `the open thread is tinted (${where})`)
      assert.equal(m.current, m.pageCurrent, `with the same tint as the current page (${where})`)
      assert.equal(m.fontSize, m.pageFont, `the pages' type size (${where})`)
      assert.equal(m.opacity, '1')
      assert.ok(m.rowRight <= m.navRight, `inside the drawer (${where})`)
      // The foot is at the drawer's bottom, the list ends above it, and on a short screen the list scrolls, not the drawer.
      assert.ok(m.listBottom <= m.footTop + 0.5, `list above the foot (${where})`)
      assert.ok(m.navBottom - m.footBottom < 40, `foot at the bottom (${where}): ${m.footBottom} of ${m.navBottom}`)
      if (size.height === 600) {
        assert.ok(m.listScroll > 0, `the list scrolls on a short screen (${where})`)
        assert.ok(m.navScroll <= 1, `the drawer itself doesn't (${where}): ${m.navScroll}`)
      }
      if (process.env.SHOT) {
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${process.env.SHOT}-${size.height}-${scheme}.png` })
      }
      await page.close()
    }
  }
})
