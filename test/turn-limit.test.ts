// A final answer on step 40 succeeds. A tool on step 40 still needs an answer, but only a
// deliberate resume can spend another step. No service, real provider or computer involved.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai'
import { Harness, runFailureText } from '../src/harness.ts'
import { MemorySpace } from '../src/memory-space.ts'
import { NSID, now } from '../src/records.ts'

test('the step limit leaves completed tools ready to resume and accepts a final answer at the limit', async () => {
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const owner = 'did:plc:evalowner000000000000000'
  const did = 'did:plc:evalagent000000000000000'
  const space = `at://${owner}/space/ai.languid.space.agent/limit`
  const entry = { name: 'limit', agent: { did, handle: 'limit.test', password: '' }, owner, space }
  const config = { $type: NSID.agentConfig, provider: model.provider, model: model.id, systemPrompt: 'Test', createdAt: now(), updatedAt: now() }
  const session = new MemorySpace({ did, space, records: [{ collection: NSID.agentConfig, rkey: 'self', value: config }] })
  const h = new Harness({ pds: 'https://pds.invalid', agents: { limit: entry }, runners: {} } as never, entry, session, models)
  await h.load()
  const replies = (n: number) => [...Array.from({ length: n }, () => fauxAssistantMessage([
    fauxToolCall('memory', { command: 'view', path: 'ai.languid.file/', call_intention: 'List files' }),
  ], { stopReason: 'toolUse' })), fauxAssistantMessage('Done')]

  const exact = (await h.newThread('answer at the limit')).rkey
  faux.setResponses(replies(39))
  await h.prompt(exact, 'check')
  assert.equal(h.liveMessages(exact).at(-1)?.value.stopReason, 'stop')
  assert.equal(h.results.length, 39)

  const th = (await h.newThread('tool at the limit')).rkey
  faux.setResponses(replies(40))
  await assert.rejects(h.prompt(th, 'check'), /40-step limit/)
  assert.equal(runFailureText(h.messages.at(-1)?.value.errorMessage), 'Reached the 40-step limit')
  assert.equal(faux.getPendingResponseCount(), 1)
  assert.ok(h.canContinue(th))
  const results = () => h.results.filter((r) => r.value.thread === th && !r.value.isError)
  assert.equal(results().length, 40)
  assert.equal(await h.turn(th).run({}, { resume: true }), true)
  assert.equal(h.liveMessages(th).at(-1)?.value.stopReason, 'stop')
  assert.equal(results().length, 40)
  assert.equal(faux.getPendingResponseCount(), 0)

  // The outer run loop must not claim success either, if the final answer has a follow-up.
  const queued = (await h.newThread('new message at the limit')).rkey
  let sent = false
  h.turn(queued).hooks = { beforeRequest: async () => {
    if (sent || h.liveMessages(queued).at(-1)?.value.stopReason !== 'stop') return
    sent = true
    await h.persistUser(queued, { role: 'user', content: 'one more', timestamp: Date.now() })
  } }
  faux.setResponses([...replies(39), fauxAssistantMessage('Follow-up')])
  await assert.rejects(h.prompt(queued, 'check'), /40-step limit/)
  assert.ok(h.pending(queued))
  assert.equal(faux.getPendingResponseCount(), 1)
  assert.equal(await h.turn(queued).run({}, { resume: true }), true)
  assert.ok(!h.pending(queued))
  assert.equal(faux.getPendingResponseCount(), 0)
})
