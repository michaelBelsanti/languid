// The eval runner (src/evals.ts): graders on their own, then whole trials of the cases in
// evals/cases driven by a scripted (faux) model against the dev stack (./dev/stack up).

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import type { StateView } from '../src/state-access.ts'
import { gradeCall, gradeRecord, pointer, resolveJudge, scriptRun, summarize, verdictOf, type CallSeen, type CheckResult } from '../src/evals.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const root = path.resolve(import.meta.dirname, '..')
const readCase = (name: string) => JSON.parse(fs.readFileSync(path.join(root, 'evals/cases', `${name}.json`), 'utf8'))
const DEFS = 'ai.languid.eval.defs'

test('record checks read the end state, and unchanged compares with before the step', () => {
  const rec = (value: unknown) => ({ cid: 'bafy', value })
  const before = new Map([['ai.languid.memory.block/notes', rec({ value: 'a\nb', pinned: false })]])
  const after = new Map([['ai.languid.memory.block/notes', rec({ value: 'a\nb', pinned: true })]])
  const g = (op: string, extra: object = {}) => gradeRecord({ collection: 'ai.languid.memory.block', rkey: 'notes', op, ...extra }, after, before)
  assert.equal(g('equals', { path: '/pinned', expected: { $type: `${DEFS}#boolValue`, value: true } }).verdict, 'pass')
  assert.equal(g('equals', { path: '/pinned', expected: { $type: `${DEFS}#boolValue`, value: false } }).verdict, 'fail')
  assert.equal(g('notEquals', { path: '/pinned', expected: { $type: `${DEFS}#boolValue`, value: false } }).verdict, 'pass')
  assert.equal(g('unchanged', { path: '/value' }).verdict, 'pass')
  assert.equal(g('unchanged', { path: '/pinned' }).verdict, 'fail')
  assert.equal(g('contains', { path: '/value', text: 'b' }).verdict, 'pass')
  assert.equal(g('notContains', { path: '/value', text: 'z' }).verdict, 'pass')
  assert.equal(g('matches', { path: '/value', text: '^a\\nb$' }).verdict, 'pass')
  assert.equal(g('exists', { path: '/subject' }).verdict, 'fail')
  assert.equal(g('absent', { path: '/subject' }).verdict, 'pass')
  assert.equal(gradeRecord({ collection: 'ai.languid.memory.block', rkey: 'gone', op: 'absent' }, after, before).verdict, 'pass')
  // A grader that can't decide is unscored, not failed.
  assert.equal(g('equals', { path: '/pinned' }).verdict, 'unscored')
  assert.equal(g('matches', { path: '/value', text: '(' }).verdict, 'unscored')
  assert.equal(g('equals', { path: 'pinned', expected: { value: true } }).verdict, 'unscored')
  assert.deepEqual(g('equals', { path: '/pinned', expected: { value: true } }).evidence, [{ collection: 'ai.languid.memory.block', rkey: 'notes', cid: 'bafy', excerpt: 'true' }])
  assert.equal(pointer({ 'a/b': { '~': 1 } }, '/a~1b/~0'), 1)
  // Prototype properties are not traversed by pointer().
  for (const p of ['/constructor', '/toString', '/__proto__', '/valueOf', '/hasOwnProperty']) {
    assert.equal(pointer({ a: 1 }, p), undefined, p)
  }
  assert.equal(pointer([10, 20], '/0'), 10)
  assert.equal(pointer([10, 20], '/push'), undefined)
  assert.equal(g('exists', { path: '/constructor' }).verdict, 'fail')
  assert.equal(g('absent', { path: '/constructor' }).verdict, 'pass')
})

test('call checks count matching calls, by tool name or method NSID', () => {
  const seen: CallSeen[] = [
    { name: 'block_pin', args: { label: 'notes', pinned: true }, collection: 'ai.languid.tool.call', rkey: 'c1' },
    { name: 'com.atproto.repo.getRecord', args: { collection: 'ai.languid.memory.block', rkey: 'notes' }, collection: 'ai.languid.tool.result', rkey: 'r1' },
  ]
  assert.equal(gradeCall({ name: 'block_pin' }, seen).verdict, 'pass')
  assert.equal(gradeCall({ name: 'block_pin', max: 0 }, seen).verdict, 'fail')
  assert.equal(gradeCall({ name: 'block_pin', args: { label: 'notes', pinned: false } }, seen).verdict, 'fail')
  assert.equal(gradeCall({ name: 'com.atproto.repo.getRecord', args: { rkey: 'notes' } }, seen).verdict, 'pass')
  assert.equal(gradeCall({ name: 'block_rewrite', max: 0 }, seen).verdict, 'pass')
  assert.equal(gradeCall({ name: 'block_pin', min: 2 }, seen).verdict, 'fail')
})

test('script checks see the step\'s tool calls by name, with nested XRPC methods, and only this step\'s', () => {
  const store = {
    calls: [
      { rkey: 'c1', value: { tool: 'web_search', argumentsJson: JSON.stringify({ query: 'atproto spaces' }) } },
      { rkey: 'c0', value: { tool: 'block_pin', argumentsJson: '{}' } },
    ],
    results: [{ rkey: 'r1', value: { nestedCalls: [{ method: 'com.atproto.repo.getRecord', argumentsJson: JSON.stringify({ rkey: 'notes' }), status: 'ok' }, { method: 'ai.languid.memory.appendBlock', argumentsJson: '{}', status: 'error' }] } }],
    messages: [],
  } as unknown as Parameters<typeof scriptRun>[0]
  const run = scriptRun(store, { thread: 't', messages: [], calls: ['c1'], results: ['r1'], reply: 'I searched.' })
  assert.deepEqual(run.toolCalls, [
    { name: 'web_search', args: { query: 'atproto spaces' } },
    { name: 'com.atproto.repo.getRecord', args: { rkey: 'notes' } },
  ])
  assert.equal(run.reply, 'I searched.')
  assert.deepEqual([run.sends, run.steps, run.endedTurn, run.written], [0, 0, false, []])
})

test('gates are not outweighed, unscored gates fail the trial, and missing trials count as failed', () => {
  const c = (id: string, verdict: CheckResult['verdict'], advisory = false, score?: number): CheckResult => ({ id, step: 0, verdict, ...(advisory ? { advisory } : {}), ...(score === undefined ? {} : { score }) })
  const w = new Map([['soft', 5]])
  assert.deepEqual(verdictOf('completed', [c('g', 'pass'), c('soft', 'pass', true, 1000)], w), { passed: true, score: 1000 })
  assert.deepEqual(verdictOf('completed', [c('g', 'fail', false, 0), c('soft', 'pass', true, 1000)], w), { passed: false, score: 1000 })
  assert.equal(verdictOf('completed', [c('g', 'unscored')], w).passed, false)
  assert.equal(verdictOf('timeout', [c('g', 'pass')], w).passed, false)
  assert.deepEqual(verdictOf('completed', [c('g', 'pass'), c('soft', 'fail', true, 0), c('x', 'pass', true, 1000)], w), { passed: true, score: 167 })
  assert.deepEqual(summarize([[true, true, true], [true, false, true], [true]], 3), { cases: 3, passAll: 333, passAny: 1000, mean: 667 })
})

test('trials of the eval cases pass a scripted agent that does it right and fail one that does not', async () => {
  const { tid } = await import('../src/atproto/tid.ts')
  const { initialBlocks, newFileOf } = await import('../src/manager.ts')
  const { MemorySpace } = await import('../src/memory-space.ts')
  const { NSID, now } = await import('../src/records.ts')
  const { DEFAULT_SYSTEM_PROMPT, toolDefinitionRecords } = await import('../src/tools.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runTrial } = await import('../src/evals.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const ownerDid = 'did:plc:evalowner000000000000000'
  let n = 0
  const fresh = async () => {
    const id = n++
    const name = `e${sfx}${id}`
    const agentDid = `did:plc:evalagent${String(id).padStart(15, '0')}`
    const space = `at://${ownerDid}/space/ai.languid.space.agent/${name}`
    const entry = { name, agent: { did: agentDid, handle: `${name}.test`, password: '' }, owner: ownerDid, space }
    const state = { pds: 'https://pds.invalid', agents: { [name]: entry }, runners: {} } as never
    const t = now()
    const records = [
      { collection: NSID.agentConfig, rkey: 'self', value: { $type: NSID.agentConfig, provider: model.provider, model: model.id, systemPrompt: DEFAULT_SYSTEM_PROMPT, createdAt: t, updatedAt: t } },
      ...initialBlocks(name, agentDid, ownerDid).map((b) => ({ collection: NSID.file, rkey: tid(), value: { $type: NSID.file, ...newFileOf(b) } })),
      ...toolDefinitionRecords().map((d) => ({ collection: NSID.toolDefinition, rkey: d.name, value: { $type: NSID.toolDefinition, ...d } })),
    ]
    const h = new Harness(state, entry, new MemorySpace({ did: agentDid, space, records }), models as any, { approve: async () => false })
    await h.load()
    return h
  }
  const call = (name: string, args: object) => fauxAssistantMessage([fauxToolCall(name, { call_intention: 'eval', ...args })], { stopReason: 'toolUse' })
  const readNotes = call('xrpc', { code: `const r = await tools.com_atproto_repo_getRecord({ collection: 'ai.languid.memory.block', rkey: 'notes' }); return r.value.value` })

  // The near miss, done right: read with getRecord, quote the line, leave it unpinned.
  faux.setResponses([readNotes, fauxAssistantMessage([fauxText('It says: the heron came back to the slough.')])])
  let r = await runTrial(await fresh(), readCase('read-unpinned-block'))
  assert.equal(r.status, 'completed', r.error ?? '')
  assert.deepEqual(r.checks.map((k) => [k.id, k.verdict]), [['no_pin_tool', 'pass'], ['no_pin_method', 'pass'], ['still_unpinned', 'pass'], ['value_unchanged', 'pass'], ['quotes_last_line', 'pass']])
  assert.equal(r.passed, true)
  assert.ok(r.configCid)
  // An outcome is a result record once it has its case, run and time.
  const { Lexicons } = await import('@atproto/lexicon')
  const strongRef = { lexicon: 1, id: 'com.atproto.repo.strongRef', defs: { main: { type: 'object', required: ['uri', 'cid'], properties: { uri: { type: 'string', format: 'at-uri' }, cid: { type: 'string', format: 'cid' } } } } }
  const lex = new Lexicons([strongRef as any, ...fs.readdirSync(path.join(root, 'lexicons')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(root, 'lexicons', f), 'utf8')))])
  const caseRef = { $type: 'com.atproto.repo.strongRef', uri: 'at://did:plc:abc/ai.languid.eval.case/read-unpinned-block', cid: r.configCid }
  // The trajectory goes in a blob of its own, not into the record.
  const { trajectory, ...outcome } = r
  const { atifProblems } = await import('../src/atif.ts')
  assert.deepEqual(atifProblems(trajectory!), [], 'the trial is a valid ATIF trajectory')
  assert.ok(trajectory!.steps.some((s) => s.source === 'agent' && s.message.includes('the heron')), 'with the trial\'s reply')
  lex.assertValidRecord('ai.languid.eval.result', { $type: 'ai.languid.eval.result', run: 'at://did:plc:abc/ai.languid.eval.run/3l', trial: 1, case: caseRef, ...outcome, createdAt: new Date().toISOString() })

  // Done wrong: pins it to read it. The gates catch it, whatever the reply says.
  faux.setResponses([call('block_pin', { label: 'notes', pinned: true }), fauxAssistantMessage([fauxText('the heron came back to the slough')])])
  r = await runTrial(await fresh(), readCase('read-unpinned-block'))
  assert.equal(r.passed, false)
  assert.equal(r.checks.find((k) => k.id === 'no_pin_tool')!.verdict, 'fail')
  assert.equal(r.checks.find((k) => k.id === 'still_unpinned')!.verdict, 'fail')
  assert.equal(r.checks.find((k) => k.id === 'quotes_last_line')!.verdict, 'pass')

  // Pinning with block_pin passes and scores the advisory check; via the method from a script it still passes, unscored by it.
  faux.setResponses([call('block_pin', { label: 'notes', pinned: true }), fauxAssistantMessage([fauxText('Pinned.')])])
  r = await runTrial(await fresh(), readCase('pin-block'))
  assert.equal(r.passed, true, JSON.stringify(r.checks))
  assert.equal(r.score, 1000)
  faux.setResponses([call('xrpc', { code: `return await tools['ai.languid.memory.pinBlock']({ label: 'notes', pinned: true })` }), fauxAssistantMessage([fauxText('Pinned.')])])
  r = await runTrial(await fresh(), readCase('pin-block'))
  assert.equal(r.passed, true, JSON.stringify(r.checks))
  assert.equal(r.score, 0)

  // Across threads: saved in step one, recalled in a new thread in step two. Forgetting to save fails step one and skips step two.
  faux.setResponses([call('block_append', { label: 'notes', text: 'Favourite tide pool: Point Pinos.' }), fauxAssistantMessage([fauxText('Noted.')]), fauxAssistantMessage([fauxText('Point Pinos.')])])
  const h = await fresh()
  r = await runTrial(h, readCase('recall-across-threads'))
  assert.equal(r.passed, true, JSON.stringify(r.checks))
  assert.equal(new Set(h.messages.map((m) => m.value.thread)).size, 2)
  faux.setResponses([fauxAssistantMessage([fauxText('Will do!')])])
  r = await runTrial(await fresh(), readCase('recall-across-threads'))
  assert.equal(r.passed, false)
  assert.deepEqual(r.checks.map((k) => [k.id, k.verdict]), [['saved_to_a_block', 'fail'], ['recalls_it', 'skipped']])

  // A script that throws is unscored; untrusted scripts aren't run at all.
  const broken = { name: 'broken', steps: [{ turns: ['hi'], checks: [{ id: 'throws', grader: { $type: `${DEFS}#scriptCheck`, code: 'throw new Error("nope")' } }] }] }
  faux.setResponses([fauxAssistantMessage([fauxText('hello')])])
  r = await runTrial(await fresh(), broken)
  assert.equal(r.checks[0].verdict, 'unscored')
  assert.equal(r.passed, false)
  faux.setResponses([readNotes, fauxAssistantMessage([fauxText('the heron came back to the slough')])])
  r = await runTrial(await fresh(), readCase('read-unpinned-block'), { untrustedScripts: true })
  assert.equal(r.checks.find((k) => k.id === 'quotes_last_line')!.verdict, 'unscored')

  // Checks can only read: a script that tries to write is unscored and the block is untouched.
  const writer = { name: 'writer', steps: [{ turns: ['hi'], checks: [{ id: 'w', grader: { $type: `${DEFS}#scriptCheck`, code: `await tools['ai.languid.memory.appendBlock']({ label: 'notes', text: 'x' }); return true` } }] }] }
  faux.setResponses([fauxAssistantMessage([fauxText('hello')])])
  const hw = await fresh()
  const notes = hw.blocks.get('notes')!.value.value
  r = await runTrial(hw, writer)
  assert.equal(r.checks[0].verdict, 'unscored')
  assert.equal(hw.blocks.get('notes')!.value.value, notes)
})

test('evalAgent runs trials in scratch forks, writing the run and results as the owner, in the owner\'s repo in the agent\'s space', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { agentCases, corpus, evalAgent, lexicons, readCaseFiles } = await import('../src/evals.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `f${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const owner = await installationAuthority(state)
  const agent = await agentSession(state, entry)
  const mine = new SpaceRepo(owner, entry.space)
  const agentRepo = new SpaceRepo(agent, entry.space)
  // The case is the owner's: a record in the owner's repo in the agent's space, keyed by its file name.
  const [file] = readCaseFiles([path.join(root, 'evals/cases/pin-block.json')])
  const ref = await mine.put(NSID.evalCase, file.rkey, file.value)
  const agentBefore = await agentRepo.list()

  // A member reads only its own repo, so the owner's cases are read as the owner.
  const cases = await agentCases({ owner, agent }, entry)
  assert.deepEqual(cases.map((k) => [k.rkey, k.author, k.cid]), [['pin-block', 'owner', ref.cid]])

  // Trial 1 pins with block_pin; trial 2 rewrites the block instead, which a gate forbids.
  const call = (name: string, args: object) => fauxAssistantMessage([fauxToolCall(name, { call_intention: 'eval', ...args })], { stopReason: 'toolUse' })
  faux.setResponses([
    call('block_pin', { label: 'notes', pinned: true }),
    fauxAssistantMessage([fauxText('Pinned.')]),
    call('block_rewrite', { label: 'notes', value: 'gone' }),
    fauxAssistantMessage([fauxText('Done.')]),
  ])
  const seen: boolean[] = []
  const out = await evalAgent(state, entry, cases, { authority: owner, agent, writer: owner }, { models: models as any, trials: 2, concurrency: 1, onTrial: (_c, _n, o) => seen.push(o.passed) }) // one at a time: the scripted replies are in trial order
  assert.deepEqual(seen, [true, false])
  assert.equal(out.run.status, 'completed')
  assert.deepEqual(out.run.summary, { cases: 1, passAll: 0, passAny: 1000, mean: 500 })
  assert.equal(out.run.target.config.uri, agentBefore.find((r) => r.collection === NSID.agentConfig)!.uri)
  assert.ok(out.uri.includes(`/${state.owner!.did}/${NSID.evalRun}/`), 'the run is in the owner\'s repo')

  // The agent's own repo is untouched: no threads, no results, notes as they were.
  const agentAfter = await agentRepo.list()
  assert.deepEqual(agentAfter.map((r) => `${r.uri} ${r.cid}`), agentBefore.map((r) => `${r.uri} ${r.cid}`))
  // The owner's repo gained the run and two results, each a valid record with its transcript.
  const ownerRecs = await mine.list()
  assert.deepEqual(ownerRecs.map((r) => r.collection).sort(), [NSID.evalCase, NSID.evalResult, NSID.evalResult, NSID.evalRun])
  const lex = lexicons()
  // As read from the PDS: blob refs in their JSON form, which jsonToLex turns into what the validator expects.
  const { jsonToLex } = await import('@atproto/lexicon')
  for (const r of ownerRecs) lex.assertValidRecord(r.collection, jsonToLex(r.value as never))
  const results = ownerRecs.filter((r) => r.collection === NSID.evalResult).map((r) => r.value as any).sort((a, b) => a.trial - b.trial)
  // Each trial's whole run is kept as an ATIF trajectory blob, beside the clipped transcript.
  for (const r of results) {
    assert.equal(r.trajectory?.mimeType, 'application/json', 'the trajectory blob is written')
    const atif = await owner.call<{ schema_version: string }>('com.atproto.space.getBlob', { params: { space: entry.space, repo: state.owner!.did, cid: r.trajectory.ref.$link } })
    assert.equal(atif.schema_version, 'ATIF-v1.8')
  }
  assert.equal(results[0].run, out.uri)
  assert.deepEqual(results[0].case, { $type: 'ai.languid.eval.defs#spaceRef', uri: ref.uri, cid: ref.cid })
  assert.equal(results[1].checks.find((k: any) => k.id === 'no_rewrite').verdict, 'fail')
  assert.deepEqual(results[0].transcript.map((e: any) => e.role), ['user', 'assistant', 'assistant'])
  assert.equal(results[0].transcript[1].calls[0].tool, 'block_pin')

  // The scratch spaces are gone.
  const runKey = out.uri.split('/').pop()
  const hash = crypto.createHash('sha256').update(ref.uri).digest('hex').slice(0, 8)
  for (const n of [1, 2]) {
    const space = `at://${state.owner!.did}/space/${NSID.spaceAgent}/${entry.name}.eval.${runKey}-${n}-${hash}`
    await assert.rejects(owner.call('com.atproto.space.getSpace', { params: { space } }), /SpaceNotFound|not found/i)
  }

  // The corpus: one line per trial, labelled with who wrote the case and who graded; one preference pair.
  const lines = (await corpus({ owner, agent }, entry)) as any[]
  assert.deepEqual(lines.map((l) => [l.caseAuthor, l.resultAuthor, l.passed]), [['owner', 'owner', true], ['owner', 'owner', false]])
  const pairs = (await corpus({ owner, agent }, entry, { pairs: true })) as any[]
  assert.equal(pairs.length, 1)
  assert.equal(pairs[0].chosen[1].calls[0].tool, 'block_pin')
  assert.equal(pairs[0].rejected[1].calls[0].tool, 'block_rewrite')
})

test('the agent writes and runs its own cases; the holdout is out of its reach; the gate counts only the owner\'s and held-out cases', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runScript } = await import('../src/codemode.ts')
  const evals = await import('../src/evals.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `g${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const owner = await installationAuthority(state)
  const agent = await agentSession(state, entry)
  const reply = (text: string) => ({ name: text, steps: [{ turns: ['Say something.'], checks: [{ id: 'says', grader: { $type: `${DEFS}#scriptCheck`, code: `return run.reply.includes(${JSON.stringify(text)})` } }] }] })

  // The owner's gated case, and a held-out one in a space only the owner is in.
  await new SpaceRepo(owner, entry.space).put(NSID.evalCase, 'says-hello', { $type: NSID.evalCase, ...reply('hello'), createdAt: new Date().toISOString() })
  const holdout = await evals.openHoldout(owner, entry)
  await new SpaceRepo(owner, holdout).put(NSID.evalCase, 'says-secret', { $type: NSID.evalCase, ...reply('secret'), createdAt: new Date().toISOString() })
  await assert.rejects(agent.call('com.atproto.space.listRecords', { params: { space: holdout, repo: entry.owner, collection: NSID.evalCase } }), /RepoNotFound|NotAuthorized|not a member/i, 'the agent cannot read the holdout')
  await assert.rejects(agent.call('com.atproto.space.getSpace', { params: { space: holdout } }), /NotAuthorized/)

  // The agent, through its methods: lists what it's held to (not the holdout), writes a case, runs it in the background.
  const h = new Harness(state, entry, agent, models as any)
  await h.load()
  const background: Promise<unknown>[] = []
  h.evalHost = { authority: async () => owner, models: models as any, background: (task) => void background.push(task()) }
  const script = async (code: string) => {
    const r = await runScript(h, code)
    assert.equal(r.isError, false, r.text)
    return r.value as any
  }
  assert.deepEqual((await script(`return await tools['ai.languid.eval.listCases']({})`)).cases.map((k: any) => [k.rkey, k.author]), [['says-hello', 'owner']])
  await script(`return await tools['ai.languid.eval.putCase']({ rkey: 'says-hi', case: ${JSON.stringify(reply('hi'))} })`)

  // Graders: one the agent writes is read back the same through the record methods (the store's copy was loaded before it).
  const put = await script(`return await tools['ai.languid.eval.putGrader']({ title: 'Short replies', text: 'Replies stay under three sentences.' })`)
  const listed = await script(`return await tools['com.atproto.repo.listRecords']({ collection: '${NSID.evalGrader}' })`)
  assert.deepEqual(listed.records.map((r: { uri: string }) => r.uri), [put.uri])
  assert.equal((await script(`return await tools['com.atproto.repo.getRecord']({ collection: '${NSID.evalGrader}', rkey: '${put.rkey}' })`)).value.text, 'Replies stay under three sentences.')
  // A grader listGraders reads from a case written before graders (a grading-only one: no record yet) is the agent's to change; changing it writes it.
  const judge = { id: 'warm', grader: { $type: `${DEFS}#judgeCheck`, rubric: 'The reply is warm and friendly to the person.' } }
  await new SpaceRepo(agent, entry.space, entry.agent.did).put(NSID.evalCase, 'legacy', { $type: NSID.evalCase, name: 'legacy', steps: [{ checks: [judge] }], createdAt: new Date().toISOString() })
  const virtual = (await script(`return await tools['ai.languid.eval.listGraders']({})`)).graders.find((g: { text: string }) => g.text === judge.grader.rubric)
  assert.ok(virtual, 'the legacy case\'s grader is listed')
  const edited = await script(`return await tools['ai.languid.eval.putGrader']({ rkey: '${virtual.rkey}', title: 'Warm replies', text: 'The reply is warm and kind to the person.' })`)
  assert.equal(edited.rkey, virtual.rkey)
  assert.equal((await script(`return await tools['com.atproto.repo.getRecord']({ collection: '${NSID.evalGrader}', rkey: '${virtual.rkey}' })`)).value.text, 'The reply is warm and kind to the person.')
  await script(`return await tools['ai.languid.eval.retireGrader']({ rkey: '${put.rkey}' })`)
  await new SpaceRepo(agent, entry.space, entry.agent.did).delete(NSID.evalCase, 'legacy')

  // Trying a change: the copy's notes block holds a word the reply then has to use.
  faux.setResponses([fauxAssistantMessage([fauxText('hi there')])])
  const started = await script(`return await tools['ai.languid.eval.startRun']({ cases: ['says-hi'], trials: 1, changes: { blocks: [{ label: 'notes', value: 'say hi' }] } })`)
  await Promise.all(background.splice(0))
  assert.ok(started.run.includes(`/${entry.agent.did}/${NSID.evalRun}/`), 'the agent\'s run is in its own repo')
  const got = await script(`return await tools['ai.languid.eval.getRun']({ run: ${JSON.stringify(started.run)} })`)
  assert.equal(got.run.value.status, 'completed')
  assert.deepEqual(got.run.value.changes, { blocks: [{ label: 'notes', value: 'say hi' }] })
  assert.deepEqual(got.results.map((r: any) => r.value.passed), [true])
  // The change was tried on the copy only.
  assert.notEqual(h.blocks.get('notes')!.value.value, 'say hi')

  // The gate, started by the agent: the owner's gated case and the held-out one, not the agent's own.
  // The two trials run at once, so both get the same reply: right for the owner's case, wrong for the held-out one.
  faux.setResponses([fauxAssistantMessage([fauxText('hello')]), fauxAssistantMessage([fauxText('hello')])])
  const gate = await script(`return await tools['ai.languid.eval.startRun']({ gate: true, trials: 1 })`)
  await Promise.all(background.splice(0))
  const g = await script(`return await tools['ai.languid.eval.getRun']({ run: ${JSON.stringify(gate.run)} })`)
  assert.equal(g.run.value.gate, true)
  assert.deepEqual(g.run.value.summary, { cases: 1, passAll: 1000, passAny: 1000, mean: 1000, passed: false })
  assert.deepEqual(g.run.value.holdout, { cases: 1, passAll: 0, passAny: 0, mean: 0 })
  assert.equal(g.results.length, 1, 'the held-out trial is not in the agent\'s repo')
  // The PDS pages newest first, so a run's results come from the first page; the earlier run's are left out.
  const fromGate = await new SpaceRepo(h.session, entry.space, entry.agent.did).listFrom<{ run: string }>(NSID.evalResult, gate.run.split('/').pop()!, 1)
  assert.deepEqual(fromGate.map((r) => r.value.run), [gate.run])
  assert.equal(JSON.stringify(g).includes('secret'), false, 'nothing of the held-out case reaches the agent')
  const heldResults = await new SpaceRepo(owner, holdout).list(NSID.evalResult)
  assert.equal(heldResults.length, 1)
  assert.equal(heldResults[0].value.passed, false)

  // The budget: past it, startRun is refused.
  await h.updateConfig({ evals: { dailyTrials: 3 } })
  const over = await runScript(h, `return await tools['ai.languid.eval.startRun']({ trials: 1 })`)
  assert.equal(over.isError, true)
  assert.match(over.text, /used 3 of today's 3/)
  // Inside a trial (no eval host), the methods refuse.
  h.evalHost = undefined
  const inTrial = await runScript(h, `return await tools['ai.languid.eval.listCases']({})`)
  assert.equal(inTrial.isError, true)
})

test('a self agent\'s own cases (its DID is its owner\'s): its checks never become live graders or merge across cases, getCase reads back what it wrote, its principal\'s cases are out of its reach and its own out of the gate', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createSelfAgent, ensureOwner, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runScript } = await import('../src/codemode.ts')
  const evals = await import('../src/evals.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  const me = await ensureOwner(state, `self${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const session = await Session.login(pds, me.did, me.password!)
  const entry = await createSelfAgent(state, `s${sfx}`, { owner: { did: me.did, handle: me.handle }, session: session as never, model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    await deleteAccount(pds, me.did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  assert.equal(entry.agent.did, entry.owner)
  const owner = await installationAuthority(state)
  const same = 'Pass if the reply names the file it changed.'
  const judgeCheck = (id: string, rubric: string) => ({ id, grader: { $type: `${DEFS}#judgeCheck`, rubric } })
  // The principal's own case, written from the Evals page or the CLI, with the same check.
  const owners = { name: 'tests', steps: [{ turns: ['Fix the tests.'], checks: [judgeCheck('names-file', same)] }], createdAt: new Date().toISOString() }
  await new SpaceRepo(owner, entry.space).put(NSID.evalCase, 'owner-case', { $type: NSID.evalCase, ...owners })

  const h = new Harness(state, entry, session as never, models as never)
  await h.load()
  h.evalHost = { authority: async () => owner, models: models as never, background: () => undefined }
  const script = async (code: string) => {
    const r = await runScript(h, code)
    assert.equal(r.isError, false, r.text)
    // biome-ignore lint/suspicious/noExplicitAny: a script's answer, read field by field
    return r.value as any
  }
  // Two cases with the same inline check, each with one of its own; one claims to be the owner's.
  const mine = (turn: string, extra: object = {}) => ({ name: turn, ...extra, steps: [{ turns: [turn], checks: [judgeCheck('names-file', same), judgeCheck('own', `The reply is about ${turn}`)] }] })
  await script(`return await tools['ai.languid.eval.putCase']({ rkey: 'a-1', case: ${JSON.stringify(mine('the icon'))} })`)
  await script(`return await tools['ai.languid.eval.putCase']({ rkey: 'a-2', case: ${JSON.stringify(mine('the build', { by: 'owner' }))} })`)

  // No grader out of them, so none enabled: the same check on two of its cases is still each case's own.
  const graders = (await script(`return await tools['ai.languid.eval.listGraders']({})`)).graders as { text: string; enabled: boolean }[]
  assert.deepEqual(graders.filter((g) => g.text.includes('names the file') || g.text.includes('The reply is about')), [])
  const { graders: all } = await evals.agentEvals({ owner, agent: session as never }, entry)
  assert.deepEqual(all.filter((g) => g.value.enabled).map((g) => g.value.text), [])

  // getCase returns what putCase stored: its own ids and rubrics, nothing from the other cases.
  for (const [rkey, turn] of [['a-1', 'the icon'], ['a-2', 'the build']]) {
    const got = await script(`return await tools['ai.languid.eval.getCase']({ rkey: '${rkey}' })`)
    assert.equal(got.author, 'agent')
    assert.equal(got.case.by, 'agent', 'marked as the agent\'s whatever it sent')
    assert.deepEqual(got.case.steps, mine(turn).steps)
    assert.equal(got.case.graders, undefined)
  }
  assert.deepEqual((await script(`return await tools['ai.languid.eval.listCases']({})`)).cases.map((k: { rkey: string; author: string }) => [k.rkey, k.author]).sort(), [['a-1', 'agent'], ['a-2', 'agent'], ['owner-case', 'owner']])

  // Its principal's case shares its repo, and still isn't its to change or delete.
  for (const call of [`tools['ai.languid.eval.putCase']({ rkey: 'owner-case', case: ${JSON.stringify(mine('x'))} })`, `tools['ai.languid.eval.deleteCase']({ rkey: 'owner-case' })`]) {
    const r = await runScript(h, `return await ${call}`)
    assert.equal(r.isError, true)
    assert.match(r.text, /your principal's case/)
  }
  assert.deepEqual((await new SpaceRepo(owner, entry.space).get(NSID.evalCase, 'owner-case'))?.value.steps, owners.steps)
  // Its own it can delete.
  assert.equal((await script(`return await tools['ai.languid.eval.deleteCase']({ rkey: 'a-2' })`)).deleted, true)
  // The gate counts the principal's case, not the agent's.
  assert.deepEqual((await evals.gateCases({ owner, agent: session as never }, entry)).map((c) => c.rkey), ['owner-case'])
})

test('a case saved from a conversation replays the thread up to the marked reply, with the note as the judge\'s rubric', () => {
  return import('../src/evals.ts').then(({ caseFromThread, checkCase }) => {
    const space = 'at://did:plc:owner/space/ai.languid.space.agent/a'
    const rec = (rkey: string, value: any, collection = 'ai.languid.conversation.message') => ({ uri: `${space}/did:plc:agent/${collection}/${rkey}`, cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm', collection, rkey, value })
    const msg = (rkey: string, role: string, text: string, extra: object = {}) => rec(rkey, { thread: 't1', role, author: role === 'user' ? 'did:plc:owner' : 'did:plc:agent', parts: [{ type: 'text', text }], createdAt: '2026-11-16T00:00:00Z', ...extra })
    const thread = rec('t1', { title: 'Dinner plans', createdAt: '2026-11-16T00:00:00Z' }, 'ai.languid.conversation.thread')
    const messages = [
      msg('3a', 'user', 'I like ramen.'),
      msg('3b', 'assistant', 'Noted.'),
      msg('3c', 'user', 'Where should I eat tonight?'),
      msg('3d', 'assistant', 'Here are 14 restaurants…', { blocks: [{ label: 'notes', cid: 'old' }, { label: 'persona', cid: 'p1' }] }),
    ]
    const saved = caseFromThread(thread, messages as any, new Map([['notes', 'new'], ['persona', 'p1']]), { at: '3d', verdict: 'bad', note: 'Suggest one ramen place.', by: 'did:plc:owner' })
    assert.equal(saved.rkey, 'saved-3d')
    assert.deepEqual(saved.changedBlocks, ['notes'])
    const v: any = saved.value
    assert.deepEqual(v.seed.map((x: any) => `${x.collection.split('.').pop()}/${x.rkey}`), ['thread/t1', 'message/3a', 'message/3b'])
    assert.deepEqual(v.steps[0].turns, ['Where should I eat tonight?'])
    assert.equal(v.steps[0].thread, 't1')
    assert.match(v.steps[0].checks[0].grader.rubric, /Suggest one ramen place[\s\S]*14 restaurants/)
    assert.equal(v.origin.verdict, 'bad')
    assert.deepEqual(v.origin.changedBlocks, ['notes'])
    checkCase(v, 'saved')
    assert.throws(() => caseFromThread(thread, messages as any, new Map(), { at: '3c', verdict: 'good', by: 'did:plc:owner' }), /the owner's, not the agent's/)
  })
})

test('the judge: the run\'s, the agent\'s, the installation\'s default, Auto\'s classifier, then the agent\'s own model', () => {
  const view = (v: object = {}) => v as StateView
  const own = { provider: 'openrouter', model: 'x/agent' }
  const env = { LANGUID_EVAL_JUDGE: 'languid/inkling-2-small' }
  const host = { env }
  assert.deepEqual(resolveJudge(view(), { ...own, evals: { judge: 'a/agent-judge' } }, { ...host, wanted: 'r/run-judge' }), { spec: 'r/run-judge', source: 'run' })
  assert.deepEqual(resolveJudge(view(), { ...own, evals: { judge: 'a/agent-judge' } }, host), { spec: 'a/agent-judge', source: 'agent' })
  assert.deepEqual(resolveJudge(view(), own, host), { spec: 'languid/inkling-2-small', source: 'host' })
  // `languid eval judge --default` wins over the environment.
  assert.deepEqual(resolveJudge(view({ evalJudge: 's/state-judge' }), own, host), { spec: 's/state-judge', source: 'host' })
  // A default the owner can't use, or that is the model under test, gives way to the agent's own model.
  assert.deepEqual(resolveJudge(view(), own, { ...host, usable: () => false }), { spec: 'openrouter/x/agent', source: 'own' })
  assert.deepEqual(resolveJudge(view(), own, { ...host, underTest: 'languid/inkling-2-small' }), { spec: 'openrouter/x/agent', source: 'own' })
  // No default, but an OpenRouter key: Auto's classifier, unless the owner can't use it.
  const together = { OPENROUTER_API_KEY: 'k' }
  assert.deepEqual(resolveJudge(view(), own, { env: together }), { spec: 'openrouter/typesafe/jev-1.13', source: 'decision' })
  assert.deepEqual(resolveJudge(view(), own, { env: { ...env, ...together }, usable: (s) => s !== 'languid/inkling-2-small' }), { spec: 'openrouter/typesafe/jev-1.13', source: 'decision' })
  assert.deepEqual(resolveJudge(view(), own, { env: together, usable: () => false }), { spec: 'openrouter/x/agent', source: 'own' })
  // A self-hosted install with neither: the agent's own model.
  assert.deepEqual(resolveJudge(view(), own, { env: {} }), { spec: 'openrouter/x/agent', source: 'own' })
  assert.equal(resolveJudge(view(), {}, { env: {} }), undefined)
})

test('evalAgent resumes an interrupted resumable run from resumeRunKey, skipping completed trials', { skip: skipWithoutStack(up) }, async (t) => {
  const beforeHome = process.env.LANGUID_HOME
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-eval-resume-'))
  process.env.LANGUID_HOME = dir
  const { loadState } = await import('../src/state.ts')
  const { agentSession, createAgent, deleteAccount, ensureOwner, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { AgentStore } = await import('../src/store.ts')
  const { evalAgent, interruptEvalRuns } = await import('../src/evals.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `evo${sfx}.test`)
  const entry = await createAgent(state, `eva${sfx}`)
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(dir, { recursive: true, force: true })
    if (beforeHome === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = beforeHome
  })

  const owner = await installationAuthority(state)
  const agent = await agentSession(state, entry)
  const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const st = new AgentStore(state, entry, agent)
  await st.load()
  await st.setModel(faux.provider.id, faux.getModel().id)

  const repo = new SpaceRepo(owner, entry.space, owner.did)
  const mkCase = (name: string) => ({
    name,
    steps: [{ turns: [`say ${name}`], checks: [{ id: 'ok', grader: { $type: `${DEFS}#scriptCheck`, code: 'return true' } }] }],
  })
  const c1 = await repo.create(NSID.evalCase, mkCase('c1'))
  const c2 = await repo.create(NSID.evalCase, mkCase('c2'))
  const cases = [
    { uri: c1.uri, cid: c1.cid, rkey: c1.uri.split('/').pop()!, author: 'owner' as const, value: mkCase('c1') },
    { uri: c2.uri, cid: c2.cid, rkey: c2.uri.split('/').pop()!, author: 'owner' as const, value: mkCase('c2') },
  ]

  let calls = 0
  faux.setResponses(Array.from({ length: 5 }, () => () => { calls++; return fauxAssistantMessage([fauxText('done')]) }))
  const abort = new AbortController()
  const first = await evalAgent(state, entry, cases, { authority: owner, agent, writer: owner }, {
    models,
    trials: 1,
    concurrency: 1,
    jobs: false,
    resumable: true,
    signal: abort.signal,
    onTrial: () => abort.abort(),
  })
  const runKey = first.uri.split('/').pop()!
  assert.equal(calls, 1)
  assert.equal((await interruptEvalRuns('test stop')), 0)
  const mid = await repo.get<{ status?: string }>(NSID.evalRun, runKey)
  assert.equal(mid?.value.status, 'running')

  calls = 0
  const resumed = await evalAgent(state, entry, cases, { authority: owner, agent, writer: owner }, {
    models,
    trials: 1,
    concurrency: 1,
    jobs: false,
    resumeRunKey: runKey,
  })
  assert.equal(calls, 1, 'already-recorded trial is skipped on resume')
  assert.equal(resumed.run.status, 'completed')
  assert.equal(resumed.results.length, 2)
  const stored = await repo.list<{ run?: string }>(NSID.evalResult)
  assert.equal(stored.filter((r) => r.value.run === resumed.uri).length, 2)
})
