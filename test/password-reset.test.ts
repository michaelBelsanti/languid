// Password reset rules (src/password-reset.ts): hashed single-use tokens, no account enumeration, silent limits.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { test } from 'node:test'
import { candidateOwners, checkNewPassword, consumeResetToken, HourlyLimiter, issueResetToken, PER_ACCOUNT_HOURLY, RESET_TTL_MS, type ResetDeps, requestReset, resetTokenOwner, revokeWebSessions } from '../src/password-reset.ts'
import { finishEmailVerification, startEmailVerification } from '../src/notify.ts'
import type { State } from '../src/state.ts'

function fixture() {
  const state = {
    pds: 'http://127.0.0.1:9',
    owner: { did: 'did:plc:install', handle: 'install.languid.ai', password: 'x' },
    owners: {
      'did:plc:alice': { handle: 'alice.languid.ai', createdAt: '' },
      'did:plc:noemail': { handle: 'noemail.languid.ai', createdAt: '' },
      'did:plc:outside': { handle: 'bob.bsky.social', createdAt: '' },
      'did:plc:install': { handle: 'install.languid.ai', createdAt: '' },
      'did:plc:pending': { handle: 'pending.languid.ai', createdAt: '' },
    },
    agents: { scout: { agent: { did: 'did:plc:alice-agent', handle: 'scout.languid.ai', password: 'p' } } },
    runners: {},
  } as unknown as State
  for (const [did, addr] of [['did:plc:alice', 'Alice@Mail.test'], ['did:plc:outside', 'bob@mail.test'], ['did:plc:install', 'install@mail.test']]) {
    assert.equal(finishEmailVerification(state, did, startEmailVerification(state, did, addr)), undefined)
  }
  startEmailVerification(state, 'did:plc:pending', 'pending@mail.test')
  return state
}

test('reset tokens: only the hash is kept, 30 minutes, once, and a new one replaces the old', () => {
  const state = fixture()
  const now = Date.now()
  const token = issueResetToken(state, 'did:plc:alice', now)
  assert.match(token, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(Buffer.from(token, 'base64url').length, 32)
  const kept = JSON.stringify(state.passwordResets)
  assert.ok(!kept.includes(token))
  assert.equal(state.passwordResets!['did:plc:alice'].hash, crypto.createHash('sha256').update(token).digest('hex'))
  assert.equal(resetTokenOwner(state, token, now), 'did:plc:alice')
  assert.equal(resetTokenOwner(state, token, now + RESET_TTL_MS + 1), undefined)
  assert.equal(resetTokenOwner(state, token.slice(1) + 'A', now), undefined)
  assert.equal(resetTokenOwner(state, '', now), undefined)
  // A new request makes the older link useless.
  const newer = issueResetToken(state, 'did:plc:alice', now)
  assert.equal(resetTokenOwner(state, token, now), undefined)
  assert.equal(consumeResetToken(state, newer, now), 'did:plc:alice')
  assert.equal(consumeResetToken(state, newer, now), undefined)
})

test('new passwords: length and match', () => {
  assert.match(checkNewPassword('short', 'short')!, /at least 10/)
  assert.match(checkNewPassword('x'.repeat(257), 'x'.repeat(257))!, /at most 256/)
  assert.match(checkNewPassword('long enough 1', 'long enough 2')!, /don't match/)
  assert.equal(checkNewPassword('long enough 1', 'long enough 1'), undefined)
})

test('a reset ends every sign-in of that owner, and only theirs', () => {
  const state = fixture()
  state.sessions = {
    a: { did: 'did:plc:alice', handle: 'a', kind: 'web', createdAt: '', expiresAt: '' },
    b: { did: 'did:plc:alice', handle: 'a', kind: 'web', createdAt: '', expiresAt: '' },
    c: { did: 'did:plc:alice', handle: 'a', createdAt: '', expiresAt: '' },
    d: { did: 'did:plc:outside', handle: 'b', kind: 'web', createdAt: '', expiresAt: '' },
  }
  assert.equal(revokeWebSessions(state, 'did:plc:alice'), 3)
  assert.deepEqual(Object.keys(state.sessions).sort(), ['d'])
})

test('handles and confirmed emails find owners; unconfirmed addresses never do', () => {
  const state = fixture()
  assert.deepEqual(candidateOwners(state, '@Alice.languid.ai', '.languid.ai').dids, ['did:plc:alice'])
  assert.deepEqual(candidateOwners(state, 'alice', '.languid.ai').dids, ['did:plc:alice'])
  assert.deepEqual(candidateOwners(state, 'alice@mail.TEST', '.languid.ai').dids, ['did:plc:alice'])
  assert.deepEqual(candidateOwners(state, 'pending@mail.test', '.languid.ai').dids, [])
  assert.deepEqual(candidateOwners(state, 'nobody.languid.ai', '.languid.ai').dids, [])
  assert.deepEqual(candidateOwners(state, '<script>', '.languid.ai').dids, [])
})

test('requestReset emails only resettable owners on this PDS, and stops silently at the limits', async () => {
  const state = fixture()
  const sent: { to: string; text: string; category?: string }[] = []
  const outcomes: string[] = []
  const deps = (over: Partial<ResetDeps> = {}): ResetDeps => ({
    view: () => state,
    update: (change) => change(state),
    handleDomain: async () => '.languid.ai',
    onPds: async (did) => did !== 'did:plc:outside',
    resolveHandle: async () => null,
    origin: () => 'https://languid.ai',
    mail: {
      cfg: { key: 'k', did: 'did:plc:brand', from: 'n@languid.ai' },
      guard: { take: () => undefined } as never,
      fetch: (async (_u: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)))
        return new Response('{}', { status: 200 })
      }) as unknown as typeof fetch,
    },
    perAccount: new HourlyLimiter(PER_ACCOUNT_HOURLY),
    perIp: new HourlyLimiter(100),
    telemetry: (o) => outcomes.push(o),
    ...over,
  })
  const d = deps()
  // Nobody, no confirmed email, on another PDS, the installation owner (the service keeps its password), an agent: no email.
  for (const input of ['nobody', 'noemail', 'pending@mail.test', 'bob.bsky.social', 'bob@mail.test', 'install', 'scout']) {
    assert.equal(await requestReset(d, input, '1.1.1.1'), 0, input)
  }
  assert.equal(sent.length, 0)
  assert.deepEqual(outcomes.filter((o) => o !== 'none'), [])
  assert.ok(!outcomes.join(' ').includes('alice') && !outcomes.join(' ').includes('did:'))

  assert.equal(await requestReset(d, 'alice', '1.1.1.1'), 1)
  assert.equal(sent[0].to, 'Alice@Mail.test')
  assert.equal(sent[0].category, 'password-reset')
  const token = /reset-password\?t=([A-Za-z0-9_-]{43})/.exec(sent[0].text)![1]
  assert.equal(resetTokenOwner(state, token), 'did:plc:alice')
  assert.match(sent[0].text, /30 minutes/)
  assert.match(sent[0].text, /If you didn't ask for this, ignore this email/)

  // Three per account per hour, by handle or email alike; then nothing, with no sign of it to the asker.
  assert.equal(await requestReset(d, 'alice@mail.test', '2.2.2.2'), 1)
  assert.equal(await requestReset(d, 'alice', '3.3.3.3'), 1)
  assert.equal(await requestReset(d, 'alice', '4.4.4.4'), 0)
  assert.equal(sent.length, 3)
  assert.equal(outcomes.at(-1), 'none')
  assert.ok(outcomes.includes('limited-account'))
  // Only the newest link works.
  assert.equal(resetTokenOwner(state, token), undefined)

  // Per address.
  const perIp = deps({ perIp: new HourlyLimiter(1), perAccount: new HourlyLimiter(10) })
  assert.equal(await requestReset(perIp, 'nobody', '5.5.5.5'), 0)
  assert.equal(await requestReset(perIp, 'alice', '5.5.5.5'), 0)
  assert.equal(outcomes.at(-1), 'limited-ip')
  assert.equal(sent.length, 3)

  // A PDS that can't be reached: no email, no throw.
  assert.equal(await requestReset(deps({ perAccount: new HourlyLimiter(10), onPds: async () => { throw new Error('down') } }), 'alice', '6.6.6.6'), 0)
})
