// A reply whose prompt snapshot blob vanished before the reply was written (src/store.ts
// persistAssistant): the snapshots are uploaded again and the reply is written, not lost as a model error.
// Against the dev stack (./dev/stack up).

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { XrpcError } from '../src/atproto/xrpc.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a reply is written after its snapshot blob went missing', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `b${sfx}`, { model: { provider: faux.getModel().provider, model: faux.getModel().id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const h = new Harness(state, entry, session, models as never)
  await h.load()
  const thread = (await h.newThread('blob')).rkey
  const context = await h.stepContext({ content: 'You are a test agent.' }, {})
  const before = context.system!.blob

  // The first write fails as the PDS does when a blob it names is gone; count uploads from here.
  let uploads = 0
  const upload = session.upload.bind(session)
  session.upload = ((...a: Parameters<typeof upload>) => {
    uploads++
    return upload(...a)
  }) as typeof session.upload
  const repo = h.repo as unknown as { session: { call: (...a: unknown[]) => Promise<unknown> } }
  const call = repo.session.call.bind(repo.session)
  let failed = false
  repo.session.call = (nsid: unknown, ...rest: unknown[]) => {
    if (!failed && String(nsid).endsWith('createRecord')) {
      failed = true
      return Promise.reject(new XrpcError(String(nsid), 400, 'BlobNotFound', 'Could not find blob'))
    }
    return call(nsid, ...rest)
  }

  const msg = { role: 'assistant', content: [{ type: 'text', text: 'hello' }], api: 'faux', provider: 'faux', model: 'faux', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() }
  await h.persistAssistant(thread, msg as never, {}, { context })
  assert.equal(failed, true)
  assert.ok(uploads >= 1, 'uploaded the snapshots again')
  const saved = h.messages.at(-1)!
  assert.equal(saved.value.thread, thread)
  assert.ok(saved.value.context?.system?.blob, 'the written reply still names its system snapshot')
  assert.equal(saved.value.context?.system?.sha256, context.system!.sha256)
  assert.ok(before)
})
