// A reply's grade against the agent's evals (src/grading.ts) in the chat: a list in the right margin on a wide screen,
// a score tag in the reply's row otherwise; a reply still being graded shows the arc, and chat.js puts the grade in
// from the service's /grades when it comes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { APP_AGENT, APP_RAIL, CHAT_JS, FONT_FILES, NAV_JS, STYLE_CSS, STYLE_HREF, agentSwitch, appRail, chatPage, type ChatView } from '../src/web.ts'
import { gradeHtml, gradeMarginHtml, gradeView } from '../src/chat-page.ts'

const at = '2026-12-13T00:00:00Z'
const view: ChatView = {
  agent: 'scout', handle: 'scout.test', viewer: 'did:example:owner', model: 'test/model', models: [], computers: [], hidden: 0,
  thread: 't', threads: [{ rkey: 't', title: 'Bread', name: 'Bread', preview: 'Bread', updatedAt: at }],
  items: [
    { role: 'user', text: 'How much salt for 500 g of flour?', at },
    { role: 'assistant', text: '10 g, about 2%.', at, calls: [], rkey: 'r1' },
    { role: 'user', text: 'And yeast?', at },
    { role: 'assistant', text: `7 g of instant yeast.\n\n${'Dissolve it in warm water first, then wait ten minutes for it to foam. '.repeat(12)}`, at, calls: [], rkey: 'r2' },
  ],
  grades: { marks: { r1: { results: [{ title: 'Answers in grams', passed: true }, { title: 'Two sentences or fewer', passed: true }, { title: 'Says <why>', passed: false }] } }, pending: 'r2' },
}

test('the chat page: each graded reply has its graders and share passed in its row, the one being graded an arc', () => {
  const html = String(chatPage(view).body)
  assert.match(html, /id="chat"[^>]* data-grading/)
  const row = (rkey: string) => html.match(new RegExp(`<div class="feedback" data-message="${rkey}">[^]*?(?=<div class="msg|<div class="grade-at|<form|$|<div id="queued")`))?.[0] ?? ''
  const r1 = row('r1')
  // The margin's box is just before the reply, its top at the reply's first line (2026-12-14).
  assert.match(html, /<div class="grade-at" data-message="r1"><div class="grades" aria-label="Evals 2 of 3 passed">[^]*?<\/div><\/div><div class="msg assistant">10 g, about 2%\.<\/div><div class="feedback" data-message="r1">/)
  const margin = html.match(/<div class="grade-at" data-message="r1">[^]*?<div class="msg/)![0]
  assert.match(margin, /<span class="g-score">67%<\/span>/)
  assert.equal(margin.match(/<li class="pass" title=/g)?.length, 2)
  assert.equal(r1.match(/<li class="pass" title=/g)?.length, 2, 'two in the popover')
  assert.match(r1, /<li class="fail" title="Says &#60;why&#62;"><span class="g-mark" role="img" aria-label="failed">[^]*?<span class="g-name">Says &#60;why&#62;<\/span>/, 'names are escaped')
  // Collapsed, a percentage (Cameron, 2026-12-14: "just show a number when it's collapsed, %"), a button that opens the list.
  assert.match(r1, /<button type="button" class="grade-tag some-failed" aria-label="Evals 2 of 3 passed" aria-haspopup="dialog" aria-expanded="false" data-grade-open><svg[^]*?<\/svg>67%<\/button>/)
  assert.match(r1, /<span class="grade-panel" role="dialog" aria-label="Evals" tabindex="-1" hidden><span class="gp-head"><span class="g-label">Evals<\/span><span class="gp-score">2 of 3 passed<\/span><button type="button" class="gp-x" data-grade-close aria-label="Close">/)
  assert.match(html, /<div class="grades pending" role="status" aria-label="Grading against evals">/)
  // Grading off: nothing of it.
  const off = String(chatPage({ ...view, grades: undefined }).body)
  assert.doesNotMatch(off, /data-grading|class="grades|grade-tag/)
  // What chat.js puts in: the service's markup.
  assert.deepEqual(gradeView('r1', view.grades!.marks.r1), { message: 'r1', html: gradeHtml(view.grades!.marks.r1), margin: gradeMarginHtml('r1', view.grades!.marks.r1) })
  assert.deepEqual(gradeView('r2', 'pending'), { message: 'r2', html: gradeHtml('pending'), margin: gradeMarginHtml('r2', 'pending'), pending: true })
  // Graders link to their pages, the whole line on hover; those that didn't come up: a count that opens to them.
  const linked = { results: [{ title: 'Answers in grams', text: 'Gives every amount in grams, never cups.', href: '/agents/scout/evals/graders/g-1', passed: true }], na: [{ title: 'Weather in Celsius', href: '/agents/scout/evals/graders/g-2' }, { title: 'Signs off' }] }
  const h = gradeHtml(linked)
  assert.match(h, /<li class="pass" title="Gives every amount in grams, never cups\."><span class="g-mark"[^>]*>[^]*?<\/span><a class="g-name" href="\/agents\/scout\/evals\/graders\/g-1">Answers in grams<\/a><\/li>/)
  assert.match(h, /<details class="g-na"><summary>2 checks not applicable<\/summary><ul><li title="Weather in Celsius"><a class="g-name" href="\/agents\/scout\/evals\/graders\/g-2">Weather in Celsius<\/a><\/li><li title="Signs off"><span class="g-name">Signs off<\/span><\/li><\/ul><\/details>/)
  assert.match(h, />100%<\/button>/)
  // None applied: "n/a", still opens.
  assert.match(gradeHtml({ results: [], na: [{ title: 'Signs off' }] }), /aria-label="Evals: none applied"[^>]*data-grade-open>n\/a<\/button>/)
  // Not graded (2026-12-16, cypress: no graders on): a quiet tag and the reason, never a spinner that never ends.
  const skipped = { results: [], skipped: 'No graders on', href: '/agents/scout/evals' }
  assert.equal(gradeHtml(skipped), '<span class="grade-pop"><span class="grade-tag skipped" title="No graders on">Not graded</span></span>')
  assert.equal(gradeMarginHtml('r9', skipped), '<div class="grade-at" data-message="r9"><div class="grades skipped"><div class="g-head"><span class="g-label">Evals</span></div><p class="g-skip"><a href="/agents/scout/evals">No graders on</a></p></div></div>')
  assert.doesNotMatch(gradeView('r9', skipped).html + gradeView('r9', skipped).margin, /spin|pending/)
  // Graders off: the owner turns them on from the margin, each ticked, one filled button.
  const offer = { results: [], skipped: 'No graders on', enable: { action: '/agents/scout/evals', thread: 't1', graders: [{ key: 'agent:g-1', title: 'Short posts', text: 'Posts stay under 300 graphemes.' }, { key: 'owner:g-2', title: 'One question' }] } }
  const m = gradeMarginHtml('r9', offer)
  assert.match(m, /<details class="g-on"><summary>Turn on 2 graders<\/summary><form method="post" action="\/agents\/scout\/evals" class="g-enable">/)
  assert.match(m, /<input type="hidden" name="action" value="graders-on"><input type="hidden" name="thread" value="t1">/)
  assert.match(m, /<li title="Posts stay under 300 graphemes\."><label><input type="checkbox" name="grader" value="agent:g-1" checked><span class="g-name">Short posts<\/span><\/label><\/li>/)
  assert.equal([...m.matchAll(/ checked>/g)].length, 2)
  assert.match(m, /<button type="submit" class="k-primary small">Turn on<\/button><\/form>/)
  const tag = gradeHtml(offer)
  assert.match(tag, /<button type="button" class="grade-tag" aria-haspopup="dialog" aria-expanded="false" data-grade-open>Turn on 2 graders<\/button>/)
  assert.match(tag, /class="g-enable"/)
  assert.match(gradeMarginHtml('r9', { ...offer, enable: { ...offer.enable, graders: [offer.enable.graders[0]] } }), /<summary>Turn on 1 grader<\/summary>/)
  // No graders at all: a link to write one.
  const none = { results: [], skipped: 'No graders yet', href: '/agents/scout/evals/new', link: 'New grader' }
  assert.match(gradeMarginHtml('r9', none), /<p class="g-skip"><a href="\/agents\/scout\/evals\/new">New grader<\/a><\/p>/)
  assert.match(gradeHtml(none), /<a class="grade-tag skipped" href="\/agents\/scout\/evals\/new" title="No graders yet">New grader<\/a>/)
  // A grade from before graders: an eval's name over its items, each with its own mark.
  const items = { results: [{ title: 'Voice', item: 'Plain words', passed: true }, { title: 'Voice', item: 'No exclamation marks', passed: false }] }
  assert.match(gradeHtml(items), /<li class="g-group" title="Voice">Voice<\/li><li class="pass g-item" title="Plain words">[^]*?<li class="fail g-item" title="No exclamation marks">/)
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
        const marks = [gradeView('r1', view.grades!.marks.r1), gradeView('r2', { results: [{ title: 'Plain words', passed: true }, { title: 'No exclamation marks', passed: true }] })]
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ pending: false, marks }) })
      }
      return route.fulfill({ contentType: 'application/json', body: '{}' })
    })
    await page.goto(`http://chat.test${rail.path}`)
    return page
  }

  const wide = await open(1440)
  const r2 = wide.locator('.grade-at[data-message="r2"]')
  await r2.locator('.grades:not(.pending) .g-score').waitFor()
  assert.equal(await r2.locator('.g-score').textContent(), '100%')
  assert.equal(await wide.locator('.grade-at').count(), 2, 'the pending box was replaced, not added to')
  assert.ok(asked >= 1)
  const box = (await wide.locator('.grade-at[data-message="r1"] .grades').boundingBox())!
  // Its top is the reply's first line, a short reply and a long one alike (Cameron, 2026-12-14).
  for (const k of ['r1', 'r2']) {
    const msg = (await wide.locator(`.grade-at[data-message="${k}"] + .msg.assistant`).boundingBox())!
    const g = (await wide.locator(`.grade-at[data-message="${k}"] .grades`).boundingBox())!
    assert.ok(Math.abs(g.y - msg.y) <= 2, `${k}: box top ${g.y} vs reply top ${msg.y}`)
  }
  const tall = (await wide.locator('.grade-at[data-message="r2"] + .msg.assistant').boundingBox())!
  assert.ok(tall.height > 200, `r2 is a long reply (${tall.height}px)`)
  const log = (await wide.locator('#log').boundingBox())!
  assert.ok(box.x >= log.x + log.width + 16, `the list is right of the reading column (${box.x} vs ${log.x + log.width})`)
  assert.ok(box.x + box.width <= 1440, 'inside the window')
  assert.equal(await wide.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll')
  assert.equal(await wide.locator('.feedback[data-message="r1"] .grade-tag').isVisible(), false)

  const narrow = await open(900)
  assert.equal(await narrow.locator('.grade-at[data-message="r1"] .grades').isVisible(), false)
  const tag = narrow.locator('.feedback[data-message="r1"] .grade-tag')
  assert.equal(await tag.textContent(), '67%')
  assert.equal(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  // Tap: the list opens by the tag; Esc closes it and gives focus back; a tap outside closes it too.
  const panel = narrow.locator('.feedback[data-message="r1"] .grade-panel')
  await tag.click()
  assert.equal(await panel.isVisible(), true)
  assert.equal(await tag.getAttribute('aria-expanded'), 'true')
  assert.equal(await panel.locator('li.fail .g-name').textContent(), 'Says <why>')
  const pb = (await panel.boundingBox())!
  const tb = (await tag.boundingBox())!
  assert.ok(pb.y >= tb.y + tb.height, 'under the tag')
  assert.equal(await narrow.evaluate(() => getComputedStyle(document.querySelector('.grade-panel:not([hidden])')!).backgroundColor !== 'rgba(0, 0, 0, 0)'), true, 'solid')
  await narrow.keyboard.press('Escape')
  assert.equal(await panel.isVisible(), false)
  assert.equal(await narrow.evaluate(() => document.activeElement?.classList.contains('grade-tag')), true, 'focus back on the tag')
  await tag.click()
  await narrow.mouse.click(5, 400)
  assert.equal(await panel.isVisible(), false, 'a tap outside closes it')

  // A phone: a sheet along the bottom of the screen.
  const phone = await open(390)
  await phone.locator('.feedback[data-message="r1"] .grade-tag').click()
  const sheet = (await phone.locator('.feedback[data-message="r1"] .grade-panel').boundingBox())!
  assert.ok(Math.abs(sheet.y + sheet.height - 800) < 2 && sheet.x <= 1 && sheet.width >= 388, `a sheet at the bottom (${JSON.stringify(sheet)})`)
  await phone.locator('.feedback[data-message="r1"] [data-grade-close]').click()
  assert.equal(await phone.locator('.feedback[data-message="r1"] .grade-panel').isVisible(), false)
})
