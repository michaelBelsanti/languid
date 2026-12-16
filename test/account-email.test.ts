// Account email (src/account-email.ts): the warm-up guard, the dedupe that survives restarts, the credit
// check, the alpha notice's recipients, sign-up's confirm link, and that only account kinds exist.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { ACCOUNT_MAIL_KINDS, ALPHA_NOTICE_LINE, ALPHA_PERIOD, alphaNoticeEmail, alphaRecipients, checkCredit, creditCrossings, markSent, sendAccountEmail, unmarkSent, wasSent } from '../src/account-email.ts'
import { cancelEmailChange, confirmEmailLink, emailLinkOwner, emailOf, emailVerified, MailGuard, startEmailLink, startEmailVerification, finishEmailVerification, TestEmailLimiter, unconfirmedEmailOf } from '../src/notify.ts'
import type { State } from '../src/state.ts'

const cfg = { key: 'k', did: 'did:plc:brand', from: 'notifications@languid.ai' }

/** A comail stand-in that records what it was asked to send. */
function fakeComail(fail = false) {
  const sent: { to: string; subject: string; text: string; category?: string }[] = []
  const f = (async (_url: string, init: RequestInit) => {
    if (fail) return new Response(JSON.stringify({ code: 'down' }), { status: 503 })
    sent.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ accepted: ['x'] }), { status: 200 })
  }) as unknown as typeof fetch
  return { sent, f }
}

/** An owner with a confirmed account email. */
function withEmail(state: State, did: string, address: string) {
  const code = startEmailVerification(state, did, address, 0)
  assert.equal(finishEmailVerification(state, did, code, 1000), undefined)
}

function baseState(): State {
  return { pds: 'http://pds.test', agents: {}, runners: {}, owners: {} } as unknown as State
}

test('only account kinds exist: nothing for approvals, tasks or Machines', () => {
  assert.deepEqual([...ACCOUNT_MAIL_KINDS], ['invite', 'confirm', 'credit-low', 'credit-out', 'alpha-notice', 'password-reset', 'password-changed'])
  for (const k of ACCOUNT_MAIL_KINDS) assert.doesNotMatch(k, /approv|task|machine|finish|wait/i)
  // No other code path emails owners: the notification channel is the agents' own notify tool.
  const src = fs.readFileSync(new URL('../src/account-email.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src.replace(/^\/\/.*$/gm, ''), /approval|task finished|machine finished/i)
})

test('MailGuard keeps a third of its limits for account email', () => {
  const g = new MailGuard(6, 60)
  for (let i = 0; i < 4; i++) assert.equal(g.take(i, true), undefined)
  assert.match(g.take(10, true)!, /this hour/, 'notifications and tests stop at two thirds')
  assert.equal(g.take(11), undefined, 'account email still goes')
  assert.equal(g.take(12), undefined)
  assert.match(g.take(13)!, /this hour/)
})

test('test emails: a few an hour per owner', () => {
  const l = new TestEmailLimiter(3)
  for (let i = 0; i < 3; i++) assert.equal(l.take('did:a', i), undefined)
  assert.match(l.take('did:a', 10)!, /3 test emails/)
  assert.equal(l.take('did:b', 10), undefined)
  assert.equal(l.take('did:a', 3600_001), undefined)
})

test('a new address waits for its code or link; the confirmed one stays in use until then', () => {
  const state = baseState()
  const first = startEmailVerification(state, 'did:a', 'old@mail.test', 0)
  assert.equal(finishEmailVerification(state, 'did:a', first, 1000), undefined)
  const code = startEmailVerification(state, 'did:a', 'new@mail.test', 120_000)
  assert.equal(emailOf(state.notify!['did:a']), 'old@mail.test')
  assert.ok(emailVerified(state.notify!['did:a']))
  assert.equal(unconfirmedEmailOf(state.notify!['did:a']), 'new@mail.test')
  assert.equal(finishEmailVerification(state, 'did:a', code === '000000' ? '111111' : '000000', 121_000), "That code doesn't match.")
  assert.equal(emailOf(state.notify!['did:a']), 'old@mail.test')
  assert.equal(finishEmailVerification(state, 'did:a', code, 122_000), undefined)
  assert.equal(emailOf(state.notify!['did:a']), 'new@mail.test')
  assert.equal(unconfirmedEmailOf(state.notify!['did:a']), undefined)
  // Cancelling keeps the confirmed address, and the code sent to the new one stops working.
  const other = startEmailVerification(state, 'did:a', 'other@mail.test', 300_000)
  cancelEmailChange(state, 'did:a')
  assert.equal(emailOf(state.notify!['did:a']), 'new@mail.test')
  assert.equal(finishEmailVerification(state, 'did:a', other, 301_000), 'Add your email address first.')
  assert.throws(() => startEmailVerification(state, 'did:a', 'x@mail.test', 320_000), /under a minute/, 'cancelling keeps the cooldown')
  // A link works the same way.
  const token = startEmailLink(state, 'did:a', 'linked@mail.test', 400_000)
  assert.equal(emailOf(state.notify!['did:a']), 'new@mail.test')
  assert.equal(confirmEmailLink(state, token, 401_000), 'did:a')
  assert.equal(emailOf(state.notify!['did:a']), 'linked@mail.test')
})

test('MailGuard holds sends past the hourly and daily limits', () => {
  const g = new MailGuard(2, 3)
  assert.equal(g.take(0), undefined)
  assert.equal(g.take(1), undefined)
  assert.match(g.take(2)!, /this hour/)
  assert.equal(g.take(3600_001), undefined)
  assert.match(g.take(2 * 3600_000 + 5)!, /today/)
  assert.deepEqual(g.counts(2 * 3600_000 + 5), { hour: 0, day: 3 })
  assert.equal(g.take(24 * 3600_000 + 10), undefined)
})

test('dedupe: one send per (owner, kind, period), kept in state', () => {
  const s = baseState()
  assert.equal(wasSent(s, 'did:a', 'credit-low', '10.00'), false)
  markSent(s, 'did:a', 'credit-low', '10.00')
  assert.equal(wasSent(s, 'did:a', 'credit-low', '10.00'), true)
  assert.equal(wasSent(s, 'did:a', 'credit-low', '20.00'), false)
  assert.equal(wasSent(s, 'did:b', 'credit-low', '10.00'), false)
  // A restart reads the same state back.
  const reloaded = JSON.parse(JSON.stringify(s))
  assert.equal(wasSent(reloaded, 'did:a', 'credit-low', '10.00'), true)
  unmarkSent(s, 'did:a', 'credit-low', '10.00')
  assert.equal(wasSent(s, 'did:a', 'credit-low', '10.00'), false)
})

test('sendAccountEmail: off without comail, held by the guard, failures reported', async () => {
  const outcomes: string[] = []
  const telemetry = (kind: string, outcome: string) => outcomes.push(`${kind}:${outcome}`)
  const { sent, f } = fakeComail()
  const off = await sendAccountEmail({ fetch: f, telemetry, cfg: undefined, guard: new MailGuard() }, 'invite', 'a@mail.test', { subject: 's', text: 't' })
  // No COMAIL_API_KEY in the test env.
  if (!process.env.COMAIL_API_KEY) assert.equal(off.outcome, 'off')
  const g = new MailGuard(1, 10)
  assert.equal((await sendAccountEmail({ cfg, fetch: f, guard: g, telemetry }, 'invite', 'a@mail.test', { subject: 's', text: 't' })).outcome, 'sent')
  assert.equal(sent[0].category, 'invite')
  assert.equal((await sendAccountEmail({ cfg, fetch: f, guard: g, telemetry }, 'invite', 'a@mail.test', { subject: 's', text: 't' })).outcome, 'limited')
  const bad = fakeComail(true)
  const r = await sendAccountEmail({ cfg, fetch: bad.f, guard: new MailGuard(), telemetry }, 'credit-low', 'a@mail.test', { subject: 's', text: 't' })
  assert.equal(r.outcome, 'failed')
  assert.ok(outcomes.includes('credit-low:failed'))
  // Telemetry gets the kind and outcome, never the address.
  assert.ok(outcomes.every((o) => !o.includes('@')))
})

test('credit check: first pass only marks, then one email per crossing, reset by adding credit', async () => {
  let state = baseState()
  state.owners = {
    'did:old': { handle: 'old.languid.ai', createdAt: '', budgetUsd: 5, spentUsd: 4.5 },
    'did:a': { handle: 'a.languid.ai', createdAt: '', budgetUsd: 10, spentUsd: 2 },
    'did:t': { handle: 't.languid.ai', createdAt: '', budgetUsd: 5, spentUsd: 5, test: true },
    'did:free': { handle: 'f.languid.ai', createdAt: '' },
  }
  withEmail(state, 'did:old', 'old@mail.test')
  withEmail(state, 'did:a', 'a@mail.test')
  const read = () => JSON.parse(JSON.stringify(state)) as State
  const save = (s: State) => { state = JSON.parse(JSON.stringify(s)) }
  const { sent, f } = fakeComail()
  const deps = { cfg, fetch: f, guard: new MailGuard() }
  const run = () => checkCredit({ read, save, origin: 'https://languid.test', deps })

  // Owners already low when the check first runs aren't emailed late.
  assert.deepEqual(await run(), { sent: 0, marked: 1 })
  assert.equal(sent.length, 0)
  assert.ok(state.accountMail?.since)

  state.owners!['did:a'].spentUsd = 9.2
  assert.deepEqual(await run(), { sent: 1, marked: 1 })
  assert.equal(sent[0].to, 'a@mail.test')
  assert.match(sent[0].subject, /running low/)
  assert.match(sent[0].text, /\$0\.80/)
  assert.match(sent[0].text, /https:\/\/languid\.test\/settings\/models/)
  assert.doesNotMatch(sent[0].text, /Add credit|\/billing/)
  // Again, and after a restart: nothing new.
  assert.deepEqual(await run(), { sent: 0, marked: 0 })

  state.owners!['did:a'].spentUsd = 10
  await run()
  assert.equal(sent.length, 2)
  assert.match(sent[1].subject, /used up/)
  assert.match(sent[1].text, /https:\/\/languid\.test\/settings\/models/)
  assert.doesNotMatch(sent[1].text, /Add credit|\/billing/)
  assert.deepEqual(await run(), { sent: 0, marked: 0 })

  // Adding credit is a new credit total: the next crossing emails again.
  state.owners!['did:a'].budgetUsd = 20
  assert.deepEqual(creditCrossings(state), [])
  state.owners!['did:a'].spentUsd = 19.5
  await run()
  assert.equal(sent.length, 3)
  assert.match(sent[2].subject, /running low/)
  assert.ok(sent.every((m) => m.to !== 't.languid.ai' && !/free/.test(m.to)))
})

test('credit check: a failed send is tried again on the next pass', async () => {
  let state = baseState()
  state.accountMail = { since: new Date(0).toISOString() }
  state.owners = { 'did:a': { handle: 'a.languid.ai', createdAt: '', budgetUsd: 10, spentUsd: 9.5 } }
  withEmail(state, 'did:a', 'a@mail.test')
  const read = () => JSON.parse(JSON.stringify(state)) as State
  const save = (s: State) => { state = JSON.parse(JSON.stringify(s)) }
  const bad = fakeComail(true)
  assert.deepEqual(await checkCredit({ read, save, origin: 'https://x.test', deps: { cfg, fetch: bad.f, guard: new MailGuard() } }), { sent: 0, marked: 1 })
  assert.equal(wasSent(state, 'did:a', 'credit-low', '10.00'), false)
  const good = fakeComail()
  assert.deepEqual(await checkCredit({ read, save, origin: 'https://x.test', deps: { cfg, fetch: good.f, guard: new MailGuard() } }), { sent: 1, marked: 1 })
  assert.equal(wasSent(state, 'did:a', 'credit-low', '10.00'), true)
})

test('alpha notice: the sign-up line, to owners with an account email who have not had it', () => {
  const state = baseState()
  state.owner = { handle: 'cam.languid.ai', did: 'did:install', password: 'x' } as State['owner']
  state.owners = {
    'did:a': { handle: 'a.languid.ai', createdAt: '' },
    'did:b': { handle: 'b.languid.ai', createdAt: '' },
    'did:t': { handle: 't.languid.ai', createdAt: '', test: true },
  }
  withEmail(state, 'did:a', 'a@mail.test')
  withEmail(state, 'did:t', 't@mail.test')
  withEmail(state, 'did:install', 'cam@mail.test')
  assert.deepEqual(alphaRecipients(state).map((o) => o.did).sort(), ['did:a', 'did:install'])
  markSent(state, 'did:a', 'alpha-notice', ALPHA_PERIOD)
  assert.deepEqual(alphaRecipients(state).map((o) => o.did), ['did:install'])
  const mail = alphaNoticeEmail('https://languid.test')
  assert.ok(mail.text.startsWith(ALPHA_NOTICE_LINE))
  assert.equal(ALPHA_NOTICE_LINE, 'Languid is in alpha. When Languid moves to the Spaces beta, accounts and data made during the alpha may be deleted.')
  // The sign-up page says the same.
})

test('confirm link: verifies once, refuses expired and unknown tokens', () => {
  const state = baseState()
  const token = startEmailLink(state, 'did:a', 'a@mail.test', 0)
  assert.equal(emailVerified(state.notify!['did:a']), false)
  assert.equal(confirmEmailLink(state, 'x'.repeat(32), 1000), undefined)
  assert.equal(emailLinkOwner(state, token, 1000), 'did:a')
  assert.equal(emailVerified(state.notify!['did:a']), false, 'looking a link up changes nothing')
  assert.equal(confirmEmailLink(state, token, 1000), 'did:a')
  assert.equal(emailVerified(state.notify!['did:a']), true)
  assert.equal(confirmEmailLink(state, token, 2000), undefined)
  const late = startEmailLink(state, 'did:b', 'b@mail.test', 0)
  assert.equal(confirmEmailLink(state, late, 8 * 86_400_000), undefined)
  assert.equal(emailVerified(state.notify!['did:b']), false)
})
