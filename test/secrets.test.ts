// Secrets at rest: with LANGUID_SECRET_KEY, state.json keeps passwords and tokens sealed and gives
// them back plain; without the key a sealed file refuses to load rather than lose them.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('state.json seals secrets with LANGUID_SECRET_KEY and opens them again', async () => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-secrets-'))
  const { loadState, saveState, sealStateAsService } = await import('../src/state.ts')
  // The service seals its state (createService); a CLI or test with a key in its env doesn't (src/state.ts).
  sealStateAsService(true)
  const plain = {
    pds: 'http://pds',
    serviceToken: 'install-token',
    owner: { handle: 'o', did: 'did:plc:o', password: 'owner-pw' },
    agents: { scout: { name: 'scout', owner: 'did:plc:o', space: 'at://x', agent: { handle: 's', did: 'did:plc:s', password: 'agent-pw' } } },
    deletedAgents: {
      old: {
        name: 'old',
        owner: 'did:plc:o',
        space: 'at://y',
        agent: { handle: 'old', did: 'did:plc:old', password: 'deleted-agent-pw' },
        authority: { handle: 'auth', did: 'did:plc:auth', password: 'deleted-auth-pw' },
        deletedAt: '2026-11-01T00:00:00Z',
        purgeAfter: '2026-12-01T00:00:00Z',
      },
    },
    runners: {},
    discordBots: { app: { appId: 'app', token: 'bot-token', owner: 'did:plc:o', agent: 'scout', name: 'scout', botUserId: 'b', discordOwner: 'u', addedAt: '' } },
  } as any

  delete process.env.LANGUID_SECRET_KEY
  saveState(plain)
  const file = path.join(process.env.LANGUID_HOME, 'state.json')
  assert.match(fs.readFileSync(file, 'utf8'), /agent-pw/, 'no key: kept as it was')
  assert.match(fs.readFileSync(file, 'utf8'), /deleted-agent-pw/, 'no key: deleted agent password kept plain')

  process.env.LANGUID_SECRET_KEY = crypto.randomBytes(32).toString('base64')
  const loaded = loadState()
  loaded.telegramBots = { t: { token: 'tg-token', secret: 'tg-secret' } } as unknown as typeof loaded.telegramBots
  loaded.accounts = [{ url: 'u', did: 'd', handle: 'h', token: 'acct-token', runner: { name: 'r', token: 'runner-token' } }]
  const before = JSON.stringify(loaded)
  saveState(loaded)
  assert.equal(JSON.stringify(loaded), before, 'saving leaves the caller\'s state as it was')
  const disk = fs.readFileSync(file, 'utf8')
  for (const secret of ['install-token', 'owner-pw', 'agent-pw', 'deleted-agent-pw', 'deleted-auth-pw', 'bot-token', 'tg-token', 'tg-secret', 'acct-token', 'runner-token']) {
    assert.ok(!disk.includes(secret), `${secret} is sealed`)
  }
  const back = loadState()
  assert.equal(back.agents.scout.agent.password, 'agent-pw')
  assert.equal(back.deletedAgents!.old.agent.password, 'deleted-agent-pw')
  assert.equal(back.deletedAgents!.old.authority!.password, 'deleted-auth-pw')
  assert.equal(back.owner!.password, 'owner-pw')
  assert.equal(back.discordBots!.app.token, 'bot-token')
  assert.equal(back.serviceToken, 'install-token')
  assert.equal(back.telegramBots!.t.secret, 'tg-secret')
  assert.equal(back.accounts![0].runner!.token, 'runner-token')
  assert.equal(back.accounts![0].token, 'acct-token')

  process.env.LANGUID_SECRET_KEY = crypto.randomBytes(32).toString('base64')
  assert.throws(() => loadState(), /wrong key/)
  delete process.env.LANGUID_SECRET_KEY
  assert.throws(() => loadState(), /set LANGUID_SECRET_KEY/)
  process.env.LANGUID_SECRET_KEY = 'short'
  assert.throws(() => loadState(), /32 bytes/)
  delete process.env.LANGUID_SECRET_KEY
})

test('saveState enforces 0700 on LANGUID_HOME and leaves no temp files behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-home-mode-'))
  fs.chmodSync(dir, 0o755)
  process.env.LANGUID_HOME = dir
  delete process.env.LANGUID_SECRET_KEY
  const { saveState } = await import('../src/state.ts')
  saveState({ pds: 'http://pds', agents: {}, runners: {} })
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(dir, 'state.json')).mode & 0o777, 0o600)
  assert.deepEqual(fs.readdirSync(dir), ['state.json'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('an unchanged secret keeps its sealed form across saves, and a new key seals afresh', async () => {
  const { seal, unseal } = await import('../src/secrets.ts')
  const saved = process.env.LANGUID_SECRET_KEY
  try {
    process.env.LANGUID_SECRET_KEY = crypto.randomBytes(32).toString('base64')
    const a = seal('memo-secret')
    assert.equal(seal('memo-secret'), a, 'sealed once, reused')
    assert.equal(unseal(a), 'memo-secret')
    assert.notEqual(seal('other-secret'), a)
    process.env.LANGUID_SECRET_KEY = crypto.randomBytes(32).toString('base64')
    const b = seal('memo-secret')
    assert.notEqual(b, a, 'another key: sealed again')
    assert.equal(unseal(b), 'memo-secret')
    assert.throws(() => unseal(a), /wrong key/)
  } finally {
    if (saved === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = saved
  }
})
