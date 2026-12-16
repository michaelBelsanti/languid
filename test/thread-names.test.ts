import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readableTurn, stripTempPaths } from '../src/thread-names.ts'
import { bskyTurn } from '../src/bsky-listen.ts'
import { channelMessage } from '../src/inbound/render.ts'
import { suggestTitle } from '../src/auto-title.ts'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'

test("pasted images' temp paths leave thread names", () => {
  assert.equal(stripTempPaths('/var/folders/wl/abc123/T/pi-clipboard-ab7f11e3-42.png what is this'), 'what is this')
  assert.equal(stripTempPaths('look at "/private/var/folders/x/y/T/shot.png" please'), 'look at please')
  assert.equal(stripTempPaths('/tmp/pi-clipboard-1.png'), '')
  assert.equal(stripTempPaths('C:\\Users\\cam\\AppData\\Local\\Temp\\pi-clipboard-9.png fix it'), 'fix it')
  assert.equal(stripTempPaths('the /var log and ~/tmp/notes stay'), 'the /var log and ~/tmp/notes stay')
})

test('auto-titling skips a message that is only an image path, and titles the rest without it', async () => {
  const calls: string[] = []
  const models: any = {
    getModel: (provider: string, id: string) => ({ provider, id }),
    getAuth: async () => ({ source: 'test' }),
    streamSimple: (_m: any, context: any) => {
      calls.push(context.messages[0].content)
      return { result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text: 'Billing page layout' }] }) }
    },
  }
  assert.equal(await suggestTitle(models, '/var/folders/wl/x/T/pi-clipboard-1.png'), undefined)
  assert.equal(calls.length, 0)
  assert.equal(await suggestTitle(models, '/var/folders/wl/x/T/pi-clipboard-1.png why is this off'), 'Billing page layout')
  assert.doesNotMatch(calls[0], /var\/folders/)
})

test("thread lists name pasted images and leave Machine runs' threads out", () => {
  const store: any = Object.create(AgentStore.prototype)
  const rec = (collection: string, rkey: string, value: any) => ({ collection, rkey, uri: `at://x/${collection}/${rkey}`, cid: 'c', value })
  const msg = (rkey: string, thread: string, role: string, text: string, at: string) => rec(NSID.message, rkey, { thread, role, parts: [{ type: 'text', text }], createdAt: at })
  store.threads = [
    rec(NSID.thread, 'a', { title: 'chat', createdAt: '2026-11-20T00:00:00Z' }),
    rec(NSID.thread, 'b', { title: 'Clipboard image /var/folders/x/T/a.png', named: true, autoTitled: true, createdAt: '2026-11-20T00:00:00Z' }),
    rec(NSID.thread, 'c', { title: 'machine wakeup', createdAt: '2026-11-20T00:00:00Z' }),
    rec(NSID.thread, 'd', { title: 'chat', createdAt: '2026-11-20T00:00:00Z' }),
  ]
  store.messages = [
    msg('1', 'a', 'user', '/var/folders/wl/x/T/pi-clipboard-1.png', '2026-11-20T01:00:00Z'),
    msg('2', 'b', 'user', '/tmp/pi-clipboard-2.png', '2026-11-20T02:00:00Z'),
    msg('3', 'c', 'user', 'Machine run (not an owner message)', '2026-11-20T03:00:00Z'),
    msg('4', 'd', 'user', '/tmp/shot.png why is the tag short', '2026-11-20T04:00:00Z'),
    msg('5', 'd', 'assistant', 'The tag is 22px.', '2026-11-20T04:01:00Z'),
  ]
  store.otherRecords = new Map([[NSID.wakeup, [rec(NSID.wakeup, 'w', { kind: 'machine', thread: 'c' })]]])
  const list = store.threadList()
  assert.deepEqual(list.map((t: any) => [t.rkey, t.name]), [['d', 'why is the tag short'], ['b', 'Pasted image'], ['a', 'Pasted image']])
  assert.deepEqual(store.threadList({ runs: true }).map((t: any) => t.rkey), ['d', 'c', 'b', 'a'])
  assert.equal(store.lastText('d'), 'The tag is 22px.')
  assert.equal(store.lastText('a'), '')
})

test('a chat-app turn is named by who wrote it and what they said, never its markup', () => {
  const author = { did: 'did:plc:mxzuau6m53jtdsbqe6f4l', handle: 'wolf.bsky.social', displayName: 'Wolf' }
  const turn = bskyTurn(
    { uri: 'at://did:plc:mxzuau6m53jtdsbqe6f4l/app.bsky.feed.post/3x', cid: 'c', at: Date.parse('2026-12-10T15:48:00Z'), author, text: 'do you <remember> me?', reason: 'reply', reply: { root: { uri: 'at://did:plc:a/app.bsky.feed.post/1', cid: 'r' }, parent: { uri: 'at://did:plc:a/app.bsky.feed.post/1', cid: 'r' } } } as unknown as Parameters<typeof bskyTurn>[0],
    { self: 'did:plc:void', owner: 'did:plc:owner', parents: [{ uri: 'at://did:plc:a/app.bsky.feed.post/1', at: Date.parse('2026-12-10T15:00:00Z'), author: { did: 'did:plc:void', handle: 'void.example' }, text: 'an earlier post' }] as unknown as Parameters<typeof bskyTurn>[1]['parents'] },
  )
  assert.equal(readableTurn(turn), 'Wolf: do you <remember> me?')
  assert.equal(readableTurn(channelMessage('discord', { from: 'Ann (@ann)', relation: 'guest', at: 0, text: 'hello there' })), 'Ann: hello there')
  assert.equal(readableTurn('just a plain message'), 'just a plain message')

  const store = Object.create(AgentStore.prototype) as Pick<AgentStore, 'threadList' | 'lastText'> & Record<string, unknown>
  const rec = <T,>(collection: string, rkey: string, value: T) => ({ collection, rkey, uri: `at://x/${collection}/${rkey}`, cid: 'c', value })
  store.threads = [rec(NSID.thread, 'a', { title: 'Bluesky: @wolf.bsky.social', createdAt: '2026-12-10T00:00:00Z' })]
  store.messages = [rec(NSID.message, '1', { thread: 'a', role: 'user', parts: [{ type: 'text', text: turn }], createdAt: '2026-12-10T15:48:00Z' })]
  store.otherRecords = new Map()
  const [t] = store.threadList()
  assert.equal(t.name, 'Wolf: do you <remember> me?')
  assert.equal(store.lastText('a'), 'Wolf: do you <remember> me?')
})

test('previews read every wrapped turn as words: Delvetown, Tangled, notes for the agent; the Messenger column too', () => {
  // 2026-12-16: spelunker's row in the Messenger column showed `<channel_message app="delv…`.
  const author = { did: 'did:plc:gfrmhdmjvxn2sjedzboeudef', handle: 'cameron.stream' }
  const delve = bskyTurn(
    { uri: 'at://did:plc:gfrmhdmjvxn2sjedzboeudef/town.delve.feed.post/3n4skimbivc2h', cid: 'c', at: Date.parse('2026-12-16T18:05:02Z'), author, text: 'Testing @spelunker.languid.ai', reason: 'mention' } as unknown as Parameters<typeof bskyTurn>[0],
    { self: 'did:plc:rwxcjli3y2irycawamyon7jq', owner: 'did:plc:owner', parents: [], app: 'delve' },
  )
  assert.equal(readableTurn(delve), 'cameron.stream: Testing @spelunker.languid.ai')
  // Another wrapper: its words, no tags.
  assert.equal(readableTurn('<ticket repo="widget" no="7"><title>Crash on start</title><body>It fails at boot.</body></ticket>'), 'Crash on start It fails at boot.')
  // Notes Languid adds for the agent are left out; what's left reads as it was.
  assert.equal(readableTurn('<context_update>\nparts of your prompt changed\n</context_update>\nhello'), 'hello')
  assert.equal(readableTurn('<context_update>only a note</context_update>'), '')
  assert.equal(readableTurn('a < b and c > d'), 'a < b and c > d')

  const store = Object.create(AgentStore.prototype) as Pick<AgentStore, 'latestMessage'> & Record<string, unknown>
  const rec = <T,>(collection: string, rkey: string, value: T) => ({ collection, rkey, uri: `at://x/${collection}/${rkey}`, cid: 'c', value })
  store.threads = [rec(NSID.thread, 'a', { title: 'Delvetown: @cameron.stream', createdAt: '2026-12-16T18:25:00Z' })]
  store.messages = [rec(NSID.message, '1', { thread: 'a', role: 'user', parts: [{ type: 'text', text: delve }], createdAt: '2026-12-16T18:25:53Z' })]
  store.otherRecords = new Map()
  assert.equal(store.latestMessage()?.text, 'cameron.stream: Testing @spelunker.languid.ai')
})
