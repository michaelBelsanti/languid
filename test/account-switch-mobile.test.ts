import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { APP_RAIL, appRail, CHAT_JS, chatPage, FONT_FILES, NAV_JS, NAV_JS_HREF, STYLE_CSS, STYLE_HREF } from '../src/web.ts'

// Run with CHROME=/path/to/chromium node --test test/account-switch-mobile.test.ts.
// Cameron, 2026-12-09: on a phone, tapping another account in the rail's account menu closed the menu without switching.
// The open menu's click-away cover (summary::before, fixed, z-index 4) lay over the menu, which is static in the phone's drawer.
test('another account in the rail menu can be tapped, on a phone and on a desktop', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = '2026-12-09T00:00:00Z'
  const view = chatPage({ agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 't', threads: [], items: [{ role: 'user', text: 'hi', at: now }], hidden: 0 })
  const rail = appRail({
    handle: 'me.test', agents: [{ name: 'scout', handle: 'scout.test' }], path: '/agents/scout', creditUsd: 4.58,
    accounts: [{ did: 'did:plc:void', handle: 'void.test' }, { did: 'did:plc:other', handle: 'other.test' }],
  })
  const html = String(view.body).replace(APP_RAIL, () => rail)
  for (const size of [{ width: 390, height: 844, mobile: true }, { width: 1280, height: 800, mobile: false }]) {
    const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, isMobile: size.mobile, hasTouch: size.mobile })
    let switched = ''
    await page.route('http://chat.test/**', async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path === '/oauth/web/switch') { switched = new URLSearchParams(req.postData() ?? '').get('did') ?? ''; return route.fulfill({ contentType: 'text/html', body: 'ok' }) }
      if (path === STYLE_HREF.split('?')[0] || req.url().includes(STYLE_HREF)) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
      if (path === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
      if (path === NAV_JS_HREF.split('?')[0]) return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
      const font = FONT_FILES[path]
      if (font) return route.fulfill({ contentType: font.type, body: font.data })
      return route.fulfill({ status: 404 })
    })
    await page.goto('http://chat.test/agents/scout?thread=t')
    if (size.mobile) await page.locator('.nav-toggle').first().tap()
    const who = page.locator('.rail-who > summary')
    await who.waitFor({ state: 'visible' })
    const aligned = await who.evaluate((b) => {
      const profile = b.querySelector('svg')!.getBoundingClientRect()
      const gear = document.querySelector('.rail [data-nav="settings"] svg')!.getBoundingClientRect()
      return { x: profile.x - gear.x, width: profile.width, height: b.getBoundingClientRect().height }
    })
    assert.ok(Math.abs(aligned.x) < 0.1 && Math.abs(aligned.width - 20) < 0.1)
    assert.ok(aligned.height >= (size.mobile ? 44 : 40) - 0.1)
    if (size.mobile) await who.tap()
    else await who.click()
    const target = page.locator('.rail-who button.acct', { hasText: 'void.test' })
    await target.waitFor({ state: 'visible' })
    // What a tap at the button's middle actually lands on.
    const hit = await target.evaluate((b) => {
      const r = b.getBoundingClientRect()
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return !!el && b.contains(el)
    })
    assert.ok(hit, `the account button is on top (${size.mobile ? 'phone' : 'desktop'})`)
    if (size.mobile) {
      // Inside the drawer, not shifted by the desktop menu's offset beside the rail.
      const fit = await page.evaluate(() => {
        const nav = document.querySelector('.app-nav.rail')!.getBoundingClientRect()
        const menu = document.querySelector('.rail-who > .menu')!.getBoundingClientRect()
        return { navL: nav.left, navR: nav.right, menuL: menu.left, menuR: menu.right }
      })
      assert.ok(fit.menuL >= fit.navL && fit.menuR <= fit.navR, `menu ${fit.menuL}-${fit.menuR} inside drawer ${fit.navL}-${fit.navR}`)
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
    }
    if (size.mobile) await target.tap()
    else await target.click()
    await page.waitForURL('**/oauth/web/switch')
    assert.equal(switched, 'did:plc:void')
    await page.close()
  }
})
