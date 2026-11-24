// Telegram bots: Markdown to Telegram HTML, the webhook secret, linking with a one-time code, and a
// linked account's message becoming a run while everyone else is ignored. The Bot API is a fake fetch.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { markdownToHtml, splitText, TelegramBots, type TelegramEntry } from '../src/telegram/bots.ts'
import type { State } from '../src/state.ts'

test('markdownToHtml turns common marks into Telegram HTML and escapes the rest', () => {
  assert.equal(markdownToHtml('**bold** and *it* <x> & `a<b`'), '<b>bold</b> and <i>it</i> &lt;x&gt; &amp; <code>a&lt;b</code>')
  assert.equal(markdownToHtml('```ts\nconst a = 1 < 2\n```'), '<pre>const a = 1 &lt; 2</pre>')
  assert.equal(markdownToHtml('[site](https://languid.ai)'), '<a href="https://languid.ai">site</a>')
  assert.equal(markdownToHtml('snake_case_name stays'), 'snake_case_name stays')
  assert.deepEqual(splitText(''), [])
  for (const p of splitText('word '.repeat(2000))) assert.ok(p.length <= 3800)
})

function setup() {
  let state = { agents: { a1: { owner: 'did:plc:owner' } } } as unknown as State
  const calls: { method: string; body: any }[] = []
  const sent: any[] = []
  const fakeFetch = (async (url: string, init?: any) => {
    const method = String(url).split('/').pop()!
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : init?.body
    calls.push({ method, body })
    const result =
      method === 'getMe' ? (String(url).includes('bot111:') ? { id: 111, username: 'LanguidBot', first_name: 'Languid' } : { id: 222, username: 'my_agent_bot', first_name: 'My agent' })
      : method === 'sendMessage' ? { message_id: calls.length }
      : true
    return new Response(JSON.stringify({ ok: true, result }), { status: 200 })
  }) as unknown as typeof fetch
  const bots = new TelegramBots({
    load: () => state,
    update: (change) => {
      const s = structuredClone(state)
      change(s)
      state = s
    },
    send: async (e, input, beforeRun) => {
      beforeRun?.('thread1')
      sent.push({ e, input })
      return { run: '', thread: 'thread1', accepted: 'queued', since: 0 }
    },
    run: () => undefined,
    answer: async () => true,
    agents: () => [{ name: 'a1', label: 'agent.one' }],
    log: () => {},
    origin: () => 'https://languid.example',
    sharedToken: () => '111:' + 'a'.repeat(35),
    fetch: fakeFetch,
  })
  return { bots, calls, sent, state: () => state }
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
  const msg = (from: number, text: string, chat = from, type = 'private') => JSON.stringify({ message: { message_id: 5, from: { id: from, first_name: 'Cam' }, chat: { id: chat, type }, text } })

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
  // Others in the group are ignored, mention or not.
  bots.hook('languid', secret, msg(7, '@LanguidBot do something', -100, 'supergroup'))
  await wait()
  assert.equal(sent.length, 2)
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
