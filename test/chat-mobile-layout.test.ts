import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { APP_NAV, CHAT_JS, FONT_FILES, NAV_NEST, chatPage } from '../src/web.ts'

// Run with CHROME=/path/to/chromium node --test test/chat-mobile-layout.test.ts.
test('a long thread title truncates without widening the mobile chat', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const opening = '# Brief: a long opening message with enough words to exceed the screen width and make the browser zoom out'
  const preview = opening.slice(0, 80)
  const now = '2026-11-22T00:00:00Z'
  const view = chatPage({
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [],
    thread: 't', threads: [{ rkey: 't', title: 'Thread', name: preview, preview, updatedAt: now }],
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
  }
  await page.locator('.title-edit').click()
  assert.equal(await page.getByRole('textbox', { name: 'Thread name' }).inputValue(), preview, 'renaming still sees the full displayed name')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320), 'rename field fits too')
})
