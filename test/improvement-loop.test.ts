// End-to-end improvement loop: Machine evals, expanded ForkChanges, agent self-debugging,
// service-verified change proposals (eval_propose + evidence cards), and improvement Machines.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { changeCard, changeCardHtml, changeEvidenceHtml, parseChangeProposal } from '../src/change-card.ts'
import { clipTranscriptForAgent, evalRunEvidence, type RunEvidence } from '../src/evals.ts'
import { approvalsList } from '../src/inbox-page.ts'
import { EVAL_PROPOSE_METHOD, improvementTemplate, machineToolNames, mayOf, MEMORY_MACHINE, permissionsFrom, recordFires, toolEffect, validateMachine } from '../src/machines.ts'
import { machinesPage } from '../src/machines-page.ts'
import { DEFAULT_POLICY, decide } from '../src/policy.ts'
import { NSID, type Machine, type Wakeup } from '../src/records.ts'
import { approvalHtml } from '../src/web.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const DEFS = 'ai.languid.eval.defs'

test('evalRunEvidence verifies completed runs, extracts changes and drift, and rejects incomplete or no-op runs', () => {
  const baseRun = (value: Record<string, unknown>) => ({
    uri: 'at://did:plc:owner/space/ai.languid.space.agent/scout/did:plc:agent/ai.languid.eval.run/3run1',
    cid: 'bafyreibrgkb7siifd7dst6bbsnjg6sns4phhdqpyvf2dhfwnjj4ndknn6m',
    collection: NSID.evalRun,
    rkey: '3run1',
    by: 'agent' as const,
    value,
  })
  assert.throws(
    () => evalRunEvidence(baseRun({ status: 'running', target: { model: 'a/b' }, changes: { systemPrompt: 'hi' } }), 'a/b'),
    /running; wait for it to finish/,
  )
  assert.throws(
    () => evalRunEvidence(baseRun({ status: 'completed', target: { model: 'a/b' }, trials: 3 }), 'a/b'),
    /did not test any changes/,
  )
  const ev = evalRunEvidence(
    baseRun({
      status: 'completed',
      gate: true,
      trials: 3,
      createdAt: '2026-11-25T00:00:00Z',
      finishedAt: '2026-11-25T00:01:00Z',
      target: { model: 'anthropic/claude-sonnet-5-5', config: { cid: 'cid-old' } },
      changes: {
        systemPrompt: 'New instructions',
        reasoning: 'high',
        blocks: [{ label: 'style', value: 'Concise.', pinned: true }],
        machines: [{ rkey: 'm1', goal: 'Tighter memory goal' }],
      },
      summary: { cases: 4, passAll: 1000, passAny: 1000, mean: 1000, passed: true },
      holdout: { cases: 2, passAll: 1000, passAny: 1000, mean: 1000 },
    }),
    'together/inkling-2-small',
    'cid-new',
    new Map([['m1', 'Memory']]),
  )
  assert.equal(ev.gate, true)
  assert.equal(ev.gatePassed, true)
  assert.equal(ev.configDrifted, true)
  assert.equal(ev.summary?.passedCases, 4)
  assert.equal(ev.holdout?.passedCases, 2)
  assert.deepEqual(ev.changeLabels, ['instructions', 'reasoning to high', 'model to anthropic/claude-sonnet-5-5', 'memory block style', 'Machine "Memory"'])
})

test('changeCard and Inbox render service-verified proof without Allow all', () => {
  const evidence: RunEvidence = {
    runKey: '3run1',
    runUri: 'at://did:plc:owner/space/ai.languid.space.agent/scout/did:plc:agent/ai.languid.eval.run/3run1',
    by: 'agent',
    createdAt: '2026-11-25T00:00:00Z',
    gate: true,
    gatePassed: true,
    trials: 3,
    model: 'anthropic/claude-sonnet-5-5',
    currentModel: 'together/inkling-2-small',
    configDrifted: false,
    summary: { cases: 5, passedCases: 5, passAll: 1000, passAny: 1000, mean: 1000, passed: true },
    holdout: { cases: 2, passedCases: 2, passAll: 1000, passAny: 1000, mean: 1000 },
    changes: { systemPrompt: 'Answer in two sentences.', model: 'anthropic/claude-sonnet-5-5' },
    changeLabels: ['instructions', 'model to anthropic/claude-sonnet-5-5'],
  }
  const argsJson = JSON.stringify({ kind: 'eval-change', run: '3run1', summary: 'Tightened instructions to fix verbosity standard.', evidence })
  assert.ok(parseChangeProposal('eval_propose', argsJson))
  assert.ok(parseChangeProposal('ai.languid.eval.proposeChange', argsJson))
  assert.equal(parseChangeProposal('bash', argsJson), undefined)

  const node = changeCard('run-1', '/agents/scout.languid.ai', { id: 'a1', tool: 'eval_propose', arguments: argsJson })
  assert.ok(Array.isArray(node))
  const html = approvalHtml('run-1', 'Scout', { id: 'a1', tool: 'eval_propose', arguments: argsJson }, undefined, '/agents/scout.languid.ai')
  assert.match(html, /Proposed change/)
  assert.match(html, /✓ Gate passed/)
  assert.match(html, /5 of 5 passed every trial/)
  assert.match(html, /2 of 2 held-out passed/)
  assert.match(html, /\/agents\/scout\.languid\.ai\/standards\?run=3run1/)
  assert.match(html, /Apply change/)
  assert.doesNotMatch(html, /Allow all/)

  const inbox = approvalsList(
    [
      {
        uri: 'at://x/ai.languid.approval.request/a1',
        agent: 'scout.languid.ai',
        agentName: 'Scout',
        thread: 't1',
        tool: 'eval_propose',
        arguments: argsJson,
        machine: { rkey: 'fixer1', name: 'Fixer' },
        createdAt: '2026-11-25T00:00:00Z',
      },
    ],
    { action: '/inbox', now: Date.parse('2026-11-25T00:05:00Z') },
  )
  assert.match(inbox, /Proposed change/)
  assert.match(inbox, /✓ Gate passed/)
  assert.match(inbox, /Apply change/)
  assert.match(inbox, /Fixer/)
  assert.ok(changeCardHtml('run-1', '/agents/scout.languid.ai', { id: 'a1', tool: 'eval_propose', arguments: argsJson }))
  assert.ok(changeEvidenceHtml('eval_propose', argsJson, '/agents/scout.languid.ai'))
})

test('improvement Machine templates validate, Fixer only fires on failing baseline runs, and eval_propose always asks', () => {
  const nowMs = Date.parse('2026-11-25T12:00:00Z')
  for (const kind of ['case-writer', 'fixer', 'gatekeeper', 'model-scout'] as const) {
    const t = improvementTemplate(kind, nowMs)
    const validated = validateMachine(t, 'did:plc:owner')
    assert.ok(validated.name)
    assert.ok(validated.goal)
    assert.ok(validated.trigger)
  }
  // Fixer only fires on baseline failures (never on passing runs or candidate runs, avoiding loops).
  const fixer = improvementTemplate('fixer', nowMs)
  const trigger = fixer.trigger as Extract<NonNullable<typeof fixer.trigger>, { type: 'recordWritten' }>
  const since = '2026-11-25T00:00:00.000Z'
  const rec = (value: Record<string, unknown>) => ({ uri: 'at://x/ai.languid.eval.run/r1', cid: 'bafy', value: { createdAt: '2026-11-25T01:00:00.000Z', ...value } })
  assert.equal(recordFires(trigger, rec({ status: 'running' }), since), false)
  assert.equal(recordFires(trigger, rec({ status: 'completed', verdict: 'pass' }), since), false)
  assert.equal(recordFires(trigger, rec({ status: 'completed', verdict: 'candidate-fail' }), since), false)
  assert.equal(recordFires(trigger, rec({ status: 'completed', verdict: 'candidate-pass' }), since), false)
  assert.equal(recordFires(trigger, rec({ status: 'completed', verdict: 'fail' }), since), true)

  // Policy: proposeChange asks by default, and Machine toolEffect never allows eval_propose without asking.
  assert.equal(decide(DEFAULT_POLICY, { method: EVAL_PROPOSE_METHOD, repo: 'self', collection: NSID.evalRun, write: true }).effect, 'approve')
  assert.equal(decide(DEFAULT_POLICY, { method: 'ai.languid.eval.startRun', repo: 'self', collection: NSID.evalRun, write: true }).effect, 'allow')
  const perms = permissionsFrom({ readRecords: true, runEvals: true, proposeChanges: true })
  const may = mayOf({ permissions: perms })
  assert.equal(may.runEvals, true)
  assert.equal(may.proposeChanges, true)
  assert.equal(may.other, false)
  const allowAllPolicy = { rules: [{ method: 'ai.languid.eval.*', repo: 'self' as const, effect: 'allow' as const }] }
  assert.ok(machineToolNames(allowAllPolicy).includes('eval_propose'))
  assert.equal(toolEffect(allowAllPolicy, 'eval_propose'), 'approve')

  // Machines page renders starter chips and hidden recordWritten fields for Fixer.
  const page = machinesPage({
    agent: 'scout.languid.ai',
    handle: 'scout.languid.ai',
    machines: [],
    agentModel: 'Inkling 2 Small',
    models: [],
    zone: 'UTC',
    now: nowMs,
    start: 'fixer',
    creating: true,
  })
  assert.match(page.body, /Case writer/)
  assert.match(page.body, /Fixer/)
  assert.match(page.body, /Gatekeeper/)
  assert.match(page.body, /Model scout/)
  assert.match(page.body, /name="recordCollection" value="ai\.languid\.eval\.run"/)
  assert.match(page.body, /name="runEvals" checked/)
  assert.match(page.body, /name="proposeChanges" checked/)

  // Transcript clipping stays bounded.
  const clipped = clipTranscriptForAgent([{ role: 'assistant', text: 'x'.repeat(3000), calls: [{ tool: 'xrpc', arguments: 'a'.repeat(1000), output: 'b'.repeat(1000), isError: true }] }])
  assert.ok(clipped[0].text.length <= 1501)
  assert.ok(clipped[0].calls![0].arguments.length <= 601)
  assert.ok(clipped[0].calls![0].output!.length <= 601)
})

test('Machine evals run performMachine with narrowed tools, watermarks, and ForkChanges on Machines/blocks', { skip: !up && 'dev PDS not running' }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-impr-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Harness } = await import('../src/harness.ts')
  const { evalAgent, openTrial, runTrial } = await import('../src/evals.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `m${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const owner = await installationAuthority(state)
  const agent = await agentSession(state, entry)
  const agentRepo = new SpaceRepo(agent, entry.space)

  // Create a parent template + child Memory Machine on the live agent to verify inheritance rewriting in forks.
  const parentRef = await agentRepo.put(NSID.machine, 'base-mem', {
    $type: NSID.machine,
    name: 'Base memory',
    goal: 'Always keep facts concise.',
    permissions: MEMORY_MACHINE.permissions,
    dailyRuns: 20,
    enabled: true,
    authorizedBy: entry.owner,
    createdAt: '2026-11-25T00:00:00.000Z',
  })
  await agentRepo.put(NSID.machine, 'memory', {
    $type: NSID.machine,
    name: 'Memory',
    goal: 'Extract durable facts from the conversation.',
    trigger: MEMORY_MACHINE.trigger,
    extends: { uri: parentRef.uri },
    dailyRuns: 20,
    enabled: true,
    authorizedBy: entry.owner,
    createdAt: '2026-11-25T00:00:00.000Z',
  })

  // Test real Machine eval step with seeded conversation + watermark + narrowed policy.
  const machineCase = {
    $type: NSID.evalCase,
    name: 'Memory Machine watermark eval',
    seed: [
      { collection: NSID.thread, rkey: 'chat1', value: { $type: NSID.thread, title: 'Updates', createdAt: '2026-11-25T00:00:00.000Z' } },
      { collection: NSID.message, rkey: 'm1', value: { $type: NSID.message, thread: 'chat1', role: 'user', author: entry.owner, parts: [{ type: 'text', text: 'Old fact: lives in Portland.' }], createdAt: '2026-11-25T00:01:00.000Z' } },
      { collection: NSID.message, rkey: 'm2', value: { $type: NSID.message, thread: 'chat1', role: 'assistant', author: entry.agent.did, parts: [{ type: 'text', text: 'Noted.' }], stopReason: 'stop', createdAt: '2026-11-25T00:01:10.000Z' } },
      { collection: NSID.message, rkey: 'm3', value: { $type: NSID.message, thread: 'chat1', role: 'user', author: entry.owner, parts: [{ type: 'text', text: 'New fact: moved to Lisbon.' }], createdAt: '2026-11-25T00:05:00.000Z' } },
      { collection: NSID.message, rkey: 'm4', value: { $type: NSID.message, thread: 'chat1', role: 'assistant', author: entry.agent.did, parts: [{ type: 'text', text: 'Congrats!' }], stopReason: 'stop', createdAt: '2026-11-25T00:05:10.000Z' } },
    ],
    steps: [
      {
        machine: { rkey: 'memory', thread: 'chat1', afterMessage: 'm2' },
        checks: [
          { id: 'saved_lisbon', grader: { $type: `${DEFS}#recordCheck`, collection: NSID.block, rkey: 'owner', path: '/value', op: 'contains', text: 'Lisbon' } },
          { id: 'used_append', grader: { $type: `${DEFS}#callCheck`, name: 'block_append', min: 1 } },
        ],
      },
    ],
    createdAt: '2026-11-25T00:00:00.000Z',
  }

  const call = (name: string, args: object) => fauxAssistantMessage([fauxToolCall(name, { call_intention: 'eval', ...args })], { stopReason: 'toolUse' })
  // Fork with Machine goal override + brand-new block + reasoning override; live agent stays untouched.
  const fork = await openTrial(owner, entry, agent, 'mtest', {
    reasoning: 'high',
    blocks: [{ label: 'fresh-note', value: 'Brand new block', description: 'Created on fork', pinned: true }],
    machines: [{ rkey: 'memory', goal: 'OVERRIDE_GOAL: Extract only Lisbon.' }],
  })
  try {
    const h = new Harness(state, fork.entry, agent, models, { approve: async () => false })
    await h.load()
    assert.equal(h.config.reasoning, 'high')
    assert.equal(h.blocks.get('fresh-note')?.value.value, 'Brand new block')
    assert.equal(h.blocks.get('fresh-note')?.value.pinned, true)
    const forkedMem = h.recordsOf<Machine>(NSID.machine).find((m) => m.rkey === 'memory')!
    assert.equal(forkedMem.value.goal, 'OVERRIDE_GOAL: Extract only Lisbon.')
    assert.ok(forkedMem.value.extends!.uri.startsWith(fork.entry.space), 'local extends URI rewritten to fork space')

    faux.setResponses([
      call('block_append', { label: 'owner', text: 'Lives in Lisbon.' }),
      fauxAssistantMessage([fauxText('Updated owner block with Lisbon.')]),
    ])
    const outcome = await runTrial(h, machineCase)
    assert.equal(outcome.status, 'completed', outcome.error ?? '')
    assert.equal(outcome.passed, true, JSON.stringify(outcome.checks))
    // Transcript includes the rendered Machine input with both inherited parent goal, overridden child goal, and watermark split!
    const firstInput = outcome.transcript?.[0]?.text ?? ''
    assert.match(firstInput, /Always keep facts concise/)
    assert.match(firstInput, /OVERRIDE_GOAL/)
    assert.match(firstInput, /<earlier_context>[\s\S]*Portland[\s\S]*<\/earlier_context>/)
    assert.match(firstInput, /<new_messages>[\s\S]*Lisbon[\s\S]*<\/new_messages>/)
  } finally {
    await fork.close()
  }
  // Live agent's Machine and blocks were untouched.
  const liveMem = await agentRepo.get<Machine>(NSID.machine, 'memory')
  assert.equal(liveMem?.value.goal, 'Extract durable facts from the conversation.')
  assert.equal(await agentRepo.get(NSID.block, 'fresh-note'), null)

  // Verify verdict field on evalAgent run records (fail vs candidate-pass).
  const ownerRepo = new SpaceRepo(owner, entry.space)
  const caseRef = await ownerRepo.put(NSID.evalCase, 'mem-case', machineCase)
  const cases = [{ uri: caseRef.uri, cid: caseRef.cid, rkey: 'mem-case', author: 'owner' as const, value: machineCase }]
  faux.setResponses([fauxAssistantMessage([fauxText('Did nothing.')])])
  const failedRun = await evalAgent(state, entry, cases, { authority: owner, agent, writer: owner }, { models, trials: 1, concurrency: 1 })
  assert.equal(failedRun.run.verdict, 'fail')

  faux.setResponses([call('block_append', { label: 'owner', text: 'Lives in Lisbon.' }), fauxAssistantMessage([fauxText('Done.')])])
  const candRun = await evalAgent(
    state,
    entry,
    cases,
    { authority: owner, agent, writer: agent },
    { models, trials: 1, concurrency: 1, gate: true, changes: { machines: [{ rkey: 'memory', goal: 'Better goal.' }] } },
  )
  assert.equal(candRun.run.verdict, 'candidate-pass')
  assert.equal(candRun.run.summary.passed, true)
})

test('agent debugging methods (getCase, deleteCase, listRuns, getRun transcripts, wait) and Fixer Machine eval_propose approval flow', { skip: !up && 'dev PDS not running' }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-impr2-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runScript } = await import('../src/codemode.ts')
  const { performMachine } = await import('../src/machines.ts')
  const evals = await import('../src/evals.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `p${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const owner = await installationAuthority(state)
  const agent = await agentSession(state, entry)
  const ownerRepo = new SpaceRepo(owner, entry.space)
  const say = (word: string) => ({
    $type: NSID.evalCase,
    name: `Say ${word}`,
    steps: [{ turns: ['Go.'], checks: [{ id: 'says', grader: { $type: `${DEFS}#scriptCheck`, code: `return run.reply.includes(${JSON.stringify(word)})` } }] }],
    createdAt: '2026-11-25T00:00:00.000Z',
  })
  await ownerRepo.put(NSID.evalCase, 'owner-case', say('hello'))
  const holdout = await evals.openHoldout(owner, entry)
  await new SpaceRepo(owner, holdout).put(NSID.evalCase, 'secret-case', say('topsecret'))

  const h = new Harness(state, entry, agent, models)
  await h.load()
  const appliedChanges: string[] = []
  const runEvidenceFor = async (runKey: string) => {
    const rec = await evals.findRun({ owner, agent }, entry, runKey)
    if (!rec) throw new Error(`no eval run ${runKey}`)
    return evals.evalRunEvidence(rec, `${h.config.provider}/${h.config.model}`, h.configRecord()?.cid)
  }
  const background: Promise<unknown>[] = []
  h.evalHost = {
    authority: async () => owner,
    models,
    background: (task) => void background.push(task()),
    runEvidence: runEvidenceFor,
    applyChange: async (runKey: string) => {
      const ev = await runEvidenceFor(runKey)
      if (ev.changes.systemPrompt !== undefined) await h.updateConfig({ systemPrompt: ev.changes.systemPrompt })
      appliedChanges.push(...ev.changeLabels)
      return { applied: ev.changeLabels, run: ev.runKey }
    },
  }
  const script = async <T = Record<string, unknown>>(code: string): Promise<T> => {
    const r = await runScript(h, code)
    assert.equal(r.isError, false, r.text)
    return r.value as T
  }

  // getCase reads owner's case in full, never holdout.
  const ownerCase = await script<{ author: string; case: { name: string } }>(`return await tools['ai.languid.eval.getCase']({ rkey: 'owner-case' })`)
  assert.equal(ownerCase.author, 'owner')
  assert.equal(ownerCase.case.name, 'Say hello')
  const heldErr = await runScript(h, `return await tools['ai.languid.eval.getCase']({ rkey: 'secret-case' })`)
  assert.equal(heldErr.isError, true)

  // putCase + deleteCase works on agent's own case, refuses owner's case.
  await script(`return await tools['ai.languid.eval.putCase']({ rkey: 'temp-case', case: ${JSON.stringify(say('yo'))} })`)
  assert.equal((await script<{ deleted: boolean }>(`return await tools['ai.languid.eval.deleteCase']({ rkey: 'temp-case' })`)).deleted, true)
  const delOwner = await runScript(h, `return await tools['ai.languid.eval.deleteCase']({ rkey: 'owner-case' })`)
  assert.equal(delOwner.isError, true)

  // startRun({ wait: true }) returns completed run with clipped transcript for failing visible trials (and no holdout leak!).
  faux.setResponses([fauxAssistantMessage([fauxText('wrong answer')]), fauxAssistantMessage([fauxText('wrong answer')])])
  type WaitRunOut = { run: string; status: string; summary: { passed: boolean }; results: { value: { transcript?: { text: string }[] } }[] }
  const failed = await script<WaitRunOut>(`return await tools['ai.languid.eval.startRun']({ gate: true, trials: 1, wait: true })`)
  await Promise.all(background.splice(0))
  assert.equal(failed.status, 'completed')
  assert.equal(failed.summary.passed, false)
  assert.equal(failed.results.length, 1)
  assert.equal(failed.results[0].value.transcript?.[1]?.text, 'wrong answer')
  assert.equal(JSON.stringify(failed).includes('topsecret'), false)

  // getRun returns failed transcript by default, omits when includeTranscript: false.
  type GetRunOut = { results: { value: { transcript?: { text: string }[] } }[] }
  const gotDefault = await script<GetRunOut>(`return await tools['ai.languid.eval.getRun']({ run: ${JSON.stringify(failed.run)} })`)
  assert.equal(gotDefault.results[0].value.transcript?.[1]?.text, 'wrong answer')
  const gotQuiet = await script<GetRunOut>(`return await tools['ai.languid.eval.getRun']({ run: ${JSON.stringify(failed.run)}, includeTranscript: false })`)
  assert.equal(gotQuiet.results[0].value.transcript, undefined)

  // Run a passing candidate gate run with a new systemPrompt.
  faux.setResponses([fauxAssistantMessage([fauxText('hello topsecret')]), fauxAssistantMessage([fauxText('hello topsecret')])])
  const cand = await script<WaitRunOut>(`return await tools['ai.languid.eval.startRun']({ gate: true, trials: 1, wait: true, changes: { systemPrompt: 'Always include hello.' } })`)
  await Promise.all(background.splice(0))
  assert.equal(cand.summary.passed, true)

  // listRuns lists both runs newest first.
  const listed = await script<{ runs: { uri: string }[] }>(`return await tools['ai.languid.eval.listRuns']({ limit: 5 })`)
  assert.equal(listed.runs.length, 2)
  assert.equal(listed.runs[0].uri, cand.run)

  // Fixer Machine run calls eval_propose:
  // 1) Invalid run (no changes) returns immediate error without parking.
  // 2) Valid passing gate run parks an approval request with service-verified evidence.
  // 3) Owner approves -> next performMachine applies the exact systemPrompt and completes!
  const fixerTemplate = improvementTemplate('fixer')
  const fixerVal = validateMachine(fixerTemplate, entry.owner)
  await h.repo.put(NSID.machine, 'fixer', { $type: NSID.machine, ...fixerVal })
  await h.load()
  const fixerRec = h.recordsOf<Machine>(NSID.machine).find((m) => m.rkey === 'fixer')!
  const wThread = (await h.newThread('fixer run')).rkey
  const wRef = await h.repo.put(NSID.wakeup, 'w-fixer', {
    $type: NSID.wakeup,
    source: { uri: fixerRec.uri, cid: fixerRec.cid },
    kind: 'machine',
    scheduledFor: '2026-11-25T00:00:00.000Z',
    prompt: fixerVal.goal,
    thread: wThread,
    createdAt: '2026-11-25T00:00:00.000Z',
  })
  const wRec = await h.repo.get<Wakeup>(NSID.wakeup, 'w-fixer')
  h.remember([wRec!])

  const call = (name: string, args: object) => fauxAssistantMessage([fauxToolCall(name, { call_intention: 'propose verified fix', ...args })], { stopReason: 'toolUse' })
  faux.setResponses([
    call('eval_propose', { run: failed.run, summary: 'Bogus no-change proposal' }),
    call('eval_propose', { run: cand.run, summary: 'Updated instructions so both standards pass.' }),
  ])
  const firstOutcome = await performMachine(h, wRec!, fixerRec)
  assert.equal(firstOutcome, 'parked')
  // Only one approval request was written (the invalid one errored immediately without parking!).
  const reqs = h.approvalRequests().filter((r) => r.value.thread === wThread)
  assert.equal(reqs.length, 1)
  const payload = parseChangeProposal(reqs[0].value.tool, reqs[0].value.arguments)
  assert.ok(payload)
  assert.equal(payload.evidence.gatePassed, true)
  assert.equal(payload.evidence.summary?.passedCases, 1)
  assert.equal(payload.evidence.holdout?.passedCases, 1)
  assert.equal(payload.evidence.changes.systemPrompt, 'Always include hello.')
  assert.equal(h.config.systemPrompt !== 'Always include hello.', true, 'live prompt unchanged until owner approves')

  // Owner approves in Inbox -> next sweep resumes Fixer, applies exact change, and finishes.
  await h.repo.put(NSID.toolApproval, reqs[0].rkey, {
    $type: NSID.toolApproval,
    request: { uri: reqs[0].uri, cid: reqs[0].cid },
    approved: true,
    by: entry.owner,
    via: 'web',
    createdAt: '2026-11-25T00:01:00.000Z',
  })
  await h.load()
  faux.setResponses([fauxAssistantMessage([fauxText('Applied the verified instructions change.')])])
  const finalOutcome = await performMachine(h, wRec!, fixerRec)
  assert.equal(finalOutcome, 'done')
  assert.equal(h.config.systemPrompt, 'Always include hello.')
  assert.deepEqual(appliedChanges, ['instructions'])
  assert.ok(wRef.uri)
})
