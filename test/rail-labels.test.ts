import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { APP_AGENT, APP_RAIL, FONT_FILES, NAV_JS, STYLE_CSS, STYLE_HREF, agentSwitch, appRail, chatPage, page as renderPage } from '../src/web.ts'

// The same nav script runs in the chat and the page shell. A long group, Inbox count and
// Notifications exercise all the ways a name and something else have to share the row.
test('rail labels keep the icons in place across pages and leave the phone drawer alone', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const chat = chatPage({ agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], threads: [], items: [], hidden: 0 })
  const app = renderPage(200, 'Inbox', '<h1>Inbox</h1>', { app: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('http://rail.test/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (path === '/nav.js') return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
    const font = FONT_FILES[path]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    if (!route.request().isNavigationRequest()) return route.fulfill({ status: 204 })
    const v = { handle: 'account.with.a.long.name.test', agents: [{ name: 'scout', handle: 'scout.test' }], path, inbox: 12, notices: 3,
      groups: [{ label: 'An unusually long group name', href: '/group', waiting: 123 }], recent: [{ title: 'Today', href: '/agents/scout' }] }
    const body = String((path === '/inbox' ? app : chat).body).replace(APP_RAIL, () => appRail(v)).replace(APP_AGENT, () => agentSwitch(v))
    return route.fulfill({ contentType: 'text/html', body })
  })
  const toggle = page.locator('.rail-labels')
  const icons = () => page.locator('.rail .rb > svg, .rail-logo svg').evaluateAll((nodes) => nodes.map((n) => {
    const { x, y, width, height } = n.getBoundingClientRect()
    return [x + width / 2, y + height / 2]
  }))
  const rail = page.locator('.app-nav.rail')
  const checkWidth = async (expected: number) => {
    assert.equal((await rail.boundingBox())?.width, expected)
    assert.equal(await page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingLeft)), expected)
    assert.equal(await toggle.getAttribute('aria-expanded'), String(expected > 64))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }
  await page.goto('http://rail.test/agents/scout')
  await page.evaluate(() => document.fonts.ready)
  await page.locator('[data-nav=home]').hover()
  await checkWidth(64)
  const compact = await icons()
  await page.getByRole('button', { name: 'Show labels' }).press('Enter')
  await checkWidth(192)
  assert.deepEqual(await icons(), compact)
  assert.equal(await toggle.evaluate((el) => el === document.activeElement), true)
  const names = await rail.locator('.rb .rl').evaluateAll((rows) => rows.map((row) => {
    const r = row.getBoundingClientRect(), badge = row.nextElementSibling?.getBoundingClientRect()
    return { label: row.textContent, x: r.left, visible: r.width > 1, fits: r.right <= (badge?.left ?? 192), clipped: row.scrollWidth > row.clientWidth }
  }))
  assert.ok(names.every((v) => v.visible && v.fits && v.x === 54), JSON.stringify(names))
  assert.deepEqual(names.filter((v) => v.clipped).map((v) => v.label), ['An unusually long group name', 'account.with.a.long.name.test'])
  await page.locator('[data-nav=inbox] .rl').click()
  await page.waitForURL('**/inbox')
  await checkWidth(192)
  await page.setViewportSize({ width: 768, height: 440 })
  await checkWidth(192)
  const destinations = page.locator('.rail-items')
  assert.ok(await destinations.evaluate((n) => n.scrollHeight > n.clientHeight))
  await page.locator('.rail-items[data-more=b]').waitFor()
  await page.locator('[data-nav=group]').focus()
  await page.locator('.rail-items[data-more=t]').waitFor()
  assert.equal(await page.locator('[data-nav=group]').evaluate((el) => el.getBoundingClientRect().bottom <= el.parentElement!.getBoundingClientRect().bottom), true)
  await page.locator('.rail-who summary').click()
  const menu = (await page.locator('.rail-who .menu').boundingBox())!
  assert.ok(menu.x >= 192 && menu.y >= 0 && menu.y + menu.height <= 440, JSON.stringify(menu))
  await page.locator('.rail-who summary').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.nav-toggle').first().click()
  assert.equal(await toggle.isVisible(), false)
  assert.equal(await page.locator('.rail-recent').isVisible(), true)
  assert.equal((await page.locator('[data-nav=home]').boundingBox())?.height, 44)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 800 })
  await checkWidth(192)
  await page.getByRole('button', { name: 'Hide labels' }).press('Space')
  await page.goBack()
  await checkWidth(64)
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new Error('storage disabled') } }))
  await page.reload()
  await toggle.click()
  await checkWidth(192)
  assert.deepEqual(errors, [])
})
