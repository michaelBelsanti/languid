// A thread's held prompt and its context updates survive a restart (src/prompt-context.ts), and
// trajectory exports show the updates where the model saw them. Against the local dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { isContextUpdate } from '../src/prompt-context.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('after a restart, a thread sends the same prompt and updates it sent before, and exports show them', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-prompt-restore-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `pro${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const entry = await createAgent(state, `pr${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did).catch((e) => console.error(e))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // The agent edits a block mid-run: the next step's request carries a context update for it.
  const seen: { messages: { role: string; content?: unknown }[] }[] = []
  const record = (reply: ReturnType<typeof fauxAssistantMessage>) => (ctx: { messages: { role: string; content?: unknown }[] }) => {
    seen.push(structuredClone(ctx))
    return reply
  }
  faux.setResponses([
    record(fauxAssistantMessage([fauxToolCall('block_create', { call_intention: 'Keep a note', label: 'plans', description: 'Plans', value: 'Ship the cache fix.', pinned: true })], { stopReason: 'toolUse' })),
    record(fauxAssistantMessage([fauxText('Noted.')])),
  ])
  const models = createModels()
  models.setProvider(faux.provider)
  const session = await agentSession(state, entry)
  const h = new Harness(state, entry, session, models)
  await h.load()
  const thread = (await h.newThread('test')).rkey
  await h.prompt(thread, 'remember the plan')
  assert.equal(seen.length, 2)
  const sent = seen[1].messages
  assert.ok(isContextUpdate(sent.at(-1)!), 'the second request ends with an update')
  assert.match(String(sent.at(-1)!.content), /plans/)
  assert.equal(JSON.stringify(sent[0]), JSON.stringify(seen[0].messages[0]), 'the system prompt held')

  // A restart: a new process reads the thread back and sends what was sent, the update in place, nothing new.
  const fresh = new Harness(state, entry, session, models)
  await fresh.load()
  await fresh.prepareThread(thread)
  await fresh.restorePrompt(thread)
  const again = fresh.compileTranscript(thread, fresh.agentTools(thread)) as { role: string; content?: unknown }[]
  // (The request adds sampling hints to each tool on its way out, so compare what the transcript decides.)
  const sys = (m: { content?: unknown; toolsAdded?: { name: string }[] }) => ({ content: m.content, tools: m.toolsAdded?.map((x) => x.name) })
  assert.deepEqual(sys(again[0] as never), sys(sent[0] as never), 'same system prompt and tools')
  const updates = again.filter(isContextUpdate)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].content, sent.at(-1)!.content)
  assert.equal(again.indexOf(updates[0]), sent.length - 1, 'in the same place')
  assert.equal(again.length, sent.length + 1, 'then the reply, and no new update')

  // The export shows it as a user turn right before the reply that followed it.
  const atif = await fresh.exportTrajectory(thread)
  const at = atif.steps.findIndex((s) => (s.extra as { context_update?: boolean } | undefined)?.context_update)
  assert.ok(at > 0, 'an update step')
  assert.equal(atif.steps[at].source, 'user')
  assert.equal(atif.steps[at].message, sent.at(-1)!.content)
  assert.equal(atif.steps[at + 1].source, 'agent')
  assert.equal(atif.steps[at + 1].message, 'Noted.')

  // Loading a tool pack mid-thread keeps messages[0] frozen and restores mid-transcript toolsAdded after restart.
  const packThread = (await h.newThread('pack-test')).rkey
  const packSeen: { messages: { role: string; content?: unknown; toolsAdded?: { name: string }[] }[] }[] = []
  faux.setResponses([
    (ctx: { messages: { role: string; content?: unknown; toolsAdded?: { name: string }[] }[] }) => {
      packSeen.push(structuredClone(ctx))
      return fauxAssistantMessage([fauxToolCall('load_tools', { call_intention: 'Load feedback', pack: 'feedback' })], { stopReason: 'toolUse' })
    },
    (ctx: { messages: { role: string; content?: unknown; toolsAdded?: { name: string }[] }[] }) => {
      packSeen.push(structuredClone(ctx))
      return fauxAssistantMessage([fauxText('Pack loaded.')])
    },
  ])
  await h.prompt(packThread, 'load feedback pack')
  assert.equal(packSeen.length, 2)
  assert.equal(JSON.stringify(packSeen[0].messages[0]), JSON.stringify(packSeen[1].messages[0]), 'leading system prompt and base tools stay frozen when pack loads')
  const midAdded = packSeen[1].messages.filter((m, idx) => idx > 0 && m.role === 'system' && (m.toolsAdded?.length ?? 0) > 0)
  assert.equal(midAdded.length, 1)
  assert.ok(midAdded[0].toolsAdded!.some((t) => t.name === 'feedback'))

  const fresh2 = new Harness(state, entry, session, models)
  await fresh2.load()
  await fresh2.prepareThread(packThread)
  await fresh2.restorePrompt(packThread)
  const restored = fresh2.compileTranscript(packThread, fresh2.agentTools(packThread)) as { role: string; content?: unknown; toolsAdded?: { name: string }[] }[]
  assert.deepEqual(sys(restored[0]), sys(packSeen[0].messages[0]), 'restored leading system prompt matches baseTools')
  const restoredMid = restored.filter((m, idx) => idx > 0 && m.role === 'system' && (m.toolsAdded?.length ?? 0) > 0)
  assert.equal(restoredMid.length, 1)
  assert.deepEqual(restoredMid[0].toolsAdded!.map((t) => t.name), midAdded[0].toolsAdded!.map((t) => t.name))

  // An active agent can have many idle threads. Drop their prompts with their bodies, then
  // restore the exact prefix and tool updates when a thread is used again.
  const before = h.compileTranscript(packThread)
  assert.ok(h.promptContexts.has(packThread))
  h.stubIdle(60_000, (t) => t === thread, Date.now() + 120_000)
  assert.ok(h.promptContexts.has(thread), 'busy thread keeps its prompt')
  assert.ok(h.isStubbed(packThread))
  assert.ok(!h.promptContexts.has(packThread), 'idle thread releases its prompt')
  await h.prepareThread(packThread)
  await h.restorePrompt(packThread)
  assert.deepEqual(h.compileTranscript(packThread), before)
  await h.deleteThread(packThread)
  assert.ok(!h.promptContexts.has(packThread), 'deleting an active thread releases its prompt too')
})
