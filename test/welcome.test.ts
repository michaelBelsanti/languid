// The welcome flow an owner with no agents sees at `/`: pick a first job, name the agent on its card,
// then a waking page that moves on to the chat. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_JOBS, firstJobPrompt, handleFromName, handleShapeOk, isFirstJob, wakingEnd, wakingStart, welcomePage } from '../src/web.ts'

test('step one offers every first job and something else, with an unnamed agent on the card', () => {
  const html = welcomePage({ step: 'job', name: '', model: 'Inkling 2 Small', credit: 5 }).body.toString()
  for (const [k, j] of Object.entries(FIRST_JOBS)) {
    assert.match(html, new RegExp(`href="/\\?job=${k}"`))
    assert.ok(html.includes(j.title))
  }
  assert.match(html, /name="job" value="other"/)
  assert.match(html, /Pick a first job\./)
  assert.match(html, /<span class="nm wl-unnamed">Your agent<\/span>/)
  assert.match(html, /\$5\.00 credit/)
  assert.ok(!html.includes('<aside class="app-nav"'), 'no sidebar')
  assert.ok(!html.includes('/welcome.js'), 'step one runs no script')
})

test('step two offers names to tap, an empty name, and the handle with its domain', () => {
  const page = welcomePage({ step: 'meet', name: '', job: 'plan', suggestions: ['Fern', 'Wren'], domain: '.languid.ai' })
  const html = page.body.toString()
  assert.match(html, /action="\/agents\/new"/)
  assert.match(html, /name="job" value="plan"/)
  assert.match(html, /Name your agent\./)
  assert.match(html, /Pick a name or type your own on the card\. Your agent’s handle comes from the name, and you can change it\./)
  assert.match(html, /<a class="wl-chip" data-name="Fern" href="\/\?job=plan&#38;name=Fern">Fern<\/a>/)
  assert.match(html, /data-name="Wren"/)
  assert.match(html, /id="agent-name" name="name"[^>]*value=""/)
  assert.match(html, /id="agent-handle" name="handle"[^>]*value=""/)
  assert.match(html, /<span>\.languid\.ai<\/span>/)
  assert.match(html, /<script src="\/welcome\.js\?v=[0-9a-f]{10}" defer><\/script>/)
  assert.match(String(page.headers['content-security-policy']), /script-src 'self'; connect-src 'self'/)
  // A typed name keeps its case on the card; the handle is its slug unless they edited it.
  const typed = welcomePage({ step: 'meet', name: 'Basil Bot', job: 'plan' }).body.toString()
  assert.match(typed, /name="name"[^>]*value="Basil Bot"/)
  assert.match(typed, /name="handle"[^>]*value="basil-bot"/)
  assert.match(welcomePage({ step: 'meet', name: 'Basil Bot', handle: 'herb', job: 'plan' }).body.toString(), /name="handle"[^>]*value="herb"/)
  const other = welcomePage({ step: 'meet', name: '', job: 'other', task: 'Sort my <inbox>', suggestions: ['Fern'] }).body.toString()
  assert.match(other, /name="task" value="Sort my &#60;inbox&#62;"/)
  assert.match(other, /href="\/\?job=other&#38;task=Sort%20my%20%3Cinbox%3E&#38;name=Fern"/)
  // "Something else" with nothing typed stays on step one.
  assert.match(welcomePage({ step: 'meet', name: '', job: 'other', task: ' ' }).body.toString(), /Pick a first job/)
})

test('a handle comes from the name', () => {
  assert.equal(handleFromName('Basil Bot'), 'basil-bot')
  assert.equal(handleFromName('  Zoë’s  Helper!! '), 'zoe-s-helper')
  assert.equal(handleFromName('42'), 'a-42')
  assert.equal(handleFromName('!!!'), '')
  assert.equal(handleFromName('a'.repeat(40)).length, 31)
  assert.ok(handleShapeOk('basil-bot') && !handleShapeOk('Basil') && !handleShapeOk('a--b') && !handleShapeOk('b-') && !handleShapeOk('1a') && !handleShapeOk(''))
})

test('a job becomes the first message', () => {
  assert.equal(firstJobPrompt('plan'), FIRST_JOBS.plan.prompt)
  // The agent has no files until a computer is connected: the repo job says so and asks for the steps first.
  assert.match(FIRST_JOBS.code.prompt, /can't see my files until I connect my computer/)
  assert.match(FIRST_JOBS.code.prompt, /exact steps to connect/)
  assert.match(welcomePage({ step: 'job', name: '', goal: 'learn', coder: true }).body.toString(), /<div class="wl-chips"><a class="wl-chip" href="\/\?job=code">/)
  assert.doesNotMatch(FIRST_JOBS.hello.prompt, /every|each (day|week|morning)|remind/i, 'a hello sets up no schedule')
  assert.equal(firstJobPrompt('other', '  Find me a recipe  '), 'Find me a recipe')
  assert.equal(firstJobPrompt('other', ' '), undefined)
  assert.ok(isFirstJob('habit') && !isFirstJob('write') && isFirstJob('other') && !isFirstJob('toString') && !isFirstJob(undefined))
})

test('the waking page names the agent and moves on without a script', () => {
  const page = wakingStart('fern') + wakingEnd('/agents/fern.languid.ai?thread=3abc')
  assert.match(page, /Fern is waking up/)
  assert.match(page, /<meta http-equiv="refresh" content="0;url=\/agents\/fern\.languid\.ai\?thread=3abc">/)
  assert.ok(!page.includes('<script'))
})
