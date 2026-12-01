// An account that already exists on the PDS becomes the installation owner with its password
// (`languid init --existing`; the Spaces beta refuses app passwords), and LANGUID_ADMIN_DIDS grants admin. The end-to-end part runs against
// the dev stack (./dev/stack up).

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fauxProvider } from '@earendil-works/pi-ai'
import { adminDids, isAdmin } from '../src/admins.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('LANGUID_ADMIN_DIDS: commas or spaces, DIDs only, no duplicates', () => {
  assert.deepEqual(adminDids(undefined), [])
  assert.deepEqual(adminDids(''), [])
  assert.deepEqual(adminDids('did:plc:a, did:web:b.example did:plc:a,,not-a-did'), ['did:plc:a', 'did:web:b.example'])
})

test('admins: the installation owner and listed DIDs; nobody else, and never an empty DID', () => {
  assert.equal(isAdmin('did:plc:owner', 'did:plc:owner', ''), true)
  assert.equal(isAdmin('did:plc:x', 'did:plc:owner', 'did:plc:x'), true)
  assert.equal(isAdmin('did:plc:y', 'did:plc:owner', 'did:plc:x'), false)
  assert.equal(isAdmin('did:plc:x', '', 'did:plc:x'), true, 'an admin list works before an owner exists')
  assert.equal(isAdmin(undefined, 'did:plc:owner', 'did:plc:owner'), false)
  assert.equal(isAdmin('', '', ''), false)
})

test('an existing account becomes the owner with its password, and its agents get spaces under it', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-existing-owner-'))
  const { loadState } = await import('../src/state.ts')
  const m = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { formatSpaceUri } = await import('../src/space-uri.ts')
  const { NSID } = await import('../src/records.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  // An account someone made on their PDS before Languid.
  const mine = await m.createAccount(pds, `ex${sfx}.test`)
  const made: string[] = [mine.did]
  t.after(async () => {
    for (const did of made) await m.deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await Session.login(pds, mine.did, mine.password)
  const { password: appPassword } = await session.call('com.atproto.server.createAppPassword', { body: { name: 'languid' } })
  assert.equal(m.isAppPasswordSession(await Session.login(pds, mine.did, appPassword)), true)
  assert.equal(m.isAppPasswordSession(session), false)

  const state = loadState()
  await assert.rejects(m.adoptOwner(state, `ex${sfx}.test`, 'wrong-wrong-wrong-wrong'), /couldn't sign in as ex.*give its password/s)
  assert.equal(state.owner, undefined, 'a failed sign-in sets no owner')
  await assert.rejects(m.adoptOwner(state, `nobody${sfx}.test`, mine.password), /isn't a handle/)
  // The Spaces beta refuses app-password sessions on every space method, so they are refused here.
  await assert.rejects(m.adoptOwner(state, `ex${sfx}.test`, appPassword), /app password.*Spaces beta/s)
  await session.call('com.atproto.space.listSpaces')
  await assert.rejects((await Session.login(pds, mine.did, appPassword)).call('com.atproto.space.listSpaces'), /Bad token scope/)
  assert.equal(state.owner, undefined)

  const owner = await m.adoptOwner(state, `@EX${sfx}.test`, mine.password)
  assert.deepEqual({ handle: owner.handle, did: owner.did }, { handle: `ex${sfx}.test`, did: mine.did })
  assert.equal(loadState().owner?.did, mine.did, 'the owner is saved')
  assert.equal((await m.adoptOwner(state, `ex${sfx}.test`, mine.password)).did, mine.did, 'running it again is a no-op')
  await assert.rejects(m.adoptOwner(state, `other${sfx}.test`, mine.password), /already has owner/)

  // The password is enough for what the service does as the owner: agents' spaces, and space types.
  const faux = fauxProvider()
  const agent = await m.createAgent(state, `a${sfx}`, { model: { provider: faux.getModel().provider, model: faux.getModel().id } })
  made.push(agent.agent.did)
  assert.equal(agent.space, formatSpaceUri({ spaceDid: mine.did, spaceType: NSID.spaceAgent, skey: `a${sfx}` }))
  const asOwner = await Session.login(pds, owner.did, owner.password)
  const where = { repo: owner.did, collection: 'com.atproto.lexicon.schema', rkey: `test.languid.x${sfx}` }
  await asOwner.call('com.atproto.repo.putRecord', { body: { ...where, record: { $type: 'com.atproto.lexicon.schema', lexicon: 1, id: where.rkey, defs: {} } } })
})
