// A reply's grade against the agent's evals (src/grading.ts) in the chat: a list in the right margin on a wide screen,
// a score tag in the reply's row otherwise; a reply still being graded shows the arc, and chat.js puts the grade in
// from the service's /grades when it comes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { APP_AGENT, APP_RAIL, CHAT_JS, FONT_FILES, NAV_JS, STYLE_CSS, STYLE_HREF, agentSwitch, appRail, chatPage, type ChatView } from '../src/web.ts'
import { gradeHtml, gradeView } from '../src/chat-page.ts'

const at = '2026-12-13T00:00:00Z'
const view: ChatView = {
  agent: 'scout', handle: 'scout.test', viewer: 'did:example:owner', model: 'test/model', models: [], computers: [], hidden: 0,
  thread: 't', threads: [{ rkey: 't', title: 'Bread', name: 'Bread', preview: 'Bread', updatedAt: at }],
  items: [
    { role: 'user', text: 'How much salt for 500 g of flour?', at },
    { role: 'assistant', text: '10 g, about 2%.', at, calls: [], rkey: 'r1' },
    { role: 'user', text: 'And yeast?', at },
    { role: 'assistant', text: '7 g of instant yeast.', at, calls: [], rkey: 'r2' },
  ],
  grades: { marks: { r1: { results: [{ title: 'Answers in grams', passed: true }, { title: 'Two sentences or fewer', passed: true }, { title: 'Says <why>', passed: false }] } }, pending: 'r2' },
}

test('the chat page: each graded reply has its evals and score in its row, the one being graded an arc', () => {
  const html = String(chatPage(view).body)
  assert.match(html, /id="chat"[^>]* data-grading/)
  const row = (rkey: string) => html.match(new RegExp(`<div class="feedback" data-message="${rkey}">[^]*?</div>(?=<div class="msg|<form|$|</div><div id="queued")`))?.[0] ?? ''
  const r1 = row('r1')
  assert.match(r1, /<div class="grades" aria-label="Evals 2\/3">/)
  assert.match(r1, /<span class="g-score">2\/3<\/span>/)
  assert.equal(r1.match(/<li class="pass" title=/g)?.length, 2)
  assert.match(r1, /<li class="fail" title="Says &#60;why&#62;"><span class="g-mark" role="img" aria-label="failed">[^]*?<span class="g-name">Says &#60;why&#62;<\/span>/, 'titles are escaped')
  assert.match(r1, /<span class="grade-tag some-failed" title="Failed: Says &#60;why&#62;">/)
  assert.match(html, /<div class="grades pending" role="status" aria-label="Grading against evals">/)
  // Grading off: nothing of it.
  const off = String(chatPage({ ...view, grades: undefined }).body)
  assert.doesNotMatch(off, /data-grading|class="grades|grade-tag/)
  // What chat.js draws from: the same score and titles.
  assert.deepEqual(gradeView('r1', view.grades!.marks.r1), {
    message: 'r1', score: '2/3', failed: true, tagTitle: 'Failed: Says <why>',
    rows: [{ text: 'Answers in grams', passed: true }, { text: 'Two sentences or fewer', passed: true }, { text: 'Says <why>', passed: false }],
  })
  // An eval graded item by item: its name over its items, each with its own mark; the score counts items.
  const items = { results: [{ title: 'Voice', item: 'Plain words', passed: true }, { title: 'Voice', item: 'No exclamation marks', passed: false }, { title: 'Answers in grams', passed: true }], na: ['Weather in Celsius', 'Voice: Signs off'] }
  assert.deepEqual(gradeView('r3', items), {
    message: 'r3', score: '2/3', failed: true, tagTitle: 'Failed: Voice: No exclamation marks\nNot applicable: Weather in Celsius; Voice: Signs off', na: '2 checks not applicable', naTitle: 'Not applicable: Weather in Celsius; Voice: Signs off',
    rows: [{ text: 'Voice', group: true }, { text: 'Plain words', passed: true, item: true }, { text: 'No exclamation marks', passed: false, item: true }, { text: 'Answers in grams', passed: true }],
  })
  assert.match(gradeHtml(items), /<li class="g-group" title="Voice">Voice<\/li><li class="pass g-item" title="Plain words">[^]*?<li class="fail g-item" title="No exclamation marks">/, 'one line each, the whole text on hover')
  assert.match(gradeHtml(items), /<\/ul><span class="g-na" title="Not applicable: Weather in Celsius; Voice: Signs off">2 checks not applicable<\/span><\/div>/, 'evals that didn\'t come up: a count, out of the score')
  assert.deepEqual(gradeView('r2', 'pending'), { message: 'r2', pending: true })
})

// Run with CHROME=/path/to/chromium: the real page, styles and chat.js.
test('wide: the list sits in the right margin; narrower: the tag; the pending reply fills in from /grades', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const rail = { path: '/agents/scout', agents: [{ name: 'scout', handle: view.handle }], handle: 'owner.test' }
  const html = String(chatPage(view).body).replace(APP_RAIL, () => appRail(rail)).replace(APP_AGENT, () => agentSwitch(rail))
  let asked = 0
  const open = async (width: number) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } })
    page.setDefaultTimeout(6000)
    await page.route('http://chat.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === rail.path) return route.fulfill({ contentType: 'text/html', body: html })
      if (path === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
      if (path === '/chat.js' || path === '/nav.js') return route.fulfill({ contentType: 'text/javascript', body: path === '/chat.js' ? CHAT_JS : NAV_JS })
      const font = FONT_FILES[path]
      if (font) return route.fulfill({ contentType: font.type, body: font.data })
      if (path === '/agents/scout/grades') {
        asked++
        const marks = [gradeView('r1', view.grades!.marks.r1), gradeView('r2', { results: [{ title: 'Voice', item: 'Plain words', passed: true }, { title: 'Voice', item: 'No exclamation marks', passed: true }] })]
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ pending: false, marks }) })
      }
      return route.fulfill({ contentType: 'application/json', body: '{}' })
    })
    await page.goto(`http://chat.test${rail.path}`)
    return page
  }

  const wide = await open(1440)
  const r2 = wide.locator('.feedback[data-message="r2"]')
  await r2.locator('.grades:not(.pending) .g-score').waitFor()
  assert.equal(await r2.locator('.g-score').textContent(), '2/2')
  assert.ok(asked >= 1)
  const box = (await wide.locator('.feedback[data-message="r1"] .grades').boundingBox())!
  const log = (await wide.locator('#log').boundingBox())!
  assert.ok(box.x >= log.x + log.width + 16, `the list is right of the reading column (${box.x} vs ${log.x + log.width})`)
  assert.ok(box.x + box.width <= 1440, 'inside the window')
  assert.equal(await wide.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll')
  assert.equal(await wide.locator('.feedback[data-message="r1"] .grade-tag').isVisible(), false)

  const narrow = await open(900)
  assert.equal(await narrow.locator('.feedback[data-message="r1"] .grades').isVisible(), false)
  assert.equal(await narrow.locator('.feedback[data-message="r1"] .grade-tag').textContent(), 'Evals 2/3')
  assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
})
