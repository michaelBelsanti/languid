import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { chromium, type Browser, type Route } from 'playwright-core'
import { APP_AGENT, APP_RAIL, CHAT_JS, FONT_FILES, NAV_JS, STYLE_CSS, STYLE_HREF, agentSwitch, appRail, chatPage, type ChatView } from '../src/web.ts'

const at = '2026-12-12T00:00:00Z'
const view: ChatView = {
  agent: 'scout', handle: 'scout.test', viewer: 'did:example:owner', model: 'test/model', models: [], computers: [], hidden: 0,
  thread: 't', threads: [{ rkey: 't', title: 'Bread', name: 'Bread', preview: 'Bread', updatedAt: at }],
  items: [{ role: 'user', text: 'How much salt for 500 g of flour?', at }, { role: 'assistant', text: '10 g.', at, calls: [], rkey: 'reply' }],
}

test('one thread mark action, inactive until the owner opens the menu', () => {
  const menu = String(chatPage(view).body).match(/id="thread-menu"[^]*?<\/div>/)?.[0] ?? ''
  assert.match(menu, /role="menuitem" class="act" data-mark hidden disabled>[^]*?Mark as good/)
  assert.equal(menu.match(/data-mark/g)?.length, 1)
})

// Run with CHROME=/path/to/chromium. Serve the real chat and scripts, including the viewer check.
const skip = !process.env.CHROME
let browser: Browser
test.after(() => browser?.close())
async function chat(t: TestContext, onMark: (route: Route) => Promise<void>, { mobile = false, dark = false, fresh = false } = {}) {
  browser ??= await chromium.launch({ executablePath: process.env.CHROME })
  const width = mobile ? 320 : 1120
  const page = await browser.newPage({ viewport: { width, height: 720 }, isMobile: mobile, hasTouch: mobile, colorScheme: dark ? 'dark' : 'light' })
  t.after(() => page.close())
  page.setDefaultTimeout(4000)
  const rail = { path: '/agents/scout', agents: [{ name: 'scout', handle: view.handle }], handle: 'owner.test' }
  const html = String(chatPage(fresh ? { ...view, thread: undefined, items: [] } : view).body).replace(APP_RAIL, () => appRail(rail)).replace(APP_AGENT, () => agentSwitch(rail))
  const posts: unknown[] = []
  await page.route('http://chat.test/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === rail.path) return route.fulfill({ contentType: 'text/html', body: html })
    if (path === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (path === '/chat.js' || path === '/nav.js') return route.fulfill({ contentType: 'text/javascript', body: path === '/chat.js' ? CHAT_JS : NAV_JS })
    const font = FONT_FILES[path]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    if (path === '/agents/scout/threads/mark') {
      assert.equal(req.method(), 'POST')
      assert.equal(req.headers()['x-languid-viewer'], view.viewer)
      posts.push(req.postDataJSON())
      return onMark(route)
    }
    if (path === '/agents/scout/send') return route.fulfill({ json: { thread: 'u', run: 'r' } })
    if (path === '/agents/scout/runs/r') return route.fulfill({ json: { status: 'done', events: fresh ? [] : [{ type: 'text', text: 'Yes.' }, { type: 'saved', message: 'new' }] } })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://chat.test/agents/scout' + (fresh ? '?new' : '?thread=t'))
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  assert.deepEqual(posts, [], 'loading chat does not check for a mark')
  const trigger = page.locator('#thread-menu-btn')
  const mark = page.locator('#thread-menu [data-mark]')
  return { page, trigger, mark, posts }
}

const check = { thread: 't' }
const save = { thread: 't', good: true, message: 'reply' }
const remove = { thread: 't', good: false, through: 'reply' }
const unmarked = { thread: 't', marked: false, message: 'reply' }
const marked = { thread: 't', marked: true, message: 'newer', through: 'reply' }
for (const mobile of [false, true]) for (const dark of [false, true]) {
  test(`mark and undo on ${mobile ? 'phone' : 'desktop'}, ${dark ? 'dark' : 'light'}`, { skip }, async (t) => {
    let good = false
    const { page, trigger, mark, posts } = await chat(t, (route) => {
      good = route.request().postDataJSON().good ?? good
      return route.fulfill({ json: good ? marked : unmarked })
    }, { mobile, dark })
    if (mobile) await trigger.tap()
    else await trigger.press('ArrowDown')
    await page.getByRole('menuitem', { name: 'Mark as good' }).waitFor()
    assert.deepEqual(posts, [check])
    assert.equal(await mark.getAttribute('title'), 'Through “10 g.”')
    const row = await mark.boundingBox()
    assert.ok(row && row.x >= 0 && row.x + row.width <= page.viewportSize()!.width && row.height >= (mobile ? 44 : 32))
    assert.equal(row.height, (await page.locator('[data-archive]').boundingBox())?.height)
    if (mobile) await mark.tap()
    else {
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      assert.ok(await mark.evaluate((b) => b === document.activeElement))
      await page.keyboard.press('Enter')
    }
    await page.locator('#status').getByText('Thread marked as good.').waitFor()
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
    assert.ok(await trigger.evaluate((b) => b === document.activeElement))
    if (dark) {
      await trigger.click()
      await page.getByRole('menuitem', { name: 'Remove good mark' }).click()
    } else await page.getByRole('button', { name: 'Undo' }).click()
    await page.locator('#status').getByText('Good mark removed.').waitFor()
    assert.deepEqual(posts, [check, save, ...(dark ? [check] : []), remove], 'remove the saved cutoff, not the newest reply')
  })
}

test('a new thread waits for its first message, then for a completed reply', { skip }, async (t) => {
  const { page, trigger, mark, posts } = await chat(t, (route) => route.fulfill({ json: { thread: 'u', marked: false } }), { fresh: true })
  await trigger.click()
  assert.ok(await mark.isHidden())
  await page.keyboard.press('Escape')
  await page.fill('textarea[name=text]', 'Ready?')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#chat[data-thread=u]')
  await trigger.click()
  await page.getByRole('menuitem', { name: 'No reply to mark' }).waitFor()
  assert.ok(await mark.isDisabled())
  assert.deepEqual(posts, [{ thread: 'u' }])
})

test('a late read cannot overwrite the next menu, and reopening during a save cannot race it', { skip }, async (t) => {
  let count = 0
  let read!: Route, write!: Route
  const { page, trigger, mark, posts } = await chat(t, async (route) => {
    if (++count === 1) read = route
    else if (count === 2) await route.fulfill({ json: unmarked })
    else write = route
  })
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Checking mark…' }).waitFor()
  assert.ok(await mark.isDisabled())
  await page.keyboard.press('Escape')
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Mark as good' }).waitFor()
  await read.fulfill({ json: marked })
  await mark.click()
  await page.locator('#status').getByText('Saving mark…').waitFor()
  await trigger.click()
  assert.ok(await mark.isDisabled())
  await write.fulfill({ json: marked })
  await page.getByRole('menuitem', { name: 'Remove good mark' }).waitFor()
  assert.deepEqual(posts, [check, check, save])
})

test('a save from another thread cannot put Undo on the new one', { skip }, async (t) => {
  let write!: Route
  const { page, trigger, mark, posts } = await chat(t, async (route) => {
    const body = route.request().postDataJSON()
    if (body.good) write = route
    else await route.fulfill({ json: body.thread === 't' ? unmarked : { thread: 'u', marked: false, message: 'new' } })
  })
  await trigger.click()
  await mark.click()
  await page.locator('#status').getByText('Saving mark…').waitFor()
  await page.fill('textarea[name=text]', 'Ready?')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#chat[data-thread=u] .feedback[data-message=new]')
  await write.fulfill({ json: marked })
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Mark as good' }).waitFor()
  assert.equal(await page.locator('#status').textContent(), '')
  assert.deepEqual(posts, [check, save, { thread: 'u' }])
})

test('a failed save reports the error, a fresh check recovers, and owner access is required', { skip }, async (t) => {
  const answers = [{ json: unmarked }, { status: 409, json: { error: 'ThreadChanged', message: 'This thread changed. Open the menu again.' } }, { json: marked }, { status: 403, json: {} }]
  const { page, trigger, mark, posts } = await chat(t, (route) => route.fulfill(answers.shift()!))
  await trigger.click()
  await mark.click()
  await page.locator('#status').getByText(/Couldn’t save the mark. This thread changed./).waitFor()
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Remove good mark' }).waitFor()
  assert.equal(await page.locator('#status').textContent(), '')
  await page.keyboard.press('Escape')
  await trigger.click()
  await mark.waitFor({ state: 'hidden' })
  assert.deepEqual(posts, [check, save, check, check])
})

test('a reply this tab has never shown cannot be marked, but an older mark can still be removed', { skip }, async (t) => {
  const answers = [{ ...unmarked, message: 'elsewhere' }, { ...marked, through: 'old' }, unmarked]
  const { page, trigger, mark, posts } = await chat(t, (route) => route.fulfill({ json: answers.shift() }))
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Reload to mark' }).waitFor()
  assert.ok(await mark.isDisabled())
  await page.keyboard.press('Escape')
  await trigger.click()
  await page.getByRole('menuitem', { name: 'Remove good mark' }).click()
  await page.locator('#status').getByText('Good mark removed.').waitFor()
  assert.deepEqual(posts, [check, check, { ...remove, through: 'old' }])
})

test('when saving needs permission, the sign-in link stays an explicit choice', { skip }, async (t) => {
  const href = 'http://chat.test/agents/scout/access/sign-in'
  const { page, trigger, mark } = await chat(t, (route) => route.request().postDataJSON().good
    ? route.fulfill({ status: 403, json: { error: 'SignInNeeded', message: `To mark threads, sign in again at ${href}, then try again.` } })
    : route.fulfill({ json: unmarked }))
  await trigger.click()
  await mark.click()
  assert.equal(await page.locator('#status a').getAttribute('href'), href)
  assert.equal(new URL(page.url()).search, '?thread=t')
})
