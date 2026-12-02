// The welcome page an owner with no agents sees at `/`: meet the agent (named already), say what to do first, start,
// then a waking page that moves on to the chat. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRST_JOBS, firstJobFromText, firstJobPrompt, WELCOME_IDEAS, handleFromName, handleShapeOk, isFirstJob, wakingEnd, wakingStart, welcomePage } from '../src/web.ts'

test('the welcome page is two short steps in one panel: a name, then an optional first message', () => {
  const base = { name: '', suggestions: ['Fern', 'Wren', 'Moss'], domain: '.languid.ai', model: 'Inkling 2 Small', credit: 5 }
  const page = welcomePage(base)
  const html = page.body.toString()
  assert.ok(!html.includes('Pick a first job') && !html.includes('class="wl-chip'), 'no job picker, no name chips')
  assert.ok(!html.includes('<aside class="app-nav"'), 'no sidebar')
  // The rail: Sign in done, Name now, First message to come; on a phone, "Step 1 of 2".
  assert.match(html, /<ol class="wl-rail" aria-label="Steps"><li class="done">.*?Sign in<\/li><li class="now" aria-current="step">.*?Name<\/li><li class="">.*?First message<\/li><\/ol>/)
  assert.match(html, /<p class="wl-count">Step 1 of 2<\/p>/)
  assert.match(html, /<h1>Meet your agent\.<\/h1>/)
  // Step one is a plain GET form to step two: the name starts filled in with the first free suggestion.
  assert.match(html, /<form method="get" action="\/" class="wl-body wl-name"><input type="hidden" name="s" value="first">/)
  assert.match(html, /id="agent-name" name="name"[^>]*value="Fern"/)
  assert.match(html, /id="agent-handle" name="handle"[^>]*value="fern"/)
  assert.match(html, /<span>\.languid\.ai<\/span>/)
  assert.match(html, /<a class="wl-shuffle" href="\/\?name=Wren" data-names="Fern,Wren,Moss">Another name<\/a>/)
  // Hosted by Languid, with no menu when there's nothing else to pick.
  assert.match(html, /<b>Hosted by Languid<\/b><span>Languid runs the account<\/span>/)
  assert.ok(!html.includes('<details class="wl-host-menu"'))
  assert.match(html, /<button>Next <kbd aria-hidden="true">↵<\/kbd><\/button>/)
  assert.match(html, /<script src="\/welcome\.js\?v=[0-9a-f]{10}" defer><\/script>/)
  assert.match(String(page.headers['content-security-policy']), /script-src 'self'; connect-src 'self'/)
  // Change: Languid hosts it (picked), an account they own, their own account.
  const all = welcomePage({ ...base, selfHandle: 'me.bsky.social', linkOffer: true }).body.toString()
  assert.match(all, /<details class="wl-host-menu"><summary>Change<\/summary>/)
  assert.match(all, /<input type="radio" name="where" value="new" checked><b>Languid hosts it<\/b>.*?<span>Nothing to set up\.<\/span>/)
  assert.match(all, /<input type="radio" name="where" value="existing"><b>Use an account I own<\/b>.*?<span>Sign in as an account on a server with Spaces support\.<\/span>/)
  assert.match(all, /<input type="radio" name="where" value="self"><b>Use my own account \(me\.bsky\.social\)<\/b>.*?<span>Your agent posts and acts as you\.<\/span>/)
  assert.match(all, /id="agent-account" name="account"/)
  // An owner whose own account is on another host sees the choices open on the page, with no Change menu.
  const open = welcomePage({ ...base, selfHandle: 'cameron.stream', linkOffer: true, upfront: true }).body.toString()
  assert.ok(!open.includes('<details class="wl-host-menu"') && !open.includes('<summary>Change'), 'no Change menu')
  assert.match(open, /<div class="wl-hosts" role="radiogroup" aria-label="Where your agent's account lives">/)
  assert.deepEqual([...open.matchAll(/name="where" value="(\w+)"/g)].map((m) => m[1]), ['new', 'self', 'existing'])
  assert.match(open, /<b>Use my own account \(cameron\.stream\)<\/b>/)
  assert.match(welcomePage({ ...base, selfHandle: 'cameron.stream', upfront: true, where: 'self' }).body.toString(), /value="self" checked>/)
  const mine = welcomePage({ ...base, linkOffer: true, where: 'existing', account: 'helper.example.com' }).body.toString()
  assert.match(mine, /name="where" value="existing" checked>/)
  assert.match(mine, /name="account"[^>]*value="helper\.example\.com"/)
  assert.match(mine, /<b>An account you own<\/b><span>You sign in to it when you press Start<\/span>/)
  // A typed name keeps its case; the handle is its slug unless they edited it.
  const typed = welcomePage({ name: 'Basil Bot' }).body.toString()
  assert.match(typed, /name="name"[^>]*value="Basil Bot"/)
  assert.match(typed, /name="handle"[^>]*value="basil-bot"/)
  assert.match(welcomePage({ name: 'Basil Bot', handle: 'herb' }).body.toString(), /name="handle"[^>]*value="herb"/)
  // Step two: the question names the agent, one optional box, three ideas, Back and Start.
  const first = welcomePage({ ...base, step: 'first', name: 'Basil Bot', handle: 'herb', task: 'Hi' }).body.toString()
  assert.match(first, /<li class="done">.*?Name<\/li><li class="now" aria-current="step">.*?First message/)
  assert.match(first, /Step 2 of 2/)
  assert.match(first, /<form method="post" action="\/agents\/new" class="wl-body wl-start"><input type="hidden" name="job" value="hello"><input type="hidden" name="name" value="Basil Bot"><input type="hidden" name="handle" value="herb">/)
  assert.match(first, /<h1><label for="first-task">What should Basil Bot do first\?<\/label><\/h1>/)
  assert.match(first, /<textarea id="first-task" name="task" rows="3" maxlength="500" placeholder="[^"]+" autofocus>Hi<\/textarea>/)
  assert.deepEqual([...first.matchAll(/class="wl-idea" data-fill="([^"]+)"/g)].map((m) => m[1]), ['Just say hello', 'Compare options for me', 'Watch a project for me'])
  assert.match(first, /<a href="\/\?name=Basil\+Bot&#38;handle=herb&#38;task=Hi">Back<\/a><button>Start/)
  assert.match(first, /Basil Bot runs on Inkling 2 Small, paid from your \$5\.00 credit\./)
  // Their own account: the question names it, and the choice goes along.
  const own = welcomePage({ ...base, step: 'first', where: 'self', selfHandle: 'me.bsky.social' }).body.toString()
  assert.match(own, /What should me\.bsky\.social do first\?/)
  assert.match(own, /<input type="hidden" name="where" value="self">/)
  // An older link (or a turned-back Start) puts its job or words back in the box.
  assert.match(welcomePage({ name: '', step: 'first', job: 'plan' }).body.toString(), /name="task"[^>]*>Plan my week<\/textarea>/)
  assert.match(welcomePage({ name: '', step: 'first', job: 'other', task: 'Sort my <inbox>' }).body.toString(), /name="task"[^>]*>Sort my &#60;inbox&#62;<\/textarea>/)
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
