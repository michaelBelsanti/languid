// The welcome page an owner with no agents sees at `/`: where the agent lives (a new account named already), Start,
// then a waking page that moves on to the chat. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_JOBS, firstJobFromText, firstJobPrompt, handleFromName, handleShapeOk, isFirstJob, wakingEnd, wakingStart, welcomePage } from '../src/web.ts'

test('the welcome page is one step: where the agent lives, each choice showing the agent it makes', () => {
  const base = { name: '', suggestions: ['Fern', 'Wren', 'Moss'], domain: '.languid.ai' }
  const page = welcomePage({ ...base, selfHandle: 'void.comind.network', linkOffer: true })
  const html = page.body.toString()
  assert.ok(!html.includes('<aside class="app-nav"'), 'no sidebar')
  // The rail: Sign in done, Agent now. No First message step, and no credit line.
  assert.match(html, /<ol class="wl-rail" aria-label="Steps"><li class="done">.*?Sign in<\/li><li class="now" aria-current="step"><span class="dot"><\/span>Agent<\/li><\/ol>/)
  assert.ok(!/First message|textarea|wl-idea|credit|runs on/.test(html))
  assert.match(html, /<h1 id="wl-ask">Where does your agent live\?<\/h1>/)
  // The handle is never shown big under the question, and never capitalized.
  assert.ok(!html.includes('wl-own') && !html.includes('Void.comind.network'))
  // One form straight to Start: it makes the agent and sends a hello.
  assert.match(html, /<form method="post" action="\/agents\/new" class="wl-body wl-name"><input type="hidden" name="job" value="hello"><div class="wl-q">/)
  assert.match(html, /<button>Start <kbd aria-hidden="true">↵<\/kbd><\/button>/)
  // Three cards, their own account first, picked and recommended; a new account on Languid second.
  assert.deepEqual([...html.matchAll(/name="where" value="(\w+)"/g)].map((m) => m[1]), ['self', 'new', 'existing'])
  assert.match(html, /<input type="radio" name="where" value="new"><span class="ring" aria-hidden="true"><\/span><b>New account<\/b><\/label>/)
  assert.equal(html.match(/Recommended/g)?.length, 1)
  assert.match(html, /id="agent-name" name="name"[^>]*value="Fern"/)
  assert.match(html, /<p class="wl-hd"><input id="agent-handle" name="handle"[^>]*value="fern"[^>]*><span>\.languid\.ai<\/span><\/p>/)
  assert.match(html, /<a class="wl-shuffle" href="\/\?name=Wren" data-names="Fern,Wren,Moss">Another name<\/a>/)
  // Their own account: the agent is "You", at their handle.
  assert.match(html, /<input type="radio" name="where" value="self" checked><span class="ring" aria-hidden="true"><\/span><b>Your account<\/b><span class="k-tag">Recommended<\/span><\/label><div class="wl-res"><div class="wl-who">You<\/div><p class="wl-hd">void\.comind\.network<\/p>/)
  // Another account: its handle, typed in the card.
  assert.match(html, /<b>Another account<\/b><\/label><div class="wl-res"><p class="wl-hd"><input class="wide" id="agent-account" name="account"[^>]*placeholder="handle\.example\.com"/)
  assert.ok(!/Spaces|atproto|Use my own account|Languid hosts it|Use an account I own/.test(html), 'no jargon, no old labels')
  assert.match(html, /<script src="\/welcome\.js\?v=[0-9a-f]{10}" defer><\/script>/)
  assert.match(String(page.headers['content-security-policy']), /script-src 'self'; connect-src 'self'/)
  // A choice comes back picked; another account keeps its handle.
  assert.match(welcomePage({ ...base, selfHandle: 'void.comind.network', where: 'new' }).body.toString(), /value="new" checked>/)
  // Without their own account on offer, the new account is picked and recommended.
  assert.match(welcomePage({ ...base, linkOffer: true }).body.toString(), /value="new" checked><span class="ring" aria-hidden="true"><\/span><b>New account<\/b><span class="k-tag">Recommended<\/span>/)
  const mine = welcomePage({ ...base, linkOffer: true, where: 'existing', account: 'helper.example.com' }).body.toString()
  assert.match(mine, /name="where" value="existing" checked>/)
  assert.match(mine, /name="account"[^>]*value="helper\.example\.com"/)
  // Only a new account on offer: no choice, just the name.
  const lone = welcomePage(base).body.toString()
  assert.match(lone, /<h1 id="wl-ask">Name your agent\.<\/h1><div class="wl-accts one"><div class="wl-acct" data-where="new"><input type="hidden" name="where" value="new">/)
  assert.ok(!lone.includes('type="radio"') && !lone.includes('Recommended'))
  // A typed name keeps its case; the handle is its slug unless they edited it.
  const typed = welcomePage({ name: 'Basil Bot' }).body.toString()
  assert.match(typed, /name="name"[^>]*value="Basil Bot"/)
  assert.match(typed, /name="handle"[^>]*value="basil-bot"/)
  assert.match(welcomePage({ name: 'Basil Bot', handle: 'herb' }).body.toString(), /name="handle"[^>]*value="herb"/)
  // An older link's job (or "Something else" words) goes along as the first message.
  assert.match(welcomePage({ name: '', job: 'plan' }).body.toString(), /<input type="hidden" name="job" value="plan"><div/)
  assert.match(welcomePage({ name: '', job: 'other', task: 'Sort my <inbox>' }).body.toString(), /<input type="hidden" name="job" value="other"><input type="hidden" name="task" value="Sort my &#60;inbox&#62;">/)
})

test('the box becomes the first message: empty is a hello, an idea is its job, anything else as typed', () => {
  assert.deepEqual(firstJobFromText(''), { job: 'hello' })
  assert.deepEqual(firstJobFromText('   '), { job: 'hello' })
  assert.deepEqual(firstJobFromText(null), { job: 'hello' })
  assert.deepEqual(firstJobFromText('Work on my repo'), { job: 'code' })
  assert.deepEqual(firstJobFromText(' just say hello! '), { job: 'hello' })
  assert.deepEqual(firstJobFromText('Fix the flaky test in src/a.ts'), { job: 'other', task: 'Fix the flaky test in src/a.ts' })
  assert.equal(firstJobFromText('x'.repeat(900)).task?.length, 500)
})

test('a handle comes from the name', () => {
  assert.equal(handleFromName('Basil Bot'), 'basil-bot')
  assert.equal(handleFromName('  Zoë’s  Helper!! '), 'zoe-s-helper')
  assert.equal(handleFromName('42'), 'a-42')
  assert.equal(handleFromName('!!!'), '')
  assert.equal(handleFromName('a'.repeat(40)).length, 31)
  assert.ok(handleShapeOk('basil-bot') && !handleShapeOk('Basil') && !handleShapeOk('a--b') && !handleShapeOk('b-') && !handleShapeOk('1a') && !handleShapeOk('') && !handleShapeOk('ab') && handleShapeOk('abc'))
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
  const page = wakingStart('Fern') + wakingEnd('/agents/fern.languid.ai?thread=3abc')
  assert.match(page, /<h1>Fern<span class="wl-wake-sub">is waking up<\/span><\/h1>/)
  // A handle stays as it is: never capitalized.
  assert.match(wakingStart('void.comind.network'), /<h1>void<span class="dom">\.comind\.network<\/span><span class="wl-wake-sub">is waking up<\/span><\/h1>/)
  assert.match(wakingStart('<b>.x'), /&#60;b&#62;<span class="dom">\.x<\/span>/)
  assert.match(page, /<meta http-equiv="refresh" content="0;url=\/agents\/fern\.languid\.ai\?thread=3abc">/)
  assert.ok(!page.includes('<script'))
})
