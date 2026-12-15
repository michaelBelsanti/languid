// Machine runs in the one turn loop (ThreadTurn with a Machine profile): only the tools the Machine's
// policy grants, asking the owner through the same approve hook as any conversation, the reply that
// calls nothing naming the wakeup, a step limit, and picking up after a restart from recorded answers.
// Real Spaces PDS, faux inference.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { scaled } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('a Machine run is a conversation in the turn loop: its tools, the same asks, a named wakeup, no step cap outside eval trials, resume', { skip: skipWithoutStack(up), timeout: scaled(60_000) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-machine-turn-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Harness } = await import('../src/harness.ts')
  const { estimateContext } = await import('../src/compaction.ts')
  const { NSID } = await import('../src/records.ts')
  const { DEFAULT_POLICY } = await import('../src/policy.ts')
  const { MAX_STEPS, machinePolicy, permissionsFrom } = await import('../src/machines.ts')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `mt${sfx}.test`)
  const entry = await createAgent(state, `t${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const asked: { tool: string; args: string }[] = []
  let answer: boolean | string = true
  const h = new Harness(state, entry, await agentSession(state, entry), models, {
    approve: async (call: { tool: string; argumentsJson: string }) => {
      asked.push({ tool: call.tool, args: call.argumentsJson })
      return answer
    },
  })
  // The owner's answers are their records, in their own repo of the space (store.ts approvers).
  const owner = await installationAuthority(state)
  h.approverActor = async () => owner
  await h.load()
  if (!h.blocks.has('notes')) await h.createBlock('notes', 'Notes', '', true)
  const machineUri = `at://${entry.agent.did}/${NSID.machine}/m${sfx}`
  let n = 0
  /** A Machine run's thread and wakeup, as a sweep would make them. */
  const wakeupIn = async (prompt: string) => {
    const thread = (await h.newThread(`machine ${++n}`)).rkey
    const rkey = `w${sfx}${n}`
    await h.repo.put(NSID.wakeup, rkey, { $type: NSID.wakeup, source: { uri: machineUri, cid: 'bafyreid27zk7lbis4zw5fz4podbvbs4fc5ivwji3dmrwa6zggnj4bnd57u' }, kind: 'machine', scheduledFor: '2026-11-26T00:00:00.000Z', prompt, thread, createdAt: '2026-11-26T00:00:00.000Z' })
    const wakeup = (await h.repo.get(NSID.wakeup, rkey))!
    h.remember([wakeup])
    return { thread, wakeup }
  }
  const named = (thread: string, w: { uri: string }) => h.liveMessages(thread).filter((m) => m.value.wakeup?.uri === w.uri)
  const append = (id: string, tool = 'block_append') => fauxToolCall(tool, { call_intention: 'Note it down', label: 'notes', text: `x${id}` }, { id })
  const asks = machinePolicy(DEFAULT_POLICY, { permissions: permissionsFrom({ editMemory: true, askMemory: true }) })
  const free = machinePolicy(DEFAULT_POLICY, { permissions: permissionsFrom({ editMemory: true }) })

  // A summary is the same request plus one question, not an ordinary chat with extra tools.
  const checkCompaction = (thread: string, policy: typeof asks) => {
    const expected = h.compileTranscript(thread, h.machineAgentTools(policy), h.turn(thread).options)
    // The provider's count for the final reply is a floor even when the estimate is smaller.
    const final = expected.findLast((m) => m.role === 'assistant')
    assert.equal(h.contextTokens(thread), Math.max(estimateContext(expected), final?.usage.totalTokens ?? 0), 'only count the prompt and tools the routine gets')
    const summary = h.summaryRequestMessages(thread, { role: 'assistant', at: '2026-11-26T00:00:00.000Z', opening: 'Keep this.' }, false)
    const contents = (messages: typeof expected) => messages.map(({ timestamp, ...m }) => m)
    assert.deepEqual(contents(summary.slice(0, -1)), contents(expected), 'no chat-only tools or spurious tool updates in a routine summary')
  }

  // Asks before editing memory, through the conversation's approve hook; allowed, the edit runs.
  {
    const { thread, wakeup } = await wakeupIn('Keep notes.')
    let tools: string[] = []
    faux.setResponses([
      (context: any) => {
        tools = (context.messages[0]?.toolsAdded ?? context.tools ?? []).map((x: any) => x.name).sort()
        return fauxAssistantMessage([append('a'), append('b', 'bash')], { stopReason: 'toolUse' })
      },
      fauxAssistantMessage([fauxText('Noted.')]),
    ])
    assert.equal(await h.turn(thread).run({}, { machine: { wakeup, policy: asks, maxSteps: MAX_STEPS } }), true)
    assert.deepEqual(tools, ['memory', 'memory_query', 'memory_search'], 'only what the Machine may use (block_append still runs, as an old name)')
    assert.deepEqual(asked.map((a) => a.tool), ['block_append'])
    assert.match(h.blocks.get('notes')!.value.value, /xa/)
    const bash = h.results.find((r) => r.value.thread === thread && r.value.output.includes('bash'))
    assert.match(bash!.value.output, /Tool bash not found/, 'a tool it is not given is refused, as in any conversation')
    assert.equal(named(thread, wakeup).length, 1, 'only the reply that calls nothing names the wakeup')
    assert.match(JSON.stringify(named(thread, wakeup)[0].value.parts), /Noted/)
    checkCompaction(thread, asks)
  }

  // Denied by the owner: the call gets an error result, and the run goes on to finish.
  {
    asked.length = 0
    answer = false
    const { thread, wakeup } = await wakeupIn('Keep notes.')
    faux.setResponses([fauxAssistantMessage([append('c')], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('Left it.')])])
    await h.turn(thread).run({}, { machine: { wakeup, policy: asks, maxSteps: MAX_STEPS } })
    assert.equal(asked.length, 1)
    assert.doesNotMatch(h.blocks.get('notes')!.value.value, /xc/)
    assert.match(h.results.find((r) => r.value.thread === thread)!.value.output, /denied/)
    assert.equal(named(thread, wakeup).length, 1)
    answer = true
  }

  // A real run has no step cap: it goes on until the model stops calling tools.
  {
    const { thread, wakeup } = await wakeupIn('Long.')
    faux.setResponses([...Array.from({ length: 12 }, (_, i) => fauxAssistantMessage([append(`g${i}`)], { stopReason: 'toolUse' })), fauxAssistantMessage([fauxText('Done.')])])
    await h.turn(thread).run({}, { machine: { wakeup, policy: free } })
    const replies = h.liveMessages(thread).filter((m) => m.value.role === 'assistant')
    assert.equal(replies.length, 13)
    assert.doesNotMatch(JSON.stringify(named(thread, wakeup)), /used its/)
  }

  // An eval trial's step limit: a closing note names the wakeup, so the run doesn't go round again.
  {
    const { thread, wakeup } = await wakeupIn('Loop.')
    faux.setResponses(Array.from({ length: 3 }, (_, i) => fauxAssistantMessage([append(`l${i}`)], { stopReason: 'toolUse' })))
    await h.turn(thread).run({}, { machine: { wakeup, policy: free, maxSteps: 3 } })
    const replies = h.liveMessages(thread).filter((m) => m.value.role === 'assistant')
    assert.equal(replies.length, 4)
    assert.match(JSON.stringify(named(thread, wakeup)[0].value.parts), /used its 3 steps/)
  }

  // A Machine with no tools: one short reply, as schedules made.
  {
    const { thread, wakeup } = await wakeupIn('Say hi.')
    let maxTokens: number | undefined
    faux.setResponses([(context: any, options: any) => {
      maxTokens = options?.maxTokens
      assert.ok(!(context.messages[0]?.toolsAdded ?? context.tools ?? []).length)
      return fauxAssistantMessage([fauxText('Hi.')])
    }])
    const policy = machinePolicy(DEFAULT_POLICY, {})
    await h.turn(thread).run({}, { machine: { wakeup, policy, maxSteps: MAX_STEPS } })
    checkCompaction(thread, policy)
    assert.equal(maxTokens, 1024)
    assert.equal(named(thread, wakeup).length, 1)
  }

  // After a restart: the reply's call waited on a question the owner has since answered. The next
  // run settles it with the recorded answer (asking nobody) and goes on.
  {
    asked.length = 0
    const { thread, wakeup } = await wakeupIn('Keep notes.')
    await h.persistAssistant(thread, fauxAssistantMessage([append('r')], { stopReason: 'toolUse' }) as any)
    const call = h.calls.find((c) => c.value.thread === thread)!
    await h.repo.put(NSID.approvalRequest, `q${sfx}`, { $type: NSID.approvalRequest, thread, call: { uri: call.uri, cid: call.cid }, tool: 'block_append', arguments: call.value.argumentsJson, expiresAt: '9999-12-31T23:59:59.000Z', createdAt: new Date().toISOString() })
    const req = (await h.repo.get(NSID.approvalRequest, `q${sfx}`))!
    await new SpaceRepo(owner, entry.space).put(NSID.toolApproval, `q${sfx}`, { $type: NSID.toolApproval, request: { uri: req.uri, cid: req.cid }, call: { uri: call.uri, cid: call.cid }, approved: true, by: owner.did, via: 'test', createdAt: new Date().toISOString() })
    await h.load()
    faux.setResponses([fauxAssistantMessage([fauxText('Done after the restart.')])])
    await h.turn(thread).run({}, { machine: { wakeup, policy: asks, maxSteps: MAX_STEPS } })
    assert.equal(asked.length, 0, 'the recorded answer stands; nobody is asked again')
    assert.match(h.blocks.get('notes')!.value.value, /xr/)
    assert.equal(named(thread, wakeup).length, 1)
  }
})
