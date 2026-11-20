// The welcome flow an owner with no agents sees at `/`: pick a first job, name the agent on its card,
// then a waking page that moves on to the chat. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_JOBS, firstJobPrompt, isFirstJob, wakingEnd, wakingStart, welcomePage } from '../src/web.ts'

test('step one offers every first job and something else, with the ready-made name on the card', () => {
  const html = welcomePage({ step: 'job', name: 'fern', model: 'Inkling 2 Small', credit: 5 }).body.toString()
  for (const [k, j] of Object.entries(FIRST_JOBS)) {
    assert.match(html, new RegExp(`href="/\\?job=${k}"`))
    assert.ok(html.includes(j.title))
  }
  assert.match(html, /name="job" value="other"/)
  assert.match(html, /Pick a first job\./)
  assert.match(html, /<span class="nm">Fern<\/span>/)
  assert.match(html, /\$5\.00 credit/)
  assert.ok(!html.includes('<aside class="app-nav"'), 'no sidebar')
})

test('step two names the agent on the card and posts the job', () => {
  const html = welcomePage({ step: 'meet', name: 'fern', job: 'plan' }).body.toString()
  assert.match(html, /action="\/agents\/new"/)
  assert.match(html, /name="job" value="plan"/)
  assert.match(html, /name="name"[^>]*value="fern"/)
  assert.match(html, /Name your agent\./)
  const other = welcomePage({ step: 'meet', name: 'fern', job: 'other', task: 'Sort my <inbox>' }).body.toString()
  assert.match(other, /name="task" value="Sort my &#60;inbox&#62;"/)
  // "Something else" with nothing typed stays on step one.
  assert.match(welcomePage({ step: 'meet', name: 'fern', job: 'other', task: ' ' }).body.toString(), /Pick a first job/)
})

test('a job becomes the first message', () => {
  assert.equal(firstJobPrompt('plan'), FIRST_JOBS.plan.prompt)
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
