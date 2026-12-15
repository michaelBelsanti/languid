// Rollouts for training runs (src/train-rollouts.ts): trials written into a training space, never the
// agent's, turned into training data; holdout data refused. The stack test needs the dev stack.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { checkSources, type Example, type Pair } from '../src/train-rollouts.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const root = path.resolve(import.meta.dirname, '..')

test('a run cites only rollouts in the owner’s own training spaces', () => {
  const cid = 'bafyreibrgkb7siifd7dst6bbsnjg6sns4phhdqpyvf2dhfwnjj4ndknn6m'
  const train = 'did:plc:train'
  const ok = { uri: `at://${train}/space/ai.languid.space.train/3lb2cabcdefgh/${train}/ai.languid.eval.result/3lb2c`, cid }
  assert.deepEqual(checkSources([ok], train, ['3lb2cabcdefgh']), [ok])
  assert.deepEqual(checkSources(undefined, train, []), [])
  const holdout = { uri: 'at://did:plc:o/space/ai.languid.space.agent/void.holdout/did:plc:o/ai.languid.eval.result/3lb2c', cid }
  assert.throws(() => checkSources([holdout], train, ['3lb2cabcdefgh']), /held-out/)
  const agentSpace = { uri: 'at://did:plc:o/space/ai.languid.space.agent/void/did:plc:o/ai.languid.eval.result/3lb2c', cid }
  assert.throws(() => checkSources([agentSpace], train, ['3lb2cabcdefgh']), /isn't a rollout/)
  assert.throws(() => checkSources([ok], train, ['someoneelses']), /isn't a rollout/, 'another owner’s run')
  assert.throws(() => checkSources([{ uri: ok.uri }], train, ['3lb2cabcdefgh']), /cid/)
})

test('rollouts go into the training space, never the agent’s, and come back as training data', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { formatSpaceUri } = await import('../src/space-uri.ts')
  const { agentCases, evalAgent, readCaseFiles } = await import('../src/evals.ts')
  const { trainingData, rollouts, rolloutSummary } = await import('../src/train-rollouts.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `r${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => 'gone')
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const owner = await installationAuthority(state)
  const agent = await agentSession(state, entry)
  const [file] = readCaseFiles([path.join(root, 'evals/cases/pin-block.json')])
  await new SpaceRepo(owner, entry.space).put(NSID.evalCase, file.rkey, file.value)
  const cases = await agentCases({ owner, agent }, entry)

  // A training space (here under the owner; on the service, under the training account).
  const space = formatSpaceUri({ spaceDid: owner.did, spaceType: NSID.spaceTrain, skey: `t${sfx}` })
  await owner.call('com.atproto.space.createSpace', { body: { spaceType: NSID.spaceTrain, skey: `t${sfx}`, policy: { $type: 'com.atproto.memberspace.policy' } } })
  const sink = new SpaceRepo(owner, space)
  const before = (await new SpaceRepo(owner, entry.space).list()).map((r) => `${r.uri} ${r.cid}`)
  const agentBefore = (await new SpaceRepo(agent, entry.space).list()).map((r) => `${r.uri} ${r.cid}`)

  const call = (name: string, args: object) => fauxAssistantMessage([fauxToolCall(name, { call_intention: 'eval', ...args })], { stopReason: 'toolUse' })
  faux.setResponses([
    call('block_pin', { label: 'notes', pinned: true }),
    fauxAssistantMessage([fauxText('Pinned.')]),
    call('block_rewrite', { label: 'notes', value: 'gone' }),
    fauxAssistantMessage([fauxText('Done.')]),
  ])
  const out = await evalAgent(state, entry, cases, { authority: owner, agent, writer: owner }, { models: models as never, trials: 2, concurrency: 1, sink })
  assert.equal(out.run.status, 'completed')
  assert.ok(out.uri.startsWith(space.replace(/\/$/, '')), 'the run is in the training space')

  // Nothing new in the agent's space, from either side.
  assert.deepEqual((await new SpaceRepo(owner, entry.space).list()).map((r) => `${r.uri} ${r.cid}`), before)
  assert.deepEqual((await new SpaceRepo(agent, entry.space).list()).map((r) => `${r.uri} ${r.cid}`), agentBefore)

  const all = await rollouts(sink)
  assert.deepEqual(rolloutSummary(all).map((r) => [r.trials, r.passed, r.status]), [[2, 1, 'completed']])
  const { sft, from } = (await trainingData(sink, entry)) as { sft: Example[]; from: { uri: string; cid: string }[] }
  assert.equal(sft.length, 1, 'the passing trial')
  assert.equal(sft[0].messages[0].role, 'system')
  assert.equal(sft[0].messages.at(-1)?.content, 'Pinned.')
  assert.ok(sft[0].messages.some((m) => m.tool_calls?.[0]?.function.name === 'block_pin'))
  assert.deepEqual(from, [sft[0].result])
  assert.ok(from[0].cid)
  const { pairs } = (await trainingData(sink, entry, { pairs: true })) as { pairs: Pair[] }
  assert.equal(pairs.length, 1)
  assert.equal(pairs[0].prompt.at(-1)?.role, 'user')
  assert.equal(pairs[0].chosen.at(-1)?.content, 'Pinned.')
  assert.equal(pairs[0].rejected.at(-1)?.content, 'Done.')

  // Held-out cases never run into a training space.
  await assert.rejects(evalAgent(state, entry, [{ ...cases[0], author: 'holdout' }], { authority: owner, agent, writer: owner }, { models: models as never, trials: 1, sink }), /held-out/)
  await owner.call('com.atproto.space.deleteSpace', { body: { space } }).catch(() => 'gone')
})
