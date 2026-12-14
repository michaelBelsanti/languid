// Evals written by hand (src/eval-editor.ts): a name and one-line items, saved as a grading-only eval case, graded item
// by item, never run as a trial; the editor page and its item list (forms.js).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { evalEditorPage, evalItems, gradingCase, parseEval, rubricOf, MAX_ITEM } from '../src/eval-editor.ts'
import { gradeQuestions, gradingOnly, MAX_GRADED } from '../src/grading.ts'
import { evalsPage } from '../src/eval-page.ts'
import { FONT_FILES, FORMS_JS, FORMS_JS_HREF, NAV_JS, STYLE_CSS, STYLE_HREF } from '../src/web.ts'

const form = (o: Record<string, string | string[]>) => {
  const f = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x)
  return f
}

test('a hand-written eval: cleaned, checked, saved as a grading-only case, read back the same', () => {
  const ok = parseEval(form({ name: '  Voice ', item: ['Plain words', '', '  plain   words ', 'No exclamation marks'] }))
  assert.deepEqual(ok, { name: 'Voice', items: ['Plain words', 'No exclamation marks'] }, 'blanks and repeats dropped')
  assert.deepEqual(parseEval(form({ name: '', item: 'x' })), { error: 'Give it a name.', name: '', items: ['x'] })
  assert.match((parseEval(form({ name: 'A', item: ['', ''] })) as { error: string }).error, /at least one item/)
  assert.match((parseEval(form({ name: 'A', item: 'x'.repeat(MAX_ITEM + 1) })) as { error: string }).error, /under 300/)
  assert.match((parseEval(form({ name: 'A', item: Array.from({ length: MAX_GRADED + 1 }, (_, i) => `item ${i}`) })) as { error: string }).error, /16 items/)

  const rec = gradingCase(ok as { name: string; items: string[] }, '2026-12-14T00:00:00.000Z') as { name: string; tags: string[]; steps: { turns?: string[]; checks: { description: string; grader: { $type: string; rubric: string } }[] }[] }
  assert.deepEqual(rec.tags, ['grading'])
  assert.equal(rec.steps[0].turns, undefined, 'no message to start from')
  assert.equal(rec.steps[0].checks[0].grader.$type, 'ai.languid.eval.defs#judgeCheck')
  assert.equal(rec.steps[0].checks[0].grader.rubric, '- Plain words\n- No exclamation marks')
  assert.equal(rubricOf(['Just one']), 'Just one')
  assert.ok(gradingOnly(rec))
  assert.ok(!gradingOnly({ steps: [{ turns: ['hi'] }] }))
  assert.deepEqual(evalItems(rec), { name: 'Voice', items: ['Plain words', 'No exclamation marks'] })

  // Graded item by item under its name; one item, the eval's name is the line.
  const { questions } = gradeQuestions([{ id: 'items', description: 'Voice', rubric: rec.steps[0].checks[0].grader.rubric }, { id: 'items', description: 'Answers in grams', rubric: 'Gives amounts in grams' }])
  assert.deepEqual(questions.map((q) => [q.title, q.item]), [['Voice', 'Plain words'], ['Voice', 'No exclamation marks'], ['Answers in grams', undefined]])
})

test('the editor page and the Evals list: one filled button, items one per line, a Grading tag and New eval', () => {
  const html = String(evalEditorPage({ agent: 'scout', handle: 'scout.test', rkey: 'r1', name: 'Voice', items: ['Plain words', 'x'.repeat(90)] }).body)
  assert.match(html, /<form class="ee-form" method="post" action="\/agents\/scout\/evals\/r1\/edit">/)
  assert.equal(html.match(/<input name="item"/g)?.length, 3, 'the items and one empty line')
  assert.match(html, /<span class="ee-count">90<\/span>/, 'a long line shows its length')
  assert.match(html, /<span class="ee-count" hidden>11<\/span>/)
  assert.equal(html.match(/class="k-primary"/g)?.length, 1, 'one filled button')
  assert.match(html, /Delete eval/)
  const fresh = String(evalEditorPage({ agent: 'scout', handle: 'scout.test', name: '', items: [] }).body)
  assert.equal(fresh.match(/<input name="item"/g)?.length, 3)
  assert.match(fresh, /action="\/agents\/scout\/evals\/new"/)
  assert.doesNotMatch(fresh, /Delete eval/)

  const list = String(evalsPage({ agent: 'scout', handle: 'scout.test', cases: [{ rkey: 'r1', name: 'Voice', author: 'owner', gated: true, grading: true }], runs: [], dailyTrials: 50, usedToday: 0, models: [] }).body)
  assert.match(list, /<a class="k-row" href="\/agents\/scout\/evals\/r1\/edit">[^]*?<span class="k-tag">Grading<\/span>/)
  assert.match(list, /<a class="k-btn" href="\/agents\/scout\/evals\/new">New eval<\/a>/)
  assert.doesNotMatch(list, /Check now/, 'nothing to check: hand-written evals only grade replies')
})

// Run with CHROME=/path/to/chromium: Enter adds the next line, x removes one, a long line shows its length.
test('the item list in a browser', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } })
  const html = String(evalEditorPage({ agent: 'scout', handle: 'scout.test', name: '', items: [] }).body)
  await page.route('http://evals.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/agents/scout/evals/new') return route.fulfill({ contentType: 'text/html', body: html })
    if (path === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (path === FORMS_JS_HREF.split('?')[0] || path === '/forms.js') return route.fulfill({ contentType: 'text/javascript', body: FORMS_JS })
    if (path === '/nav.js') return route.fulfill({ contentType: 'text/javascript', body: NAV_JS })
    const font = FONT_FILES[path]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    return route.fulfill({ status: 404, body: '' })
  })
  await page.goto('http://evals.test/agents/scout/evals/new')
  const items = page.locator('input[name=item]')
  await items.nth(2).fill('Third')
  await items.nth(2).press('Enter')
  assert.equal(await items.count(), 4, 'Enter on the last line adds one')
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).getAttribute('aria-label')), 'Item 4')
  await page.locator('[data-item-remove]').nth(3).click()
  assert.equal(await items.count(), 3)
  await items.nth(0).fill('y'.repeat(85))
  assert.equal(await page.locator('.ee-count').nth(0).textContent(), '85')
  assert.equal(await page.locator('.ee-count').nth(0).isVisible(), true)
  await page.locator('[data-item-add]').click()
  assert.equal(await items.count(), 4)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
})
