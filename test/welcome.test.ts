// The welcome page an owner with no agents sees at `/`: meet the agent (named already), say what to do first, start,
// then a waking page that moves on to the chat. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_JOBS, firstJobFromText, firstJobPrompt, WELCOME_IDEAS, handleFromName, handleShapeOk, isFirstJob, wakingEnd, wakingStart, welcomePage } from '../src/web.ts'

test('the welcome page is one screen: a named agent, one optional box, three ideas and Start', () => {
  const page = welcomePage({ name: '', suggestions: ['Fern', 'Wren', 'Moss'], domain: '.languid.ai', model: 'Inkling 2 Small', credit: 5 })
  const html = page.body.toString()
  assert.ok(!html.includes('Pick a first job') && !html.includes('Name your agent'), 'no job picker, no naming step')
  assert.ok(!html.includes('<span class="wl-steps'), 'no step dots')
  assert.match(html, /<h1>Meet your agent\.<\/h1>/)
  assert.match(html, /action="\/agents\/new"/)
  assert.match(html, /name="job" value="hello"/)
  // The name starts filled in with the first free suggestion, so Start works with no typing.
  assert.match(html, /id="agent-name" name="name"[^>]*value="Fern"/)
  assert.match(html, /id="agent-handle" name="handle"[^>]*value="fern"/)
  assert.match(html, /<span>\.languid\.ai<\/span>/)
  // Another name: the next suggestion without a script, all of them with one.
  assert.match(html, /<a class="wl-shuffle" href="\/\?name=Wren" data-names="Fern,Wren,Moss">Another name<\/a>/)
  assert.ok(!html.includes('class="wl-chip'), 'no name chips')
  // One box for the first message, named after the agent, and three ideas that fill it.
  assert.match(html, /<label class="wl-ask" for="first-task">What should <span data-agent-name="your agent">Fern<\/span> do first\?<\/label>/)
  assert.match(html, /<textarea id="first-task" name="task" rows="3" maxlength="500" placeholder="[^"]+"><\/textarea>/)
  assert.deepEqual([...html.matchAll(/class="wl-idea" data-fill="([^"]+)"/g)].map((m) => m[1]), ['Just say hello', 'Compare options for me', 'Watch a project for me'])
  assert.equal([...html.matchAll(/<button(?! type="button")/g)].length, 2, 'Start (and Sign out) are the only submit buttons')
  assert.match(html, /\$5\.00 credit/)
  assert.ok(!html.includes('<aside class="app-nav"'), 'no sidebar')
  assert.ok(!html.includes('name="where"'), 'one place for the account: no choice')
  assert.match(html, /<script src="\/welcome\.js\?v=[0-9a-f]{10}" defer><\/script>/)
  assert.match(String(page.headers['content-security-policy']), /script-src 'self'; connect-src 'self'/)
  // A typed name keeps its case on the card; the handle is its slug unless they edited it.
  const typed = welcomePage({ name: 'Basil Bot' }).body.toString()
  assert.match(typed, /name="name"[^>]*value="Basil Bot"/)
  assert.match(typed, /name="handle"[^>]*value="basil-bot"/)
  assert.match(welcomePage({ name: 'Basil Bot', handle: 'herb' }).body.toString(), /name="handle"[^>]*value="herb"/)
  // An older link (or a turned-back Start) puts its job or words back in the box.
  assert.match(welcomePage({ name: '', job: 'plan' }).body.toString(), /name="task"[^>]*>Plan my week<\/textarea>/)
  assert.match(welcomePage({ name: '', job: 'other', task: 'Sort my <inbox>' }).body.toString(), /name="task"[^>]*>Sort my &#60;inbox&#62;<\/textarea>/)
  assert.match(welcomePage({ name: '', job: 'other', task: ' ' }).body.toString(), /name="task"[^>]*><\/textarea>/)
  // Their own account is a choice when sign-in can run it as an agent; a new account is the default.
  const own = welcomePage({ name: 'Fern', selfHandle: 'me.bsky.social' }).body.toString()
  assert.match(own, /<input type="radio" name="where" value="new" checked><span>New account on Languid<\/span>/)
  assert.match(own, /<input type="radio" name="where" value="self"><span>Your own account \(me\.bsky\.social\)<\/span>/)
  assert.ok(!own.includes('action="/agents/self"'), 'one form')
})

test('the box becomes the first message: empty is a hello, an idea is its job, anything else as typed', () => {
  assert.deepEqual(firstJobFromText(''), { job: 'hello' })
  assert.deepEqual(firstJobFromText('   '), { job: 'hello' })
  assert.deepEqual(firstJobFromText(null), { job: 'hello' })
  assert.deepEqual(firstJobFromText('Work on my repo'), { job: 'code' })
  assert.deepEqual(firstJobFromText(' just say hello! '), { job: 'hello' })
  assert.deepEqual(firstJobFromText('Fix the flaky test in src/a.ts'), { job: 'other', task: 'Fix the flaky test in src/a.ts' })
  assert.equal(firstJobFromText('x'.repeat(900)).task?.length, 500)
  for (const k of WELCOME_IDEAS) assert.ok(FIRST_JOBS[k], k)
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
