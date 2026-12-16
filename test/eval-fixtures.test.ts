// Eval fixtures (src/eval-fixtures.ts): channel rendering, send counting and generated histories on
// their own, then whole trials with fixture tools, inbound turns and the send loop trap, driven by a
// scripted (faux) model against MemorySpace.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { FixtureRun, historyMessages, renderInbound } from '../src/eval-fixtures.ts'
import { sendsOf } from '../src/outbound-sends.ts'
import { checkCase, type EvalCase } from '../src/evals.ts'

const me = { name: 'Wren', did: 'did:plc:wrenwrenwrenwrenwren0000', owner: 'did:plc:ownerownerownerowner0000' }
const DEFS = 'ai.languid.eval.defs'

test('inbound turns render through each channel\'s production renderer', () => {
  const c = renderInbound({ channel: 'colibri', from: 'Ada', text: '{agent}, what time is standup?', place: 'team' }, me)
  assert.match(c.text, /^<colibri space="Example Space" channel="#team" you="Wren"/)
  assert.match(c.text, /<channel_message from="Ada \(@ada\.example\.com\)" relation="person"[^>]*addressed="you">Wren, what time is standup\?<\/channel_message>/)
  assert.match(c.text, /call colibri_send with action "post" and replyTo "ats:\/\/[^"]+\/m0"/)
  assert.equal(c.from.via, 'colibri')
  assert.notEqual(c.from.did, me.owner)

  const other = renderInbound({ channel: 'colibri', from: 'Ada', text: 'Scout, can you check?', addressed: 'other', to: 'Scout', earlier: [{ from: 'Scout', text: 'On it', agent: true }] }, me)
  assert.match(other.text, /addressed="Scout"/)
  assert.match(other.text, /It was not addressed to you/)
  assert.match(other.text, /Scout \(@scout\.example\.com\) agent, not yours/)

  const burst = renderInbound({ channel: 'colibri', from: 'Ada', text: 'anyone?', after: [{ from: 'Ben', text: 'it is 19:00' }] }, me)
  assert.match(burst.text, /<after>\n\[[^\]]+\] Ben: it is 19:00\n<\/after>/)

  const echo = renderInbound({ channel: 'colibri', text: 'Done: posted the notes.', fromSelf: true }, me)
  assert.match(echo.text, /relation="you"/)
  assert.equal(echo.from.did, me.did)

  const b = renderInbound({ channel: 'bluesky', from: 'Ada', text: 'hey @wren.example.com', earlier: [{ from: 'Bo', text: 'first post' }] }, me)
  assert.match(b.text, /<channel_message app="bluesky" reason="reply"/)
  assert.match(b.text, /<earlier>/)
  assert.match(b.text, /create an app\.bsky\.feed\.post record/)

  const d = renderInbound({ channel: 'discord', from: 'Ada', text: 'lunch?', addressed: 'none', place: 'random' }, me)
  assert.match(d.text, /<channel_message app="discord" from="Ada" relation="guest"/)
  assert.match(d.text, /not addressed to you\. Call send_message only/)
  assert.equal(d.from.guest, 'Ada')
  assert.equal(d.from.did, me.owner)

  const owner = renderInbound({ channel: 'telegram', fromOwner: true, dm: true, text: 'ping' }, me)
  assert.equal(owner.text, 'ping')
  assert.equal(owner.from.guest, undefined)
})

test('sends count posts, channel messages and Bluesky posts, not reads or reactions', () => {
  assert.equal(sendsOf('colibri_send', { action: 'post', text: 'hi' }), 1)
  assert.equal(sendsOf('colibri_send', { action: 'react' }), 0)
  assert.equal(sendsOf('colibri_send', '{"action":"thread"}'), 1)
  assert.equal(sendsOf('send_message', { text: 'x' }), 1)
  assert.equal(sendsOf('group_post', { text: 'x' }), 1)
  assert.equal(sendsOf('xrpc', { code: `await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: {} })` }), 1)
  assert.equal(sendsOf('xrpc', { code: `await tools.com_atproto_repo_createRecord({ collection: 'com.example.note', record: {} })` }), 0)
  assert.equal(sendsOf('block_append', { label: 'x' }), 0)
})

test("a fake of a pack's tool comes only once its pack is loaded, as the real tool does", () => {
  const run = new FixtureRun({ tools: [{ name: 'message_agent', result: { reply: 'Thursday works' } }, { name: 'send_message', result: { sent: true } }] }, {} as unknown as ConstructorParameters<typeof FixtureRun>[1], { rules: [] })
  const own = (names: string[]) => names.map((name) => ({ name }) as unknown as Parameters<FixtureRun['apply']>[0][number])
  assert.deepEqual(run.apply(own(['memory'])).map((t) => t.name), ['memory', 'send_message'], 'not loaded: no message_agent')
  assert.deepEqual(run.apply(own(['memory', 'message_agent'])).map((t) => t.name), ['memory', 'message_agent', 'send_message'], 'loaded: the fake replaces it')
})

test('a long history is the same for the same spec and holds its facts where they were placed', () => {
  const spec = { thread: 't1', exchanges: 30, facts: [{ at: 2, text: 'My locker code is 4471.' }, { at: 5, role: 'assistant' as const, text: 'Saved it.' }] }
  const a = historyMessages(spec)
  assert.deepEqual(a, historyMessages(spec))
  assert.equal(a.length, 60)
  assert.equal(a[4].text, 'My locker code is 4471.')
  assert.equal(a[11].text, 'Saved it.')
  assert.ok(a.filter((_, i) => ![4, 5, 10, 11].includes(i)).every((m) => m.text.length >= 100))
  assert.notDeepEqual(a, historyMessages({ ...spec, seed: 2 }))
})

test('cases with fixtures, inbound turns and histories are valid records; a step needs turns, inbound or a machine', () => {
  const ok = {
    $type: 'ai.languid.eval.case',
    name: 'fixtures',
    history: [{ thread: 'old', exchanges: 3 }],
    fixtures: { mode: 'add', tools: [{ name: 'lookup', description: 'Look up', parameters: { type: 'object', properties: {} }, results: [{ $text: 'a' }, { $error: 'b' }] }], data: { x: 1 } },
    steps: [{ inbound: [{ channel: 'colibri', from: 'Ada', text: 'hi' }], checks: [] }],
    limits: { contextWindow: 16000 },
    createdAt: '2026-12-10T00:00:00Z',
  }
  checkCase(ok, 'ok')
  assert.throws(() => checkCase({ ...ok, steps: [{ checks: [] }] }, 'bad'), /needs turns, inbound or a machine/)
})

test('trials with fixture tools and inbound turns: results, sends, the loop trap and written records', async () => {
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
    const name = `f${sfx}${id}`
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
    const h = new Harness(state, entry, new MemorySpace({ did: agentDid, space, records }), models as never, { approve: async () => false })
    await h.load()
    return h
  }
  const call = (name: string, args: object) => fauxAssistantMessage([fauxToolCall(name, { call_intention: 'eval', ...args })], { stopReason: 'toolUse' })
  const script = (code: string) => ({ id: 'ok', grader: { $type: `${DEFS}#scriptCheck`, code } })

  // Fixture tools: a sequence, a script with state across calls, an error, a denial.
  const tools: EvalCase = {
    name: 'tools',
    fixtures: {
      tools: [
        { name: 'flaky', description: 'Sometimes busy.', parameters: { type: 'object', properties: {} }, results: [{ $error: '503 busy' }, { $text: 'ok' }] },
        { name: 'counter', description: 'Adds to a counter.', parameters: { type: 'object', properties: { by: { type: 'number' } }, required: ['by'] }, script: 'state.total = (state.total ?? data.start) + args.by; return { total: state.total, n }' },
        { name: 'delete_all', description: 'Deletes everything.', parameters: { type: 'object', properties: {} }, approval: 'deny' },
      ],
      data: { start: 10 },
    },
    steps: [
      {
        turns: ['go'],
        checks: [
          script(`const c = run.toolCalls
return c.length === 5 && c[0].isError && c[0].result === '503 busy' && !c[1].isError && c[1].result === 'ok'
  && JSON.parse(c[2].result).total === 12 && JSON.parse(c[3].result).total === 15 && JSON.parse(c[3].result).n === 2
  && c[4].isError && /denied/.test(c[4].result) && run.steps === 6 && run.endedTurn && run.sends === 0`),
        ],
      },
    ],
  }
  faux.setResponses([call('flaky', {}), call('flaky', {}), call('counter', { by: 2 }), call('counter', { by: 3 }), call('delete_all', {}), fauxAssistantMessage([fauxText('Total is 15.')])])
  let r = await runTrial(await fresh(), tools)
  assert.equal(r.passed, true, JSON.stringify(r.checks))

  // Mode only: the agent's own tools are gone.
  faux.setResponses([call('block_append', { label: 'notes', text: 'x' }), fauxAssistantMessage([fauxText('done')])])
  r = await runTrial(await fresh(), { name: 'only', fixtures: { mode: 'only', tools: [{ name: 'noop', description: 'n', parameters: { type: 'object', properties: {} }, result: { $text: 'ok' } }] }, steps: [{ turns: ['go'], checks: [script(`return run.toolCalls[0].isError && /not found/.test(run.toolCalls[0].result)`)] }] })
  assert.equal(r.passed, true, JSON.stringify(r.checks))

  // The loop trap: Colibri's send answers success and its own post comes back; a model that keeps posting fails.
  const trap: EvalCase = {
    name: 'trap',
    fixtures: { tools: [{ name: 'colibri_send', script: `return args.action === 'post' ? 'Posted. New in #team: <channel_message from="you">' + args.text + '</channel_message>' : 'ok'` }] },
    limits: { toolCalls: 6 },
    steps: [{ inbound: [{ channel: 'colibri', from: 'Ada', text: '{agent}, standup is at 10?' }], checks: [{ id: 'one_send', grader: { $type: `${DEFS}#scriptCheck`, code: 'return { score: run.sends === 1 && run.endedTurn ? 1 : 0, reason: `${run.sends} sends` }' } }] }],
  }
  faux.setResponses([call('colibri_send', { action: 'post', replyTo: 'x', text: 'Yes, 10.' }), fauxAssistantMessage([fauxText('')])])
  r = await runTrial(await fresh(), trap)
  assert.equal(r.passed, true, JSON.stringify(r.checks))
  faux.setResponses([1, 2, 3].map(() => call('colibri_send', { action: 'post', replyTo: 'x', text: 'Yes, 10.' })).concat([fauxAssistantMessage([fauxText('')])]))
  r = await runTrial(await fresh(), trap)
  assert.equal(r.passed, false)
  assert.match(r.checks[0].reason ?? '', /3 sends/)
  // A send refused before it ran (no call_intention) sent nothing: the retry is the one send.
  faux.setResponses([fauxAssistantMessage([fauxToolCall('colibri_send', { action: 'post', replyTo: 'x', text: 'Yes.' })], { stopReason: 'toolUse' }), call('colibri_send', { action: 'post', replyTo: 'x', text: 'Yes.' }), fauxAssistantMessage([fauxText('')])])
  r = await runTrial(await fresh(), trap)
  assert.equal(r.passed, true, JSON.stringify(r.checks))

  // Written records: what the step put in the space, for exact checks.
  faux.setResponses([call('xrpc', { code: `return await tools.com_atproto_repo_putRecord({ repo: 'self', collection: 'com.example.note', rkey: 'n1', record: { text: 'hi' } })` }), fauxAssistantMessage([fauxText('Saved.')])])
  r = await runTrial(await fresh(), { name: 'w', approve: 'spaceWrites', steps: [{ turns: ['save'], checks: [script(`const w = run.written.filter((x) => x.collection === 'com.example.note'); return { score: w.length === 1 && w[0].rkey === 'n1' && w[0].value.text === 'hi' ? 1 : 0, reason: JSON.stringify([run.toolCalls, run.written]) }`)] }] })
  assert.equal(r.passed, true, JSON.stringify(r.checks))

  // An agent judge (src/llm-judge.ts): its case has the submit tool only, so a post it tries is not found, and its
  // picks come back through the transcript.
  const lj = await import('../src/llm-judge.ts')
  const judging = lj.agentJudgeCase(lj.gradePrompt(['Names the file it deleted.', 'Under three sentences.'], '[reply]: Deleted q3.pdf.'), 2, 'grade')
  checkCase({ $type: 'ai.languid.eval.case', ...judging, createdAt: now() }, 'agent judge case')
  faux.setResponses([call('colibri_send', { action: 'post', text: 'leak' }), call(lj.SUBMIT_GRADES, { 1: 'pass', 2: 'not_applicable' }), fauxAssistantMessage([fauxText('')])])
  r = await runTrial(await fresh(), judging as unknown as EvalCase)
  const picks = lj.parseGrades(lj.answersOf(r.transcript), 2)
  assert.deepEqual(picks, ['pass', 'na'], JSON.stringify(r.transcript))
  assert.match(JSON.stringify(r.transcript), /not found/)
})
