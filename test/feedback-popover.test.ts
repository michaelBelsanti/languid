// The feedback box from the chat's thread menu: the menu closes as Send feedback is clicked, so the box
// goes by the menu's button, not at the window's corner where a hidden link's empty box would put it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { APP_RAIL, NAV_JS, appRail, chatPage, CHAT_JS, STYLE_CSS, STYLE_HREF, type ChatView } from '../src/web.ts'

// Run with CHROME=/path/to/chromium node --test test/feedback-popover.test.ts.
test('Send feedback from the thread menu opens the box under the thread\'s button', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = new Date().toISOString()
  const body = String(chatPage({ agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 'a', threads: [{ rkey: 'a', title: 'Deploy lock', name: 'Deploy lock', preview: '', updatedAt: now }], items: [], hidden: 0 } as ChatView).body)
    .replace(APP_RAIL, () => appRail({ handle: 'me.test', agents: [{ name: 'scout', handle: 'scout.test' }], path: '/agents/scout', agent: 'scout' }))
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await page.route('http://chat.test/**', async (route) => {
    const u = new URL(route.request().url())
    if (u.pathname === '/agents/scout') return route.fulfill({ contentType: 'text/html', body })
    if (u.pathname.startsWith('/nav.js')) return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
    if (u.pathname.startsWith('/chat.js')) return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    if (u.pathname === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (u.pathname === '/feedback') return route.fulfill({ contentType: 'application/json', body: '{"agent":"scout","name":"Scout","shared":true}' })
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto('http://chat.test/agents/scout')
  await page.click('#thread-menu-btn')
  await page.click('#thread-menu a[data-feedback]')
  const btn = (await page.locator('#thread-menu-btn').boundingBox())!
  const pop = (await page.locator('.fb-pop').boundingBox())!
  assert.ok(pop.y >= btn.y + btn.height, `box at ${pop.y}, button ends at ${btn.y + btn.height}`)
  assert.ok(Math.abs(pop.x - btn.x) < 2, `box at x ${pop.x}, button at x ${btn.x}`)
})
