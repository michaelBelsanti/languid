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
  const { agentNameFromHandle, checkHandle, createAccount, deleteAccount, ensureOwner, moveHandle, rehandle, resolveHandle } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')

  assert.throws(() => checkHandle('pds.languid.ai'), /reserved/)
  assert.throws(() => checkHandle('WWW.languid.ai'), /reserved/)
  checkHandle('scout.languid.ai')
  await assert.rejects(createAccount(pds, 'admin.test'), /reserved/)
  // Staff names are an admin's to give; host names are no one's.
  assert.throws(() => checkHandle('ops.languid.ai'), /only an admin/)
  checkHandle('ops.languid.ai', { admin: true })
  assert.throws(() => checkHandle('pds.languid.ai', { admin: true }), /host names/)
  // The installation's own names come from its settings; none are added by default.
  checkHandle('support.languid.ai')
  checkHandle('sites.languid.ai')
  process.env.LANGUID_STAFF_NAMES = 'support, Help'
  process.env.LANGUID_RESERVED_NAMES = 'sites'
  try {
    assert.throws(() => checkHandle('support.languid.ai'), /only an admin/)
    assert.throws(() => checkHandle('help.languid.ai'), /only an admin/)
    checkHandle('help.languid.ai', { admin: true })
    assert.throws(() => checkHandle('sites.languid.ai', { admin: true }), /host names/)
  } finally {
    delete process.env.LANGUID_STAFF_NAMES
    delete process.env.LANGUID_RESERVED_NAMES
  }

  // A full handle names the agent; a bare name or another domain is refused with the handle to use.
  assert.equal(agentNameFromHandle('Design.languid.ai', '.languid.ai'), 'design')
  assert.equal(agentNameFromHandle('@design.languid.ai', '.languid.ai'), 'design')
  assert.throws(() => agentNameFromHandle('design', '.languid.ai'), /full handle, like design\.languid\.ai/)
  assert.throws(() => agentNameFromHandle('design.bsky.social', '.languid.ai'), /like design\.languid\.ai/)

  // "design" is only on the PDS's own reserved list: refused for anyone else, made for an admin
  // (a throwaway handle, then the admin updateAccountHandle).
  const held = await resolveHandle(pds, 'design.test')
  if (held) await deleteAccount(pds, held)
  await assert.rejects(createAccount(pds, 'design.test'), /only an admin/)
  const design = await createAccount(pds, 'design.test', undefined, { admin: true })
  t.after(() => deleteAccount(pds, design.did))
  assert.equal(design.handle, 'design.test')
  assert.equal(await resolveHandle(pds, 'design.test'), design.did)
  await Session.reuse(pds, design.did, design.password)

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
