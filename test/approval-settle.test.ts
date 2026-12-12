// An approval card goes as soon as the owner's answer is saved, not only when the run's decision event
// arrives: when the stream has stopped (a restart, a run already over) that event never comes, and the card
// sat there with its buttons greyed out. Run with CHROME=/path/to/chromium.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, type Browser } from 'playwright-core'
import { historyItems, openChat } from './chat-fixture.ts'

const skip = !process.env.CHROME
let browser: Browser
test.after(() => browser?.close())

test('Allow removes the card and notes the answer on the call, with no decision event', { skip }, async () => {
  browser ??= await chromium.launch({ executablePath: process.env.CHROME })
  const fx = await openChat(browser, { width: 1280, height: 800, items: historyItems(2) })
  const { page } = fx
  // The call and its question, then a run that never says it was decided.
  fx.polls.push(
    [{ type: 'tool_call', id: 'c1', tool: 'bash', arguments: '{"command":"touch x"}' }, { type: 'approval', id: 'c1', tool: 'bash', arguments: '{"command":"touch x"}', computer: 'box' }],
    ...Array.from({ length: 200 }, () => []),
  )
  await page.fill('textarea[name=text]', 'Make the file.')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#log .approval[data-id=c1] button.yes')
  await page.click('#log .approval[data-id=c1] button.yes')
  await page.waitForSelector('#log .approval[data-id=c1]', { state: 'detached', timeout: 3000 })
  assert.deepEqual(fx.answers, [{ id: 'c1', approved: true }])
  assert.match((await page.locator('#log details.tool[data-id=c1] .tool-name').textContent()) ?? '', /you allowed/)
  await page.close()
})

for (const [key, approved] of [['Escape', false], ['Control+Enter', true], ['Meta+Enter', true]] as const) {
  test(`${key} answers the question in chat but never from a menu, dialog or title field`, { skip }, async () => {
    browser ??= await chromium.launch({ executablePath: process.env.CHROME })
    const call = { id: 'a1', tool: 'bash', arguments: '{"command":"pwd"}', computer: 'box' }
    const fx = await openChat(browser, {
      width: 1100, height: 760, items: historyItems(2), run: true,
      polls: [[{ type: 'tool_call', ...call }, { type: 'approval', ...call }], ...Array.from({ length: 80 }, () => [])],
    })
    const { page } = fx
    page.setDefaultTimeout(4000)
    const question = '#log .approval[data-id=a1]'
    await page.waitForSelector(question + ' .yes')
    await page.click('#thread-menu-btn')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#thread-menu', { state: 'hidden' })
    await page.click('#thread-menu-btn')
    await page.click('#thread-menu [data-rename]')
    await page.keyboard.press(key)
    if (key !== 'Escape') await page.keyboard.press('Escape')
    await page.waitForSelector('.title-input', { state: 'detached' })
    await page.evaluate(() => document.body.appendChild(document.createElement('dialog')).showModal())
    await page.keyboard.press(key)
    await page.evaluate(() => document.querySelector('dialog[open]')?.remove())
    const input = page.locator('textarea[name=text]')
    await input.fill('Unsent draft')
    await page.keyboard.press('Escape')
    assert.deepEqual(fx.answers, [])
    assert.ok(await page.locator(question + ' .yes').isEnabled())
    await input.fill('')
    await input.press(key)
    await page.waitForSelector(question, { state: 'detached' })
    assert.deepEqual(fx.answers, [{ id: 'a1', approved }])
    await page.close()
  })
}
