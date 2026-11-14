// Handles: reserved names, and moving an account to another handle. Against the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('handles can be moved; reserved names are refused', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-handles-'))
  const { loadState } = await import('../src/state.ts')
  const { checkHandle, createAccount, deleteAccount, ensureOwner, moveHandle, rehandle, resolveHandle } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')

  assert.throws(() => checkHandle('pds.languid.ai'), /reserved/)
  assert.throws(() => checkHandle('WWW.languid.ai'), /reserved/)
  checkHandle('scout.languid.ai')
  await assert.rejects(createAccount(pds, 'admin.test'), /reserved/)

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  const owner = await ensureOwner(state, `ha${sfx}.test`)
  t.after(async () => {
    await deleteAccount(pds, owner.did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // Nothing to do when the domain already matches; a different one lists every account, changing nothing.
  assert.deepEqual(await rehandle(state, '.test', false), [])
  assert.deepEqual(await rehandle(state, '.languid.example', false), [{ did: owner.did, from: `ha${sfx}.test`, to: `ha${sfx}.languid.example` }])
  assert.equal(owner.handle, `ha${sfx}.test`)

  // The DID stays, the old handle is freed, and the account signs in under the new one.
  await moveHandle(pds, owner, `hb${sfx}.test`)
  assert.equal(owner.handle, `hb${sfx}.test`)
  assert.equal(await resolveHandle(pds, `hb${sfx}.test`), owner.did)
  assert.equal(await resolveHandle(pds, `ha${sfx}.test`), null)
  assert.equal((await Session.login(pds, owner.handle, owner.password)).did, owner.did)
  await assert.rejects(moveHandle(pds, owner, 'pds.test'), /reserved/)
})
