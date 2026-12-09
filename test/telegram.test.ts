// Telegram bots: Markdown to Telegram HTML, the webhook secret, linking with a one-time code, and a
// linked account's message becoming a run while everyone else is ignored. The Bot API is a fake fetch.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { markdownToHtml, splitText, TelegramBots, type TelegramEntry, type TelegramHost } from '../src/telegram/bots.ts'
import type { State } from '../src/state.ts'

test('markdownToHtml turns common marks into Telegram HTML and escapes the rest', () => {
  assert.equal(markdownToHtml('**bold** and *it* <x> & `a<b`'), '<b>bold</b> and <i>it</i> &lt;x&gt; &amp; <code>a&lt;b</code>')
  assert.equal(markdownToHtml('```ts\nconst a = 1 < 2\n```'), '<pre>const a = 1 &lt; 2</pre>')
  assert.equal(markdownToHtml('[site](https://languid.ai)'), '<a href="https://languid.ai">site</a>')
  assert.equal(markdownToHtml('snake_case_name stays'), 'snake_case_name stays')
  assert.deepEqual(splitText(''), [])
  for (const p of splitText('word '.repeat(2000))) assert.ok(p.length <= 3800)
})

function setup(o: { run?: string; events?: unknown[]; refuse?: (method: string, body: { text?: string } | undefined) => boolean; hear?: TelegramHost['hear'] } = {}) {
  let stopped = false
  let state = { agents: { a1: { owner: 'did:plc:owner' } } } as unknown as State
  const calls: { method: string; body: any }[] = []
  const sent: any[] = []
  const fakeFetch = (async (url: string, init?: any) => {
    // A file's bytes (a voice message).
    if (String(url).includes('/file/bot')) return new Response(Buffer.from('OggS voice'), { status: 200 })
    const method = String(url).split('/').pop()!
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : init?.body
    calls.push({ method, body })
    if (o.refuse?.(method, body)) return new Response(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: message is too long' }), { status: 400 })
    const result =
      method === 'getMe' ? (String(url).includes('bot111:') ? { id: 111, username: 'LanguidBot', first_name: 'Languid' } : { id: 222, username: 'my_agent_bot', first_name: 'My agent' })
      : method === 'sendMessage' ? { message_id: calls.length }
      : method === 'createForumTopic' ? { message_thread_id: 77, name: body.name, icon_color: 7322096 }
      : method === 'getFile' ? { file_id: body.file_id, file_path: `voice/${body.file_id}.oga`, file_size: 10 }
      : true
    return new Response(JSON.stringify({ ok: true, result }), { status: 200 })
  }) as unknown as typeof fetch
  const bots = new TelegramBots({
    quietMs: () => 0,
    load: () => state,
    update: (change) => {
      const s = structuredClone(state)
      change(s)
      state = s
    },
    send: async (e, input, beforeRun) => {
      beforeRun?.('thread1')
      sent.push({ e, input })
      return { run: o.run ?? '', thread: 'thread1', accepted: 'queued', since: 0 }
    },
    run: (id) => (o.run && id === o.run ? { status: stopped ? 'done' : 'running', events: o.events ?? [], ...(stopped ? { stopped: true } : {}) } : undefined),
    answer: async () => true,
    stop: async (id) => {
      if (id !== o.run || stopped) return false
      stopped = true
      return true
    },
    agents: () => [{ name: 'a1', label: 'agent.one' }],
    log: () => {},
    origin: () => 'https://languid.example',
    sharedToken: () => '111:' + 'a'.repeat(35),
    fetch: fakeFetch,
    ...(o.hear ? { hear: o.hear } : {}),
  })
  return { bots, calls, sent, state: () => state, finish: () => { stopped = true } }
}

const wait = () => new Promise((r) => setTimeout(r, 20))

test("Languid's bot links an account with a one-time code, then answers only that account", async () => {
  const { bots, calls, sent, state } = setup()
  await bots.startAll()
  assert.ok(calls.some((c) => c.method === 'setWebhook' && c.body.url === 'https://languid.example/telegram/hook/languid' && c.body.secret_token))
  const secret = calls.find((c) => c.method === 'setWebhook')!.body.secret_token
  // A wrong secret is refused.
  assert.equal(bots.hook('languid', 'nope', '{}'), false)

  const link = bots.linkUrl('did:plc:owner', 'a1')
  const code = new URL(link).searchParams.get('start')!
  assert.match(link, /^https:\/\/t\.me\/LanguidBot\?start=/)
  // Telegram's message ids are unique in a chat; the same id twice is a redelivery, taken once.
  let id = 5
  const msg = (from: number, text: string, chat = from, type = 'private') => JSON.stringify({ message: { message_id: id++, from: { id: from, first_name: 'Cam' }, chat: { id: chat, type }, text } })

  // Someone unlinked gets pointed at the site; nothing reaches the agent.
  assert.equal(bots.hook('languid', secret, msg(42, 'hi')), true)
  await wait()
  assert.equal(sent.length, 0)

  bots.hook('languid', secret, msg(42, `/start ${code}`))
  await wait()
  const e = state().telegramBots!['languid:42'] as TelegramEntry
  assert.equal(e.owner, 'did:plc:owner')
  assert.equal(e.agent, 'a1')
  assert.equal(e.user, 42)

  // The code works once.
  bots.hook('languid', secret, msg(43, `/start ${code}`))
  await wait()
  assert.equal(state().telegramBots!['languid:43'], undefined)

  bots.hook('languid', secret, msg(42, 'hello agent'))
  await wait()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].input.text, 'hello agent')
  assert.equal(state().telegramBots!['languid:42'].routes!['42'], 'thread1')
  assert.deepEqual(bots.reach('a1', 'thread1'), { bot: true, thread: true })

  // In a group, only messages that mention the bot count.
  bots.hook('languid', secret, msg(42, 'just chatting', -100, 'supergroup'))
  await wait()
  assert.equal(sent.length, 1)
  bots.hook('languid', secret, msg(42, '@LanguidBot look at this', -100, 'supergroup'))
  await wait()
  assert.equal(sent.length, 2)
  assert.equal(sent[1].input.text, 'look at this')
  // A bare mention still reaches the agent.
  bots.hook('languid', secret, msg(42, '@LanguidBot', -100, 'supergroup'))
  await wait()
  assert.equal(sent.length, 3)
  assert.equal(sent[2].input.text, '@LanguidBot')
  // Others in the group are ignored, mention or not.
  bots.hook('languid', secret, msg(7, '@LanguidBot do something', -100, 'supergroup'))
  await wait()
  assert.equal(sent.length, 3)
})

test('an own bot answers anyone in a group only when its owner allows it, and only its owner runs commands', async () => {
  const { bots, sent, state } = setup()
  await bots.startAll()
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const secret = state().telegramBots!['222'].secret!
  const msg = (from: number, text: string, chat = from, type = 'private', id = 9) =>
    JSON.stringify({ message: { message_id: id, from: { id: from, first_name: from === 7 ? 'Wolf' : 'Cam', ...(from === 7 ? { username: 'wolf' } : {}) }, chat: { id: chat, type, title: 'Cafe' }, text } })
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
  bots.hook('222', secret, msg(42, `/start ${code}`))
  await wait()
  const username = state().telegramBots!['222'].username
  bots.hook('222', secret, msg(7, `@${username} hi`, -100, 'supergroup', 10))
  await wait()
  assert.equal(sent.length, 0)
  assert.equal(bots.setGroupsAnyone('did:plc:owner', '222', true), true)
  assert.equal(bots.list('did:plc:owner')[0].groupsAnyone, true)
  bots.hook('222', secret, msg(7, `@${username} hi`, -100, 'supergroup', 11))
  await wait()
  assert.equal(sent.length, 1)
  // A guest's words reach the agent wrapped and escaped, never as the owner's.
  assert.match(sent[0].input.text, /^<channel_message app="telegram" from="Wolf \(@wolf\)" relation="guest" at="[^"]+">hi<\/channel_message>$/)
  // A guest's turn is marked as theirs, so it never reaches the agent as its owner's.
  assert.equal(sent[0].input.guest, 'Wolf (@wolf) on Telegram')
  // Not in a DM, and not commands.
  bots.hook('222', secret, msg(7, 'hi'))
  bots.hook('222', secret, msg(7, `/new@${username}`, -100, 'supergroup', 12))
  await wait()
  assert.equal(sent.length, 1)
  assert.throws(() => bots.setGroupsAnyone('did:plc:other', '222', false))
})

test('an own bot answers no one until its owner claims it', async () => {
  const { bots, sent, state } = setup()
  await bots.startAll()
  const e = await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  assert.equal(e.key, '222')
  assert.ok(state().telegramBots!['222'].secret)
  const secret = state().telegramBots!['222'].secret!
  const msg = (from: number, text: string) => JSON.stringify({ message: { message_id: 9, from: { id: from }, chat: { id: from, type: 'private' }, text } })
  bots.hook('222', secret, msg(42, 'hi'))
  await wait()
  assert.equal(sent.length, 0)
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
  // A code for Languid's bot doesn't claim an own bot.
  const sharedCode = new URL(bots.linkUrl('did:plc:owner', 'a1')).searchParams.get('start')!
  bots.hook('222', secret, msg(42, `/start ${sharedCode}`))
  await wait()
  assert.equal(state().telegramBots!['222'].user, undefined)
  bots.hook('222', secret, msg(42, `/start ${code}`))
  await wait()
  assert.equal(state().telegramBots!['222'].user, 42)
  bots.hook('222', secret, msg(42, 'hi'))
  await wait()
  assert.equal(sent.length, 1)
  await assert.rejects(bots.add('did:plc:other', '222222222:' + 'b'.repeat(35), 'a1'), /someone else/)
})

test('bots set themselves up: groups, privacy mode, and topics in DMs with a sidebar', async () => {
  const { bots, calls } = setup()
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const settings = calls.find((c) => c.method === 'setMySettings')!.body
  assert.deepEqual(settings, { can_join_groups: true, can_read_all_group_messages: false, has_topics_enabled: true, allows_users_to_create_topics: true, has_topic_sidebar: true })
  assert.ok(calls.find((c) => c.method === 'setMyCommands')!.body.commands.some((c: any) => c.command === 'stop'))
})

test('in DMs, /new opens a topic, each topic is its own thread, and /stop stops the run', async () => {
  const { bots, calls, sent, state } = setup({ run: 'run1' })
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const secret = state().telegramBots!['222'].secret!
  const say = (text: string, extra: Record<string, unknown> = {}) =>
    bots.hook('222', secret, JSON.stringify({ message: { message_id: calls.length + 100, from: { id: 42, first_name: 'Cam' }, chat: { id: 42, type: 'private' }, text, ...extra } }))

  // Unlinked: a system notice that points at the bot's page, with no persona.
  say('hi')
  await wait()
  const hello = calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text
  assert.equal(hello, "This bot answers only a linked Telegram account. The bot's owner links one at https://languid.example/telegram/222.")
  assert.doesNotMatch(hello, /\bits?\b/i)
  say(`/start ${new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')}`)
  await wait()

  say('/new')
  await wait()
  const topic = calls.find((c) => c.method === 'createForumTopic')!
  assert.deepEqual(topic.body, { chat_id: 42, name: 'New thread' })
  const welcome = calls.filter((c) => c.method === 'sendMessage').at(-1)!.body
  assert.equal(welcome.message_thread_id, 77)

  say('in the topic', { is_topic_message: true, message_thread_id: 77, reply_to_message: { message_id: 1, forum_topic_created: { name: 'Groceries' } } })
  await wait()
  assert.equal(sent.at(-1).input.title, 'Telegram: Groceries')
  assert.equal(state().telegramBots!['222'].routes!['42:77'], 'thread1')
  assert.equal(state().telegramBots!['222'].chats!['42:77'], 'Groceries')

  // /stop in the topic stops that run; a second /stop has nothing to stop.
  say('/stop', { is_topic_message: true, message_thread_id: 77 })
  await wait()
  assert.equal(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text, 'Stopped.')
  say('/stop', { is_topic_message: true, message_thread_id: 77 })
  await wait()
  assert.match(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text, /^Nothing is running here\.$/)
})

test('a link made before a restart still works after it, once, and only its hash is kept', async () => {
  const first = setup()
  await first.bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const code = new URL(first.bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
  assert.ok(!JSON.stringify(first.state().telegramCodes).includes(code), 'the code itself is not stored')
  // A new process over the same state, as after a deploy.
  const saved = first.state()
  const second = setup()
  const { bots, calls, state } = second
  Object.assign(state(), saved)
  const secret = saved.telegramBots!['222'].secret!
  const start = () => bots.hook('222', secret, JSON.stringify({ message: { message_id: 1, from: { id: 42, first_name: 'Cam' }, chat: { id: 42, type: 'private' }, text: `/start ${code}` } }))
  start()
  await wait()
  assert.equal(state().telegramBots!['222'].user, 42)
  assert.match(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text, /^Linked to agent\.one\. Send a message to start\./)
  assert.deepEqual(state().telegramCodes, {})
  start()
  await wait()
  assert.match(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text, /^Link expired\. Make a new one at /)
})

test('threads as topics can be turned off: the DM is one thread, and an own bot drops topics on Telegram', async () => {
  const { bots, calls, sent, state } = setup()
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const secret = state().telegramBots!['222'].secret!
  const say = (text: string, extra: Record<string, unknown> = {}) =>
    bots.hook('222', secret, JSON.stringify({ message: { message_id: calls.length + 100, from: { id: 42, first_name: 'Cam' }, chat: { id: 42, type: 'private' }, text, ...extra } }))
  say(`/start ${new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')}`)
  await wait()
  assert.equal(bots.list('did:plc:owner')[0].topics, true)

  assert.equal(await bots.setTopics('did:plc:owner', '222', false), true)
  assert.deepEqual(calls.filter((c) => c.method === 'setMySettings').at(-1)!.body, { has_topics_enabled: false, allows_users_to_create_topics: false, has_topic_sidebar: false })
  assert.equal(state().telegramBots!['222'].topics, false)
  assert.equal(await bots.setTopics('did:plc:owner', '222', false), false, 'no change')
  await assert.rejects(bots.setTopics('did:plc:other', '222', true), /no such bot/)

  // A message in a topic goes to the DM's one thread; /new doesn't open a topic.
  say('in a topic', { is_topic_message: true, message_thread_id: 77 })
  await wait()
  assert.deepEqual(Object.keys(state().telegramBots!['222'].routes!), ['42'])
  assert.equal(sent.at(-1).input.title, 'Telegram DM')
  say('/new')
  await wait()
  assert.ok(!calls.some((c) => c.method === 'createForumTopic'))
  assert.equal(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text, 'New thread started. Your next message begins it.')

  // A restart keeps the choice.
  await bots.startAll()
  assert.equal(calls.filter((c) => c.method === 'setMySettings').at(-1)!.body.has_topics_enabled, false)
  await bots.setTopics('did:plc:owner', '222', true)
  assert.equal(calls.filter((c) => c.method === 'setMySettings').at(-1)!.body.has_topic_sidebar, true)
  assert.equal(state().telegramBots!['222'].topics, undefined)
})

test("a link to Languid's bot turns topics off for itself only, without touching the bot's settings", async () => {
  const { bots, calls, state } = setup()
  await bots.startAll()
  const secret = calls.find((c) => c.method === 'setWebhook')!.body.secret_token
  bots.hook('languid', secret, JSON.stringify({ message: { message_id: 1, from: { id: 42 }, chat: { id: 42, type: 'private' }, text: `/start ${new URL(bots.linkUrl('did:plc:owner', 'a1')).searchParams.get('start')}` } }))
  await wait()
  const before = calls.filter((c) => c.method === 'setMySettings').length
  assert.equal(await bots.setTopics('did:plc:owner', 'languid:42', false), true)
  assert.equal(calls.filter((c) => c.method === 'setMySettings').length, before)
  assert.equal(state().telegramBots!['languid:42'].topics, false)
})

test('approval questions never go to a group: they go to the linked DM, or nowhere when turned off', async () => {
  const approval = { type: 'approval', id: 'c1', tool: 'bash', arguments: '{"command":"ls"}', machine: 'clipper' }
  for (const on of [true, false]) {
    const { bots, calls, state, finish } = setup({ run: 'r1', events: [approval] })
    await bots.startAll()
    await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
    const secret = state().telegramBots!['222'].secret!
    const code = new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
    bots.hook('222', secret, JSON.stringify({ message: { message_id: 1, from: { id: 42 }, chat: { id: 42, type: 'private' }, text: `/start ${code}` } }))
    await wait()
    if (!on) assert.equal(bots.setApprovals('did:plc:owner', '222', false), true)
    assert.equal(bots.list('did:plc:owner')[0].approvals, on)
    bots.hook('222', secret, JSON.stringify({ message: { message_id: 2, from: { id: 42 }, chat: { id: -100, type: 'supergroup', title: 'Cafe' }, text: '@my_agent_bot run ls' } }))
    await wait()
    const asks = calls.filter((c) => c.method === 'sendMessage' && /Approval needed/.test(c.body?.text ?? ''))
    assert.ok(!asks.some((c) => c.body.chat_id === -100))
    assert.equal(asks.length, on ? 1 : 0)
    if (on) {
      assert.equal(asks[0].body.chat_id, 42)
      assert.match(asks[0].body.text, /^Cafe: Approval needed/)
    }
    finish()
    await new Promise((r) => setTimeout(r, 800))
  }
})

test('a reply without a target goes where the thread’s latest message came from, even when a DM shares the thread', async () => {
  const { bots, calls, state } = setup()
  await bots.startAll()
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const secret = state().telegramBots!['222'].secret!
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
  const say = (id: number, chat: number, type: string, text: string) => bots.hook('222', secret, JSON.stringify({ message: { message_id: id, from: { id: 42 }, chat: { id: chat, type, title: 'Cafe' }, text } }))
  say(1, 42, 'private', `/start ${code}`)
  await wait()
  say(2, 42, 'private', 'hi')
  await wait()
  say(3, -100, 'supergroup', '@my_agent_bot hi all')
  await wait()
  assert.deepEqual(Object.keys(state().telegramBots!['222'].routes!).sort(), ['-100', '42'])
  await bots.deliver('a1', 'thread1', 'hello')
  assert.equal(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.chat_id, -100)
  say(4, 42, 'private', 'back here')
  await wait()
  await bots.deliver('a1', 'thread1', 'hello again')
  assert.equal(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.chat_id, 42)
})

test('each chat keeps its own thread: a group thread messaging the DM doesn’t take the DM over, and old links are undone', async () => {
  const { bots, state } = setup()
  await bots.startAll()
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const secret = state().telegramBots!['222'].secret!
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
  bots.hook('222', secret, JSON.stringify({ message: { message_id: 1, from: { id: 42 }, chat: { id: 42, type: 'private' }, text: `/start ${code}` } }))
  bots.hook('222', secret, JSON.stringify({ message: { message_id: 2, from: { id: 42 }, chat: { id: -100, type: 'supergroup', title: 'Cafe' }, text: '@my_agent_bot hi' } }))
  await wait()
  await bots.deliver('a1', 'thread1', 'psst', 'telegram')
  assert.deepEqual(Object.keys(state().telegramBots!['222'].routes!), ['-100'])
  // A web thread with no chat of its own still takes the DM, so replies come back to it.
  await bots.deliver('a1', 'webthread', 'done', 'telegram')
  assert.equal(state().telegramBots!['222'].routes!['42'], 'webthread')
  // A DM linked into a group's thread before this is undone at startup.
  state().telegramBots!['222'].routes!['42'] = 'thread1'
  await bots.startAll()
  assert.deepEqual(state().telegramBots!['222'].routes, { '-100': 'thread1' })
})

test('an approval question Telegram refuses doesn\'t stop the next one being asked', async () => {
  const ask = (id: string, command: string) => ({ type: 'approval', id, tool: 'bash', arguments: JSON.stringify({ command }), machine: 'clipper' })
  const { bots, calls, state, finish } = setup({ run: 'r1', events: [ask('c1', 'refuse me'), ask('c2', 'ls')], refuse: (method, body) => method === 'sendMessage' && /refuse me/.test(body?.text ?? '') })
  await bots.startAll()
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const secret = state().telegramBots!['222'].secret!
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
  bots.hook('222', secret, JSON.stringify({ message: { message_id: 1, from: { id: 42 }, chat: { id: 42, type: 'private' }, text: `/start ${code}` } }))
  await wait()
  bots.hook('222', secret, JSON.stringify({ message: { message_id: 2, from: { id: 42 }, chat: { id: 42, type: 'private' }, text: 'run two things' } }))
  await wait()
  const asked = calls.filter((c) => c.method === 'sendMessage' && /Approval needed/.test(c.body?.text ?? ''))
  assert.equal(asked.length, 2)
  assert.match(asked[1].body.text, /ls/)
  finish()
  await new Promise((r) => setTimeout(r, 800))
})

test('voice messages and audio reach the agent as their transcript, billed through the host; a failure says why', async () => {
  const heard: { agent: string; bytes: string; mimeType: string; seconds?: number }[] = []
  const { bots, calls, sent } = setup({
    hear: async (e, audio, mimeType, seconds) => {
      heard.push({ agent: e.agent, bytes: audio.toString(), mimeType, ...(seconds ? { seconds } : {}) })
      return mimeType === 'audio/mpeg' ? { error: 'the speech-to-text service failed' } : { text: '  remind me to\n call mom ' }
    },
  })
  await bots.startAll()
  const secret = calls.find((c) => c.method === 'setWebhook')!.body.secret_token
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1')).searchParams.get('start')!
  let id = 1
  const msg = (m: Record<string, unknown>) => JSON.stringify({ message: { message_id: id++, from: { id: 42, first_name: 'Cam' }, chat: { id: 42, type: 'private' }, ...m } })
  bots.hook('languid', secret, msg({ text: `/start ${code}` }))
  await wait()

  bots.hook('languid', secret, msg({ voice: { file_id: 'v1', file_unique_id: 'u1', duration: 5, mime_type: 'audio/ogg', file_size: 10 } }))
  await wait()
  assert.deepEqual(heard[0], { agent: 'a1', bytes: 'OggS voice', mimeType: 'audio/ogg', seconds: 5 })
  assert.equal(sent.at(-1).input.text, '[voice message, 5s, transcript: "remind me to call mom"]')

  bots.hook('languid', secret, msg({ caption: 'this one', audio: { file_id: 'a1', file_unique_id: 'u2', duration: 61, mime_type: 'audio/mpeg', file_name: 'song.mp3', file_size: 10 } }))
  await wait()
  assert.equal(sent.at(-1).input.text, 'this one\n[audio: song.mp3, 61s: couldn\'t be transcribed (the speech-to-text service failed)]')

  // Too big to fetch: not downloaded, and the agent hears why.
  bots.hook('languid', secret, msg({ voice: { file_id: 'v2', file_unique_id: 'u3', duration: 900, mime_type: 'audio/ogg', file_size: 50 * 1024 * 1024 } }))
  await wait()
  assert.equal(heard.length, 2)
  assert.match(sent.at(-1).input.text, /^\[voice message, 900s: couldn't be transcribed \(it's over 8 MB\)\]$/)
})

test('without a transcriber, a voice message is named and the agent hears why', async () => {
  const { bots, calls, sent } = setup()
  await bots.startAll()
  const secret = calls.find((c) => c.method === 'setWebhook')!.body.secret_token
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1')).searchParams.get('start')!
  bots.hook('languid', secret, JSON.stringify({ message: { message_id: 1, from: { id: 42, first_name: 'Cam' }, chat: { id: 42, type: 'private' }, text: `/start ${code}` } }))
  await wait()
  bots.hook('languid', secret, JSON.stringify({ message: { message_id: 2, from: { id: 42, first_name: 'Cam' }, chat: { id: 42, type: 'private' }, voice: { file_id: 'v1', duration: 3, mime_type: 'audio/ogg' } } }))
  await wait()
  assert.equal(sent.at(-1).input.text, "[voice message, 3s: couldn't be transcribed (voice messages are not set up on this service)]")
})
