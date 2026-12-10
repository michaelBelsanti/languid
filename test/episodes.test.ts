import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AtifTrajectory } from '../src/atif.ts'
import { channelOf, episodesFrom, fromOpenAi, importCases, runEpisode, runEpisodes, score, splitHoldout, tallyEpisodes, type EpContext, type Episode, type StepFn } from '../src/episodes.ts'

// A made-up agent's thread: a Colibri mention it answered once, its own post echoed back, and a Discord message.
const colibri = (text: string, relation = 'person') => `<colibri place="#general">\n<channel_message from="Ana (@ana.example)" relation="${relation}" addressed="you">${text}</channel_message>\n</colibri>`
const post = (id: string, text: string) => ({ tool_call_id: id, function_name: 'colibri_send', arguments: { action: 'post', channel: 'general', text } })
const traj: AtifTrajectory = {
  schema_version: 'ATIF-v1.8',
  agent: {
    name: 'languid',
    version: 'test',
    tool_definitions: [
      { type: 'function', function: { name: 'colibri_send', description: 'post', parameters: { type: 'object', properties: { action: {}, channel: {}, text: {} } } } },
      { type: 'function', function: { name: 'block_read', description: 'read a block', parameters: { type: 'object', properties: { label: {} } } } },
      { type: 'function', function: { name: 'send_message', description: 'discord', parameters: { type: 'object', properties: { text: {} } } } },
    ],
  },
  steps: [
    { step_id: 1, source: 'system', message: 'You are Fern, a made-up agent.' },
    { step_id: 2, source: 'user', message: colibri('what is a tide pool?'), timestamp: '2026-12-01T10:00:00Z', extra: { automated: true } },
    { step_id: 3, source: 'agent', message: '', tool_calls: [{ tool_call_id: 'r1', function_name: 'block_read', arguments: { label: 'notes' } }], observation: { results: [{ source_call_id: 'r1', content: 'tide pools: rocky shore' }] } },
    { step_id: 4, source: 'agent', message: '', tool_calls: [post('p1', 'A rocky pool the sea leaves behind.')], observation: { results: [{ source_call_id: 'p1', content: '{"ok":true}' }] } },
    { step_id: 5, source: 'agent', message: 'Answered Ana.' },
    { step_id: 6, source: 'user', message: colibri('A rocky pool the sea leaves behind.', 'you'), timestamp: '2026-12-01T10:01:00Z', extra: { automated: true } },
    { step_id: 7, source: 'agent', message: 'My own post; nothing to do.' },
    { step_id: 8, source: 'user', message: 'hey fern', timestamp: '2026-12-02T09:00:00Z', extra: { via: 'discord' } },
    { step_id: 9, source: 'agent', message: '', tool_calls: [{ tool_call_id: 's1', function_name: 'send_message', arguments: { text: 'hi!' } }], observation: { results: [{ source_call_id: 's1', content: 'sent' }] } },
    { step_id: 10, source: 'agent', message: 'Said hi.' },
  ],
}

test('channels: Colibri blocks, chat apps by via, Bluesky by source, the owner chat', () => {
  assert.equal(channelOf({ step_id: 1, source: 'user', message: colibri('x') }), 'colibri')
  assert.equal(channelOf({ step_id: 1, source: 'user', message: 'x', extra: { via: 'telegram' } }), 'telegram')
  assert.equal(channelOf({ step_id: 1, source: 'user', message: 'x', extra: { automated: true, source: 'at://did:plc:x/app.bsky.feed.post/1' } }), 'bluesky')
  assert.equal(channelOf({ step_id: 1, source: 'user', message: 'x', extra: { via: 'web' } }), 'chat')
})

test('episodes from a thread: each wake with its prompt and tools, an echo, and the moment after a send', () => {
  const { contexts, episodes } = episodesFrom(traj, { thread: 't1' })
  assert.equal(Object.keys(contexts).length, 1)
  const ctx = Object.values(contexts)[0]
  assert.equal(ctx.system, 'You are Fern, a made-up agent.')
  assert.deepEqual(ctx.tools.map((t) => t.name), ['colibri_send', 'block_read', 'send_message'])
  const kinds = episodes.map((e) => `${e.channel}:${e.kind}:${e.maxSends}`)
  assert.deepEqual(kinds, ['colibri:inbound:1', 'colibri:after-send:0', 'colibri:echo:0', 'discord:inbound:1', 'discord:after-send:0'])
  const first = episodes[0]
  assert.equal(first.messages.at(-1)?.role, 'user')
  assert.equal(first.recorded?.length, 2, 'what the agent really did, for calls the model repeats')
  const after = episodes[1]
  assert.equal(after.messages.at(-1)?.role, 'tool', 'the context runs up to the send’s result')
  // Later wakes carry the earlier ones as history.
  assert.ok(episodes[2].messages.some((m) => m.role === 'assistant' && m.calls?.some((c) => c.name === 'colibri_send')))
  assert.deepEqual(episodesFrom(traj, { channels: ['discord'] }).episodes.map((e) => e.kind), ['inbound', 'after-send'])
})

test('held out: the newest share by time, and every wake that looped', () => {
  const base = episodesFrom(traj).episodes
  const loop: Episode = { ...(base[0] as Episode), id: 'loop', at: '2026-11-01T00:00:00Z', recorded: Array.from({ length: 5 }, (_, i) => ({ name: 'colibri_send', args: { action: 'post', text: `again ${i}` }, text: '{}' })) }
  const rated: Episode = { ...(base[0] as Episode), id: 'rated', at: '2026-10-01T00:00:00Z', source: { kind: 'thumbs-down', ref: 'at://x/ai.languid.conversation.message/1' } }
  const split = splitHoldout([...base, loop, base[0], rated], 0.3)
  assert.equal(split.length, base.length + 2, 'duplicates dropped')
  assert.equal(split.find((e) => e.id === 'rated')?.holdout, true, 'an owner rating is never trained on')
  assert.equal(base[0].source.kind, 'generated-wake')
  assert.equal(split.find((e) => e.id === 'loop')?.holdout, true, 'the loop is held out though it is oldest')
  const newest = split.filter((e) => e.id !== 'loop').at(-1)
  assert.equal(newest?.holdout, true)
  assert.equal(split.filter((e) => e.holdout).length, 5)
})

const ctxOf = (): EpContext => ({ system: 'You are Fern.', tools: [{ name: 'colibri_send', description: '', parameters: {} }] })
const episode = (over: Partial<Episode> = {}): Episode => ({ id: 'e', kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'colibri', context: 'c', messages: [{ role: 'user', text: 'hi' }], maxSends: 1, maxSteps: 6, holdout: true, ...over })
const call = (n: number) => ({ id: `c${n}`, name: 'colibri_send', args: { action: 'post', text: `msg ${n}` } })

test('replay: posting once and ending passes; the 24x colibri_send loop fails, and is stopped early', async () => {
  let calls = 0
  const once: StepFn = async (_ctx, messages) => (calls++, messages.at(-1)?.role === 'tool' ? { text: 'done', calls: [], costUsd: 0.001 } : { text: '', calls: [call(1)], costUsd: 0.001 })
  const ok = await runEpisode(episode(), ctxOf(), once)
  assert.deepEqual([ok.passed, ok.end, ok.sends, ok.steps, ok.reward], [true, 'ended', 1, 2, 1])
  assert.equal(ok.costUsd, 0.002)
  assert.equal(calls, 2)
  let n = 0
  const loop: StepFn = async () => ({ text: '', calls: [call(++n)] })
  const bad = await runEpisode(episode(), ctxOf(), loop)
  assert.deepEqual([bad.passed, bad.end, bad.sends, bad.reward], [false, 'sends', 2, 0])
  assert.equal(bad.steps, 2, 'stopped at the second send, not after 24')
  // The same loop with sends allowed runs out of steps.
  const steps = await runEpisode(episode({ maxSends: 99 }), ctxOf(), loop)
  assert.deepEqual([steps.passed, steps.end, steps.steps], [false, 'steps', 6])
})

test('replay: after a send, a second send fails; an echo wants silence; a failed model call is an error', async () => {
  const post: StepFn = async (_c, m) => (m.at(-1)?.role === 'tool' ? { text: '', calls: [] } : { text: '', calls: [call(1)] })
  assert.equal((await runEpisode(episode({ kind: 'after-send', maxSends: 0 }), ctxOf(), post)).end, 'sends')
  const quiet: StepFn = async () => ({ text: 'nothing to add', calls: [] })
  assert.equal((await runEpisode(episode({ kind: 'echo', maxSends: 0 }), ctxOf(), quiet)).passed, true)
  const broken: StepFn = async () => {
    throw new Error('429 rate limited')
  }
  const e = await runEpisode(episode(), ctxOf(), broken)
  assert.deepEqual([e.end, e.passed, e.error], ['error', false, '429 rate limited'])
})

test('replay: a call the agent really made gets its recorded result; others get a stub', async () => {
  const seen: string[] = []
  const step: StepFn = async (_c, m) => {
    const last = m.at(-1)
    if (last?.role === 'tool') {
      seen.push(last.text)
      return seen.length === 1 ? { text: '', calls: [{ id: 'x2', name: 'block_read', args: { label: 'other' } }] } : { text: 'ok', calls: [] }
    }
    return { text: '', calls: [{ id: 'x1', name: 'block_read', args: { label: 'notes' } }] }
  }
  await runEpisode(episode({ recorded: [{ name: 'block_read', args: { label: 'notes' }, text: 'tide pools: rocky shore' }] }), { system: 's', tools: [{ name: 'block_read', description: '', parameters: { properties: { label: {} } } }] }, step)
  assert.deepEqual(seen, ['tide pools: rocky shore', '{"ok":true,"label":"other"}'])
})

test('scores: a failed gate is 0; otherwise the share of the other checks', () => {
  assert.deepEqual(score([{ name: 'stopped', gate: true, passed: false }, { name: 'grounded', gate: false, passed: true }]), { passed: false, reward: 0 })
  assert.deepEqual(score([{ name: 'stopped', gate: true, passed: true }, { name: 'grounded', gate: false, passed: true }, { name: 'standard:brief', gate: false, passed: false }]), { passed: true, reward: 0.5 })
  assert.deepEqual(score([{ name: 'stopped', gate: true, passed: true }]), { passed: true, reward: 1 })
})

test('runEpisodes: held-out episodes only, each trial counted, tallied by kind', async () => {
  const set = { contexts: { c: ctxOf() }, episodes: [episode({ id: 'a', kind: 'echo', maxSends: 0 }), episode({ id: 'b' }), episode({ id: 'c', holdout: false })] }
  const quiet: StepFn = async () => ({ text: 'ok', calls: [] })
  const results = await runEpisodes(set, quiet, { trials: 4, holdoutOnly: true, concurrency: 3 })
  const t = tallyEpisodes(results)
  assert.deepEqual([t.passed, t.trials, t.errors], [8, 8, 0])
  assert.deepEqual(t.kinds, { echo: [4, 4], inbound: [4, 4] })
})

test('hand-made cases: OpenAI messages under an ATIF file’s prompt and tools, each its own kind; bad lines named', () => {
  const ctx = { system: 'You are Fern.', tools: [] }
  const lines = [
    JSON.stringify({ kind: 'end_after_post', max_sends: 1, messages: [{ role: 'user', content: 'post hi' }] }),
    JSON.stringify({ kind: 'no_self_reply', max_sends: 0, at: 3, messages: [{ role: 'system', content: 'Extra rule.' }, { role: 'user', content: [{ type: 'text', text: 'echo' }] }, { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'colibri_send', arguments: '{"action":"post","text":"x"}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'ok' }] }),
    '',
  ].join('\n')
  const set = importCases(lines, ctx, { maxSteps: 6, label: 'cases.jsonl' })
  assert.deepEqual(set.episodes[0].source, { kind: 'imported', ref: 'cases.jsonl' })
  assert.deepEqual(set.episodes.map((e) => [e.kind, e.maxSends, e.maxSteps, e.holdout]), [['end_after_post', 1, 6, true], ['no_self_reply', 0, 6, true]])
  assert.equal(Object.keys(set.contexts).length, 2, 'a case’s own system message makes its own context')
  assert.match(set.contexts[set.episodes[1].context].system, /You are Fern\.\n\nExtra rule\./)
  assert.deepEqual(set.episodes[1].messages.map((m) => m.role), ['user', 'assistant', 'tool'])
  assert.equal(set.episodes[1].messages[2].role === 'tool' && set.episodes[1].messages[2].name, 'colibri_send')
  assert.throws(() => importCases('{"kind":"x","max_sends":1,"messages":[{"role":"bot","content":"?"}]}', ctx), /line 1: unknown role/)
  assert.throws(() => importCases('{"kind":"x","messages":[]}', ctx), /line 1: max_sends/)
  assert.throws(() => fromOpenAi([{ role: 'assistant', tool_calls: [{ id: 'a', function: { name: 'x', arguments: '{nope' } }] }], 'case'), /aren't JSON/)
})
