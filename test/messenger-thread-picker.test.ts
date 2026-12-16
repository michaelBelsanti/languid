import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { CHAT_JS, chatPage, FONT_FILES, NAV_JS, NAV_JS_HREF, STYLE_CSS, STYLE_HREF } from '../src/web.ts'

const view = { agent: 'void', handle: 'void.test', model: 'test/model', models: [], computers: [], thread: 'a', threads: [{ rkey: 'a', name: 'Current' } as never], items: [], hidden: 0 }
const html = String(chatPage({ ...view, messengerThreads: [
  { rkey: 'b', name: '<busy>'.repeat(30), working: true },
  { rkey: 'c', name: 'Question', working: false, awaiting: true },
] }).body)

test('Messenger adds thread links only inside the menu, escaping titles', () => {
  const plain = String(chatPage(view).body)
  assert.ok(!plain.includes('tp-row'))
  assert.equal(html.split('id="thread-menu"')[0], plain.split('id="thread-menu"')[0])
  assert.ok(!html.includes('<busy>'))
  assert.match(html, /href="\/agents\/void\?thread=b"[^]*?Working[^]*?Needs you[^]*?href="\/agents\/void\/threads">[^]*?View all threads/)
})

test('Messenger picker fits the screen and uses the thread menu keyboard controls', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  for (const width of [360, 900]) {
    const page = await browser.newPage({ viewport: { width, height: 480 } })
    await page.route('http://chat.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === STYLE_HREF.split('?')[0]) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
      if (path === '/agents/void') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
      if (path === NAV_JS_HREF.split('?')[0]) return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
      const font = FONT_FILES[path]
      if (font) return route.fulfill({ contentType: font.type, body: font.data })
      return route.fulfill({ status: 404 })
    })
    await page.goto('http://chat.test/agents/void')
    const button = page.locator('#thread-menu-btn')
    await button.press('ArrowDown')
    const menu = page.locator('#thread-menu')
    const bounds = await menu.boundingBox()
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 480, JSON.stringify(bounds))
    assert.equal(await page.locator(':focus').textContent(), 'New thread')
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.locator(':focus').getAttribute('aria-current'), 'page')
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.locator(':focus').getAttribute('href'), '/agents/void?thread=b')
    await page.keyboard.press('Escape')
    assert.equal(await menu.isVisible(), false)
    assert.equal(await page.locator(':focus').getAttribute('id'), 'thread-menu-btn')
    await page.close()
  }
})
