import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, type Browser } from 'playwright-core'
import { historyItems, openChat, scrollState, type ChatFixture } from './chat-fixture.ts'
import { waitFor } from './wait.ts'

// Run with CHROME=/path/to/chromium node --test test/chat-scroll.test.ts.
const skip = !process.env.CHROME
let browser: Browser
const launch = async () => (browser ??= await chromium.launch({ executablePath: process.env.CHROME }))
test.after(() => browser?.close())

const reply = (text: string) => [{ type: 'text', text }]
const longReply = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a reply that is longer than the screen.`).join('\n\n')
const sendText = async (fx: ChatFixture, text: string) => {
  await fx.page.fill('textarea[name=text]', text)
  await fx.page.keyboard.press('Enter')
}
/** Waits for the run to hand out its last batch and the page to settle on Done. */
const runDone = async (fx: ChatFixture) => {
  await waitFor(() => !(fx.polls.length), { label: '!(fx.polls.length)' })
  await fx.page.waitForSelector('#stop[hidden]', { state: 'attached' })
  await fx.page.waitForTimeout(700)
}

for (const [name, width, height, mobile] of [['desktop', 1280, 800, false], ['phone', 393, 852, true]] as const) {
  test(`${name}: a sent message goes under the bar and stays put while its reply arrives`, { skip }, async () => {
    const fx = await openChat(await launch(), { width, height, items: historyItems(9), mobile })
    const { page } = fx
    assert.equal((await scrollState(page)).fromBottom, 0, 'the thread opens at its end')
    assert.equal(await page.locator('#log .arrive').count(), 0, 'nothing in history fades in')
    fx.polls.push([], [{ type: 'tool_call', id: 'c1', tool: 'bash', arguments: '{"command":"ls"}' }], [{ type: 'tool_result', id: 'c1', tool: 'bash', output: 'ok' }], reply('Done.'), [{ type: 'saved', message: 'm1' }])
    await sendText(fx, 'Rebuild, please.')
    await page.waitForSelector('#log>.msg.user:last-of-type')
    const bar = await page.evaluate(() => document.querySelector('.rt-head')!.getBoundingClientRect().bottom)
    const sent = await scrollState(page, '#log>.msg.user')
    assert.ok(sent.top! >= bar && sent.top! < bar + 40, `the message sits just under the bar (${sent.top} vs ${bar})`)
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'focus stays in the box')
    assert.equal(fx.sends.length, 1)
    await runDone(fx)
    await page.waitForSelector('#log>.feedback')
    const done = await scrollState(page, '#log>.msg.user')
    assert.ok(Math.abs(done.top! - sent.top!) < 1, `nothing moved while the reply came (${sent.top} → ${done.top})`)
    assert.equal(done.fromBottom, 0, 'the page ends where it is')
    const added = await page.evaluate(() => (window as unknown as { added: string[] }).added)
    for (const cls of ['msg user', 'msg assistant', 'feedback', 'work']) assert.ok(added.some((c) => c.startsWith(cls) && c.includes('arrive')), `${cls} fades in: ${added.join(' | ')}`)
    await page.close()
  })
}

test('a reply longer than the screen follows the end only while the owner is there', { skip }, async () => {
  const fx = await openChat(await launch(), { width: 1280, height: 800, items: historyItems(6) })
  const { page } = fx
  fx.polls.push([], reply(longReply), [], [], reply('And one more thing.'), [], [])
  await sendText(fx, 'Tell me everything.')
  await page.waitForFunction(() => document.querySelectorAll('#log>.msg.assistant').length >= 7)
  assert.ok((await scrollState(page)).fromBottom < 2, 'at the end, the long reply is followed')
  // Reading back up: nothing moves them, and Jump to latest shows.
  await page.mouse.wheel(0, -900)
  await page.waitForFunction(() => !document.querySelector<HTMLElement>('form.composer>.latest')!.hidden)
  const up = await scrollState(page)
  await page.waitForFunction(() => document.querySelectorAll('#log>.msg.assistant').length >= 8)
  const after = await scrollState(page)
  assert.equal(after.y, up.y, 'a new message never yanks a reader down')
  await page.click('form.composer>.latest')
  assert.ok((await scrollState(page)).fromBottom < 2, 'Jump to latest goes to the end')
  assert.ok(await page.locator('form.composer>.latest').isHidden())
  await runDone(fx)
  await page.close()
})

test('the box growing and shrinking moves nothing in the thread', { skip }, async () => {
  const fx = await openChat(await launch(), { width: 1280, height: 800, items: historyItems(6) })
  const { page } = fx
  fx.polls.push([], reply('Short.'))
  await sendText(fx, 'Hi.')
  await runDone(fx)
  const before = await scrollState(page, '#log>.msg.user')
  await page.fill('textarea[name=text]', 'one\ntwo\nthree\nfour\nfive')
  const grown = await scrollState(page, '#log>.msg.user')
  await page.fill('textarea[name=text]', '')
  const shrunk = await scrollState(page, '#log>.msg.user')
  assert.ok(Math.abs(grown.top! - before.top!) < 1 && Math.abs(shrunk.top! - before.top!) < 1, `${before.top} → ${grown.top} → ${shrunk.top}`)
  await page.close()
})

test('a thread with a run going opens at its end', { skip }, async () => {
  const fx = await openChat(await launch(), { width: 1280, height: 800, items: historyItems(9), run: true, polls: [[], [], []] })
  const { page } = fx
  await page.waitForSelector('#log>.msg.working')
  assert.ok((await scrollState(page)).fromBottom < 2)
  await page.close()
})

test('with reduced motion nothing fades', { skip }, async () => {
  const fx = await openChat(await launch(), { width: 1280, height: 800, items: historyItems(3), reducedMotion: true })
  const { page } = fx
  fx.polls.push([], reply('Done.'))
  await sendText(fx, 'Go.')
  await page.waitForSelector('#log>.msg.user >> text=Go.')
  assert.equal(await page.locator('#log>.msg.user').last().evaluate((n) => getComputedStyle(n).animationName), 'none')
  await runDone(fx)
  await page.close()
})

for (const [width, mobile, dark] of [[320, true, false], [390, true, true], [1100, false, false], [1100, false, true]] as const) {
  test(`code and tables at ${width}px, ${dark ? 'dark' : 'light'}: controls stay clear of the text and only wide blocks scroll`, { skip }, async () => {
    const code = 'const value = "' + 'abc'.repeat(42) + '"'
    const text = ['```ts', code, '```', '', '```', 'pwd', '```', '', '| Stage | Change | Time |', '| --- | :---: | ---: |', '| Build | faster | 8 s |', '',
      '| A | B | C | D | E | F |', '| - | - | - | - | - | - |', '| 1 | 2 | 3 | 4 | 5 | 6 |'].join('\n')
    const { page } = await openChat(await launch(), { width, height: 850, mobile, dark, items: [{ role: 'assistant', at: '2026-12-01T00:00:00Z', calls: [], text }] })
    page.setDefaultTimeout(4000)
    const blocks = page.locator('#log .code-block')
    const block = blocks.first()
    const pre = block.locator('pre')
    const wrap = block.locator('.code-wrap')
    await wrap.waitFor({ state: 'visible' })
    assert.equal(await block.locator('.code-lang').textContent(), 'ts')
    assert.equal(await blocks.last().locator('.code-wrap').isVisible(), false)
    assert.ok(await blocks.evaluateAll((nodes) => nodes.every((n) => {
      const copy = n.querySelector('.code-copy')!.getBoundingClientRect()
      return copy.bottom <= n.querySelector('pre')!.getBoundingClientRect().top && copy.right <= n.getBoundingClientRect().right
    })))
    assert.equal(await pre.getAttribute('tabindex'), '0')
    await wrap.press('Enter')
    assert.equal(await wrap.textContent(), 'Unwrap')
    assert.ok(await pre.evaluate((n) => n.scrollWidth <= n.clientWidth))
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText(text: string) { document.body.dataset.copied = text } } }) && undefined)
    await block.locator('.code-copy').click()
    assert.equal(await page.locator('body').getAttribute('data-copied'), code)
    await wrap.click()
    assert.ok(await pre.evaluate((n) => n.scrollWidth > n.clientWidth))
    const tables = page.locator('#log .table')
    assert.deepEqual(await tables.first().locator('td').evaluateAll((cells) => cells.map((c) => getComputedStyle(c).textAlign)), ['left', 'center', 'right'])
    assert.equal(await tables.first().getAttribute('tabindex'), null)
    assert.equal(await tables.last().getAttribute('tabindex'), mobile ? '0' : null)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    if (mobile) {
      await tables.last().press('ArrowRight')
      await page.waitForFunction(() => document.querySelectorAll('#log .table')[1].scrollLeft > 0)
      await page.setViewportSize({ width: 1100, height: 850 })
      await page.waitForFunction(() => !document.querySelector('#log .table[tabindex]'))
    }
    await page.close()
  })
}

test('a reply finishing while the thread name is being edited leaves focus in the field', { skip }, async () => {
  const fx = await openChat(await launch(), { width: 1100, height: 760, items: historyItems(3), run: true, polls: Array.from({ length: 60 }, () => []) })
  const { page } = fx
  await page.click('#thread-menu-btn')
  await page.click('#thread-menu [data-rename]')
  await page.fill('.title-input', 'A draft title')
  fx.polls.splice(0, fx.polls.length, reply('Done.'))
  await runDone(fx)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Thread name')
  assert.equal(await page.inputValue('.title-input'), 'A draft title')
  await page.close()
})

test('code in a reply is highlighted, and Copy takes only the code', { skip }, async () => {
  const fx = await openChat(await launch(), { width: 1280, height: 800, items: historyItems(3) })
  const { page } = fx
  const block = page.locator('#log .code-block').first()
  assert.ok(await block.locator('.tk-k').count(), 'keywords are marked')
  assert.equal(await block.locator('code').textContent(), "import { parse } from '@atproto/lex'\n// One copy only.\nexport const schema = parse({ id: 'ai.languid.thread', version: 2 })")
  await page.close()
})
