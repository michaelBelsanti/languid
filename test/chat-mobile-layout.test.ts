import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { HOME_STYLE, homeMain } from '../src/home-page.ts'
import { machinesPage } from '../src/machines-page.ts'
import { APP_NAV, CHAT_JS, FONT_FILES, NAV_JS, NAV_NEST, agentNest, appNav, chatPage, page as renderPage, type ChatView } from '../src/web.ts'

// Run with CHROME=/path/to/chromium node --test test/chat-mobile-layout.test.ts.
test('a long thread title truncates without widening the mobile chat', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const opening = '# Brief: a long opening message with enough words to exceed the screen width and make the browser zoom out'
  const preview = opening.slice(0, 80)
  const now = '2026-11-22T00:00:00Z'
  const view = chatPage({
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [],
    thread: 't', threads: [
      { rkey: 't', title: 'Thread', name: preview, preview, updatedAt: now },
      { rkey: 'other', title: 'Another thread', name: opening, preview: opening, updatedAt: now },
    ],
    items: [{ role: 'user', text: opening, at: now }], hidden: 0,
  })
  // The server moves the navigation fragment into the desktop sidebar. Omit it in this mobile fixture.
  const body = String(view.body).replace(APP_NAV, '')
  const html = body.slice(0, body.indexOf(NAV_NEST[0])) + body.slice(body.indexOf(NAV_NEST[1]) + NAV_NEST[1].length)
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })
  await page.route('http://chat.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: html })
    if (path === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    const font = FONT_FILES[path]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://chat.test/agents/scout?thread=t')
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 852 })
    const layout = await page.evaluate(() => {
      const title = document.querySelector<HTMLElement>('.title-edit')!
      const about = document.querySelector('.chat-meta summary')!.getBoundingClientRect()
      const composer = document.querySelector('.composer .card')!.getBoundingClientRect()
      return {
        docWidth: document.documentElement.scrollWidth,
        scale: window.visualViewport?.scale,
        truncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
        titleRight: title.getBoundingClientRect().right,
        aboutLeft: about.left, aboutRight: about.right,
        composerWidth: composer.width,
      }
    })
    assert.ok(layout.docWidth <= width, `page widened to ${layout.docWidth}px at ${width}px`)
    assert.equal(layout.scale, 1, 'page does not zoom out to fit the title')
    assert.ok(layout.truncated, 'title is visibly truncated')
    assert.ok(layout.titleRight <= layout.aboutLeft && layout.aboutRight <= width, 'gear stays beside the title and on screen')
    assert.ok(layout.composerWidth > width * 0.85, 'composer still uses the phone width')

    const drawer = page.locator('.thread-nav > summary')
    await drawer.tap()
    const row = await page.locator('.thread-nav .rename[data-thread=other]').evaluate((button) => {
      const link = button.parentElement!.querySelector('a')!
      return {
        docWidth: document.documentElement.scrollWidth,
        scale: window.visualViewport?.scale,
        renameRight: button.getBoundingClientRect().right,
        truncated: link.scrollWidth > link.clientWidth && getComputedStyle(link).textOverflow === 'ellipsis',
      }
    })
    assert.ok(row.docWidth <= width, `open Threads widened the page to ${row.docWidth}px at ${width}px`)
    assert.equal(row.scale, 1, 'opening Threads does not zoom out')
    assert.ok(row.renameRight <= width, 'rename stays on screen')
    assert.ok(row.truncated, 'the long row title truncates instead of widening the drawer')
    await drawer.tap()
  }
  await page.locator('.title-edit').click()
  assert.equal(await page.getByRole('textbox', { name: 'Thread name' }).inputValue(), preview, 'renaming still sees the full displayed name')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), 'rename field fits too')
})


test('Machine template choices wrap as whole chips on a phone', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const html = String(machinesPage({
    agent: 'scout', handle: 'scout.test', agentModel: 'test/model', models: [], machines: [],
    zone: 'UTC', now: Date.parse('2026-11-22T00:00:00Z'), start: 'blank',
  }).body).replace(APP_NAV, '')
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })
  await page.route('http://chat.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const font = FONT_FILES[path]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    if (path === '/agents/scout/machines') return route.fulfill({ contentType: 'text/html', body: html })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://chat.test/agents/scout/machines')
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 852 })
    const chips = await page.locator('.starts a').evaluateAll((links) => links.map((link) => {
      const text = document.createRange()
      text.selectNodeContents(link)
      return { label: link.textContent, right: link.getBoundingClientRect().right, lines: text.getClientRects().length }
    }))
    assert.equal(chips.length, 3)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    for (const chip of chips) {
      assert.equal(chip.lines, 1, `${chip.label} should not break across lines at ${width}px`)
      assert.ok(chip.right <= width, `${chip.label} stays on screen at ${width}px`)
    }
  }
})

test('mobile chat gives each run state one place and keeps local notices by the input', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = '2026-11-22T00:00:00Z'
  const first = { id: 'first', tool: 'read', arguments: '{"call_intention":"Read the draft"}' }
  const second = { id: 'second', tool: 'grep', arguments: '{"call_intention":"Check the links"}' }
  const old = { id: 'old', tool: 'read', arguments: '{}' }
  const view: ChatView = {
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 't', threads: [],
    items: [{ role: 'assistant', text: '', at: now, calls: [old] }], hidden: 0,
    run: { id: 'r', since: 0, approvals: [] },
  }
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  const pageErrors: Error[] = []
  page.on('pageerror', (err) => pageErrors.push(err))
  let events: object[] = []
  let done = false
  let stopped = false
  let offline = false
  let sendFails = true
  await page.route('http://chat.test/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/agents/scout') {
      const body = String(chatPage(view).body).replace(APP_NAV, '')
      const html = body.slice(0, body.indexOf(NAV_NEST[0])) + body.slice(body.indexOf(NAV_NEST[1]) + NAV_NEST[1].length)
      return route.fulfill({ contentType: 'text/html', body: html })
    }
    if (url.pathname === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    if (url.pathname === '/agents/scout/runs/r') {
      if (offline) return route.abort()
      return route.fulfill({ json: { events: events.slice(Number(url.searchParams.get('since'))), next: events.length, status: done ? 'done' : 'running', stopped } })
    }
    if (url.pathname === '/agents/scout/runs/r/stop') {
      done = stopped = true
      return route.fulfill({ json: {} })
    }
    if (url.pathname === '/agents/scout/send') return sendFails
      ? route.fulfill({ status: 502, json: { message: 'connection lost' } })
      : route.fulfill({ json: { queued: 'q' } })
    const font = FONT_FILES[url.pathname]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    return route.fulfill({ status: 404 })
  })

  const work = page.locator('#log .working')
  const notice = page.locator('form .activity')
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  const approval = page.locator('.approval .buttons')
  const group = page.locator('details.calls').last()
  const latest = group.locator(':scope > summary .latest')
  const input = page.getByRole('textbox', { name: 'Message', exact: true })
  const call = (c: typeof first) => ({ type: 'tool_call', ...c })
  const result = (c: typeof first) => ({ type: 'tool_result', id: c.id, tool: c.tool, output: 'done', isError: false })
  const ask = { type: 'approval', ...second }
  const decision = { type: 'decision', id: second.id, approved: true }

  await page.goto('http://chat.test/agents/scout?thread=t')
  await work.waitFor()
  assert.equal(await work.textContent(), 'scout is working')
  assert.equal(await work.count(), 1)
  assert.equal(await notice.isVisible(), false, 'no duplicate line by the input')
  assert.equal(await stop.isVisible(), true)
  assert.equal(await page.locator('[data-id=old] .dot').getAttribute('aria-label'), 'no result', 'old unfinished calls do not count as live')

  events.push(call(first), call(second), result(second))
  await latest.getByText('Read the draft').waitFor()
  assert.equal(await latest.getByText('Running').isVisible(), true, 'an older parallel call still shows as running in the collapsed group')
  assert.equal(await work.count(), 0)
  assert.equal(await notice.isVisible(), false)

  // Refresh after the server has already seen a tool call, so no tool_call event is replayed.
  view.run = { id: 'r', since: events.length, calls: [{ ...first, activity: 'running' }], approvals: [] }
  view.items = [{ role: 'assistant', text: '', at: now, calls: [old, first, { ...second, output: 'done' }] }]
  await page.reload()
  await latest.getByText('Running').waitFor()
  assert.equal(await page.locator('details.tool[data-id=first]').count(), 1)
  assert.equal(await work.count(), 0)
  assert.equal(await notice.isVisible(), false)

  // The next step's request and its approval arrive together. The question, not a running label, speaks for it.
  const next = { ...second, id: 'next' }
  events.push(result(first), call(next), { ...ask, id: next.id })
  await approval.waitFor()
  assert.equal(await page.locator('details.tool.live').count(), 0)
  assert.equal(await page.locator('.call-running:visible').count(), 0)
  assert.equal(await work.count(), 0)
  assert.equal(await notice.isVisible(), false)
  assert.equal(await stop.isVisible(), true)
  events.push({ ...decision, id: next.id })
  await latest.getByText('Running').waitFor()
  events.push(result(next))
  await work.waitFor()

  offline = true
  await notice.getByText('Reconnecting').waitFor()
  offline = false
  await notice.waitFor({ state: 'hidden' })
  assert.equal(await work.count(), 1)

  await input.fill('Check the appendix too')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await notice.getByText('Couldn’t send.', { exact: false }).waitFor()
  assert.equal(await input.inputValue(), 'Check the appendix too')
  // A successful poll must not erase a send failure.
  const poll = await page.waitForResponse((res) => new URL(res.url()).pathname === '/agents/scout/runs/r' && res.ok())
  await poll.finished()
  sendFails = false
  await notice.getByRole('button', { name: 'Retry' }).click()
  await page.locator('#queued').getByText('Check the appendix too').waitFor()
  assert.equal(await notice.isVisible(), false)

  events.push({ type: 'text', text: 'Done checking.' })
  await stop.click()
  await page.getByText('Done checking.', { exact: true }).waitFor()
  await notice.getByText('Stopped').waitFor()
  assert.equal(await stop.isVisible(), false)
  assert.equal(await work.count(), 0)
  assert.deepEqual(pageErrors, [])
})

test('mobile app shell uses a single-row bar and slide-over drawer across Home and chat', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = Date.parse('2026-11-22T23:00:00Z')
  const iso = new Date(now - 5 * 60_000).toISOString()
  const agents = [
    { name: 'scout', handle: 'scout.test', state: 'waiting' as const },
    { name: 'blip', handle: 'blip.test', state: 'idle' as const },
  ]
  const threads = [{ rkey: 't1', title: 'Clean up old checkpoints in ~/runs', name: 'Clean up old checkpoints in ~/runs', preview: 'Check ~/runs', updatedAt: iso }]
  const inject = (raw: string, p: string, agent: string) => {
    let body = raw
    let nest: string | undefined
    const s = body.indexOf(NAV_NEST[0]), e = body.indexOf(NAV_NEST[1])
    if (s >= 0 && e > s) {
      nest = body.slice(s + NAV_NEST[0].length, e)
      body = body.slice(0, s) + body.slice(e + NAV_NEST[1].length)
    }
    const nav = appNav({ handle: 'cameron.test', agents, path: p, agent, nest: nest ?? agentNest(agent, threads, null, now), inbox: 2 })
    return body.replace(APP_NAV, () => nav)
  }

  const homeHtml = inject(
    String(
      renderPage(
        200,
        'Languid',
        HOME_STYLE +
          homeMain(
            {
              os: 'mac', install: {}, mcpUrl: 'https://languid.test/mcp',
              computers: [{ name: 'clipper', online: true }], tools: { mcp: true, discord: false, models: [] }, ownJob: true,
              approvals: [{ uri: 'at://x/ai.languid.approval.request/a1', agent: 'scout', agentName: 'scout', thread: 't1', threadTitle: 'Clean up old checkpoints in ~/runs', tool: 'bash', arguments: '{"command":"ls"}', computer: 'clipper', createdAt: iso }],
              messages: [],
              latest: { rkey: 't1', name: 'Clean up old checkpoints in ~/runs', last: 'Check ~/runs', updatedAt: iso, state: 'waiting' },
              setupHidden: true, now,
            },
            { agent: 'scout', name: 'scout', newAgent: '' },
          ),
        { app: true },
      ).body,
    ),
    '/',
    'scout',
  )

  const chatHtml = inject(
    String(
      chatPage({
        agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [{ name: 'clipper', online: true }],
        thread: 't1', threads,
        items: [{ role: 'user', text: 'Check ~/runs', at: iso }],
        run: { id: 'r1', since: 0, approvals: [{ id: 'a1', tool: 'bash', arguments: '{"command":"ls"}', computer: 'clipper' }] },
        hidden: 0,
      }).body,
    ),
    '/agents/scout.test',
    'scout',
  )

  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
  await page.route('http://mobile.test/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: homeHtml })
    if (pathname === '/agents/scout.test') return route.fulfill({ contentType: 'text/html', body: chatHtml })
    if (pathname === '/nav.js') return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
    if (pathname === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    if (pathname.includes('/runs/')) return route.fulfill({ json: { events: [], next: 0, status: 'running' } })
    const font = FONT_FILES[pathname]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    return route.fulfill({ status: 404 })
  })

  // Home: single-row bar (no Inbox pill: Home lists what's waiting), slide-over drawer with agent pages, no double border.
  await page.goto('http://mobile.test/')
  await page.evaluate(() => document.fonts.ready)
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 852 })
    const homeState = await page.evaluate(() => {
      const top = document.querySelector<HTMLElement>('.app-top')!.getBoundingClientRect()
      const inbox = document.querySelector<HTMLElement>('.app-top .m-inbox')!
      const needs = document.querySelector<HTMLElement>('.waiting')!
      const last = document.querySelector<HTMLElement>('.last')!.getBoundingClientRect()
      return {
        docWidth: document.documentElement.scrollWidth,
        topHeight: top.height,
        inboxHidden: inbox.hidden,
        homeCount: document.querySelector('.app-nav a[href="/"] .state.count')?.textContent?.trim(),
        needsBorder: getComputedStyle(needs).borderTopWidth,
        lastFits: last.right <= innerWidth,
      }
    })
    assert.ok(homeState.docWidth <= width, `Home overflowed at ${width}px: ${homeState.docWidth}`)
    assert.ok(homeState.topHeight <= 60, `Home top bar wrapped to ${homeState.topHeight}px at ${width}px`)
    assert.equal(homeState.inboxHidden, true, 'Home itself lists what is waiting, so the top bar has no count pill')
    assert.equal(homeState.homeCount, '2', "the sidebar's Home row carries the count")
    assert.equal(homeState.needsBorder, '0px', 'the waiting section does not double-wrap the approval card')
    assert.equal(homeState.lastFits, true, 'the Continue block fits the screen')
  }

  // Drawer opens on tap; the agent's pages are in its switcher; Escape closes the menu, then the drawer.
  await page.locator('.app-top .nav-toggle').tap()
  await page.locator('#agent-switch > summary').tap()
  assert.equal(await page.locator('.app-nav a[href="/agents/scout/memory"]').isVisible(), true)
  assert.equal(await page.locator('.app-nav a[href="/agents/scout/settings"]').isVisible(), true)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#nav-open').isChecked(), false)

  // Chat: single sticky thread-bar replaces legacy header + thread-nav, drawer opens, keyboard hints hidden on touch.
  await page.goto('http://mobile.test/agents/scout.test')
  await page.evaluate(() => document.fonts.ready)
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 852 })
    const chatState = await page.evaluate(() => {
      const bar = document.querySelector<HTMLElement>('.thread-bar')!.getBoundingClientRect()
      const legacyHeader = document.querySelector<HTMLElement>('body.wide > header')!
      const threadNav = document.querySelector<HTMLElement>('.thread-nav')!
      const yes = document.querySelector<HTMLElement>('.approval .buttons .yes')!
      const burger = document.querySelector('.thread-bar .nav-toggle')!.getBoundingClientRect()
      const title = document.querySelector('.thread-bar .tb-main')!.getBoundingClientRect()
      const gear = document.querySelector('.thread-bar .chat-meta summary')!.getBoundingClientRect()
      return {
        docWidth: document.documentElement.scrollWidth,
        barHeight: bar.height,
        targets: [burger.width, burger.height, gear.width, gear.height],
        ordered: burger.right <= title.left && title.right <= gear.left && gear.right <= innerWidth,
        legacyHidden: getComputedStyle(legacyHeader).display === 'none',
        threadNavHidden: getComputedStyle(threadNav).display === 'none',
        shortcutHidden: getComputedStyle(yes, '::after').display === 'none',
      }
    })
    assert.ok(chatState.docWidth <= width, `Chat overflowed at ${width}px: ${chatState.docWidth}`)
    assert.ok(chatState.barHeight <= 60, `Chat top bar too tall: ${chatState.barHeight}px`)
    assert.ok(chatState.targets.every((size) => size >= 44), 'hamburger and gear have 44px touch targets')
    assert.equal(chatState.ordered, true, 'hamburger, title and gear fit in that order')
    const bar = page.locator('.thread-bar')
    const settings = bar.getByRole('link', { name: 'Settings', exact: true })
    const gear = bar.locator('summary[aria-label="Agent settings"]')
    assert.equal(await settings.isVisible(), false, 'settings start collapsed')
    await gear.tap()
    assert.equal(await settings.isVisible(), true)
    assert.equal(await settings.getAttribute('href'), '/agents/scout/settings')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'open gear fits the screen')
    await gear.tap()
    assert.equal(await bar.getByRole('link', { name: 'New thread', exact: true }).count(), 0)
    assert.equal(chatState.legacyHidden, true, 'Legacy Languid/Docs header is hidden on mobile chat')
    assert.equal(chatState.threadNavHidden, true, 'Inline Threads drawer is hidden when sidebar drawer is present')
    assert.equal(chatState.shortcutHidden, true, 'Desktop keyboard shortcuts are hidden on mobile approval buttons')
  }
  await page.locator('.thread-bar .nav-toggle').tap()
  assert.equal(await page.locator('.app-nav .threads a[href="/agents/scout?thread=t1"]').isVisible(), true)
  assert.equal(await page.locator('.app-nav').getByRole('link', { name: 'New thread', exact: true }).first().isVisible(), true)
  await page.locator('.app-nav .nav-close').tap()
  assert.equal(await page.locator('#nav-open').isChecked(), false)
})
