// CHROME=/path/to/chrome just test test/rex-web-browser.test.ts
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { chromium, type Browser, type Route } from 'playwright-core'
import { computerPage } from '../src/computers.ts'
import { APP_AGENT, APP_RAIL, CHAT_JS, FONT_FILES, FORMS_JS, NAV_JS, SETTINGS_NAV, STYLE_CSS, STYLE_HREF, agentSwitch, appRail, chatPage, settingsNav, type ChatView } from '../src/web.ts'

const skip = !process.env.CHROME
let browser: Browser
test.after(() => browser?.close())
const at = '2026-12-15T00:00:00Z'
const viewer = 'did:example:owner'
const live = { job: 'job_0000000001', label: 'Watch tests', computer: 'build', running: true, interactive: true }
const log = { job: 'job_0000000002', label: 'Build <img src=x> & ' + 'x'.repeat(66), computer: 'workstation', running: false, interactive: false }
const jobs = [live, log, { ...live, job: 'job_0000000003' }]
const receipt = { session: 'languid-scout-tests', computer: 'build', message: 'In Rex on build, select languid-scout-tests.' }
const view: ChatView = {
  agent: 'scout', handle: 'scout.test', viewer, model: 'mock/test', models: [], computers: [{ name: 'build', online: true }], hidden: 0,
  thread: 't', threads: [{ rkey: 't', title: 'Tests', name: 'Tests', preview: 'Tests', updatedAt: at }],
  items: [{ role: 'user', text: 'Watch the tests', at }], rexJobs: [],
}

async function open(t: TestContext, onRex: (route: Route) => Promise<void>, { mobile = false, dark = false, fresh = false } = {}) {
  browser ??= await chromium.launch({ executablePath: process.env.CHROME })
  const width = mobile ? 320 : 1120
  const page = await browser.newPage({ viewport: { width, height: 680 }, isMobile: mobile, hasTouch: mobile, colorScheme: dark ? 'dark' : 'light' })
  t.after(() => page.close())
  page.setDefaultTimeout(4000)
  const path = '/agents/scout'
  const rail = { agents: [{ name: 'scout', handle: view.handle }], path, handle: 'owner.test' }
  const chat = chatPage(fresh ? { ...view, thread: undefined, items: [] } : view)
  const settings = computerPage({ viewer, agents: ['scout'], computer: { name: 'build', registered: true, online: true, os: 'Linux', agents: ['scout'], rex: 'off' } })
  const reads: string[] = [], posts: unknown[] = [], errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname
    if (p === path || p === '/computers/build') {
      const v = p === path ? chat : settings
      const r = { ...rail, path: p }
      const body = String(v.body).replace(APP_AGENT, () => agentSwitch(r)).replace(APP_RAIL, () => appRail(r)).replace(SETTINGS_NAV, () => settingsNav('/computers'))
      return route.fulfill({ contentType: 'text/html', body, headers: { 'content-security-policy': String(v.headers?.['content-security-policy']) } })
    }
    if (p === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (p === '/chat.js' || p === '/nav.js' || p === '/forms.js') return route.fulfill({ contentType: 'text/javascript', body: p === '/chat.js' ? CHAT_JS : p === '/nav.js' ? NAV_JS : FORMS_JS })
    const font = FONT_FILES[p]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    if (p === path + '/threads/mark') return route.fulfill({ json: { thread: req.postDataJSON().thread, marked: false } })
    if (p === path + '/send') return route.fulfill({ json: { thread: 'next', run: 'r' } })
    if (p === path + '/runs/r') return route.fulfill({ json: { status: 'done', events: [] } })
    if (p === path + '/rex') {
      assert.equal(req.headers()['x-languid-viewer'], viewer)
      if (req.method() === 'GET') reads.push(url.search)
      else posts.push(req.postDataJSON())
      return onRex(route)
    }
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://chat.test' + path + (fresh ? '?new' : '?thread=t'))
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  assert.deepEqual(reads, [])
  const title = page.locator('#thread-menu-btn'), show = page.locator('#thread-menu [data-rex]')
  const dialog = page.locator('#rex-jobs'), choices = dialog.locator('li button')
  t.after(() => assert.deepEqual(errors, []))
  return { page, title, show, dialog, choices, reads, posts, width }
}

for (const mobile of [false, true]) for (const dark of [false, true]) {
  test(`Rex picker and settings on ${mobile ? 'phone' : 'desktop'} in ${dark ? 'dark' : 'light'}`, { skip }, async (t) => {
    const { page, title, show, dialog, choices, reads, posts, width } = await open(t, (r) => r.fulfill({ json: r.request().method() === 'GET' ? { rexJobs: jobs } : receipt }), { mobile, dark })
    if (mobile) await title.tap()
    else await title.press('ArrowDown')
    await show.waitFor()
    assert.deepEqual(reads, ['?thread=t'])
    const menu = await show.boundingBox()
    assert.ok(menu && menu.x >= 0 && menu.x + menu.width <= width && menu.height >= (mobile ? 44 : 32))
    if (mobile) await show.tap()
    else await show.press('Enter')
    await dialog.waitFor()
    assert.equal(await title.getAttribute('aria-expanded'), 'false')
    assert.equal(await choices.count(), 3)
    assert.deepEqual(posts, [])
    assert.match(await dialog.innerText(), /Interactive · Running · job_0000000001/)
    assert.match(await dialog.innerText(), /Log only · Finished/)
    assert.equal(await dialog.locator('img').count(), 0)
    assert.ok(await dialog.evaluate((d) => d.scrollWidth === d.clientWidth && d.querySelector('ul')!.scrollWidth === d.querySelector('ul')!.clientWidth))
    const choice = await choices.first().boundingBox()
    assert.ok(choice && choice.height >= (mobile ? 44 : 32))
    if (mobile) await choices.first().tap()
    else await choices.first().press('Enter')
    await dialog.getByText(receipt.message).waitFor()
    assert.deepEqual(posts, [{ thread: 't', job: live.job }])
    assert.ok(await choices.first().isDisabled())
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(await title.evaluate((b) => b === document.activeElement))
    if (!mobile) {
      await page.click('#details-toggle')
      await page.click('#details [data-rex]')
      await choices.first().waitFor()
      assert.deepEqual(reads, ['?thread=t', '?thread=t'])
      assert.ok(await choices.first().isEnabled())
      await dialog.getByRole('button', { name: 'Close' }).click()
      assert.equal(posts.length, 1)
    }
    await page.goto('http://chat.test/computers/build')
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const button = page.getByRole('button', { name: 'Turn on Rex' })
    const rect = await button.boundingBox()
    assert.ok(rect && rect.height >= (mobile ? 44 : 32) && rect.x >= 0 && rect.x + rect.width <= width)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.deepEqual(await button.evaluate((b) => Object.fromEntries(new FormData(b.closest('form')!))), { action: 'rex', name: 'build', viewer, enabled: '1' })
  })
}

test('a new thread discovers a job; a missing receipt never replays the action, even after closing the picker', { skip }, async (t) => {
  let pending!: Route
  const { page, title, show, choices, dialog, reads, posts } = await open(t, async (r) => {
    if (r.request().method() === 'GET') await r.fulfill({ json: { rexJobs: [live] } })
    else pending = r
  }, { fresh: true })
  await title.click()
  assert.ok(await show.isHidden())
  assert.deepEqual(reads, [])
  await page.keyboard.press('Escape')
  await page.fill('textarea[name=text]', 'Start the watcher')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#chat[data-thread=next]')
  await title.click()
  await show.click()
  await choices.first().evaluate((b: HTMLButtonElement) => { b.click(); b.click() })
  await dialog.getByText('Opening on build…').waitFor()
  await page.keyboard.press('Escape')
  await title.click()
  await show.click()
  assert.deepEqual(reads, ['?thread=next'])
  await pending.abort()
  await dialog.getByText(/Check Rex on build before trying again/).waitFor()
  assert.ok(await choices.first().isDisabled())
  assert.deepEqual(posts, [{ thread: 'next', job: live.job }])
})

test('late job lists cannot replace a fresh choice; a server error stays text and a lost grant hides the action', { skip }, async (t) => {
  let first!: Route, n = 0
  const { page, title, show, choices, dialog, posts } = await open(t, async (r) => {
    if (r.request().method() === 'POST') return r.fulfill({ status: 409, json: { message: 'Unavailable <b>here</b>.' } })
    if (++n === 1) first = r
    else if (n === 2) await r.fulfill({ json: { rexJobs: [log] } })
    else await r.fulfill({ status: 403, json: { message: 'Access changed.' } })
  })
  const req = page.waitForRequest('**/rex?thread=t')
  await title.click()
  await req
  await page.keyboard.press('Escape')
  await title.click()
  await show.click()
  await first.fulfill({ json: { rexJobs: [live] } })
  await dialog.getByText(/Log only/).waitFor()
  await choices.first().click()
  await dialog.getByText('Unavailable <b>here</b>.').waitFor()
  assert.equal(await dialog.locator('b').count(), 0)
  assert.ok(await choices.first().isDisabled())
  await page.keyboard.press('Escape')
  await page.click('#details-toggle')
  await page.locator('#details [data-rex]').waitFor({ state: 'hidden' })
  assert.equal(await choices.count(), 0)
  await title.click()
  assert.ok(await show.isHidden())
  assert.deepEqual(posts, [{ thread: 't', job: log.job }])
})
