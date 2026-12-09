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
