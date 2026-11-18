import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { ChatGPTConnections, XAI } from '../src/chatgpt.ts'
import { SealedCredentialStore } from '../src/sealed-credentials.ts'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function fakeRuntime(url: string) {
  const stored = new Set<string>()
  let succeed: () => void = () => {}
  const runtime = {
    listCredentials: async () => [...stored].map((providerId) => ({ providerId, type: 'oauth' })),
    logout: async (p: string) => { stored.delete(p) },
    login: async (provider: string, _type: string, interaction: any) => {
      interaction.notify({ type: 'device_code', userCode: 'GROK-1234', verificationUri: url })
      await new Promise<void>((resolve) => { succeed = resolve })
      stored.add(provider)
    },
  } as unknown as ModelRuntime
  return { runtime, succeed: () => succeed() }
}

test('Grok sign-in is its own connection beside ChatGPT, and known to routing once done', async (t) => {
  const alice = fakeRuntime('https://accounts.x.ai/device?user_code=GROK-1234')
  const connections = new ChatGPTConnections(async () => alice.runtime)
  t.after(() => connections.close())
  await connections.start('alice', XAI)
  await tick()
  assert.deepEqual(await connections.status('alice', XAI), { status: 'pending', code: 'GROK-1234', url: 'https://accounts.x.ai/device?user_code=GROK-1234' })
  assert.equal((await connections.status('alice')).status, 'disconnected')
  assert.equal(connections.has('alice', XAI), false)
  alice.succeed()
  await tick()
  assert.deepEqual(await connections.status('alice', XAI), { status: 'connected' })
  assert.equal(connections.has('alice', XAI), true)
  await connections.disconnect('alice', XAI)
  assert.equal(connections.has('alice', XAI), false)
})

test('an approval link off x.ai is refused', async (t) => {
  const mallory = fakeRuntime('https://x.ai.evil.test/device')
  const connections = new ChatGPTConnections(async () => mallory.runtime)
  t.after(() => connections.close())
  await connections.start('mallory', XAI)
  await tick()
  assert.equal((await connections.status('mallory', XAI)).status, 'error')
})

test('subscription tokens are sealed on disk, and old plain logins get sealed', async (t) => {
  const prior = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = crypto.randomBytes(32).toString('base64')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sealed-'))
  t.after(() => {
    if (prior === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = prior
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const file = path.join(dir, 'auth.json')
  fs.writeFileSync(file, JSON.stringify({ 'openai-codex': { type: 'oauth', access: 'OLD_ACCESS', refresh: 'OLD_REFRESH', expires: 1 } }))
  const store = new SealedCredentialStore(file)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /OLD_ACCESS|OLD_REFRESH/)
  assert.equal((await store.read('openai-codex') as any).access, 'OLD_ACCESS')
  await store.modify(XAI, async () => ({ type: 'oauth', access: 'GROK_ACCESS', refresh: 'GROK_REFRESH', expires: 2 }))
  const raw = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(raw, /GROK_ACCESS|GROK_REFRESH/)
  assert.equal(JSON.parse(raw)[XAI].expires, 2)
  assert.equal((await store.read(XAI) as any).refresh, 'GROK_REFRESH')
  assert.deepEqual((await store.list()).map((c) => c.providerId).sort(), ['openai-codex', XAI])
  await store.delete(XAI)
  assert.equal(await store.read(XAI), undefined)
})
