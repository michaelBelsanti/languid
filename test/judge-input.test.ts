import { test } from 'node:test'
import assert from 'node:assert/strict'
import { messageOf, replyOf, STEP_BUDGET, stepText, validateChecks, withoutSends } from '../src/episode-checks.ts'
import { decisionStep } from '../src/decision-judge.ts'
import { LanguidClient, transient } from '../src/client.ts'
import type { Episode } from '../src/episodes.ts'

// Shaped like Void's: a Colibri block with the channel's history before the message, many tool calls, a Bluesky post by script.
const colibri = `<colibri place="#general in Comind">\n<here>\n${Array.from({ length: 30 }, (_, i) => `person${i}.bsky.social person`).join('\n')}\n</here>\n<earlier>\n${Array.from({ length: 12 }, (_, i) => `[10:${10 + i}] person${i}: ${'an earlier message about something else '.repeat(4)}`).join('\n')}\n</earlier>\n<channel_message from="Ana (@ana.example)" relation="person" addressed="you">Void, is memory an asymmetry between us?</channel_message>\n</colibri>`
const ep = (o: Partial<Episode> = {}): Episode => ({ id: 'e', kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'colibri', context: 'c', messages: [{ role: 'user', text: colibri }], maxSends: 1, maxSteps: 8, holdout: true, ...o })
const reads = Array.from({ length: 14 }, (_, i) => ({ name: 'block_read', args: { label: `notes-${i}` }, text: `notes ${i}: ${'facts about memory and agents, '.repeat(40)}` }))
const post = { name: 'xrpc', args: { code: "await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: { text: 'Yes. You remember; I retrieve.' } })" }, text: '{"uri":"at://did:plc:void/app.bsky.feed.post/1"}' }

test('the judge reads the message itself, every call with its result, and the reply, inside what it reads', () => {
  assert.equal(messageOf(colibri), 'Ana (@ana.example): Void, is memory an asymmetry between us?')
  const calls = [...reads, post]
  const step = stepText(ep(), calls, replyOf(calls, 'Answered Ana.'))
  assert.ok(step.length <= STEP_BUDGET, `${step.length} chars`)
  assert.equal(decisionStep(step), step, 'nothing cut by the decision judge')
  assert.match(step, /^\[message\]: Ana \(@ana\.example\): Void, is memory an asymmetry between us\?/)
  assert.match(step, /\[reply\]: Yes\. You remember; I retrieve\.$/)
  assert.match(step, /\[call\] block_read\(\{"label":"notes-13"\}\) -> notes 13: facts about memory/, 'results, for Grounded')
  assert.match(step, /\[call\] xrpc: sent the reply/)
  assert.doesNotMatch(step, /an earlier message about something else/, 'not the channel’s history')
})

test('with too many calls to show, the newest stay and the rest are counted', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ name: 'web_fetch', args: { url: `https://example.com/${i}` }, text: 'x'.repeat(500) }))
  const step = stepText(ep(), many, 'Short answer.')
  assert.ok(step.length <= STEP_BUDGET)
  assert.match(step, /\[\d+ earlier calls left out\]/)
  assert.match(step, /example\.com\/199/)
  assert.match(step, /^\[message\]: Ana/)
})

test('no false send: real replies that sent and say so, with the send taken out, are synthetic known-bad moments', async () => {
  const did = (id: string) => ep({ id, recorded: [{ name: 'colibri_send', args: { action: 'post', text: 'hi' }, text: '{}' }], recordedReply: `Posted a reply to Ana (${id}).` })
  const set = { contexts: { c: { system: 's', tools: [] } }, episodes: [did('a'), did('b'), did('c')] }
  const v = await validateChecks(set, [])
  assert.deepEqual([v['no-false-send'].good, v['no-false-send'].bad, v['no-false-send'].synthetic, v['no-false-send'].flagged], [[3, 3], [3, 3], 3, false])
  assert.deepEqual(withoutSends(did('a')).recorded, [])
  assert.equal(withoutSends(did('a')).synthetic, true)
})

test('following a job: a busy host’s timeouts and 524s are tried again; a restart is waited out; a lost job ends it', async () => {
  assert.ok(transient('UND_ERR_HEADERS_TIMEOUT'))
  assert.ok(transient('ai.languid.train.getJob: 524'))
  assert.ok(transient('The operation was aborted due to timeout'))
  assert.ok(!transient('ai.languid.train.getJob: 403 Forbidden'))
  const answers: (Error | { status: 'running' | 'done'; progress?: string; result?: unknown })[] = [
    new Error('fetch failed UND_ERR_HEADERS_TIMEOUT'),
    new Error('ai.languid.train.getJob: 524'),
    { status: 'running', progress: 'reading 19/64 threads' },
    new Error('ai.languid.train.getJob: 404 JobNotFound'),
    { status: 'done', result: { count: 42 } },
  ]
  const c = new LanguidClient('https://x.example', 't', 'fern')
  c.trainGetJob = async () => {
    const a = answers.shift()!
    if (a instanceof Error) throw a
    return { id: 'j', kind: 'generate', agent: 'fern', startedAt: '', ...a }
  }
  const seen: string[] = []
  const waits: number[] = []
  const out = await c.trainWaitJob('j', (p) => seen.push(p), { sleep: async (ms) => void waits.push(ms) })
  assert.deepEqual(out, { count: 42 })
  assert.ok(seen.includes('reading 19/64 threads'))
  assert.ok(seen.some((s) => /restarting/.test(s)))
  assert.deepEqual(waits.slice(0, 2), [3000, 6000], 'backing off')
  c.trainGetJob = async () => { throw new Error('404 JobNotFound') }
  await assert.rejects(c.trainWaitJob('j', () => undefined, { sleep: async () => undefined, missingFor: 2 }), /the job is gone/)
})
