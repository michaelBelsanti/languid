// Getting to know you (ai.languid.owner.profile): the record, what agents' owner blocks say, the flow's screens, Settings,
// what the answers steer, and that agents can't write it. No dev stack needed.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { Lexicons } from '@atproto/lexicon'
import { decide, DEFAULT_POLICY, parsePolicy } from '../src/policy.ts'
import { aboutAnswers, aboutSettled, PACE_APPROVAL, ownerProfileMemory, ownerProfileSummary, parseOwnerProfile, withOwnerAnswers } from '../src/records.ts'
import { staticSuggestions } from '../src/home-suggest.ts'
import { aboutYouPage } from '../src/about-you-page.ts'
import { signupPage } from '../src/web.ts'
import { aboutFlowPage, aboutStateFrom, type AboutState, type AboutStep } from '../src/about-page.ts'

const t = '2026-11-18T21:00:00.000Z'

test('the lexicon takes what Getting to know you saves, and old Personal/Work records', () => {
  const lex = new Lexicons([JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../lexicons/ai.languid.owner.profile.json'), 'utf8'))])
  lex.assertValidRecord('ai.languid.owner.profile', { $type: 'ai.languid.owner.profile', goal: 'biz', picks: ['Running it'], text: 'A bakery', tech: 'plain', pace: 'go', more: 'I’m Larry.', createdAt: t, updatedAt: t })
  lex.assertValidRecord('ai.languid.owner.profile', { $type: 'ai.languid.owner.profile', skippedAt: t, createdAt: t, updatedAt: t })
  lex.assertValidRecord('ai.languid.owner.profile', { $type: 'ai.languid.owner.profile', use: 'work', work: 'other', workOther: 'Nursing', createdAt: t, updatedAt: t })
})

test('old Personal/Work answers map onto the new questions', () => {
  assert.deepEqual(aboutAnswers({ use: 'personal', createdAt: t, updatedAt: t }), { goal: 'home', picks: [] })
  assert.deepEqual(aboutAnswers({ use: 'work', work: 'design', createdAt: t, updatedAt: t }), { goal: 'job', picks: ['Design'] })
  assert.deepEqual(aboutAnswers({ use: 'work', work: 'engineering', createdAt: t, updatedAt: t }), { goal: 'job', picks: ['Engineering'], tech: 'full' })
  assert.deepEqual(aboutAnswers({ use: 'work', work: 'other', workOther: 'Nursing', createdAt: t, updatedAt: t }), { goal: 'job', picks: ['Something else'], text: 'Nursing' })
  assert.equal(aboutAnswers({ skippedAt: t, createdAt: t, updatedAt: t }), undefined)
  assert.equal(aboutSettled({ skippedAt: t, createdAt: t, updatedAt: t }), true)
  assert.equal(aboutSettled({ use: 'personal', createdAt: t, updatedAt: t }), true)
  assert.equal(aboutSettled(null), false)
})

test("the owner block says what they told Languid, in the agent's voice, with language rules from the technical answer", () => {
  const biz = ownerProfileMemory({ goal: 'biz', picks: ['Running it'], text: 'A two-person bakery in Portland', tech: 'plain', pace: 'go', more: 'I’m Larry.', createdAt: t, updatedAt: t })
  assert.equal(
    biz,
    'What my owner told Languid about themselves:\n- They want help first with a business or side project.\n- Their project is at the “running it” stage.\n- In their words: “A two-person bakery in Portland”\n- I use plain, everyday words. I avoid jargon, and I explain any technical step simply, as I go.\n- I get on with things and report back when I’m done.\n- They added: I’m Larry.',
  )
  assert.match(ownerProfileMemory({ goal: 'job', picks: ['Engineering', 'Product'], tech: 'full', pace: 'ask', createdAt: t, updatedAt: t }), /They work in engineering, product\.\n- I can be fully technical[^\n]*\n- I check in before doing anything big\./)
  assert.match(ownerProfileMemory({ goal: 'home', picks: ['Money'], tech: 'some', createdAt: t, updatedAt: t }), /At home, they'd like help with money\.\n- Some technical language is fine\. I explain a new term the first time I use it\./)
  assert.match(ownerProfileMemory({ goal: 'learn', picks: ['A language'], text: 'Japanese', createdAt: t, updatedAt: t }), /They're learning a language\.\n- In their words: “Japanese”/)
  assert.match(ownerProfileMemory({ goal: 'look', picks: ['Owning my data'], createdAt: t, updatedAt: t }), /What caught their eye: owning my data\./)
  // "My job" on the question is the owner's job, never the agent's.
  assert.match(ownerProfileMemory({ goal: 'job', picks: [], createdAt: t, updatedAt: t }), /They want help first with their job\./)
  assert.match(ownerProfileMemory({ goal: 'look', picks: [], createdAt: t, updatedAt: t }), /They're just looking around for now\./)
  // Old answers still say something.
  assert.match(ownerProfileMemory({ use: 'personal', createdAt: t, updatedAt: t }), /life at home/)
  assert.equal(ownerProfileMemory({ skippedAt: t, createdAt: t, updatedAt: t }), '')
  for (const text of [biz, ownerProfileMemory({ goal: 'job', picks: ['Design'], tech: 'plain', createdAt: t, updatedAt: t })]) assert.doesNotMatch(text.replace('running it', ''), /\b(it|its|record|records|atproto)\b/i)
  assert.equal(ownerProfileSummary({ goal: 'biz', picks: ['Running it'], text: 'A bakery', createdAt: t, updatedAt: t }), 'A business or side project · Running it · A bakery')
})

test("an agent's owner block gets the new answers in place of the old, and keeps the agent's own notes", () => {
  const answers = ownerProfileMemory({ goal: 'home', picks: ['Money'], createdAt: t, updatedAt: t })
  const old = 'When they signed up, my owner said they use Languid mainly for personal things, not work. I use plain words.\n\nPrefers mornings. Has a cat called Miso.'
  assert.equal(withOwnerAnswers(old, answers), `${answers}\n\nPrefers mornings. Has a cat called Miso.`)
  const again = ownerProfileMemory({ goal: 'job', picks: ['Design'], createdAt: t, updatedAt: t })
  assert.equal(withOwnerAnswers(withOwnerAnswers(old, answers), again), `${again}\n\nPrefers mornings. Has a cat called Miso.`)
  assert.equal(withOwnerAnswers('', answers), answers)
  assert.equal(withOwnerAnswers(`${answers}\n\nNotes.`, ''), 'Notes.')
})

test('a stored record is read defensively', () => {
  assert.equal(parseOwnerProfile({ use: 'hobby' }), undefined)
  assert.deepEqual(parseOwnerProfile({ use: 'personal', work: 'design', createdAt: t, updatedAt: t }), { use: 'personal', createdAt: t, updatedAt: t })
  assert.equal(parseOwnerProfile({ use: 'work', work: 'astrology', createdAt: t, updatedAt: t })?.work, undefined)
  assert.deepEqual(parseOwnerProfile({ goal: 'home', picks: ['Money', 'Coding', 5], tech: 'loud', createdAt: t, updatedAt: t }), { goal: 'home', picks: ['Money'], createdAt: t, updatedAt: t })
  for (const protoKey of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(parseOwnerProfile({ use: 'work', work: protoKey, createdAt: t, updatedAt: t })?.work, undefined, protoKey)
    assert.equal(parseOwnerProfile({ goal: protoKey, createdAt: t, updatedAt: t }), undefined, protoKey)
  }
})

test('the flow works without a script: each screen is a form that carries the answers so far', () => {
  const q = (pairs: [string, string][]) => aboutStateFrom(new URLSearchParams(pairs))
  const page = (step: any, state: any, agent = 'your agent') => String(aboutFlowPage({ step, state, agent, next: '/' }).body)
  const goal = page('goal', { picks: [] })
  assert.match(goal, /<h1>What do you want help with first\?<\/h1>/)
  assert.match(goal, /<form method="get" action="\/about"><input type="hidden" name="s" value="follow"><div class="opts"><button name="goal" value="job"><b>My job<\/b><span>Get work done faster<\/span><\/button>/)
  assert.match(goal, /<form class="ab-skip" method="post" action="\/about"><input type="hidden" name="action" value="skip"><button>Skip<\/button><\/form>/)
  assert.doesNotMatch(goal, /class="app-nav"/)
  // Question two for a business: radio chips (one), and a line of text.
  const st = q([['goal', 'biz'], ['pick', 'Running it'], ['pick', 'Building it'], ['text', ' A bakery '], ['pick', 'Coding']])
  assert.deepEqual(st, { goal: 'biz', picks: ['Running it'], text: 'A bakery' })
  const follow = page('follow', st)
  assert.match(follow, /<input type="radio" name="pick" value="Running it" checked>Running it/)
  assert.match(follow, /<input type="hidden" name="s" value="tech"><input type="hidden" name="goal" value="biz">/)
  assert.match(follow, /<a href="\/about\?s=goal&#38;goal=biz&#38;pick=Running\+it&#38;text=A\+bakery">Back<\/a>/)
  assert.match(page('follow', { goal: 'job', picks: [] }), /<input type="checkbox" name="pick" value="Engineering">/)
  assert.match(page('tech', st, 'Basil'), /How technical should Basil be with you\?[^]*<button name="tech" value="plain"><b>Plain words, please<\/b>/)
  // The check-in question is the agent's Permissions mode, said plainly.
  const pace = page('pace', { ...st, tech: 'plain' }, 'Basil')
  assert.match(pace, /When should Basil ask first\?[^]*<button name="pace" value="ask"><b>Ask before acting<\/b><span>You approve each command, file change or message before it runs\.<\/span>/)
  assert.match(pace, /name="pace" value="go"><b>Go ahead with small steps<\/b>/)
  assert.doesNotMatch(pace, /You can change this/)
  assert.deepEqual(PACE_APPROVAL, { ask: 'ask', go: 'auto' })
  assert.match(page('more', st), /<textarea name="more" aria-label="Anything else" placeholder="Your name, your time zone, a project, how you like to work" maxlength="500">/)
  // The last screen shows exactly what the agent will know, and saves with a POST.
  const review = page('review', { ...st, tech: 'plain', pace: 'go' }, 'Basil')
  assert.match(review, /Here’s what Basil will know\./)
  // As facts in the owner's terms, not the agent-voice text the agents read.
  assert.match(review, /<dl class="facts"><div><dt>Help first with<\/dt><dd>A business or side project<\/dd><\/div><div><dt>Stage<\/dt><dd>Running it<\/dd><\/div><div><dt>Project<\/dt><dd>A bakery<\/dd><\/div><div><dt>How technical<\/dt><dd>Plain words, please<\/dd><\/div><div><dt>When to ask<\/dt><dd>Go ahead with small steps<\/dd><\/div><\/dl>/)
  assert.doesNotMatch(review, /What my owner told/)
  assert.match(review, /<form method="post" action="\/about"><input type="hidden" name="action" value="save"><input type="hidden" name="goal" value="biz">/)
})

test('every question is optional: Next with nothing picked goes on, with no error', () => {
  const page = (step: AboutStep, state: AboutState) => String(aboutFlowPage({ step, state, agent: 'Basil', next: '/' }).body)
  // The answer screens have a Next that keeps the answers so far and picks nothing.
  assert.match(page('goal', { picks: [] }), /<a class="ab-next" href="\/about\?s=follow">Next<\/a>/)
  assert.match(page('tech', { goal: 'look', picks: [] }), /<a class="ab-next" href="\/about\?s=pace&#38;goal=look">Next<\/a>/)
  assert.match(page('pace', { picks: [] }), /<a class="ab-next" href="\/about\?s=more">Next<\/a>/)
  // With no goal there's no follow-up: it goes straight on to how technical, and Back skips it too.
  const tech = page('follow', { picks: [] })
  assert.match(tech, /How technical should Basil be with you\?/)
  assert.match(tech, /<a href="\/about\?s=goal">Back<\/a>/)
  // A follow-up with nothing picked, and every later screen, shows no error.
  for (const step of ['follow', 'tech', 'pace', 'more', 'review'] as const) {
    const html = page(step, { goal: 'look', picks: [] })
    assert.doesNotMatch(html, /Pick one to go on|role="alert"/, step)
  }
  // The review with nothing answered still saves (as a skip) and says so plainly.
  assert.match(page('review', { picks: [] }), /<p class="empty">Nothing yet\.<\/p>/)
  // Answers without a goal still reach the agent.
  assert.equal(ownerProfileMemory({ tech: 'full', pace: 'ask', createdAt: t, updatedAt: t }), 'What my owner told Languid about themselves:\n- I can be fully technical: code, commands and jargon are welcome.\n- I check in before doing anything big.')
  assert.equal(parseOwnerProfile({ pace: 'go', createdAt: t, updatedAt: t })?.pace, 'go')
  assert.equal(ownerProfileSummary({ tech: 'full', createdAt: t, updatedAt: t }), '')
})

test('Settings, About you is one text box agents read as written, and Share usage is a switch', () => {
  const answered = { goal: 'job' as const, picks: ['Product'], tech: 'some' as const, pace: 'go' as const, createdAt: t, updatedAt: t }
  const html = String(aboutYouPage({ current: answered, sharing: true }).body)
  assert.doesNotMatch(html, /What my owner told|They want help|class="lede"|Change answers/)
  // Before they write in it, the box holds their answers in their own voice.
  assert.match(html, /<form class="ay-note" method="post" action="\/profile"><input type="hidden" name="action" value="note"><textarea id="about-note" name="note" aria-label="What your agents know about you" maxlength="2000"[^>]*>I want help first with my job\.\nI work in product\.\nSome technical language is fine\. Explain new terms\.\nGet on with things and report back when you’re done\.<\/textarea><button class="k-primary">Save<\/button><\/form>/)
  assert.match(String(aboutYouPage({}).body), /<textarea[^>]*placeholder="Your name, your work, your time zone, how you like to work"><\/textarea>/)
  // Once written, the note is the box and all the agents read.
  const noted = { ...answered, note: 'I’m Sam. I run a bakery in Lisbon.' }
  assert.match(String(aboutYouPage({ current: noted }).body), />I’m Sam\. I run a bakery in Lisbon\.<\/textarea>/)
  assert.equal(ownerProfileMemory(noted), 'What my owner told Languid about themselves:\nI’m Sam. I run a bakery in Lisbon.')
  assert.equal(ownerProfileMemory({ ...answered, note: '' }), '')
  assert.equal(parseOwnerProfile({ note: '  hi  ', createdAt: t, updatedAt: t })?.note, 'hi')
  assert.equal(parseOwnerProfile({ note: '', createdAt: t, updatedAt: t })?.note, '')
  assert.equal(parseOwnerProfile({ note: 'x'.repeat(3000), createdAt: t, updatedAt: t })?.note?.length, 2000)
  // The switch saves on its own: one tap posts the other value.
  assert.match(html, /<input type="hidden" name="telemetry" value="off"><button class="k-sw" role="switch" aria-checked="true" aria-label="Share usage with Languid">/)
  assert.match(String(aboutYouPage({}).body), /<input type="hidden" name="telemetry" value="on"><button class="k-sw" role="switch" aria-checked="false"/)
  // A save that failed keeps what they typed.
  assert.match(String(aboutYouPage({ current: answered, draft: 'draft text', error: 'That didn’t save.' }).body), /role="alert" data-toast>That didn’t save\.<\/p>[^]*>draft text<\/textarea>/)
  const reauth = aboutYouPage({ origin: 'https://languid.ai' })
  assert.match(String(reauth.headers['content-security-policy']), /form-action 'self' https:/)
  const signup = signupPage('code', '.languid.ai', 'https://languid.ai')
  assert.match(String(signup.headers['content-security-policy']), /form-action 'self' https:/)
  assert.doesNotMatch(String(signup.body), /alpha/)
})

test('the answers steer Home', () => {
  assert.equal(staticSuggestions({ name: 'Basil', goal: 'biz' })[1].machine!.name, 'Weekly progress check')
  assert.equal(staticSuggestions({ name: 'Basil', goal: 'home' })[1].machine!.weekday, 0)
  assert.equal(staticSuggestions({ name: 'Basil', goal: 'job' })[1].text, 'Every weekday morning, brief me on my day')
  assert.equal(staticSuggestions({ name: 'Basil', goal: 'learn' })[1].machine!.name, 'Daily practice')
  assert.equal(staticSuggestions({ name: 'Basil', goal: 'look' })[1].machine!.name, 'Overnight report')
})

test("agents can't write it, whatever their policy says", () => {
  const put = { method: 'com.atproto.repo.putRecord', repo: 'self' as const, collection: 'ai.languid.owner.profile', rkey: 'self', write: true }
  assert.equal(decide(DEFAULT_POLICY, put).effect, 'deny')
  assert.equal(decide(DEFAULT_POLICY, { ...put, repo: 'network', foreign: true }).effect, 'deny')
  const open = parsePolicy({ rules: [{ method: '*', effect: 'allow' }] })
  assert.equal(decide(open, put).effect, 'deny')
})
