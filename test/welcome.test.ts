// The welcome page an owner with no agents sees at `/`: name the agent on its card and start,
// then a waking page that moves on to the chat. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_JOBS, firstJobPrompt, handleFromName, handleShapeOk, isFirstJob, wakingEnd, wakingStart, welcomePage } from '../src/web.ts'

test('the welcome page is one step: name the agent and start, with a hello as the first message', () => {
  const page = welcomePage({ name: '', suggestions: ['Fern', 'Wren'], domain: '.languid.ai', model: 'Inkling 2 Small', credit: 5 })
  const html = page.body.toString()
  assert.ok(!html.includes('Pick a first job'), 'no job to pick')
  assert.ok(!html.includes('<span class="wl-steps"'), 'no step dots')
  assert.match(html, /action="\/agents\/new"/)
  assert.match(html, /name="job" value="hello"/)
  assert.match(html, /Name your agent\./)
  assert.match(html, /Press Start and your agent says hello\./)
  assert.match(html, /<a class="wl-chip" data-name="Fern" href="\/\?name=Fern">Fern<\/a>/)
  assert.match(html, /data-name="Wren"/)
  assert.match(html, /id="agent-name" name="name"[^>]*value=""/)
  assert.match(html, /id="agent-handle" name="handle"[^>]*value=""/)
  assert.match(html, /<span>\.languid\.ai<\/span>/)
  assert.match(html, /\$5\.00 credit/)
  assert.ok(!html.includes('First job'))
  assert.ok(!html.includes('<aside class="app-nav"'), 'no sidebar')
  assert.match(html, /<script src="\/welcome\.js\?v=[0-9a-f]{10}" defer><\/script>/)
  assert.match(String(page.headers['content-security-policy']), /script-src 'self'; connect-src 'self'/)
  // A typed name keeps its case on the card; the handle is its slug unless they edited it.
  const typed = welcomePage({ name: 'Basil Bot' }).body.toString()
  assert.match(typed, /name="name"[^>]*value="Basil Bot"/)
  assert.match(typed, /name="handle"[^>]*value="basil-bot"/)
  assert.match(welcomePage({ name: 'Basil Bot', handle: 'herb' }).body.toString(), /name="handle"[^>]*value="herb"/)
  // An older link that named a job keeps it as the first message.
  const plan = welcomePage({ name: '', job: 'plan', suggestions: ['Fern'] }).body.toString()
  assert.match(plan, /name="job" value="plan"/)
  assert.match(plan, /href="\/\?job=plan&#38;name=Fern"/)
  const other = welcomePage({ name: '', job: 'other', task: 'Sort my <inbox>', suggestions: ['Fern'] }).body.toString()
  assert.match(other, /name="task" value="Sort my &#60;inbox&#62;"/)
  assert.match(other, /href="\/\?job=other&#38;task=Sort%20my%20%3Cinbox%3E&#38;name=Fern"/)
  // "Something else" with nothing typed is a hello.
  assert.match(welcomePage({ name: '', job: 'other', task: ' ' }).body.toString(), /name="job" value="hello"/)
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
