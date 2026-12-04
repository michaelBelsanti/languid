// Colibri wake-on-mention (src/colibri-listen.ts): frames, which notifications wake, dedupe, the reply
// allowance, and the socket's subscribe, heartbeat and reconnect against a stand-in socket.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backoffMs, ColibriListener, parseFrame, placeOf, socketUrl, SYNC, wakes, wakeText, type ColibriNotification, type ListenHost, type SocketLike } from '../src/colibri-listen.ts'
import { COLIBRI, colibriReplyAllowed } from '../src/colibri.ts'

const COMMUNITY = 'did:plc:community0000000000000000'
const ME = 'did:plc:agent00000000000000000000'
const OTHER = 'did:plc:member0000000000000000000'
const CHANNEL = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3abcchannel22`
const ELSEWHERE = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3abcchannel99`
const MSG = `${CHANNEL}/${OTHER}/social.colibri.beta.message/3kmsg`

const note = (over: Partial<ColibriNotification> = {}): ColibriNotification => ({
  id: 'n1',
  kind: 'mention',
  author: { did: OTHER, handle: 'alice.test' },
  channel: CHANNEL,
  community: COMMUNITY,
  message: { uri: MSG, rkey: '3kmsg', channel: CHANNEL, text: 'hey @scout, what time is it?' },
  indexedAt: new Date().toISOString(),
  ...over,
})

test('frames: tagged JSON, bad input ignored', () => {
  assert.deepEqual(parseFrame(JSON.stringify({ $type: SYNC.ack })), { type: 'ack' })
  assert.deepEqual(parseFrame(JSON.stringify({ $type: SYNC.subscribed, communities: [COMMUNITY, 3], channels: [] })), { type: 'subscribed', communities: [COMMUNITY] })
  assert.deepEqual(parseFrame(JSON.stringify({ $type: SYNC.drain, deadline: '2026-12-04T18:00:00Z', reason: 'update' })), { type: 'drain', deadline: '2026-12-04T18:00:00Z' })
  assert.deepEqual(parseFrame(JSON.stringify({ $type: SYNC.error, error: 'Forbidden' })), { type: 'error', error: 'Forbidden' })
  const f = parseFrame(JSON.stringify({ $type: SYNC.notification, notification: note() }))
  assert.equal(f?.type, 'notification')
  assert.equal(f?.type === 'notification' && f.notification.id, 'n1')
  // A notification missing what a wake needs is just another frame.
  assert.deepEqual(parseFrame(JSON.stringify({ $type: SYNC.notification, notification: { id: 'x' } })), { type: 'other' })
  assert.deepEqual(parseFrame(JSON.stringify({ $type: 'social.colibri.beta.sync.defs#typingEvent', did: OTHER, channel: CHANNEL })), { type: 'other' })
  assert.equal(parseFrame('not json'), undefined)
  assert.equal(parseFrame(JSON.stringify({ hello: 1 })), undefined)
})

test('wakes: mentions and replies by others, with a readable message', () => {
  assert.equal(wakes(note(), ME), true)
  assert.equal(wakes(note({ kind: 'reply' }), ME), true)
  assert.equal(wakes(note({ kind: 'message' }), ME), false)
  assert.equal(wakes(note({ author: { did: ME } }), ME), false)
  assert.equal(wakes(note({ message: undefined }), ME), false)
})

test('a wake routes by thread, then channel; its text names who, where and how to answer', () => {
  const thread = `at:space/${COMMUNITY}/social.colibri.beta.thread/3thread`
  assert.equal(placeOf(note()), CHANNEL)
  assert.equal(placeOf(note({ thread })), thread)
  const t = wakeText(note(), { community: 'The Ring', channel: 'general' })
  assert.match(t, /^@alice\.test mentioned you on Colibri in The Ring\/#general:\nhey @scout/)
  assert.ok(t.includes(`replyTo "${MSG}"`))
  assert.match(t, /judgement/)
})

test('the reply allowance: a post into the woken place only', () => {
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'post', replyTo: MSG, text: 'hi' })), true)
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'post', channel: CHANNEL, text: 'hi' })), true)
  // A reply to a message there, however the channel is named (post() refuses one that isn't the reply's own).
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'post', channel: 'general', space: 'The Ring', replyTo: MSG, text: 'hi' })), true)
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'post', replyTo: `${ELSEWHERE}/${OTHER}/social.colibri.beta.message/3k`, text: 'hi' })), false)
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'post', channel: 'general', text: 'hi' })), false)
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'post', text: 'hi' })), false)
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'join', invite: 'x' })), false)
  assert.equal(colibriReplyAllowed(CHANNEL, JSON.stringify({ action: 'leave' })), false)
  assert.equal(colibriReplyAllowed(undefined, JSON.stringify({ action: 'post', replyTo: MSG })), false)
  assert.equal(colibriReplyAllowed(CHANNEL, '{bad'), false)
})

test('backoff doubles to five minutes; socket URLs carry the token', () => {
  const none = () => 0
  assert.deepEqual([0, 1, 2, 3].map((n) => backoffMs(n, none)), [1000, 2000, 4000, 8000])
  assert.equal(backoffMs(30, none), 300_000)
  assert.ok(backoffMs(0, () => 1) <= 1200)
  assert.equal(socketUrl('https://api.colibri.social', 'tok'), `wss://api.colibri.social/xrpc/${SYNC.subscribeEvents}?auth=tok`)
})

class FakeSocket implements SocketLike {
  readyState = 0
  sent: { $type: string; [k: string]: unknown }[] = []
  closed?: number
  private fns = new Map<string, ((ev: { data?: unknown; code?: number }) => void)[]>()
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close(code?: number) {
    this.closed = code
    this.readyState = 3
  }
  addEventListener(type: string, fn: (ev: { data?: unknown; code?: number }) => void) {
    this.fns.set(type, [...(this.fns.get(type) ?? []), fn])
  }
  emit(type: string, ev: { data?: unknown; code?: number } = {}) {
    if (type === 'open') this.readyState = 1
    for (const fn of this.fns.get(type) ?? []) fn(ev)
  }
  frame(v: unknown) {
    this.emit('message', { data: JSON.stringify(v) })
  }
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await tick()
  }
}

function harness(o: { communities?: string[]; unseen?: ColibriNotification[]; member?: boolean; syncMs?: number; bot?: boolean } = {}) {
  const sockets: FakeSocket[] = []
  const woke: string[] = []
  const seen: unknown[] = []
  const lines: string[] = []
  let left = 0
  let joined = 0
  let tokens = 0
  const host: ListenHost = {
    agents: () => [{ name: 'scout', did: ME, member: o.member ?? true, ...(o.bot !== undefined ? { ownersAccount: true } : {}) }],
    isAgent: async () => !!o.bot,
    url: async () => `wss://appview.test/x?auth=t${++tokens}`,
    call: async (_agent, nsid, c) => {
      if (nsid === COLIBRI.listCommunities) return { communities: (o.communities ?? [COMMUNITY]).map((did) => ({ did, name: 'The Ring' })) }
      if (nsid === COLIBRI.listChannels) return { channels: [{ space: CHANNEL, name: 'general' }] }
      if (nsid === SYNC.listNotifications) return { notifications: o.unseen ?? [] }
      if (nsid === SYNC.updateSeenForMessage) return void seen.push(c.body)
      throw new Error(`unexpected ${nsid}`)
    },
    member: (_a, m) => void (m ? joined++ : left++),
    wake: async (_agent, n, where) => void woke.push(`${n.id} ${where.community}/#${where.channel}`),
    log: (l) => void lines.push(l),
    socket: () => {
      const s = new FakeSocket()
      sockets.push(s)
      return s
    },
  }
  const l = new ColibriListener(host, { heartbeatMs: 20, staggerMs: 1, syncMs: o.syncMs ?? 60_000, backoff: () => 5 })
  return { l, sockets, woke, seen, lines, left: () => left, joined: () => joined, tokens: () => tokens }
}

test('a socket subscribes, wakes on a mention once, and marks it seen', async (t) => {
  const old = note({ id: 'n0', indexedAt: new Date(Date.now() - 3 * 3600_000).toISOString() })
  const h = harness({ unseen: [note({ id: 'n2' }), old] })
  t.after(() => h.l.stop())
  h.l.start()
  await until(() => h.sockets.length === 1)
  const ws = h.sockets[0]
  ws.emit('open')
  assert.deepEqual(ws.sent[0], { $type: SYNC.subscribe, communities: [COMMUNITY] })
  ws.frame({ $type: SYNC.subscribed, communities: [COMMUNITY], channels: [] })
  // The catch-up wakes on the recent unseen mention, not the one from hours ago.
  await until(() => h.woke.length === 1)
  assert.deepEqual(h.woke, ['n2 The Ring/#general'])
  ws.frame({ $type: SYNC.notification, notification: note() })
  ws.frame({ $type: SYNC.notification, notification: note() })
  ws.frame({ $type: SYNC.notification, notification: note({ id: 'mine', author: { did: ME } }) })
  await until(() => h.woke.length === 2)
  await tick(20)
  assert.deepEqual(h.woke, ['n2 The Ring/#general', 'n1 The Ring/#general'])
  assert.deepEqual(h.seen[1], { channel: CHANNEL, message: { did: OTHER, rkey: '3kmsg' } })
  assert.deepEqual(h.l.status(), { online: 1, sockets: 1 })
  // No content in the logs.
  assert.ok(!h.lines.some((l) => l.includes('what time')))
})

test('heartbeats; a missed ack, a close or a drain notice reconnects with a fresh token', async (t) => {
  const h = harness()
  t.after(() => h.l.stop())
  h.l.start()
  await until(() => h.sockets.length === 1)
  h.sockets[0].emit('open')
  h.sockets[0].frame({ $type: SYNC.subscribed, communities: [COMMUNITY], channels: [] })
  await until(() => h.sockets[0].sent.some((f) => f.$type === SYNC.heartbeat))
  // No ack: the next beat drops it and a new socket follows.
  await until(() => h.sockets.length === 2)
  assert.equal(h.sockets[0].closed, 4000)
  h.sockets[1].emit('open')
  h.sockets[1].emit('close', { code: 1006 })
  await until(() => h.sockets.length === 3)
  h.sockets[2].emit('open')
  h.sockets[2].frame({ $type: SYNC.drain, deadline: new Date().toISOString() })
  await until(() => h.sockets.length === 4)
  assert.equal(h.tokens(), 4)
})

test('an agent in no Space stops listening and is marked so', async (t) => {
  const h = harness({ communities: [] })
  t.after(() => h.l.stop())
  h.l.start()
  await until(() => h.left() === 1)
  assert.equal(h.sockets.length, 0)
  assert.deepEqual(h.l.status(), { online: 0, sockets: 0 })
})

test('in the harness: a reply where the agent was woken skips the owner; anything else still asks', async () => {
  const { Harness } = await import('../src/harness.ts')
  const { createModels } = await import('../src/models.ts')
  type Args = ConstructorParameters<typeof Harness>
  const entry = { name: 'scout', owner: 'did:plc:owner', agent: { did: ME, handle: 'scout.test' }, space: 'at://owner/space/scout', colibri: true }
  const h = new Harness({} as unknown as Args[0], entry as unknown as Args[1], {} as unknown as Args[2], await createModels())
  h.config = { systemPrompt: 'Test agent' } as unknown as typeof h.config
  const calls = (h as unknown as { callsById: Map<string, unknown> }).callsById
  const record = (id: string, args: object) =>
    calls.set(id, { rkey: id, uri: '', cid: '', value: { thread: 't1', message: 'm', callId: id, tool: 'colibri_send', argumentsJson: JSON.stringify({ call_intention: 'Answer Alice', ...args }) } })
  let asked = 0
  h.hooks.approve = async () => (asked++, 'the owner denied it')
  record('c1', { action: 'post', replyTo: MSG, text: 'It is noon.' })
  record('c2', { action: 'post', channel: ELSEWHERE, text: 'hi' })
  // Not woken: asks.
  assert.equal(await h.checkToolCall('c1', 'colibri_send'), 'the owner denied it')
  h.colibriWakes.set('t1', CHANNEL)
  assert.equal(await h.checkToolCall('c1', 'colibri_send'), undefined)
  assert.equal(await h.checkToolCall('c2', 'colibri_send'), 'the owner denied it')
  assert.equal(asked, 2)
  // The thread kept for that channel allows it in every run there, after a restart too.
  h.colibriWakes.clear()
  assert.equal(await h.checkToolCall('c1', 'colibri_send'), 'the owner denied it')
  h.entry.colibriRoutes = { [CHANNEL]: 't1' }
  assert.equal(await h.checkToolCall('c1', 'colibri_send'), undefined)
  assert.equal(await h.checkToolCall('c2', 'colibri_send'), 'the owner denied it')
})

test('an unmarked account in a Space is marked and listens; one in none is not asked again soon', async (t) => {
  const inSpace = harness({ member: false })
  t.after(() => inSpace.l.stop())
  inSpace.l.start()
  await until(() => inSpace.sockets.length === 1)
  assert.equal(inSpace.joined(), 1)
  const none = harness({ member: false, communities: [], syncMs: 10 })
  t.after(() => none.l.stop())
  let asked = 0
  const call = none.l.host.call
  none.l.host.call = (a, nsid, c) => (nsid === COLIBRI.listCommunities && asked++, call(a, nsid, c))
  none.l.start()
  await until(() => none.left() === 1)
  await tick(60)
  assert.equal(asked, 1)
  assert.equal(none.sockets.length, 0)
})

test("an owner's own account listens only when it's labelled as a bot", async (t) => {
  const person = harness({ bot: false })
  t.after(() => person.l.stop())
  person.l.start()
  await until(() => person.lines.some((l) => /isn't labelled as a bot/.test(l)))
  assert.equal(person.sockets.length, 0)
  const bot = harness({ bot: true })
  t.after(() => bot.l.stop())
  bot.l.start()
  await until(() => bot.sockets.length === 1)
})
