import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { APP_LIST, chatPage, messengerColumn, STYLE_CSS } from '../src/web.ts'

test('Messenger quiets only completed work and keeps actions accessible', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const at = '2026-12-16T12:00:00Z'
  const call = (id: string, isError = false) => ({ id, tool: 'grep', arguments: JSON.stringify({ call_intention: 'Check files' }), output: isError ? 'error' : 'ok', isError })
  const view = chatPage({ agent: 'void', handle: 'void.test', model: 'test/model', models: [], computers: [], threads: [], hidden: 0, items: [
    { role: 'user', text: 'check', at },
    { role: 'assistant', text: '', calls: [call('a'), call('b')], at },
    { role: 'assistant', text: 'More to check.', calls: [call('c', true)], at },
    { role: 'assistant', text: 'Finished.', calls: [], rkey: 'reply', at },
  ] })
  for (const hasTouch of [false, true]) {
    const page = await browser.newPage({ hasTouch })
    await page.setContent(String(view.body).replace(APP_LIST, () => messengerColumn([{ name: 'void', handle: 'void.test', label: 'Void' }], { current: 'void' })))
    await page.addStyleTag({ content: STYLE_CSS })
    const work = page.locator('#log>details.work')
    assert.equal(await work.first().locator('>summary .count:visible').textContent(), '2 steps')
    assert.equal(await work.first().locator('>summary .what').isVisible(), false)
    assert.equal(await work.last().locator('.fails').isVisible(), true)
    await work.first().locator('>summary').click()
    assert.equal(await work.first().locator('details.tool:visible').count(), 2)
    const copy = page.locator('#log>.feedback>[data-copy]')
    const opacity = () => copy.evaluate(el => getComputedStyle(el).opacity)
    assert.equal(await opacity(), hasTouch ? '1' : '0')
    await page.getByText('Finished.').hover()
    assert.equal(await opacity(), '1')
    await page.mouse.move(0, 0)
    await copy.focus()
    assert.equal(await opacity(), '1')
    await page.close()
  }
})
