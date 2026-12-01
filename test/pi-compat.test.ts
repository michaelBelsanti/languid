import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai'
import { MESSAGES_NOTE } from '../src/store.ts'
import { TOOL_SPECS } from '../src/tools.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('task tool description and system messages note advertise subagent spawning clearly', () => {
  const task = TOOL_SPECS.find((s) => s.name === 'task')!
  assert.match(task.description, /subagent/i)
  assert.match(task.description, /child thread/i)
  assert.match(task.description, /cannot spawn nested tasks/i)
  assert.match(MESSAGES_NOTE, /spawn background subagents/i)
  assert.match(MESSAGES_NOTE, /task tool is offered/i)
})

test('service negotiates Pi tools in model.stream', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-picompat-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `picompat${sfx}.test`)
  const entry = await createAgent(state, `p${sfx}`)
  const token = crypto.randomBytes(16).toString('hex')
  const faux = fauxProvider({ tokensPerSecond: 100 })
  const models = createModels()
  models.setProvider(faux.provider)
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models, discord: false, wakeups: false, telemetry: false })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) {
      await deleteAccount(pds, did).catch(() => {})
    }
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const thread = await client.createThread('pi compat')
  await client.recordMessage(thread, { role: 'user', content: 'hello', timestamp: Date.now() })
  const label = { ...faux.getModel(), provider: 'languid', id: `${faux.provider.id}/${faux.getModel().id}` } as any

  // 1. Old Pi client sending a subset of tools: server does not offer task or block_read, nor
  // computer tools while the agent has no computer.
  faux.setResponses([
    (ctx) => {
      const names = (((ctx.messages[0] as any)?.toolsAdded ?? []) as any[]).map((tool) => tool.name)
      assert.deepEqual(names.sort(), ['xrpc'])
      assert.ok(!names.includes('task'))
      assert.ok(!names.includes('block_read'))
      return fauxAssistantMessage('subset ok')
    },
  ])
  const subset = await client.streamModel(label, thread, { tools: ['read', 'ls', 'xrpc', 'feedback_inbox'] }).result()
  assert.equal(subset.stopReason, 'stop', subset.errorMessage ?? '')

  // 2. Omitted tools (e.g. client 1.1.0): post-1.1.0 tools are withheld.
  faux.setResponses([
    (ctx) => {
      const names = (((ctx.messages[0] as any)?.toolsAdded ?? []) as any[]).map((tool) => tool.name)
      for (const post110 of ['web_search', 'web_fetch', 'notify', 'feedback_triage']) {
        assert.ok(!names.includes(post110), `post-1.1.0 tool ${post110} withheld for legacy client`)
      }
      return fauxAssistantMessage('legacy ok')
    },
  ])
  const legacy = await client.streamModel(label, thread).result()
  assert.equal(legacy.stopReason, 'stop', legacy.errorMessage ?? '')

  // 3. Incompatible client (zero overlapping tools): fails clearly before calling model.
  const bad = await client.streamModel(label, thread, { tools: ['nonexistent_tool'] }).result()
  assert.equal(bad.stopReason, 'error')
  assert.match(bad.errorMessage ?? '', /IncompatibleClient/)
  assert.match(bad.errorMessage ?? '', /languid update/)
})
