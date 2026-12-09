import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type TestContext, test } from 'node:test'
import { ClaudeConnections } from '../src/anthropic.ts'
import { SealedCredentialStore } from '../src/sealed-credentials.ts'

const tmp = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-sealed-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('an empty sign-in file reads as no sign-ins, so the owner is not locked out', async (t) => {
  const file = path.join(tmp(t), 'auth.json')
  fs.writeFileSync(file, '')
  const store = new SealedCredentialStore(file)
  assert.deepEqual(await store.list(), [])
  assert.equal(fs.existsSync(file), false)
  await store.modify('openai-codex', async () => ({ type: 'api_key', key: 'k' }) as never)
  assert.deepEqual((await store.list()).map((c) => c.providerId), ['openai-codex'])
})

test('a damaged sign-in file is set aside, not deleted', async (t) => {
  const dir = tmp(t)
  const file = path.join(dir, 'auth.json')
  fs.writeFileSync(file, '{"openai-codex":{"type":"oau')
  const store = new SealedCredentialStore(file)
  assert.deepEqual(await store.list(), [])
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('auth.json.damaged-')).length, 1)
})

test('an empty key file reads as no key', (t) => {
  const dir = tmp(t)
  const claude = new ClaudeConnections({ dir: () => dir, check: async () => 'ok' })
  fs.writeFileSync(path.join(dir, 'anthropic.json'), '')
  assert.equal(claude.has('alice'), false)
  assert.deepEqual(claude.status('alice'), { status: 'disconnected' })
})
