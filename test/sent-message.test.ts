import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { APP_NAV, CHAT_JS, chatPage, NAV_NEST, sentHtml, sentPlace, type ChatView } from '../src/web.ts'

test('a sent message says where it went: Discord or Telegram and the place, or just Sent', () => {
  assert.equal(sentPlace('Sent on Discord in #general.'), 'Discord · #general')
  assert.equal(sentPlace('Sent on Discord.'), 'Discord')
  assert.equal(sentPlace('Sent on Telegram in your direct messages.'), 'Telegram · your direct messages')
  assert.equal(sentPlace('Sent on Telegram in Launch crew.'), 'Telegram · Launch crew')
  // Results from before they said where.
  assert.equal(sentPlace('sent'), 'Sent')
  assert.equal(sentPlace('sent to #ops'), 'Discord · #ops')
  assert.equal(sentPlace('sent to your owner on Telegram'), 'Telegram · your direct messages')
  const call = { id: 'c1', tool: 'send_message', arguments: JSON.stringify({ text: 'Hi <there>', to: '#general' }), output: 'Sent on Discord in #general.' }
  assert.match(sentHtml(call), /<div class="sent-msg" data-id="c1"><p class="sent-to"><svg[^]*<span>Discord · #general<\/span><\/p><div class="msg assistant">Hi &#60;there&#62;<\/div><\/div>/)
  assert.equal(sentHtml({ ...call, isError: true, output: 'not sent: no bot' }), '', 'a failed send shows only its call')
  assert.equal(sentHtml({ ...call, output: undefined }), '', 'nor one still running')
  assert.equal(sentHtml({ ...call, tool: 'bash' }), '')
})

test('the thread shows sent messages as replies after the fold, on load and as they arrive', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = '2026-11-28T00:00:00Z'
  const first = { id: 's1', tool: 'send_message', arguments: JSON.stringify({ text: 'First **reply**' }), output: 'Sent on Discord in #general.' }
  const view: ChatView = {
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 't', threads: [],
    items: [{ role: 'user', text: 'hello', at: now }, { role: 'assistant', text: '', at: now, calls: [first] }], hidden: 0,
    run: { id: 'r', since: 0, approvals: [] },
  }
  const page = await browser.newPage({ viewport: { width: 800, height: 900 }, reducedMotion: 'reduce' })
  const pageErrors: Error[] = []
  page.on('pageerror', (err) => pageErrors.push(err))
  const events: object[] = []
  await page.route('http://chat.test/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/agents/scout') {
      const body = String(chatPage(view).body).replace(APP_NAV, '')
      return route.fulfill({ contentType: 'text/html', body: body.slice(0, body.indexOf(NAV_NEST[0])) + body.slice(body.indexOf(NAV_NEST[1]) + NAV_NEST[1].length) })
    }
    if (url.pathname === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    if (url.pathname === '/agents/scout/runs/r') return route.fulfill({ json: { events: events.slice(Number(url.searchParams.get('since'))), next: events.length, status: 'running' } })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://chat.test/agents/scout?thread=t')
  const order = () => page.evaluate(() => [...document.querySelectorAll('#log>*')].map((n) => n.className.split(' ')[0] + (n.matches('.sent-msg') ? ':' + n.querySelector('.sent-to')!.textContent + ':' + n.querySelector('.msg')!.textContent : '')))
  assert.deepEqual(await order(), ['msg', 'work', 'sent-msg:Discord · #general:First reply'], 'rendered as a reply, Markdown and all, after the fold')
  assert.equal(await page.locator('.sent-msg strong').textContent(), 'reply')

  const second = { id: 's2', tool: 'send_message', arguments: JSON.stringify({ text: 'Second one' }) }
  events.push({ type: 'tool_call', ...second }, { type: 'tool_result', id: 's2', tool: 'send_message', output: 'Sent on Telegram in your direct messages.', isError: false })
  await page.locator('.sent-msg[data-id=s2]').waitFor()
  events.push({ type: 'text', text: 'Notes to self' }, { type: 'tool_call', id: 'r3', tool: 'read', arguments: '{"path":"a"}' })
  await page.locator('details.tool[data-id=r3]').waitFor({ state: 'attached' })
  assert.deepEqual(await order(), ['msg', 'work', 'sent-msg:Discord · #general:First reply', 'sent-msg:Telegram · your direct messages:Second one'],
    'a later call takes what was said into the fold, and leaves the sent messages where they are')
  events.push({ type: 'tool_call', id: 'bad', tool: 'send_message', arguments: '{"text":"nope"}' }, { type: 'tool_result', id: 'bad', tool: 'send_message', output: 'not sent: no bot', isError: true })
  await page.locator('details.tool[data-id=bad].err').waitFor({ state: 'attached' })
  assert.equal(await page.locator('.sent-msg').count(), 2, 'a failed send shows no reply')
  assert.deepEqual(pageErrors, [])
})
