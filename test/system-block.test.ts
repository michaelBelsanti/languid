// The languid-system block: one text from Languid, synced into every agent's space on load, read-only,
// pinned by default, and the agent's pin kept across updates. Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('every agent gets the languid-system block on load, and keeps their pin when Languid updates it', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { SYSTEM_LABEL, SYSTEM_DESCRIPTION, languidSystemMemory } = await import('../src/records.ts')
  const { urlFromThread } = await import('../src/methods.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const entry = await createAgent(state, `s${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const models = createModels()
  models.setProvider(faux.provider)
  const open = async (value: string) => {
    const h = new Harness(state, entry, session, models)
    h.system = { origin: 'https://languid.test', description: SYSTEM_DESCRIPTION, value }
    await h.load()
    return h
  }

  // Without the service's text (local use, evals), nothing is added.
  const local = new Harness(state, entry, session, models)
  await local.load()
  assert.equal(local.blocks.has(SYSTEM_LABEL), false)

  // An agent made before the block existed gets it, pinned and read-only.
  const v1 = languidSystemMemory({ origin: 'https://languid.test' })
  const h = await open(v1)
  const b = h.blocks.get(SYSTEM_LABEL)!.value
  assert.equal(b.value, v1)
  assert.equal(b.pinned, true)
  assert.equal(b.readOnly, true)
  assert.match(h.renderSystemPrompt(), /<file path="ai\.languid\.file\/languid-system\.md"[^>]*read_only="true">/)
  await assert.rejects(h.rewriteBlock(SYSTEM_LABEL, 'mine now'), /read-only/)
  const cid = h.blocks.get(SYSTEM_LABEL)!.cid

  // Loading again with the same text writes nothing.
  const again = await open(v1)
  assert.equal(again.blocks.get(SYSTEM_LABEL)!.cid, cid)

  // A Machine run lists it instead of showing it in full.
  assert.doesNotMatch(again.renderSystemPrompt({ machine: { policy: again.policy() } }), /<file path="ai\.languid\.file\/languid-system\.md"/)
  assert.match(again.renderSystemPrompt({ machine: { policy: again.policy() } }), /ai\.languid\.file\/languid-system\.md \(/)

  // The agent unpins it; Languid's next text reaches them and the block stays unpinned.
  await again.pinBlock(SYSTEM_LABEL, false)
  const v2 = `${v1}\n- A new note.`
  const updated = await open(v2)
  assert.equal(updated.blocks.get(SYSTEM_LABEL)!.value.value, v2)
  assert.equal(updated.blocks.get(SYSTEM_LABEL)!.value.pinned, false)
  assert.doesNotMatch(updated.renderSystemPrompt(), /<file path="ai\.languid\.file\/languid-system\.md"/)

  // web_fetch reads Languid's own docs without asking, and nothing else on the origin.
  assert.equal(urlFromThread(updated, 'https://languid.test/docs/machines.md'), true)
  assert.equal(urlFromThread(updated, 'https://languid.test/llms.txt'), true)
  assert.equal(urlFromThread(updated, 'https://languid.test/docs'), true)
  assert.equal(urlFromThread(updated, 'https://languid.test/docs/machines.md?x=secret'), false)
  // Any plain public page opens too now (plainPublicPage); a query string on someone else's site still asks.
  assert.equal(urlFromThread(updated, 'https://evil.test/docs/machines.md?x=secret'), false)
})
