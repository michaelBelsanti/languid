import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { openChat } from './chat-fixture.ts'

// CHROME=/path/to/chrome just test test/first-chat.test.ts
test('a first chat waits for Send, including after a starter, edit and reload', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  for (const [width, height] of [[320, 568], [393, 852], [1280, 800]]) {
    const { page, sends } = await openChat(browser, { width, height, items: [], firstChat: true, mobile: width < 500, dark: width === 393, csp: true })
    page.setDefaultTimeout(4000)
    const rows = page.locator('.starters button')
    const input = page.getByRole('textbox', { name: 'Message', exact: true })
    assert.equal(await input.inputValue(), '')
    assert.deepEqual(await rows.allTextContents(), [
      'Find something interesting in my Bluesky feed.',
      'Suggest three things you could help me with.',
      'Build me something small.',
    ])
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('#card')!.getBoundingClientRect().bottom <= innerHeight))
    const beforeTyping = (await input.boundingBox())!.y
    await input.fill('Hi')
    assert.equal((await input.boundingBox())!.y, beforeTyping, 'first keystroke does not move the composer')
    await input.fill('')
    for (let i = 0; i < 3; i++) {
      const row = rows.nth(i)
      const box = (await row.boundingBox())!
      assert.ok(box.height >= 44 && box.y >= 0 && box.y + box.height <= height)
      const text = await row.textContent()
      if (i === 1) await row.press('Enter')
      else await row.click()
      assert.equal(await input.inputValue(), text)
      assert.ok(await input.evaluate((el) => document.activeElement === el))
      assert.ok(await rows.first().isHidden())
      await input.fill('')
    }
    await rows.last().click()
    const edited = 'Build me something small. A metronome.'
    await input.fill(edited)
    await page.reload()
    assert.equal(await input.inputValue(), edited)
    assert.ok(await rows.first().isHidden())
    assert.deepEqual(sends, [])
    await page.locator('#composer button[type=submit]').click()
    await page.waitForURL('**/*?thread=t')
    assert.equal(sends.length, 1)
    assert.equal((sends[0] as { text: string }).text, edited)
    assert.equal(await rows.count(), 0)
    await page.close()
  }
  const { page, sends } = await openChat(browser, { width: 960, height: 700, items: [], firstChat: true, firstDraft: 'Sort my <inbox>' })
  const input = page.locator('#composer textarea')
  assert.equal(await input.inputValue(), 'Sort my <inbox>')
  await input.fill('My own words')
  await page.reload()
  assert.equal(await input.inputValue(), 'My own words', 'saved edits take priority over a legacy draft')
  assert.deepEqual(sends, [])
})
