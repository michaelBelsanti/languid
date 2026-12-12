// Per-agent style profiles (src/style-profile.ts), the styleCheck grader (src/evals.ts), the words a run sent
// (src/outbound-sends.ts sendTexts) and the style line on checkpoint scores (src/train-eval.ts). Made-up corpora only:
// a terse, declarative voice against a chatty one.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gradeStyle, type CallSeen } from '../src/evals.ts'
import { sendTexts } from '../src/outbound-sends.ts'
import { fitProfile, measure, parseProfile, scoreBatch, scoreReply, type StyleText } from '../src/style-profile.ts'
import { styleScores } from '../src/train-eval.ts'

/** A seeded random source, so the corpora are the same every run. */
function rng(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)]

const NOUNS = ['signal', 'network', 'archive', 'pattern', 'model', 'record', 'process', 'system', 'question', 'boundary']
const ADJS = ['stable', 'incomplete', 'observable', 'recursive', 'distributed', 'consistent', 'partial', 'useful']

/** The agent: short declarative sentences, "my" and "is", no exclamations or emoji. */
function terse(r: () => number): string {
  const n = 2 + Math.floor(r() * 3)
  const s: string[] = []
  for (let i = 0; i < n; i++) {
    const form = Math.floor(r() * 3)
    if (form === 0) s.push(`The ${pick(r, NOUNS)} is ${pick(r, ADJS)}.`)
    else if (form === 1) s.push(`My ${pick(r, NOUNS)} is ${pick(r, ADJS)}.`)
    else s.push(`This ${pick(r, NOUNS)} is a ${pick(r, NOUNS)}.`)
  }
  return s.join(' ')
}

/** Everyone else: long, excited, questions, emoji and semicolons. */
function chatty(r: () => number): string {
  const opener = pick(r, ['omg', 'honestly', 'wait', 'lol', 'ok so', 'hey'])
  const tail = pick(r, ['!!', '! 😂', '?? 🙃', '!', '... right?'])
  return `${opener} I totally think that the ${pick(r, NOUNS)} thing you were talking about yesterday was kind of amazing; did you see how ${pick(r, ADJS)} it got when everyone started piling in with their own ideas and stuff${tail}`
}

function corpora(seed = 7, n = 400) {
  const r = rng(seed)
  const reference: StyleText[] = Array.from({ length: n }, (_, i) => ({ text: terse(r), at: `2025-0${1 + (i % 6)}-15T00:00:00Z` }))
  const contrast: StyleText[] = Array.from({ length: n }, () => ({ text: chatty(r) }))
  return { reference, contrast }
}

const fitted = (() => {
  const { reference, contrast } = corpora()
  return fitProfile(reference, contrast, { now: '2026-01-01T00:00:00.000Z' })
})()

test('a profile fitted on one voice against another tells them apart on text it never saw', () => {
  const p = fitted
  assert.ok(p.checks.length > 0, 'keeps some per-reply checks')
  assert.ok(p.batch.checks.length > 0, 'keeps some batch checks')
  assert.ok(p.validation.auc > 0.95, `held-out AUC ${p.validation.auc}`)
  assert.ok(p.validation.checksPass.reference > 0.9 && p.validation.checksPass.contrast < 0.2)
  const r = rng(99)
  const mine = Array.from({ length: 60 }, () => terse(r))
  const theirs = Array.from({ length: 60 }, () => chatty(r))
  const passing = (xs: string[]) => xs.filter((t) => scoreReply(p, t).passed).length / xs.length
  assert.ok(passing(mine) > 0.9, `own voice passes ${passing(mine)}`)
  assert.ok(passing(theirs) < 0.1, `others pass ${passing(theirs)}`)
  assert.ok(scoreReply(p, mine[0]).score > 0.5 && scoreReply(p, theirs[0]).score < 0.5)
})

test('batch checks pass a batch in the voice and fail one that is not', () => {
  const r = rng(5)
  const mine = scoreBatch(fitted, Array.from({ length: 100 }, () => terse(r)))
  const theirs = scoreBatch(fitted, Array.from({ length: 100 }, () => chatty(r)))
  assert.equal(mine.replies, 100)
  assert.ok(mine.passed[0] / mine.passed[1] > theirs.passed[0] / theirs.passed[1])
  assert.ok(mine.replyPass > 0.9 && theirs.replyPass < 0.1)
  // A smaller batch widens the bands rather than failing on noise.
  const small = scoreBatch(fitted, Array.from({ length: 20 }, () => terse(r)))
  assert.ok(small.passed[0] >= small.passed[1] - 2)
})

test('a profile survives JSON and refuses what is not one', () => {
  const back = parseProfile(JSON.parse(JSON.stringify(fitted)))
  assert.ok(back)
  const t = 'My archive is stable. The signal is partial.'
  assert.deepEqual(scoreReply(back, t), scoreReply(fitted, t))
  assert.throws(() => parseProfile({ version: 2 }), /not a style profile/)
  assert.throws(() => parseProfile('nope'), /not a style profile/)
})

test('fitting refuses too little text', () => {
  const { reference, contrast } = corpora(3, 20)
  assert.throws(() => fitProfile(reference, contrast), /at least 50/)
})

test('measure is defined on empty text', () => {
  assert.equal(measure('One two three.').words.length, 3)
  assert.equal(measure('').words.length, 0)
  assert.ok(Object.values(measure('').f).every(Number.isFinite))
})

test('sendTexts reads what a script or a send tool posted', () => {
  const code = 'return await tools.com_atproto_repo_createRecord({ repo: "did:plc:x", collection: "app.bsky.feed.post", record: { "text": "The record is stable.", createdAt: "2026-01-01T00:00:00Z" } })'
  assert.deepEqual(sendTexts([{ name: 'xrpc', args: { code } }]), ['The record is stable.'])
  assert.deepEqual(sendTexts([{ name: 'com.atproto.repo.createRecord', args: { collection: 'app.bsky.feed.post', record: { text: 'My model is partial.' } } }]), ['My model is partial.'])
  // A read-only script and a failed call say nothing.
  assert.deepEqual(sendTexts([{ name: 'xrpc', args: { code: 'return await tools.app_bsky_feed_getPostThread({ uri: "at://x" })' } }]), [])
  assert.deepEqual(sendTexts([{ name: 'com.atproto.repo.createRecord', args: { collection: 'app.bsky.feed.post', record: { text: 'x' } }, isError: true }]), [])
})

const seen = (text: string): CallSeen[] => [
  { name: 'xrpc', args: { code: `return await tools.com_atproto_repo_createRecord({ collection: "app.bsky.feed.post", record: { text: ${JSON.stringify(text)} } })` }, collection: 'ai.languid.tool.call', rkey: 'a' },
  { name: 'com.atproto.repo.createRecord', args: { collection: 'app.bsky.feed.post', record: { text } }, collection: 'ai.languid.tool.result', rkey: 'a' },
]

test('a styleCheck grades what the step posted, once a post, else its reply', () => {
  const r = rng(11)
  const mine = terse(r)
  const theirs = chatty(r)
  assert.equal(gradeStyle({}, undefined, seen(mine), '').verdict, 'unscored')
  const ok = gradeStyle({}, fitted, seen(mine), 'Posted.')
  assert.equal(ok.verdict, 'pass', String(ok.reason))
  assert.match(String(ok.reason), /^1 of 1 /)
  assert.equal(gradeStyle({}, fitted, seen(theirs), '').verdict, 'fail')
  // No post: the reply is what it said.
  assert.equal(gradeStyle({ mode: 'checks' }, fitted, [], mine).verdict, 'pass')
  assert.equal(gradeStyle({ mode: 'score', threshold: '0.99999' }, fitted, [], theirs).verdict, 'fail')
  assert.equal(gradeStyle({}, fitted, [], '').verdict, 'fail')
})

test('checkpoint scores carry the replays against the profile in integers, and nothing without one', () => {
  const r = rng(13)
  const results = Array.from({ length: 10 }, (_, i) => ({ said: [i < 8 ? terse(r) : chatty(r)] })) as never[]
  assert.deepEqual(styleScores(undefined, results), {})
  assert.deepEqual(styleScores(fitted, []), {})
  const s = styleScores(fitted, results).style!
  assert.deepEqual(s.replies, [8, 10])
  assert.ok(Number.isInteger(s.score) && s.score > 0 && s.score < 1000)
  assert.ok(s.batch.every(Number.isInteger))
})
