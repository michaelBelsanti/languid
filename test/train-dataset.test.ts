import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import type { AtifStep, AtifTrajectory } from '../src/atif.ts'
import { cutChannel, episodesFrom, type Episode } from '../src/episodes.ts'
import { buildDataset, describe, EPISODE_THREADS, MAX_EXAMPLE_TOKENS, toJsonl, toolNames, wakeKey, type BuildInput } from '../src/train-dataset.ts'
import { claimable, type TrainRun } from '../src/training.ts'
import { datasetFile } from '../src/train-worker.ts'
import { newRunPage } from '../src/training-page.ts'

const TOOLS = [{ type: 'function' as const, function: { name: 'web_search', description: 'Search the web', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }]
const at = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 3600_000).toISOString()

let id = 0
const sys = (text = 'You are Scout.'): AtifStep => ({ step_id: id++, source: 'system', message: text })
const user = (n: number, text: string, extra: Record<string, unknown> = { via: 'web' }): AtifStep => ({ step_id: id++, source: 'user', message: text, timestamp: at(n), extra: { record: `at://owner/msg/${n}`, ...extra } })
const reply = (n: number, text: string, extra: Record<string, unknown> = {}): AtifStep => ({ step_id: id++, source: 'agent', message: text, timestamp: at(n), extra })
const search = (n: number): AtifStep => ({
  step_id: id++,
  source: 'agent',
  message: '',
  timestamp: at(n),
  tool_calls: [{ tool_call_id: `c${n}`, function_name: 'web_search', arguments: { q: 'snails' } }],
  observation: { results: [{ source_call_id: `c${n}`, content: 'Snails are gastropods.' }] },
})
/** An agent's own excluded stretch (its settings' evals.excluded). */
const LEAK = [{ from: '2026-12-10T03:22:00Z', to: '2026-12-10T05:08:00Z', why: 'eval trials posted' }]
const traj = (steps: AtifStep[]): AtifTrajectory => ({ schema_version: 'ATIF-v1.6', agent: { name: 'scout', version: '1', tool_definitions: TOOLS }, steps })

/** Threads newest first, as the store lists them. */
const input = (threads: Record<string, AtifTrajectory>, o: Partial<BuildInput> = {}): BuildInput => ({
  threads: Object.keys(threads).sort((a, b) => b.localeCompare(a)),
  load: async (t) => threads[t],
  stored: [],
  marks: [],
  ...o,
})

/** Ten one-wake chat threads, t00 oldest. */
const tenThreads = () => Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`t${String(i).padStart(2, '0')}`, traj([sys(), user(i * 10, `question ${i}`), search(i * 10 + 1), reply(i * 10 + 2, `answer ${i}`)])]))

/** The held-out wakes generating episodes marks for these threads: the same cut, by the same function. */
function heldOut(threads: Record<string, AtifTrajectory>): Set<string> {
  const eps: Episode[] = []
  for (const t of Object.keys(threads).sort((a, b) => b.localeCompare(a)).slice(0, EPISODE_THREADS)) eps.push(...episodesFrom(threads[t], { thread: t }).episodes)
  const by = new Map<string, Episode[]>()
  for (const e of eps) by.set(e.channel, [...(by.get(e.channel) ?? []), e])
  return new Set([...by.values()].flatMap(cutChannel).filter((e) => e.holdout).map((e) => wakeKey(e.thread!, e.at)))
}

const keysOf = (examples: { thread: string; wakes: string[] }[]) => new Set(examples.flatMap((e) => e.wakes.map((w) => wakeKey(e.thread, w))))

test('no wake the episodes hold out is in the training data: the newest 30% by time, with everything after them', async () => {
  const threads = tenThreads()
  const held = heldOut(threads)
  assert.equal(held.size, 3)
  const d = await buildDataset(input(threads))
  const trained = keysOf(d.examples)
  for (const k of held) assert.ok(!trained.has(k), `${k} is held out`)
  assert.equal(d.stats.examples, 7)
  assert.equal(d.stats.heldOut, 3)
  assert.equal(d.stats.excluded['held-out'], 3)
  // The oldest seven are the ones trained on.
  assert.deepEqual([...new Set(d.examples.map((e) => e.thread))].sort(), ['t00', 't01', 't02', 't03', 't04', 't05', 't06'])
})

test('an example is the prompt as sent, the tools, the turn with its calls and their results, ending at the final reply', async () => {
  const d = await buildDataset(input(tenThreads()))
  const e = d.examples.find((x) => x.thread === 't00')!
  assert.deepEqual(e.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'assistant'])
  assert.equal(e.messages[0].content, 'You are Scout.')
  assert.deepEqual(e.messages[2].tool_calls, [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{"q":"snails"}' } }])
  assert.equal(e.messages[3].tool_call_id, 'c1')
  assert.equal(e.messages[3].content, 'Snails are gastropods.')
  assert.equal(e.messages.at(-1)!.content, 'answer 0')
  assert.deepEqual(e.tools, TOOLS)
  // The trainer's lines: messages and tools only.
  const line = JSON.parse(toJsonl([e]).trim())
  assert.deepEqual(Object.keys(line), ['messages', 'tools'])
  assert.deepEqual(describe(e).calls, ['web_search'])
})

test('a rated reply (👍 or 👎) is held out, and its thread is cut there so it never rides along as context', async () => {
  const threads = tenThreads()
  threads.t00 = traj([
    sys(),
    user(0, 'first'), reply(1, 'one'),
    user(2, 'second'), reply(3, 'two', { outcome: { saved_as_eval: [{ record: 'at://owner/case/1', verdict: 'up' }] } }),
    user(4, 'third'), reply(5, 'three'),
  ])
  const d = await buildDataset(input(threads))
  const e = d.examples.filter((x) => x.thread === 't00')
  assert.equal(e.length, 1)
  assert.deepEqual(e[0].messages.map((m) => m.content), ['You are Scout.', 'first', 'one'])
  assert.equal(d.stats.excluded.rated, 1)
  assert.equal(d.stats.excluded['after-held-out'], 1)
  const all = JSON.stringify(d.examples)
  assert.ok(!all.includes('second') && !all.includes('two') && !all.includes('third'))
})

test('stored episode sets hold out too: a moment they hold out by time moves the cut back on its channel', async () => {
  const threads = tenThreads()
  const stored = episodesFrom(threads.t04, { thread: 't04' }).episodes.map((e) => ({ ...e, holdout: true }))
  const d = await buildDataset(input(threads, { stored }))
  assert.deepEqual([...new Set(d.examples.map((e) => e.thread))].sort(), ['t00', 't01', 't02', 't03'])
})

test('marked moments, eval-leak windows, Discord and failed turns are left out', async () => {
  const leak = Date.parse('2026-12-10T04:00:00Z')
  const threads: Record<string, AtifTrajectory> = {
    ...tenThreads(),
    // Old enough to be trained on, each for its own reason not to be.
    a0: traj([sys(), user(-50, 'marked thread'), reply(-49, 'x')]),
    a1: traj([sys(), { ...user(-40, 'discord hi', { via: 'discord' }) }, reply(-39, 'hello discord')]),
    a2: traj([sys(), user(-30, 'will fail'), reply(-29, '', { stop_reason: 'error' }), user(-28, 'try again'), reply(-27, 'works now')]),
  }
  // A wake in the eval-leak window (old threads list order doesn't matter: the window is by time).
  threads.a3 = traj([sys(), { ...user(0, 'leaked'), timestamp: new Date(leak).toISOString() }, { ...reply(0, 'leak reply'), timestamp: new Date(leak + 1000).toISOString() }])
  const d = await buildDataset(input(threads, { marks: [{ ref: 'a0' }], excluded: LEAK }))
  const text = JSON.stringify(d.examples)
  assert.ok(d.sources?.length && d.sources.every((x) => /^[0-9a-f]{24}$/.test(x.digest)), 'a digest per thread read')
  for (const s of ['marked thread', 'discord', 'will fail', 'leaked']) assert.ok(!text.includes(s), s)
  // A failed turn is skipped, not the thread: the retry after it is kept.
  assert.ok(text.includes('works now'))
  assert.equal(d.stats.excluded.marked, 1)
  // Discord's only wake is also its channel's newest, so held out first; either way it's out.
  assert.equal(d.stats.excluded.failed, 1)
  assert.equal(d.stats.excluded['eval-leak'], 1)
})

test('the same history builds the same data', async () => {
  const threads = tenThreads()
  assert.equal(JSON.stringify(await buildDataset(input(threads))), JSON.stringify(await buildDataset(input(threads))))
})

test('a long thread becomes several examples, each under the budget, each with the prompt', async () => {
  const big = 'word '.repeat(30_000) // about 37K tokens a turn
  const threads = tenThreads()
  threads.t00 = traj([sys(), user(0, `${big}1`), reply(1, 'a'), user(2, `${big}2`), reply(3, 'b'), user(4, 'x'.repeat(300_000)), reply(5, 'too long')])
  const d = await buildDataset(input(threads))
  const e = d.examples.filter((x) => x.thread === 't00')
  assert.equal(e.length, 2)
  for (const x of e) {
    assert.equal(x.messages[0].role, 'system')
    assert.ok(JSON.stringify(x).length / 4 < MAX_EXAMPLE_TOKENS)
  }
  assert.equal(d.stats.excluded['too-long'], 1)
})

test('a history run waits for its data before a computer may claim it', () => {
  const run = { data: { source: 'history' } } as TrainRun
  assert.equal(claimable(run), false)
  assert.equal(claimable({ data: { source: 'history', dataset: { blobs: [], threads: 1, examples: 1, turns: 1, heldOut: 0, tokens: 1, excluded: {}, builtAt: '' } } } as unknown as TrainRun), true)
  assert.equal(claimable({ data: { file: '~/t.jsonl' } } as TrainRun), true)
})

test('the computer that trains writes a history run’s examples to a private file for the trainer', async () => {
  const examples = [{ messages: [{ role: 'user', content: 'hi' }], tools: [], thread: 't', wakes: ['x'] }]
  const client = { trainClaim: async () => ({}), trainReport: async () => ({ status: 'running' }), trainGetDataset: async () => ({ examples }) }
  const file = (await datasetFile(client, 'abc', { data: { source: 'history' } } as TrainRun))!
  try {
    assert.deepEqual(fs.readFileSync(file, 'utf8'), '{"messages":[{"role":"user","content":"hi"}],"tools":[]}\n')
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  } finally {
    fs.rmSync(file, { force: true })
  }
  assert.equal(await datasetFile(client, 'abc', { data: { file: '~/t.jsonl' } } as TrainRun), undefined)
})

test('the new run form offers History (the default) or a file', () => {
  const html = newRunPage({ agents: [{ name: 'scout' }], checkpoints: [] }).body
  assert.match(html, /name="data" value="history" checked/)
  assert.match(html, /name="data" value="file">/)
  const asFile = newRunPage({ agents: [{ name: 'scout' }], checkpoints: [], form: new URLSearchParams({ data: 'file' }) }).body
  assert.match(asFile, /name="data" value="file" checked/)
})

test('an excluded stretch is only its own agent’s: another agent’s turns in those hours are kept', async () => {
  const leak = Date.parse('2026-12-10T04:00:00Z')
  const threads: Record<string, AtifTrajectory> = { ...tenThreads(), a3: traj([sys(), { ...user(0, 'real chat'), timestamp: new Date(leak).toISOString() }, { ...reply(0, 'real reply'), timestamp: new Date(leak + 1000).toISOString() }]) }
  // Its own channel so the time cut doesn't take it: a Bluesky mention, the only one.
  threads.a3.steps[1].extra = { record: 'at://x/post/1', via: 'bluesky' }
  for (const t of Object.keys(threads).filter((k) => k.startsWith('t'))) threads[t].steps.push(user(-100 + Number(t.slice(1)), 'old mention', { via: 'bluesky' }), reply(-99 + Number(t.slice(1)), 'old answer'))
  const other = await buildDataset(input(threads, {}))
  const voidData = await buildDataset(input(threads, { excluded: LEAK }))
  assert.equal(other.stats.excluded['eval-leak'], undefined)
  assert.equal(voidData.stats.excluded['eval-leak'], 1)
  assert.ok(!JSON.stringify(voidData.examples).includes('real chat'))
  // Without the DID nothing is taken for a leak either.
  assert.equal((await buildDataset(input(threads))).stats.excluded['eval-leak'], undefined)
})

/** Every tool call an example makes names a tool in its tools list. */
const callsDefined = (examples: { messages: { tool_calls?: { function: { name: string } }[] }[]; tools: unknown[] }[]) => {
  for (const e of examples) {
    const names = toolNames(e.tools)
    for (const c of e.messages.flatMap((m) => m.tool_calls ?? [])) assert.ok(names.has(c.function.name), `${c.function.name} is called but not in tools`)
  }
}

test('a thread without its own tool definitions takes the nearest-in-time thread’s; a call no definition covers is left out', async () => {
  const threads = tenThreads()
  const bare = (steps: AtifStep[]): AtifTrajectory => ({ ...traj(steps), agent: { name: 'scout', version: '1' } })
  const OTHER = [{ type: 'function' as const, function: { name: 'bash', description: 'Run', parameters: {} } }]
  // Near t00 in time (hours 0-2) and t01 (10-12); t00 has other tools, so the nearest is the one that counts.
  threads.t00 = { ...threads.t00, agent: { name: 'scout', version: '1', tool_definitions: OTHER } }
  threads.a1 = bare([sys(), user(3, 'search please'), search(4), reply(5, 'found it')])
  threads.a2 = bare([sys(), user(13, 'run bash'), { ...search(14), tool_calls: [{ tool_call_id: 'b1', function_name: 'bash', arguments: {} }], observation: { results: [{ source_call_id: 'b1', content: 'ok' }] } }, reply(15, 'ran'), user(16, 'after'), reply(17, 'kept')])
  const d = await buildDataset(input(threads))
  callsDefined(d.examples)
  const a1 = d.examples.find((e) => e.thread === 'a1')
  // Nearest to hour 3 is t00 (bash only): web_search isn't covered, so it's left out; nearest to 13 is t01 (web_search).
  assert.equal(a1, undefined)
  const a2 = d.examples.filter((e) => e.thread === 'a2')
  assert.equal(a2.length, 1)
  assert.deepEqual(a2[0].tools, TOOLS)
  assert.deepEqual(a2[0].messages.map((m) => m.content), ['You are Scout.', 'after', 'kept'])
  // a1's turn, a2's bash turn, and t00's own search (its tools are bash only).
  assert.equal(d.stats.excluded['no-tool-definition'], 3)
  // The bare thread near t02's own tools (web_search) gets them and is kept.
  threads.a1 = bare([sys(), user(23, 'search please'), search(24), reply(25, 'found it')])
  const d2 = await buildDataset(input(threads))
  callsDefined(d2.examples)
  assert.deepEqual(d2.examples.find((e) => e.thread === 'a1')?.tools, TOOLS)
})

test('a call whose result is missing is never sent with an empty result: the example is cut before it', async () => {
  const threads = tenThreads()
  threads.t00 = traj([sys(), user(0, 'first'), reply(1, 'one'), user(2, 'lost'), { ...search(3), observation: undefined }, reply(4, 'guess'), user(5, 'third'), reply(6, 'three')])
  const d = await buildDataset(input(threads))
  const e = d.examples.filter((x) => x.thread === 't00')
  assert.deepEqual(e.map((x) => x.messages.map((m) => m.content)), [['You are Scout.', 'first', 'one'], ['You are Scout.', 'third', 'three']])
  assert.equal(d.stats.excluded['no-tool-result'], 1)
  for (const x of d.examples) for (const m of x.messages) if (m.role === 'tool') assert.ok(m.content, 'no empty tool result')
  callsDefined(d.examples)
})
