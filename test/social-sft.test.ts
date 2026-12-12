// Past social replies as SFT examples (src/social-sft.ts): the user turn is exactly what the Bluesky listener renders,
// and the posting calls are well formed. A made-up fixture: no real data.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bskyTurn } from '../src/bsky-listen.ts'
import { replyTargetOfCall, sendsOf } from '../src/outbound-sends.ts'
import { socialContext, socialDataset, socialExample, syntheticCid, syntheticDid, tidAt, type SocialRow } from '../src/social-sft.ts'

const TOOLS = [{ type: 'function', function: { name: 'xrpc', description: 'Run JavaScript', parameters: { type: 'object', properties: { call_intention: { type: 'string' }, code: { type: 'string' } } } } }]
const ATIF = { steps: [{ source: 'system', message: 'You are Echo.' }], agent: { tool_definitions: TOOLS, extra: { did: 'did:plc:echoagent' } } }
const OWNER = 'did:plc:theowner'

const ROWS: SocialRow[] = [
  {
    id: 'row-1',
    app: 'bluesky',
    at: '2026-01-02T10:00:00.000Z',
    split: 'train',
    agent: { handle: 'echo.example.com' },
    thread: [
      { handle: 'ana.example.com', name: 'Ana', text: 'what do you <b>think</b> of fog?' },
      { handle: 'echo.example.com', text: 'Fog is weather that forgot to leave.' },
      { handle: 'owner.example.com', name: 'Owner', text: '@echo.example.com say more' },
    ],
    reply: ['It lingers.', 'Then it lifts.'],
    reasoning: 'Two short posts.',
    meta: { period: '2026-01' },
  },
  { id: 'row-2', app: 'bluesky', at: '2026-01-03T10:00:00.000Z', split: 'validation', agent: { handle: 'echo.example.com', did: 'did:plc:echoagent' }, thread: [{ handle: 'bo.example.com', did: 'did:plc:bo', uri: 'at://did:plc:bo/app.bsky.feed.post/3abc', cid: 'bafyreibo', at: '2026-01-03T09:59:00.000Z', text: 'hi @echo.example.com' }], reply: ['Hello.'] },
]

test('the user turn is the listener’s own rendering, and each post is an xrpc createRecord replying to the one before', () => {
  const ctx = socialContext(ATIF)
  const r = socialExample(ROWS[0], ctx, { ownerDid: OWNER, ownerHandles: ['owner.example.com'] })
  assert.ok('example' in r)
  const m = r.example.messages
  assert.deepEqual(m.map((x) => x.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
  assert.equal(m[0].content, 'You are Echo.')

  // The same posts, rendered by production's renderer.
  const self = 'did:plc:echoagent'
  const at = Date.parse(ROWS[0].at)
  const p = (i: number, did: string) => ({ uri: `at://${did}/app.bsky.feed.post/${tidAt(at - 60_000 - (2 - i) * 120_000, `row-1:${i}`)}`, cid: syntheticCid(`row-1:${i}`) })
  const ana = syntheticDid('ana.example.com')
  const root = p(0, ana)
  const mine = p(1, self)
  const woke = p(2, OWNER)
  const expected = bskyTurn(
    { ...woke, author: { did: OWNER, handle: 'owner.example.com', displayName: 'Owner', isBot: false }, reason: 'reply', text: '@echo.example.com say more', reply: { root, parent: mine }, indexedAt: at - 60_000, at: at - 60_000 },
    {
      self,
      owner: OWNER,
      parents: [
        { uri: root.uri, author: { did: ana, handle: 'ana.example.com', displayName: 'Ana', isBot: false }, text: 'what do you <b>think</b> of fog?', at: at - 300_000 },
        { uri: mine.uri, author: { did: self, handle: 'echo.example.com', isBot: false }, text: 'Fog is weather that forgot to leave.', at: at - 180_000 },
      ],
    },
  )
  assert.equal(m[1].content, expected)
  assert.match(expected, /relation="you"/)
  assert.match(expected, /relation="owner"/)

  // Two posts: a self-thread under the same root.
  const calls = [m[2], m[4]].map((x) => x.tool_calls![0])
  const args = calls.map((c) => JSON.parse(c.function.arguments) as { call_intention: string; code: string })
  for (const a of args) {
    assert.equal(sendsOf('xrpc', a), 1)
    assert.ok(a.call_intention.length >= 3)
  }
  const record = (code: string) => JSON.parse(code.replace(/^return await tools\.com_atproto_repo_createRecord\(/, '').replace(/\)$/, ''))
  const [first, second] = args.map((a) => record(a.code))
  assert.equal(first.repo, self)
  assert.equal(first.collection, 'app.bsky.feed.post')
  assert.equal(first.record.text, 'It lingers.')
  assert.deepEqual(first.record.reply, { root, parent: woke })
  assert.deepEqual(replyTargetOfCall('xrpc', args[0]), { root: root.uri, parent: woke.uri })
  const made = JSON.parse(m[3].content!)
  assert.equal(m[3].tool_call_id, calls[0].id)
  assert.deepEqual(second.record.reply, { root, parent: { uri: made.uri, cid: made.cid } })
  assert.match(made.uri, new RegExp(`^at://${self}/app\\.bsky\\.feed\\.post/[2-7a-z]{13}$`))
  assert.equal(m[2].reasoning_content, 'Two short posts.')
  assert.equal(m[4].reasoning_content, undefined)
  assert.equal(m[6].content, 'Replied to owner.example.com on Bluesky.')
  assert.equal(m[6].tool_calls, undefined)
  assert.deepEqual(r.example.meta, { period: '2026-01' })
})

test('a mention with no thread answers the post itself; splits, skips and stats', () => {
  const { examples, stats } = socialDataset(
    [
      ...ROWS,
      { ...ROWS[1], id: 'row-3', reply: ['x'.repeat(301)] },
      { ...ROWS[1], id: 'row-4', thread: [{ handle: 'echo.example.com', text: 'my own post' }] },
      undefined,
    ],
    socialContext({ messages: [{ role: 'system', content: 'You are Echo.' }], tools: TOOLS }),
  )
  assert.deepEqual(stats.examples, { train: 1, validation: 1 })
  assert.deepEqual(stats.skipped, { 'over-length': 1, 'own-post': 1, malformed: 1 })
  assert.deepEqual(stats.postsPerReply, { '2': 1, '1': 1 })
  const e = examples.find((x) => x.id === 'row-2')!
  assert.equal(e.split, 'validation')
  assert.match(e.messages[1].content!, /reason="mention" uri="at:\/\/did:plc:bo\/app\.bsky\.feed\.post\/3abc" cid="bafyreibo"/)
  const code = JSON.parse(e.messages[2].tool_calls![0].function.arguments).code as string
  assert.match(code, /"root": \{\s*"uri": "at:\/\/did:plc:bo\/app\.bsky\.feed\.post\/3abc"/)
  assert.throws(() => socialContext({ steps: [{ source: 'system', message: 'p' }], agent: { tool_definitions: [] } }), /no xrpc tool/)
})
