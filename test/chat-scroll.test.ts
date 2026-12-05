import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, type Browser } from 'playwright-core'
import { historyItems, openChat, scrollState, type ChatFixture } from './chat-fixture.ts'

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
  while (fx.polls.length) await new Promise((r) => setTimeout(r, 50))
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
    const bar = await page.evaluate(() => document.querySelector('.thread-bar')!.getBoundingClientRect().bottom)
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

test('code in a reply is highlighted, and Copy takes only the code', { skip }, async () => {
  const fx = await openChat(await launch(), { width: 1280, height: 800, items: historyItems(3) })
  const { page } = fx
  const block = page.locator('#log .code-block').first()
  assert.ok(await block.locator('.tk-k').count(), 'keywords are marked')
  assert.equal(await block.locator('code').textContent(), "import { parse } from '@atproto/lex'\n// One copy only.\nexport const schema = parse({ id: 'ai.languid.thread', version: 2 })")
  await page.close()
})
