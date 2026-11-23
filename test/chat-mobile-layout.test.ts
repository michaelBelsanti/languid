import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { machinesPage } from '../src/machines-page.ts'
import { APP_NAV, CHAT_JS, FONT_FILES, NAV_NEST, chatPage, type ChatView } from '../src/web.ts'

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
    assert.ok(layout.titleRight <= layout.aboutLeft && layout.aboutRight <= width, 'About stays beside the title and on screen')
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
