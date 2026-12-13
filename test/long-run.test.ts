// A chat run has no step count: it goes on while the model keeps calling tools, past the old
// 40-step cap. No service, real provider or computer involved.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai'
import { Harness } from '../src/harness.ts'
import { MemorySpace } from '../src/memory-space.ts'
import { NSID, now } from '../src/records.ts'

test('a run keeps going past 40 steps until the model stops calling tools', async () => {
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const owner = 'did:plc:evalowner000000000000000'
  const did = 'did:plc:evalagent000000000000000'
  const space = `at://${owner}/space/ai.languid.space.agent/long`
  const entry = { name: 'long', agent: { did, handle: 'long.test', password: '' }, owner, space }
  const config = { $type: NSID.agentConfig, provider: model.provider, model: model.id, systemPrompt: 'Test', createdAt: now(), updatedAt: now() }
  const session = new MemorySpace({ did, space, records: [{ collection: NSID.agentConfig, rkey: 'self', value: config }] })
  const h = new Harness({ pds: 'https://pds.invalid', agents: { long: entry }, runners: {} } as never, entry, session, models)
  await h.load()
  // Distinct arguments each step, so the repeat-failure stop never fires.
  const steps = 60
  faux.setResponses([...Array.from({ length: steps }, (_, i) => fauxAssistantMessage([
    fauxToolCall('memory', { command: 'view', path: `ai.languid.file/${i}`, call_intention: 'List files' }),
  ], { stopReason: 'toolUse' })), fauxAssistantMessage('Done')])

  const th = (await h.newThread('long run')).rkey
  await h.prompt(th, 'check')
  assert.equal(h.liveMessages(th).at(-1)?.value.stopReason, 'stop')
  assert.equal(h.results.filter((r) => r.value.thread === th).length, steps)
  assert.equal(faux.getPendingResponseCount(), 0)
  assert.ok(!h.pending(th))
})
