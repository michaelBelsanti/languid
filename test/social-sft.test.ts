// Past social replies as SFT examples (src/social-sft.ts): rows of one conversation make one example, each wake
// rendered exactly as the Bluesky listener renders it, the posting calls well formed, and the made-up closing line
// never trained on. A made-up fixture: no real data.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bskyTurn } from '../src/bsky-listen.ts'
import { replyTargetOfCall, sendsOf } from '../src/outbound-sends.ts'
import { checkPostLength } from '../src/bsky-post.ts'
import { parseEmbedLine, socialContext, socialDataset, syntheticCid, syntheticDid, tidAt, type SocialRow } from '../src/social-sft.ts'

const TOOLS = [{ type: 'function', function: { name: 'xrpc', description: 'Run JavaScript', parameters: { type: 'object', properties: { call_intention: { type: 'string' }, code: { type: 'string' } } } } }]
const ATIF = { steps: [{ source: 'system', message: 'You are Echo.' }], agent: { tool_definitions: TOOLS, extra: { did: 'did:plc:echoagent' } } }
const OWNER = 'did:plc:theowner'
const SELF = 'did:plc:echoagent'
const AGENT = { handle: 'echo.example.com' }
const ANA = { handle: 'ana.example.com', name: 'Ana', text: 'what do you <b>think</b> of fog?', embed: '[image: a foggy pier] [quoting @bo.example.com: fog again]' }

const ROWS: SocialRow[] = [
  // Answered second, but listed first: rows are put in time order.
  { id: 'row-2', app: 'bluesky', at: '2026-01-02T11:00:00.000Z', split: 'train', agent: AGENT, thread: [ANA, { handle: 'echo.example.com', text: 'It lingers.' }, { handle: 'owner.example.com', name: 'Owner', text: '@echo.example.com say more' }], reply: ['Then it lifts.', 'Usually by noon.'], reasoning: 'Two short posts.', meta: { score: 0.95 } },
  { id: 'row-1', app: 'bluesky', at: '2026-01-02T10:00:00.000Z', split: 'train', agent: AGENT, thread: [ANA], reply: ['It lingers.'], meta: { score: 0.8 } },
  { id: 'row-3', app: 'bluesky', at: '2026-01-03T10:00:00.000Z', split: 'validation', agent: { ...AGENT, did: SELF }, thread: [{ handle: 'bo.example.com', did: 'did:plc:bo', uri: 'at://did:plc:bo/app.bsky.feed.post/3abc', cid: 'bafyreibo', at: '2026-01-03T09:59:00.000Z', text: 'hi @echo.example.com' }], reply: ['Hello.'], meta: { score: 0.6 } },
]
const opts = { ownerDid: OWNER, ownerHandles: ['owner.example.com'] }

test('one conversation is one example in time order, each wake as the listener renders it', () => {
  const { examples, stats } = socialDataset(ROWS, socialContext(ATIF), opts)
  assert.equal(stats.conversations, 2)
  assert.deepEqual(stats.examples, { train: 1, validation: 1 })
  const e = examples.find((x) => x.split === 'train')!
  assert.deepEqual(e.rows.map((r) => r.id), ['row-1', 'row-2'])
  const m = e.messages
  assert.deepEqual(m.map((x) => x.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
  assert.equal(m[0].content, 'You are Echo.')

  // The first wake: Ana's post, its embeds rendered as the listener renders them.
  const key = (h: string, t: string) => `${h}\n${t}`
  const ana = syntheticDid('ana.example.com')
  const t1 = Date.parse('2026-01-02T10:00:00.000Z')
  const anaPost = { uri: `at://${ana}/app.bsky.feed.post/${tidAt(t1 - 60_000, key('ana.example.com', ANA.text))}`, cid: syntheticCid(key('ana.example.com', ANA.text)) }
  const embed = parseEmbedLine(ANA.embed)
  assert.deepEqual(embed, [{ kind: 'image', alt: 'a foggy pier' }, { kind: 'quote', handle: 'bo.example.com', text: 'fog again' }])
  const author = { did: ana, handle: 'ana.example.com', displayName: 'Ana', isBot: false }
  assert.equal(m[1].content, bskyTurn({ ...anaPost, author, reason: 'mention', text: ANA.text, embed, indexedAt: t1 - 60_000, at: t1 - 60_000 }, { self: SELF, parents: [], owner: OWNER }))
  assert.match(m[1].content!, /<image alt="a foggy pier"\/>\n<quote handle="bo.example.com">fog again<\/quote>/)

  // Its answer, posted under Ana's post; the closing line is in the context but never trained on.
  const a1 = JSON.parse(m[2].tool_calls![0].function.arguments)
  assert.equal(sendsOf('xrpc', a1), 1)
  assert.deepEqual(replyTargetOfCall('xrpc', a1), { root: anaPost.uri, parent: anaPost.uri })
  const made1 = JSON.parse(m[3].content!)
  assert.deepEqual(m[4], { role: 'assistant', content: 'Posted.', weight: 0 })

  // The second wake sees the agent's own earlier post under the URI it was posted as, marked as its own.
  assert.match(m[5].content!, new RegExp(`uri="${made1.uri}"[^>]*>\\n<author did="${SELF}" handle="echo.example.com" relation="you"/>`))
  assert.match(m[5].content!, /relation="owner"/)
  assert.ok(m[5].content!.includes(anaPost.uri))
  const record = (msg: (typeof m)[number]) => JSON.parse(JSON.parse(msg.tool_calls![0].function.arguments).code.replace(/^return await tools\.com_atproto_repo_createRecord\(/, '').replace(/\)$/, ''))
  const [p1, p2] = [record(m[6]), record(m[8])]
  assert.equal(p1.repo, SELF)
  assert.equal(p1.record.reply.root.uri, anaPost.uri)
  const made2 = JSON.parse(m[7].content!)
  assert.deepEqual(p2.record.reply, { root: p1.record.reply.root, parent: { uri: made2.uri, cid: made2.cid } })
  assert.equal(m[6].reasoning_content, 'Two short posts.')
  assert.equal(m[8].reasoning_content, undefined)
  assert.equal(m[10].weight, 0)
  assert.equal(m.filter((x) => x.weight === 0).length, 2)
})

test('skips, score filter and counts', () => {
  const { stats } = socialDataset(
    [...ROWS, { ...ROWS[2], id: 'long', reply: ['x'.repeat(301)] }, { ...ROWS[2], id: 'own', thread: [{ handle: 'echo.example.com', text: 'mine' }] }, undefined],
    socialContext({ messages: [{ role: 'system', content: 'You are Echo.' }], tools: TOOLS }),
    { minScore: { key: 'score', min: 0.7 } },
  )
  assert.deepEqual(stats.skipped, { 'below-score': 1, 'over-length': 1, 'own-post': 1, malformed: 1 })
  assert.deepEqual(stats.atScore, { '0.5': 3, '0.7': 2, '0.9': 1 })
  assert.deepEqual(stats.examples, { train: 1, validation: 0 })
  assert.throws(() => socialContext({ steps: [{ source: 'system', message: 'p' }], agent: { tool_definitions: [] } }), /no xrpc tool/)
})

test('embed summaries parse into the listener’s parts', () => {
  assert.deepEqual(parseEmbedLine('[image]'), [{ kind: 'image' }])
  assert.deepEqual(parseEmbedLine('[link: A title / Its description] [quoting @a.example.com: a [bracketed] word]'), [{ kind: 'link', title: 'A title', description: 'Its description' }, { kind: 'quote', handle: 'a.example.com', text: 'a [bracketed] word' }])
})

test('a post refused as too long: the untrained call, the error the live path returns, then the shorter retry', () => {
  const long = `${'Fog is slow weather. '.repeat(16)}It lifts.`
  const row: SocialRow = { id: 'row-long', app: 'bluesky', at: '2026-01-04T10:00:00.000Z', split: 'train', agent: AGENT, thread: [ANA], reply: ['Fog lifts by noon.'], refused: [{ text: long, before: 0 }], reasoning: 'Answer briefly.' }
  const { examples, stats } = socialDataset([row], socialContext(ATIF), { ...opts, trainFinal: true })
  assert.equal(stats.refused, 1)
  const m = examples[0].messages
  assert.deepEqual(m.map((x) => x.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
  const code = (i: number) => JSON.parse(m[i].tool_calls![0].function.arguments).code as string
  assert.ok(code(2).includes(JSON.stringify(long)))
  assert.equal(m[2].weight, 0, 'the too-long text is never learnt')
  assert.equal(m[2].reasoning_content, 'Answer briefly.')
  let said = ''
  try {
    checkPostLength(long)
  } catch (e) {
    said = (e as Error).message
  }
  assert.equal(m[3].content, `script error: Error: ${said}`)
  assert.match(m[3].content!, /at most 300 graphemes; this one is \d+\. Cut at least \d+ and try again\. Nothing was posted\./)
  assert.ok(code(4).includes('"Fog lifts by noon."'))
  assert.equal(m[4].weight, undefined, 'the retry is trained')
  assert.equal(m[4].reasoning_content, undefined)
  assert.deepEqual(m[6], { role: 'assistant', content: 'Posted.' }, 'trainFinal trains the closing line')
  // Both calls answer the same post.
  assert.deepEqual(replyTargetOfCall('xrpc', JSON.parse(m[2].tool_calls![0].function.arguments)), replyTargetOfCall('xrpc', JSON.parse(m[4].tool_calls![0].function.arguments)))
})

test('a refused post must be over the limit and come before a post of the reply', () => {
  const base: SocialRow = { id: 'row-bad', app: 'bluesky', at: '2026-01-04T10:00:00.000Z', agent: AGENT, thread: [ANA], reply: ['Short.'] }
  for (const refused of [[{ text: 'Also short.', before: 0 }], [{ text: 'x'.repeat(320), before: 1 }]]) {
    const { stats } = socialDataset([{ ...base, refused }], socialContext(ATIF), opts)
    assert.equal(stats.skipped.malformed, 1)
  }
})

test('a wake left unanswered: the wake, then the agent’s own note on why, trained, with no call', () => {
  const row: SocialRow = { id: 'row-quiet', app: 'bluesky', at: '2026-01-05T10:00:00.000Z', split: 'train', agent: AGENT, thread: [ANA, { handle: 'echo.example.com', text: 'It lingers.' }, { handle: 'ana.example.com', text: 'thanks!' }], reply: [], quiet: 'A thanks that closes the exchange; nothing to add.' }
  const { examples, stats } = socialDataset([row], socialContext(ATIF), { ...opts, trainFinal: true })
  assert.equal(stats.turns, 1)
  const m = examples[0].messages
  assert.deepEqual(m.map((x) => x.role), ['system', 'user'].concat(['assistant']))
  assert.deepEqual(m[2], { role: 'assistant', content: 'A thanks that closes the exchange; nothing to add.' })
  assert.ok(!m.some((x) => x.tool_calls), 'no post is made')
  // Neither a reply and a note, nor a row with neither.
  assert.equal(socialDataset([{ ...row, reply: ['Hi.'] }], socialContext(ATIF), opts).stats.skipped.malformed, 1)
  assert.equal(socialDataset([{ ...row, quiet: ' ' }], socialContext(ATIF), opts).stats.skipped['no-reply'], 1)
})
