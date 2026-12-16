import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type http from 'node:http'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { layoutPage, LAYOUT_PATH } from '../src/layout-page.ts'
import { NSID } from '../src/records.ts'
import { layoutRoutes } from '../src/routes/layout.ts'
import type { PageCtx } from '../src/routes/ctx.ts'
import { AgentStore } from '../src/store.ts'
import { APP_LIST, APP_RAIL, appRail, CHAT_JS, chatPage, FONT_FILES, messengerColumn, messengerOrder, NAV_JS, NAV_JS_HREF, settingsNav, STYLE_CSS, STYLE_HREF } from '../src/web.ts'

// The Messenger layout (Cameron, 2026-12-15: "an interface … like Grok Bot … talk to lots of agents easily", "a toggle in the settings").

const NOW = Date.parse('2026-12-15T12:00:00Z')
const rows = [
  { name: 'larry', label: 'Larry', handle: 'larry.test', at: '2026-12-01T10:00:00Z', text: 'Done. The repo now builds on Windows.' },
  { name: 'void', label: 'Void', handle: 'void.test', avatar: '/avatar/did:plc:void?v=bafy', at: '2026-12-15T11:58:00Z', text: 'It continues the earlier post.' },
  { name: 'cold', label: 'Cold', handle: 'cold.test' },
  { name: 'scout', label: 'Scout', handle: 'scout.test', state: 'running' as const, at: '2026-12-15T11:00:00Z', text: 'Reading three pages' },
  { name: 'blip', label: 'Blip', handle: 'blip.test', state: 'waiting' as const, at: '2026-12-15T09:00:00Z', text: 'post the launch thread', you: true },
]

test('the column lists agents newest first, unloaded ones last, with initial, time and last message', () => {
  assert.deepEqual(messengerOrder(rows).map((r) => r.name), ['void', 'scout', 'blip', 'larry', 'cold'])
  const html = messengerColumn(rows, { current: 'void', now: NOW })
  assert.match(html, /^<section class="msgr" aria-label="Agents"><div class="m-head"><h2>Agents<\/h2><a class="m-new" href="\/agents\/new" title="New agent"/)
  assert.match(html, /<input type="search" placeholder="Search"/)
  const names = [...html.matchAll(/<span class="m-nm">([^<]*)<\/span>/g)].map((m) => m[1])
  assert.deepEqual(names, ['Void', 'Scout', 'Blip', 'Larry', 'Cold'])
  // The open agent is marked, and only it.
  assert.equal(html.match(/aria-current/g)?.length, 1)
  assert.match(html, /<a class="m-row" href="\/agents\/void"[^>]*aria-current="page"><span class="m-av"><span aria-hidden="true">V<\/span><img /)
  assert.match(html, /<span class="m-t">2m<\/span><span class="m-pv">It continues the earlier post\.<\/span>/)
  // Running: a ring around the avatar. Waiting: the Inbox mark, the row marked so its line is in ink, and "You:" for the owner's words.
  assert.match(html, /<span class="m-av"><span aria-hidden="true">S<\/span><svg class="m-ring"[^>]*aria-label="Running"[^]*?<\/svg><\/span><span class="m-nm">Scout<\/span><span class="m-t">1h/)
  assert.match(html, /<a class="m-row wait" href="\/agents\/blip"[^]*?aria-label="Waiting for approval"[^]*?<span class="m-pv">You: post the launch thread<\/span>/)
  // Older than a week: the date. Not loaded: the handle and no time.
  assert.match(html, /<span class="m-t">Dec 1<\/span>/)
  assert.match(html, /<span class="m-nm">Cold<\/span><span class="m-t"><\/span><span class="m-pv">cold\.test<\/span>/)
  // Searchable by name and handle; names escaped.
  assert.match(html, /data-name="void void\.test"/)
  // Pictures (Cameron, 2026-12-16): over the initial, from the avatar proxy; none, and the initial alone.
  assert.match(html, /<span class="m-av"><span aria-hidden="true">V<\/span><img src="\/avatar\/did:plc:void\?v=bafy" alt="" width="36" height="36" decoding="async" loading="lazy"><\/span>/)
  assert.equal(html.match(/<img /g)?.length, 1)
  assert.match(messengerColumn([{ name: 'x', label: '<b>', handle: 'x.test', text: '<i>' }]), /&#60;b&#62;[^]*&#60;i&#62;/)
  // Each row has a gear to that agent's Settings, beside the row's link, named for screen readers (Cameron, 2026-12-16).
  assert.equal(html.match(/class="m-set"/g)?.length, 5)
  assert.match(html, /<div class="m-item" data-name="void void\.test"><a class="m-row" href="\/agents\/void"[^]*?<\/a><a class="m-set" href="\/agents\/void\/settings" title="Settings" aria-label="Settings for Void" data-nav="messenger-settings"><svg[^]*?<\/svg><\/a><\/div>/)
})

test('latestMessage is the newest thread\'s last words, the owner\'s marked, kept with recentThreads', () => {
  const store = Object.create(AgentStore.prototype) as AgentStore
  Object.assign(store, { otherRecords: new Map(), entry: { owner: 'did:plc:me' } })
  const thread = (rkey: string) => ({ collection: NSID.thread, rkey, uri: `at://x/${NSID.thread}/${rkey}`, cid: `t${rkey}`, value: { createdAt: '2026-11-01T00:00:00Z', title: rkey, named: true } })
  const msg = (rkey: string, th: string, at: string, role: 'user' | 'assistant', text: string, author = 'did:plc:me') => ({ collection: NSID.message, rkey, uri: `at://x/m/${rkey}`, cid: `m${rkey}`, value: { thread: th, role, author, parts: [{ type: 'text', text }], createdAt: at } })
  Object.assign(store, { threads: [thread('a'), thread('b')], messages: [msg('1', 'a', '2026-11-20T00:00:00Z', 'user', 'hi'), msg('2', 'b', '2026-11-21T00:00:00Z', 'assistant', '## Hello\n  I have **15 graders**, `13` [enabled](https://x.test)\n- one')] })
  assert.deepEqual(store.latestMessage(), { thread: 'b', message: '2', at: '2026-11-21T00:00:00Z', text: 'Hello I have 15 graders, 13 enabled one', you: false })
  store.messages.push(msg('3', 'a', '2026-11-22T00:00:00Z', 'user', 'Ship it') as AgentStore['messages'][number])
  assert.deepEqual(store.latestMessage(), { thread: 'a', message: '3', at: '2026-11-22T00:00:00Z', text: 'Ship it', you: true })
  // A guest's words aren't the owner's.
  store.messages.push(msg('4', 'b', '2026-11-23T00:00:00Z', 'user', 'from discord', 'did:plc:guest') as AgentStore['messages'][number])
  assert.deepEqual(store.latestMessage(), { thread: 'b', message: '4', at: '2026-11-23T00:00:00Z', text: 'from discord', you: false })
  // Tool-only activity in another thread must not pull an older preview ahead of a reply.
  store.messages.push(msg('5', 'b', '2026-11-24T00:00:00Z', 'assistant', 'Finished') as AgentStore['messages'][number])
  store.messages.push(msg('6', 'a', '2026-11-25T00:00:00Z', 'assistant', '') as AgentStore['messages'][number])
  store.messages.push(msg('7', 'a', '2026-11-21T00:00:00Z', 'user', 'late import') as AgentStore['messages'][number])
  const reply = store.latestMessage()
  assert.deepEqual(reply, { thread: 'b', message: '5', at: '2026-11-24T00:00:00Z', text: 'Finished', you: false })
  const row = messengerColumn([{ ...rows[0], ...reply, activity: 'Checking <files>' }])
  assert.ok(row.includes('href="/agents/larry?thread=b"'))
  assert.ok(row.includes('data-incoming="5"'))
  assert.ok(row.includes('Checking &#60;files&#62;'))
  Object.assign(store, { threads: [], messages: [] })
  assert.equal(store.latestMessage(), undefined)
})

test('Layout is in Settings under Account; the switch is off by default and the POST flips it for that owner only', async (t) => {
  // The switch saves state: a home of its own (CI's Chrome job runs without test/setup-home.ts).
  const before = process.env.LANGUID_HOME
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-layout-'))
  t.after(() => { fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true }); if (before === undefined) delete process.env.LANGUID_HOME; else process.env.LANGUID_HOME = before })
  assert.match(settingsNav('/settings/layout'), /<h2>Account<\/h2>[^]*<a href="\/settings\/layout" aria-current="page">Layout<\/a>[^]*<h2>Connections/)
  const off = String(layoutPage({ messenger: false }).body)
  assert.match(off, /role="switch" aria-checked="false" aria-label="Messenger layout"/)
  assert.match(off, /name="messenger" value="on"/)
  assert.match(String(layoutPage({ messenger: true }).body), /aria-checked="true"[^]*?<span class="lbl">On/)

  const state: { preferences?: Record<string, { messenger?: boolean }> } = {}
  let redirected = ''
  let shown = ''
  const ctx = {
    reads: { preferences: (did: string) => state.preferences?.[did] },
    readState: () => state,
    readText: async (req: { body: string }) => req.body,
    signedInPage: () => ({ did: 'did:plc:me', handle: 'me.test' }),
    writePage: (_req: unknown, _res: unknown, p: { body: string }) => { shown = String(p.body) },
    seeOther: (_res: unknown, to: string) => { redirected = to },
    log: () => undefined,
    logins: { sameOrigin: (o?: string) => o === 'https://here.test' },
  } as unknown as PageCtx
  const route = layoutRoutes(ctx)[0]
  const url = new URL(`https://here.test${LAYOUT_PATH}`)
  assert.ok(route.match(url, { method: 'GET' } as http.IncomingMessage))
  const call = (method: string, body = '', origin = 'https://here.test') =>
    route.handle(url, { method, body, headers: { origin } } as unknown as http.IncomingMessage, {} as http.ServerResponse, '1.1.1.1')
  await call('GET')
  assert.match(shown, /aria-checked="false"/)
  await call('POST', 'messenger=on', 'https://evil.test')
  assert.equal(state.preferences?.['did:plc:me']?.messenger, undefined, 'a cross-site POST changes nothing')
  await call('POST', 'messenger=on')
  assert.equal(state.preferences?.['did:plc:me']?.messenger, true)
  assert.equal(redirected, LAYOUT_PATH)
  await call('GET')
  assert.match(shown, /aria-checked="true"/)
  await call('POST', 'messenger=off')
  assert.deepEqual(state.preferences?.['did:plc:me'], {})
})

test('both app shells have the column slot right after the rail', () => {
  const chat = String(chatPage({ agent: 'void', handle: 'void.test', model: 'test/model', models: [], computers: [], threads: [], items: [], hidden: 0 }).body)
  assert.ok(chat.includes(`${APP_RAIL}</aside>${APP_LIST}`))
})

// Run with CHROME=/path/to/chromium node --test test/messenger-layout.test.ts.
test('on a computer the column sits beside the rail and moves the chat over; on a phone it is hidden', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const view = chatPage({ agent: 'void', handle: 'void.test', model: 'test/model', models: [], computers: [], thread: 'a', threads: [{ rkey: 'a', name: 'Fragment review of the earlier post and the thread it started' } as never], items: [{ role: 'user', text: 'hi', at: '2026-12-15T11:58:00Z' }], hidden: 0 })
  const rail = appRail({ handle: 'me.test', agents: rows.map((r) => ({ name: r.name, handle: r.handle })), path: '/agents/void' })
  const html = String(view.body).replace(APP_RAIL, () => rail).replace(APP_LIST, () => messengerColumn(rows, { current: 'void', now: NOW }))
  for (const size of [{ width: 1280, height: 800, mobile: false }, { width: 900, height: 700, mobile: false }, { width: 390, height: 844, mobile: true }]) {
    for (const scheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, colorScheme: scheme })
      await page.route('http://chat.test/**', async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === STYLE_HREF.split('?')[0]) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
        if (path === '/messenger-list') return route.fulfill({ contentType: 'text/plain', body: messengerColumn([
          { ...rows[1], thread: 'a', message: 'm1' },
          { ...rows[3], thread: 'b', message: 'm2', activity: 'Checking files' },
        ]) })
        if (path === '/agents/void') return route.fulfill({ contentType: 'text/html', body: html })
        if (path === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
        if (path === NAV_JS_HREF.split('?')[0]) return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
        const font = FONT_FILES[path]
        if (font) return route.fulfill({ contentType: font.type, body: font.data })
        return route.fulfill({ status: 404 })
      })
      await page.goto('http://chat.test/agents/void')
      const where = `${size.width} ${scheme}`
      if (size.mobile) {
        assert.equal(await page.locator('.msgr').isVisible(), false, `hidden on a phone (${where})`)
        await page.close()
        continue
      }
      const m = await page.evaluate(() => {
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect()
        const cs = (s: string) => getComputedStyle(document.querySelector(s)!)
        return { head: r('.rt-head'), crumb: r('.rt-head .crumb'), acts: r('.rt-head .head-acts'), rail: r('.app-nav.rail'), list: r('.msgr'), composer: r('form.composer'), row: r('.m-row'), cur: cs('.m-row[aria-current]').backgroundColor, other: cs('.m-row:not([aria-current])').backgroundColor, scroll: document.documentElement.scrollWidth - innerWidth }
      })
      assert.equal(m.list.left, m.rail.right, `beside the rail (${where})`)
      assert.equal(m.list.width, 272, `272px wide (${where})`)
      assert.ok(m.composer.left >= m.list.right, `the chat starts after the column (${where})`)
      assert.notEqual(m.cur, m.other, `the open agent is tinted (${where})`)
      // The header stays one row: a long thread title gives way, the buttons don't drop under it (Cameron, 2026-12-15: "a little busted").
      assert.equal(m.head.height, 64, `header one row (${where})`)
      assert.equal(Math.round(m.acts.top), Math.round(m.crumb.top + (m.crumb.height - m.acts.height) / 2), `buttons beside the title (${where})`)
      assert.ok(m.acts.right <= size.width, `buttons on screen (${where})`)
      assert.ok(m.scroll <= 0, `no sideways scroll (${where})`)
      const current = page.locator('.m-item:has([aria-current])')
      const preview = current.locator('.m-pv')
      const bounds = await preview.boundingBox()
      assert.equal(await current.locator('.m-set').isVisible(), false)
      await current.locator('.m-row').focus()
      await page.keyboard.press('Tab')
      assert.ok(await current.locator('.m-set').evaluate(el => el === document.activeElement))
      assert.equal(await current.locator('.m-t').isVisible(), false)
      assert.deepEqual(await preview.boundingBox(), bounds)
      assert.ok((await current.locator('.m-set').boundingBox())!.y + 24 <= bounds!.y)
      assert.ok(await page.locator('.m-ring').evaluate(el => {
        const ring = el.getBoundingClientRect(), av = el.parentElement!.getBoundingClientRect()
        return getComputedStyle(el).animationName === 'none' && ring.left < av.left && ring.right > av.right && ring.top < av.top && ring.bottom > av.bottom
      }))
      const larry = page.locator('.m-item', { has: page.locator('.m-nm', { hasText: 'Larry' }) })
      const before = await larry.boundingBox()
      await larry.hover()
      assert.equal(await larry.locator('.m-set').isVisible(), true, `gear on hover (${where})`)
      assert.deepEqual(await larry.boundingBox(), before, `hover keeps the row's size (${where})`)
      // The gear is what's under the pointer there, not the row's own link.
      const hit = await larry.locator('.m-set').evaluate((el) => { const b = el.getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('a')?.getAttribute('href') })
      assert.equal(hit, '/agents/larry/settings', `the gear goes to its Settings (${where})`)
      // A picture that fails to load (404 here) goes, and the initial shows.
      await page.waitForFunction(() => !document.querySelector('.msgr .m-av img'))
      await page.fill('.m-find input', 'sco')
      assert.deepEqual(await page.locator('.m-row:visible .m-nm').allTextContents(), ['Scout'], 'search filters by name')
      await page.fill('.m-find input', 'larry.test')
      assert.deepEqual(await page.locator('.m-row:visible .m-nm').allTextContents(), ['Larry'], 'and by handle')
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${scheme}.png` })
      await page.fill('.m-find input', 'scout')
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.waitForSelector('.m-row.unread .m-dot', { timeout: 3000 })
      assert.deepEqual(await page.locator('.m-row:visible .m-pv').allTextContents(), ['Checking files'])
      assert.equal(await page.locator('.m-row.unread').getAttribute('href'), '/agents/scout?thread=b')
      assert.equal(await page.locator('.m-row[aria-current]:not(.unread)').getAttribute('href'), '/agents/void?thread=a')
      await page.close()
    }
  }
})
