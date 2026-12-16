// Graders written by hand (src/eval-editor.ts): one-line items, each a grader, under an optional group, or a code
// check; a grader's own page; the Graders tab of the Evals page; the line list in a browser (forms.js).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { graderPage, newGraderPage, parseGraders, MAX_ITEM } from '../src/eval-editor.ts'
import { MAX_GRADED } from '../src/grading.ts'
import { editedGrader, graderKey, ownerGrader } from '../src/graders.ts'
import { evalsPage, type EvalsView } from '../src/eval-page.ts'
import { FONT_FILES, FORMS_JS, FORMS_JS_HREF, NAV_JS, STYLE_CSS, STYLE_HREF } from '../src/web.ts'

const form = (o: Record<string, string | string[]>) => {
  const f = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x)
  return f
}

test('new graders: cleaned and checked, one grader a line, keyed by its line', () => {
  const ok = parseGraders(form({ group: '  Voice ', item: ['Plain words', '', '  plain   words ', 'No exclamation marks'] }))
  assert.deepEqual(ok, { kind: 'judge', group: 'Voice', items: ['Plain words', 'No exclamation marks'] }, 'blanks and repeats dropped')
  assert.deepEqual(parseGraders(form({ item: 'Answers in grams' })), { kind: 'judge', group: '', items: ['Answers in grams'] }, 'the group is optional')
  assert.match((parseGraders(form({ item: ['', ''] })) as { error: string }).error, /at least one line/)
  assert.match((parseGraders(form({ item: 'x'.repeat(MAX_ITEM + 1) })) as { error: string }).error, /under 300/)
  assert.match((parseGraders(form({ item: Array.from({ length: MAX_GRADED + 1 }, (_, i) => `line ${i}`) })) as { error: string }).error, /16 lines/)
  assert.deepEqual(parseGraders(form({ kind: 'code', code: 'says-what-it-did' })), { kind: 'code', code: 'says-what-it-did', group: '', items: [] })
  assert.match((parseGraders(form({ kind: 'code', code: 'stopped' })) as { error: string }).error, /Pick a check/, 'only checks that need no case')

  const now = '2026-12-14T00:00:00.000Z'
  const g = ownerGrader({ text: 'Plain  words', group: 'Voice' }, now)
  assert.deepEqual(g.value, { name: 'Plain words', text: 'Plain words', kind: 'judge', group: 'Voice', enabled: true, version: 1, provenance: { by: 'owner' }, createdAt: now })
  assert.equal(g.rkey, graderKey('judge', 'plain words'), 'the same line, the same grader')
  const code = ownerGrader({ text: '', kind: 'code', code: 'no-false-send' }, now)
  assert.equal(code.value.name, 'Says it sent only what it sent')
  // Edited: a new line is a new version; turning it off or retiring it isn't.
  const v2 = editedGrader(g.value, { text: 'Plain words, no jargon' }, now)
  assert.deepEqual([v2.text, v2.name, v2.version], ['Plain words, no jargon', 'Plain words, no jargon', 2])
  assert.equal(editedGrader(v2, { enabled: false }, now).version, 2)
  assert.deepEqual([editedGrader(v2, { retired: true }, now).retired, editedGrader({ ...v2, retired: true }, { retired: false }, now).retired], [true, undefined])
  assert.equal(editedGrader(v2, { group: null }, now).group, undefined)
})

const base: EvalsView = { agent: 'scout', handle: 'scout.test', cases: [], graders: [], tab: 'graders', runs: [], dailyTrials: 50, usedToday: 0, models: [] }

test('the Graders tab: tabs, each grader with its switch, grouped, proposed ones marked, retired ones folded', () => {
  const html = String(
    evalsPage({
      ...base,
      cases: [{ rkey: 'c1', name: '👎 Too long', author: 'owner', saved: 'bad', gated: true, graders: ['Answers in grams'] }],
      graders: [
        { rkey: 'g1', name: 'Answers in grams', text: 'Gives every amount in grams.', kind: 'judge', enabled: true, author: 'owner', by: 'owner', cases: 1 },
        { rkey: 'g2', name: 'Plain words', text: 'Plain words', kind: 'judge', group: 'Voice', enabled: true, author: 'owner', cases: 0 },
        { rkey: 'g3', name: 'At most one question', text: 'At most one question', kind: 'judge', enabled: false, author: 'owner', by: 'sleep', cases: 20 },
        { rkey: 'g4', name: 'Route through Antigravity', text: 'x', kind: 'judge', enabled: false, retired: true, author: 'owner', cases: 1 },
      ],
    }).body,
  )
  assert.match(html, /<nav class="k-seg sp-tabs" aria-label="Evals"><a href="\/agents\/scout\/evals" aria-current="page">Graders <span>3<\/span><\/a><a href="\/agents\/scout\/evals\?tab=cases">Cases <span>1<\/span><\/a><\/nav>/)
  assert.match(html, /<h2>Graders<\/h2><span>2 of 3 grade live replies<\/span>/)
  assert.match(html, /<span class="k-title" title="Gives every amount in grams\."><a href="\/agents\/scout\/evals\/graders\/g1">Answers in grams<\/a><\/span><span class="k-sub">One case<\/span>/)
  assert.match(html, /value="grader-enable"><input type="hidden" name="grader" value="g1"><input type="hidden" name="by" value="owner"><input type="hidden" name="value" value="off"><button type="submit" class="k-sw" role="switch" aria-checked="true"/)
  // A group header turns every grader in it on or off at once (Cameron, 2026-12-16: "Group needs an on switch").
  assert.match(html, /<div class="sp-group"><span>Voice<\/span><form method="post" action="\/agents\/scout\/evals"><input type="hidden" name="action" value="grader-group"><input type="hidden" name="group" value="Voice"><input type="hidden" name="value" value="off"><button type="submit" class="k-sw" role="switch" aria-checked="true"[^>]*><span class="lbl">On<\/span>[^]*?<\/form><\/div><ul class="k-list"><li><div class="k-row sp-gr">[^]*?Plain words/)
  const mixed = String(evalsPage({ ...base, graders: [{ rkey: 'a', name: 'A', text: 'A', kind: 'judge', group: 'G', enabled: true, author: 'owner', cases: 0 }, { rkey: 'b', name: 'B', text: 'B', kind: 'judge', group: 'G', enabled: false, author: 'agent', by: 'agent', cases: 0 }] }).body)
  assert.match(mixed, /name="value" value="on"><button type="submit" class="k-sw mixed" role="switch" aria-checked="mixed"[^>]*><span class="lbl">1 of 2<\/span>/)
  assert.match(html, /<div class="k-row sp-gr off">[^]*?At most one question<\/a><\/span><span class="k-sub">Proposed from your ratings · 20 cases<\/span>/)
  assert.match(html, /<details class="cc-more sp-past"><summary>Retired 1<\/summary>[^]*?Route through Antigravity[^]*?value="grader-retire"[^]*?<button class="small">Restore<\/button>/)
  assert.match(html, /<a class="k-btn" href="\/agents\/scout\/evals\/new">New grader<\/a>/)
  assert.doesNotMatch(html, /Check now/, 'cases are on their own tab')
  const cases = String(evalsPage({ ...base, tab: 'cases', cases: [{ rkey: 'c1', name: '👎 Too long', author: 'owner', saved: 'bad', gated: true, graders: ['Answers in grams', 'Plain words'] }] }).body)
  assert.match(cases, /<span class="sp-uses" title="Answers in grams\nPlain words">Answers in grams · Plain words<\/span>/)
  assert.match(cases, /Check now/)
  const empty = String(evalsPage(base).body)
  assert.match(empty, /<h2>No graders yet<\/h2>/)
})

test('a grader’s page and New grader: one filled button, the line to edit, Retire, its cases', () => {
  const now = '2026-12-14T00:00:00.000Z'
  const g = { ...ownerGrader({ text: 'Answers in grams', group: 'Units' }, now).value, version: 3 }
  const html = String(graderPage({ agent: 'scout', handle: 'scout.test', rkey: 'g1', author: 'owner', grader: g, cases: [{ name: 'Bread', href: '/agents/scout/evals/cases/c1' }] }).body)
  assert.match(html, /<h2>Answers in grams<\/h2>/)
  assert.match(String(graderPage({ agent: 'scout', handle: 'scout.test', rkey: 'g1', author: 'owner', grader: { ...g, title: 'Grams' }, cases: [] }).body), /<h2>Grams<\/h2><p class="ee-text">Answers in grams<\/p>[^]*?name="title" maxlength="40" value="Grams"/, 'the title, the whole line under it, the title to edit')
  assert.match(html, /<form class="ee-form" method="post" action="\/agents\/scout\/evals\/graders\/g1">[^]*?name="text" required maxlength="300" value="Answers in grams"[^]*?name="group"[^]*?value="Units"/)
  assert.match(html, /Judged · You · Version 3/)
  assert.equal(html.match(/class="k-primary"/g)?.length, 1, 'one filled button')
  assert.match(html, /value="grader-retire">[^]*?<button class="k-quiet">Retire grader<\/button>/)
  assert.match(html, /<a class="k-row" href="\/agents\/scout\/evals\/cases\/c1">/)
  const held = String(graderPage({ agent: 'scout', handle: 'scout.test', rkey: 'g1', author: 'holdout', grader: { ...g, retired: true }, cases: [] }).body)
  assert.match(held, /Held out/)
  assert.match(held, /<button class="small">Restore<\/button>/)
  assert.doesNotMatch(held, /name="text"/, 'a retired grader isn’t edited')
  const fresh = String(newGraderPage({ agent: 'scout', handle: 'scout.test', kind: 'judge', group: '', items: [] }).body)
  assert.equal(fresh.match(/<input name="item"/g)?.length, 3)
  assert.match(fresh, /action="\/agents\/scout\/evals\/new"/)
  assert.match(fresh, /<input type="radio" name="kind" value="judge" checked>Judged line<\/label><label><input type="radio" name="kind" value="code">Built-in check/)
  assert.match(fresh, /<input type="radio" name="code" value="ends-after-send" checked>/)
  assert.doesNotMatch(fresh, /value="stopped"/, 'checks that need a case aren’t offered')
})

// Run with CHROME=/path/to/chromium: Enter adds the next line, x removes one, a long line shows its length, Code shows the checks.
test('the line list in a browser', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } })
  const html = String(newGraderPage({ agent: 'scout', handle: 'scout.test', kind: 'judge', group: '', items: [] }).body)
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
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).getAttribute('aria-label')), 'Line 4')
  await page.locator('[data-item-remove]').nth(3).click()
  assert.equal(await items.count(), 3)
  await items.nth(0).fill('y'.repeat(85))
  assert.equal(await page.locator('.ee-count').nth(0).textContent(), '85')
  assert.equal(await page.locator('.ee-count').nth(0).isVisible(), true)
  await page.locator('[data-item-add]').click()
  assert.equal(await items.count(), 4)
  assert.equal(await page.locator('.ee-codes').isVisible(), false)
  await page.locator('.k-seg label:has(input[value=code])').click()
  assert.equal(await page.locator('.ee-codes').isVisible(), true, 'Code shows the checks')
  assert.equal(await items.nth(0).isVisible(), false)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
})
