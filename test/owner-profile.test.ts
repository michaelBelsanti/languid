// What an owner says they use Languid for (ai.languid.owner.profile): the record, what a new agent's
// owner block starts with, the onboarding step, and that agents can't write it. No dev stack needed.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { Lexicons } from '@atproto/lexicon'
import { decide, DEFAULT_POLICY, parsePolicy } from '../src/policy.ts'
import { ownerProfileMemory, ownerProfileSummary, parseOwnerProfile } from '../src/records.ts'
import { aboutYouCard, aboutYouPage, signupPage } from '../src/web.ts'

const t = '2026-11-18T21:00:00.000Z'

test('the lexicon takes what the onboarding step saves', () => {
  const lex = new Lexicons([JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../lexicons/ai.languid.owner.profile.json'), 'utf8'))])
  lex.assertValidRecord('ai.languid.owner.profile', { $type: 'ai.languid.owner.profile', use: 'work', work: 'other', workOther: 'Nursing', createdAt: t, updatedAt: t })
  lex.assertValidRecord('ai.languid.owner.profile', { $type: 'ai.languid.owner.profile', use: 'personal', createdAt: t, updatedAt: t })
})

test("a new agent's owner block says what they chose, and keeps engineering words out unless they're an engineer", () => {
  const pm = ownerProfileMemory({ use: 'work', work: 'product', createdAt: t, updatedAt: t })
  assert.match(pm, /mainly for work, in product management/)
  assert.match(pm, /sandbox/)
  assert.match(ownerProfileMemory({ use: 'personal', createdAt: t, updatedAt: t }), /personal things/)
  assert.match(ownerProfileMemory({ use: 'work', work: 'engineering', createdAt: t, updatedAt: t }), /Technical language is fine/)
  assert.match(ownerProfileMemory({ use: 'work', work: 'other', workOther: 'nursing', createdAt: t, updatedAt: t }), /in nursing/)
  assert.equal(ownerProfileSummary({ use: 'work', work: 'design', createdAt: t, updatedAt: t }), 'Work: Design')
})

test('a stored record is read defensively', () => {
  assert.equal(parseOwnerProfile({ use: 'hobby' }), undefined)
  assert.deepEqual(parseOwnerProfile({ use: 'personal', work: 'design', createdAt: t, updatedAt: t }), { use: 'personal', createdAt: t, updatedAt: t })
  assert.equal(parseOwnerProfile({ use: 'work', work: 'astrology', createdAt: t, updatedAt: t })?.work, undefined)
  for (const protoKey of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(parseOwnerProfile({ use: 'work', work: protoKey, createdAt: t, updatedAt: t })?.work, undefined, protoKey)
    assert.equal(ownerProfileSummary({ use: 'work', work: protoKey as any, createdAt: t, updatedAt: t }), 'Work', protoKey)
    assert.match(ownerProfileMemory({ use: 'work', work: protoKey as any, createdAt: t, updatedAt: t }), /mainly for work\./, protoKey)
  }
})

test('the step is a couple of taps, skippable on Home', () => {
  const first = aboutYouCard({ step: 'use', next: '/' })
  assert.match(first, /name="use" value="personal"/)
  assert.match(first, /name="use" value="work"/)
  assert.match(first, /value="skip"/)
  assert.doesNotMatch(aboutYouCard({ step: 'use', next: '/profile' }), /value="skip"/)
  const second = aboutYouCard({ step: 'work', next: '/', current: { use: 'work', work: 'design', createdAt: t, updatedAt: t } })
  assert.match(second, /name="work" value="product"/)
  assert.match(second, /value="design" class="on"/)
  assert.match(second, /name="workOther"/)
  // With no agent yet, the card makes clear that picking or skipping opens the first agent.
  const intro = aboutYouCard({ step: 'use', next: '/', firstAgent: true })
  assert.match(intro, /make your first agent/)
  assert.match(intro, /Skip and make an agent/)
  // Pages that can redirect a form POST to the PDS must widen form-action in CSP.
  const reauth = aboutYouPage({ card: aboutYouCard({ step: 'use', next: '/profile', signInAgain: 'a.languid.ai' }), origin: 'https://languid.ai' })
  assert.match(String(reauth.headers['content-security-policy']), /form-action 'self' https:/)
  const signup = signupPage('code', '.languid.ai', 'https://languid.ai')
  assert.match(String(signup.headers['content-security-policy']), /form-action 'self' https:/)
})

test("agents can't write it, whatever their policy says", () => {
  const put = { method: 'com.atproto.repo.putRecord', repo: 'self' as const, collection: 'ai.languid.owner.profile', rkey: 'self', write: true }
  assert.equal(decide(DEFAULT_POLICY, put).effect, 'deny')
  assert.equal(decide(DEFAULT_POLICY, { ...put, repo: 'network', foreign: true }).effect, 'deny')
  const open = parsePolicy({ rules: [{ method: '*', effect: 'allow' }] })
  assert.equal(decide(open, put).effect, 'deny')
})
