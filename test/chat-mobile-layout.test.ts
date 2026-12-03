import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { HOME_STYLE, homeMain } from '../src/home-page.ts'
import { agentSettingsPage } from '../src/agent-settings.ts'
import { machinesPage } from '../src/machines-page.ts'
import { modelsPage } from '../src/models-page.ts'
import { docAt, docsPage } from '../src/docs.ts'
import { usagePage } from '../src/usage-page.ts'
import { recordUsage, summarizeUsage } from '../src/usage.ts'
import { APP_NAV, CHAT_JS, FONT_FILES, STYLE_CSS, STYLE_HREF, NAV_JS, NAV_NEST, agentHead, agentNest, appNav, chatPage, page as renderPage, type ChatView } from '../src/web.ts'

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
      const composer = document.querySelector('.composer .card')!.getBoundingClientRect()
      return {
        docWidth: document.documentElement.scrollWidth,
        scale: window.visualViewport?.scale,
        truncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
        titleRight: title.getBoundingClientRect().right,
        composerWidth: composer.width,
      }
    })
    assert.ok(layout.docWidth <= width, `page widened to ${layout.docWidth}px at ${width}px`)
    assert.equal(layout.scale, 1, 'page does not zoom out to fit the title')
    assert.ok(layout.truncated, 'title is visibly truncated')
    assert.ok(layout.titleRight <= width, 'the title stays on screen')
    assert.ok(layout.composerWidth > width * 0.85, 'composer still uses the phone width')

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
    zone: 'UTC', now: Date.parse('2026-11-22T00:00:00Z'), creating: true,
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
    assert.equal(chips.length, 7, 'every template is a chip')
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
  // The turn's work folds into one line that says what's happening now.
  const fold = page.locator('details.work').last()
  const line = fold.locator(':scope > summary .what')
  const says = (text: string) => page.waitForFunction((t) => document.querySelector('details.work:last-of-type > summary .what')?.textContent === t, text)
  const input = page.getByRole('textbox', { name: 'Message', exact: true })
  const call = (c: typeof first) => ({ type: 'tool_call', ...c })
  const result = (c: typeof first) => ({ type: 'tool_result', id: c.id, tool: c.tool, output: 'done', isError: false })
  const ask = { type: 'approval', ...second }
  const decision = { type: 'decision', id: second.id, approved: true }

  await page.goto('http://chat.test/agents/scout?thread=t')
  // Between steps the fold keeps the latest step's line, here the unfinished one from before.
  await says((await page.locator('details.tool[data-id=old] > summary .what').textContent()) ?? '')
  assert.equal(await work.count(), 0, 'the fold says it; no second line')
  assert.equal(await notice.isVisible(), false, 'no duplicate line by the input')
  assert.equal(await stop.isVisible(), true)
  assert.equal(await page.locator('[data-id=old] .dot').getAttribute('aria-label'), 'no result', 'old unfinished calls do not count as live')

  events.push(call(first), call(second), result(second))
  await says('Read the draft')
  assert.match(await page.locator('details.tool[data-id=first]').getAttribute('class') ?? '', /live/, 'an older parallel call still runs inside the fold')
  assert.equal(await fold.locator(':scope > summary .count').textContent(), '3 steps')
  assert.equal(await work.count(), 0)
  assert.equal(await notice.isVisible(), false)

  // Refresh after the server has already seen a tool call, so no tool_call event is replayed.
  view.run = { id: 'r', since: events.length, calls: [{ ...first, activity: 'running' }], approvals: [] }
  view.items = [{ role: 'assistant', text: '', at: now, calls: [old, first, { ...second, output: 'done' }] }]
  await page.reload()
  await says('Read the draft')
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
  await says('Waiting for you')
  events.push({ ...decision, id: next.id })
  await says('Check the links')
  assert.equal(await approval.count(), 0, 'an answered question goes')
  assert.match(await page.locator('details.tool[data-id=next] .tool-name').textContent() ?? '', /you allowed$/)
  events.push(result(next))
  await says('Check the links')

  offline = true
  await notice.getByText('Reconnecting').waitFor()
  offline = false
  await notice.waitFor({ state: 'hidden' })
  assert.equal(await line.textContent(), 'Check the links')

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
  await says('Done')
  assert.equal(await page.locator('#log > .msg.assistant:not(.note)', { hasText: 'Done checking.' }).count(), 1, 'what came after the last call is the reply, outside the fold')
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
              computers: [{ name: 'clipper', online: true }], tools: { mcp: true, discord: false, telegram: false, models: [] }, ownJob: true,
              waiting: 1, greeting: 'Evening, Cameron', model: 'Inkling 2 Small',
              suggestions: [
                { text: 'Pick up “Clean up old checkpoints in ~/runs”', sub: 'From 2h ago' },
                { text: 'Every morning, tell me what you did overnight', sub: 'Set up as a Machine', machine: { name: 'Morning note', goal: 'Write a note.', every: 'day', hour: 8 } },
                { text: 'Here’s a project I’m working on…', sub: 'Tell scout what you’re up to' },
              ],
              setupHidden: true, now,
            },
            { agent: 'scout', name: 'scout' },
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

  // Home: single-row bar with the waiting pill, the greeting near the top, and a box and suggestions that fit the screen.
  await page.goto('http://mobile.test/')
  await page.evaluate(() => document.fonts.ready)
  for (const width of [393, 320]) {
    await page.setViewportSize({ width, height: 852 })
    const homeState = await page.evaluate(() => {
      const top = document.querySelector<HTMLElement>('.app-top')!.getBoundingClientRect()
      const inbox = document.querySelector<HTMLElement>('.app-top .m-inbox')!
      const box = document.querySelector<HTMLElement>('.home form.ask')!.getBoundingClientRect()
      const h1 = document.querySelector<HTMLElement>('.home .greet h1')!
      return {
        docWidth: document.documentElement.scrollWidth,
        topHeight: top.height,
        homeCount: document.querySelector('.app-nav a[href="/inbox"] .state.count')?.textContent?.trim(),
        boxFits: box.left >= 0 && box.right <= innerWidth,
        greetingSize: parseFloat(getComputedStyle(h1).fontSize),
        greetingTop: h1.getBoundingClientRect().top,
        rows: document.querySelectorAll('.home .sugg li').length,
        inboxShown: !inbox.hidden,
      }
    })
    assert.ok(homeState.docWidth <= width, `Home overflowed at ${width}px: ${homeState.docWidth}`)
    assert.ok(homeState.topHeight <= 60, `Home top bar wrapped to ${homeState.topHeight}px at ${width}px`)
    assert.equal(homeState.inboxShown, true, 'the top bar shows the waiting pill on Home too')
    assert.equal(homeState.homeCount, '2', "the sidebar's Inbox row carries the count")
    assert.equal(homeState.boxFits, true, 'the box fits the screen')
    assert.ok(homeState.greetingSize <= 34, `the greeting is at most 34px on a phone: ${homeState.greetingSize}`)
    assert.ok(homeState.greetingTop < 200, 'on a phone the greeting starts near the top')
    assert.equal(homeState.rows, 3)
  }

  // Drawer opens on tap; the agent's name opens the agent's page; the switch button lists agents; Escape closes the menu, then the drawer.
  await page.locator('.app-top .nav-toggle').tap()
  assert.equal(await page.locator('.app-nav a.agent-name[href="/agents/scout/memory"]').isVisible(), true)
  await page.locator('#agent-switch > summary').tap()
  assert.equal(await page.locator('#agent-switch a[href="/agents/new"]').isVisible(), true)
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
      const yes = document.querySelector<HTMLElement>('.approval .buttons .yes')!
      const burger = document.querySelector('.thread-bar .nav-toggle')!.getBoundingClientRect()
      const title = document.querySelector('.thread-bar .tb-main')!.getBoundingClientRect()
      return {
        docWidth: document.documentElement.scrollWidth,
        barHeight: bar.height,
        targets: [burger.width, burger.height],
        ordered: burger.right <= title.left && title.right <= innerWidth,
        gone: !document.querySelector('.thread-nav, .chat-meta'),
        legacyHidden: getComputedStyle(legacyHeader).display === 'none',
        shortcutHidden: getComputedStyle(yes, '::after').display === 'none',
      }
    })
    assert.ok(chatState.docWidth <= width, `Chat overflowed at ${width}px: ${chatState.docWidth}`)
    assert.ok(chatState.barHeight <= 60, `Chat top bar too tall: ${chatState.barHeight}px`)
    assert.ok(chatState.targets.every((size) => size >= 44), 'the hamburger has a 44px touch target')
    assert.equal(chatState.ordered, true, 'hamburger and title fit in that order')
    assert.equal(chatState.gone, true, 'no gear menu and no phone-only threads list: the drawer and the agent page have them')
    const bar = page.locator('.thread-bar')
    assert.equal(await bar.getByRole('link', { name: 'New thread', exact: true }).count(), 0)
    assert.equal(chatState.legacyHidden, true, 'Legacy Languid/Docs header is hidden on mobile chat')
    assert.equal(chatState.shortcutHidden, true, 'Desktop keyboard shortcuts are hidden on mobile approval buttons')
  }
  await page.locator('.thread-bar .nav-toggle').tap()
  assert.equal(await page.locator('.app-nav .threads a[href="/agents/scout?thread=t1"]').isVisible(), true)
  assert.equal(await page.locator('.app-nav').getByRole('link', { name: 'New thread', exact: true }).first().isVisible(), true)
  await page.locator('.app-nav .nav-close').tap()
  assert.equal(await page.locator('#nav-open').isChecked(), false)
})

test('Usage tables and docs inline code fit a phone without zooming the page out', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const state = {} as Parameters<typeof recordUsage>[0]
  const at = new Date().toISOString()
  recordUsage(state, 'did:x', { at, agent: 'scout', model: 'openrouter/nvidia/llama-3.3-nemotron-super-49b-v1.5-long-name', input: 1000, output: 100, cached: 0, cost: 0.03, charged: 0.0315 })
  const pages: Record<string, string> = {
    '/usage': String(usagePage({ range: 7, summary: summarizeUsage(state, 'did:x', 7), agentNames: {}, markupPct: 5 }).body).replace(APP_NAV, ''),
    '/docs/api': String(docsPage(docAt('/docs/api')!.doc, 'https://languid.ai').body),
  }
  for (const [path, html] of Object.entries(pages)) {
    for (const width of [360, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true })
      await page.route('http://chat.test/**', async (route) => {
        const p = new URL(route.request().url()).pathname
        const font = FONT_FILES[p]
        if (font) return route.fulfill({ contentType: font.type, body: font.data })
        return p === path ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 404 })
      })
      await page.goto('http://chat.test' + path)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      // A phone widens its layout viewport (zooming out) to fit anything wider than the screen.
      const layout = await page.evaluate(() => ({ inner: innerWidth, doc: document.documentElement.scrollWidth }))
      assert.equal(layout.inner, width, `${path} widened the layout viewport at ${width}px`)
      assert.ok(layout.doc <= width, `${path} is ${layout.doc}px wide at ${width}px`)
      await page.close()
    }
  }
})

test('a "·" between facts never ends a line on a phone (Model connections)', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const main = modelsPage({
    chatgpt: { status: 'disconnected' }, grok: { status: 'disconnected' }, claude: { status: 'disconnected' }, openrouter: { status: 'disconnected' },
    servers: [], allowLocal: false, search: { providers: [], all: [], own: {} }, background: { autoTitle: true, idleSummaries: true, homeIdeas: false },
    summary: { house: 'Inkling 2 Small', creditLeft: 3.2 },
  })
  const html = String(renderPage(200, 'Models', main).body).replace(APP_NAV, '')
  for (const width of [320, 360, 393, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: width < 600, hasTouch: width < 600 })
    await page.route('http://chat.test/**', async (route) => {
      const p = new URL(route.request().url()).pathname
      const font = FONT_FILES[p]
      if (font) return route.fulfill({ contentType: font.type, body: font.data })
      return p === '/settings/models' ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 404 })
    })
    await page.goto('http://chat.test/settings/models')
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const items = await page.locator('.k-dots').first().evaluate((box) => {
      const edge = box.getBoundingClientRect()
      return [...box.querySelectorAll(':scope>span>span')].map((item, i, all) => {
        const r = item.getBoundingClientRect()
        const prev = all[i - 1]?.getBoundingClientRect()
        return { text: item.textContent, left: r.left - edge.left, right: r.right - edge.right, startsLine: !prev || prev.top < r.top - 2 }
      })
    })
    assert.equal(items.length, 3)
    for (const it of items) {
      // A line's first item puts its dot in the clipped gutter left of the box (.9em); any other item's dot shows.
      assert.equal(it.left < 0, it.startsLine, `${it.text}: dot ${it.startsLine ? 'hidden at a line start' : 'shown mid-line'} at ${width}px`)
      assert.ok(it.right <= 0.5, `${it.text} stays inside the box at ${width}px`)
    }
    if (width === 320) assert.ok(items.some((it, i) => i > 0 && it.startsLine), 'the facts wrap at 320px')
    await page.close()
  }
})

test('agent Settings on a phone: one row of tabs, sections in a menu, controls finger-sized', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const html = String(agentSettingsPage({
    agent: 'scout', handle: 'scout.test', handleDomain: '.test', did: 'did:plc:x', tab: 'tools', model: { provider: 'languid', id: 'inkling' },
    models: [{ provider: 'languid', id: 'inkling', name: 'Inkling' }], systemPrompt: '', compaction: {}, wakeOnJobEnd: false, computers: [], rules: [], blocks: [], defaultPolicy: '{}', writeRules: [],
  }).body).replace(APP_NAV, '').replace(/<!--languid:agent-head:([a-z]+)-->/, (_m, tab) => agentHead('scout', tab, { handle: 'scout.test' }))
  const open = async (o: { width: number; touch: boolean }) => {
    const page = await browser.newPage({ viewport: { width: o.width, height: 800 }, isMobile: o.touch, hasTouch: o.touch })
    await page.route('http://chat.test/**', async (route) => {
      const p = new URL(route.request().url()).pathname
      const font = FONT_FILES[p]
      if (font) return route.fulfill({ contentType: font.type, body: font.data })
      return p === '/agents/scout/settings' ? route.fulfill({ contentType: 'text/html', body: html }) : route.fulfill({ status: 404 })
    })
    await page.goto('http://chat.test/agents/scout/settings')
    return page
  }
  const phone = await open({ width: 390, touch: true })
  assert.equal(await phone.locator('nav.tabs').isVisible(), false, 'no second sideways row on a phone')
  const pick = phone.locator('.tabs-pick>summary')
  assert.match(await pick.innerText(), /Tools/)
  assert.ok((await pick.boundingBox())!.height >= 44 - 0.5, 'the menu is a 44px control')
  await pick.click()
  assert.equal(await phone.locator('.tabs-pick nav a').count(), 6)
  assert.equal(await phone.locator('.tabs-pick nav a[aria-current]').innerText(), 'Tools')
  const heights = await phone.locator('main :is(button,input[type=text],select):visible').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height).filter((h) => h > 0))
  assert.ok(heights.length && heights.every((h) => h >= 39.5), `touch controls are at least 40px: ${heights.join(', ')}`)
  const desk = await open({ width: 1200, touch: false })
  assert.equal(await desk.locator('nav.tabs').isVisible(), true, 'desktop keeps the pill row')
  assert.equal(await desk.locator('.tabs-pick').isVisible(), false)
  assert.equal(await desk.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--control').trim()), '2rem', 'desktop controls stay 32px')
})

test('the working line sits exactly where the work fold takes over', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = '2026-11-22T00:00:00Z'
  for (const size of [{ width: 390, height: 844, isMobile: true, hasTouch: true }, { width: 1280, height: 800 }]) {
    const view: ChatView = {
      agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 't', threads: [],
      items: [{ role: 'user', text: 'Can you send a feedback note?', at: now }], hidden: 0,
      run: { id: 'r', since: 0, approvals: [] },
    }
    const events: object[] = []
    const { width, height, ...rest } = size
    const page = await browser.newPage({ viewport: { width, height }, ...rest, reducedMotion: 'reduce' })
    await page.route('http://chat.test/**', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/agents/scout') {
        const body = String(chatPage(view).body).replace(APP_NAV, '')
        const html = body.slice(0, body.indexOf(NAV_NEST[0])) + body.slice(body.indexOf(NAV_NEST[1]) + NAV_NEST[1].length)
        return route.fulfill({ contentType: 'text/html', body: html })
      }
      if (url.pathname === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
      if (url.pathname === '/agents/scout/runs/r') return route.fulfill({ json: { events: events.slice(Number(url.searchParams.get('since'))), next: events.length, status: 'running' } })
      if (url.pathname === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
      const font = FONT_FILES[url.pathname]
      if (font) return route.fulfill({ contentType: font.type, body: font.data })
      return route.fulfill({ status: 404 })
    })
    await page.goto('http://chat.test/agents/scout?thread=t')
    await page.evaluate(() => document.fonts.ready)
    // Where the line's text and spiral are, relative to the user's bubble, and the gap down to the input.
    const measure = (line: string) => page.evaluate((line) => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
      const bubble = box('#log>.msg.user')
      const text = box(`${line} .what`)
      const shell = box(`${line} .shell`)
      const style = getComputedStyle(document.querySelector(`${line} .what`)!)
      const below = box('form.composer').top - document.querySelector('#log')!.lastElementChild!.getBoundingClientRect().bottom
      return {
        text: [text.left, text.top - bubble.bottom, text.height], shell: [shell.left, shell.top - bubble.bottom, shell.width, shell.height],
        font: [style.fontSize, style.lineHeight, style.color], below,
      }
    }, line)
    await page.locator('#log>.msg.working').waitFor()
    const working = await measure('#log>.msg.working')
    events.push({ type: 'tool_call', id: 'c', tool: 'read', arguments: '{}' })
    await page.locator('#log>details.work').waitFor()
    await page.waitForFunction(() => !document.querySelector('#log>.msg.working'))
    const fold = await measure('#log>details.work>summary')
    const round = (o: typeof working) => JSON.stringify(o, (_, v) => (typeof v === 'number' ? Math.round(v * 2) / 2 : v))
    assert.equal(round(working), round(fold), `${width}px: the working line and the fold match`)
    await page.close()
  }
})
