// DM pairing (src/inbound/pairing.ts): codes, the Telegram and Discord flows end to end against fake
// APIs (someone new gets a code, the owner approves from the Inbox, the paired sender's DMs reach the
// agent as theirs, Remove undoes it), the DMs setting, and the Inbox card.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addPaired, MAX_PENDING, PAIRING_TTL_MS, pairingCode, requestPairing, takePairing } from '../src/inbound/pairing.ts'
import { TelegramBots } from '../src/telegram/bots.ts'
import { DiscordBots, type DiscordBotEntry } from '../src/discord/bots.ts'
import { inboxPage } from '../src/inbox-page.ts'
import type { State } from '../src/state.ts'

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms))

test('codes: readable, one per sender while it waits, at most 3 waiting, an hour each, taken once', () => {
  const code = pairingCode()
  assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/)
  const t = Date.parse('2026-12-04T12:00:00Z')
  const a = requestPairing(undefined, { id: '1', name: 'Ann', chat: '1' }, t, 'AAAAAAAA')
  assert.equal(a.fresh, true)
  const again = requestPairing(a.list, { id: '1', name: 'Ann', chat: '1' }, t + 1000, 'BBBBBBBB')
  assert.equal(again.fresh, false)
  assert.equal(again.request?.code, 'AAAAAAAA', 'no new code while one waits')
  let list = a.list
  for (const id of ['2', '3']) list = requestPairing(list, { id, name: id, chat: id }, t).list
  assert.equal(list.length, MAX_PENDING)
  const full = requestPairing(list, { id: '4', name: 'Dee', chat: '4' }, t)
  assert.equal(full.request, undefined)
  // An hour on, the codes have run out: room again.
  assert.equal(requestPairing(list, { id: '4', name: 'Dee', chat: '4' }, t + PAIRING_TTL_MS + 1).fresh, true)
  const took = takePairing(list, 'aaaaaaaa', t)
  assert.equal(took.request?.id, '1')
  assert.equal(takePairing(took.list, 'AAAAAAAA', t).request, undefined)
  assert.equal(takePairing(list, 'AAAAAAAA', t + PAIRING_TTL_MS + 1).request, undefined, 'expired')
  assert.deepEqual(addPaired(addPaired(undefined, { id: '1', name: 'Ann' }, t), { id: '1', name: 'Ann B' }, t).map((p) => p.name), ['Ann B'])
})

test('Telegram: someone new gets a code, the owner approves, their DMs reach the agent as theirs, Remove undoes it', async () => {
  let state = { agents: { a1: { owner: 'did:plc:owner' } } } as unknown as State
  const calls: { method: string; body: { chat_id?: number; text: string } }[] = []
  const sent: { input: { text: string; guest?: string; thread?: string; place?: string } }[] = []
  const fakeFetch = (async (url: string, init?: { body?: unknown }) => {
    const method = String(url).split('/').pop()!
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : init?.body
    calls.push({ method, body })
    const result = method === 'getMe' ? { id: 222, username: 'my_agent_bot', first_name: 'My agent' } : method === 'sendMessage' ? { message_id: calls.length } : true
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
    send: async (_e, input, beforeRun) => {
      beforeRun?.(`th${sent.length + 1}`)
      sent.push({ input })
      return { run: '', thread: `th${sent.length}`, accepted: 'queued', since: 0 }
    },
    run: () => undefined,
    answer: async () => true,
    agents: () => [{ name: 'a1', label: 'agent.one' }],
    log: () => undefined,
    origin: () => 'https://languid.example',
    fetch: fakeFetch,
  })
  await bots.add('did:plc:owner', '222222222:' + 'b'.repeat(35), 'a1')
  const secret = state.telegramBots!['222'].secret!
  let id = 1
  const dm = (from: number, text: string, first = 'Cam', username?: string) =>
    bots.hook('222', secret, JSON.stringify({ message: { message_id: id++, date: 1_765_000_000, from: { id: from, first_name: first, ...(username ? { username } : {}) }, chat: { id: from, type: 'private' }, text } }))
  const code = new URL(bots.linkUrl('did:plc:owner', 'a1', '222')).searchParams.get('start')!
  dm(42, `/start ${code}`)
  await wait()
  assert.equal(state.telegramBots!['222'].user, 42)

  // Only me (the default): someone new is pointed away, as before.
  dm(7, 'hi', 'Wolf', 'wolf')
  await wait()
  assert.equal(sent.length, 0)
  assert.equal(bots.pairingRequests('did:plc:owner').length, 0)

  assert.equal(bots.setDm('did:plc:owner', '222', 'pairing'), true)
  dm(7, 'hi', 'Wolf', 'wolf')
  await wait()
  assert.equal(sent.length, 0, 'nothing reaches the agent before the owner approves')
  const [req] = bots.pairingRequests('did:plc:owner')
  assert.deepEqual({ ...req, expires: 0 }, { app: 'telegram', bot: '222', botName: 'My agent', agent: 'a1', code: req.code, name: 'Wolf', handle: 'wolf', expires: 0 })
  const toWolf = calls.filter((c) => c.method === 'sendMessage' && c.body.chat_id === 7).map((c) => c.body.text)
  assert.match(toWolf.at(-1) ?? "", new RegExp(`Pairing code: ${req.code}\\.`))
  assert.ok(calls.some((c) => c.method === 'sendMessage' && c.body.chat_id === 42 && c.body.text.includes(req.code)), 'the owner hears of it in their DM')
  // Again: the same code, no second request.
  dm(7, 'hello?', 'Wolf', 'wolf')
  await wait()
  assert.equal(bots.pairingRequests('did:plc:owner').length, 1)
  assert.ok(calls.filter((c) => c.method === 'sendMessage' && c.body.chat_id === 7).at(-1)!.body.text.includes(req.code))

  assert.equal(await bots.answerPairing('did:plc:owner', '222', req.code, true), true)
  assert.equal(await bots.answerPairing('did:plc:owner', '222', req.code, true), false, 'once')
  assert.match(calls.filter((c) => c.method === 'sendMessage' && c.body.chat_id === 7).at(-1)!.body.text, /^Paired\./)
  assert.deepEqual(bots.detail('did:plc:owner', '222')!.paired.map((p) => p.name), ['Wolf'])

  dm(7, 'what can you do?', 'Wolf', 'wolf')
  await wait()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].input.guest, 'Wolf (@wolf) on Telegram', 'named on the record, never taken for the owner')
  assert.match(sent[0].input.text, /^<channel_message app="telegram" from="Wolf \(@wolf\)" relation="paired"/)
  assert.equal(sent[0].input.place, 'Telegram DM with Wolf')
  assert.equal(state.telegramBots!['222'].routes!['7'], 'th1', 'their own thread')
  // The owner's DM is its own thread still.
  dm(42, 'hello', 'Cam')
  await wait()
  assert.equal(sent[1].input.thread, undefined)
  assert.equal(sent[1].input.guest, undefined)

  // Removed: back to a code.
  assert.equal(bots.unpair('did:plc:owner', '222', '7'), true)
  dm(7, 'still there?', 'Wolf', 'wolf')
  await wait()
  assert.equal(sent.length, 2)
  assert.equal(bots.pairingRequests('did:plc:owner').length, 1)
  // Denied: nothing paired.
  const [again] = bots.pairingRequests('did:plc:owner')
  assert.equal(await bots.answerPairing('did:plc:owner', '222', again.code, false), true)
  assert.equal(bots.detail('did:plc:owner', '222')!.paired.length, 0)
  // Anyone: no code, a guest.
  bots.setDm('did:plc:owner', '222', 'anyone')
  dm(9, 'yo', 'Ivy')
  await wait()
  assert.equal(sent.at(-1)!.input.guest, 'Ivy on Telegram')
  // Another owner can't touch these.
  assert.throws(() => bots.setDm('did:plc:other', '222', 'off'))
  await assert.rejects(bots.answerPairing('did:plc:other', '222', 'X', true))
})

test('Discord: a code by DM, approval, and the paired sender heard as themselves', async (t) => {
  const posted: { path: string; body: { content: string } }[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: { body?: string; method?: string }) => {
    const path = String(url).replace('https://discord.com/api/v10', '')
    const body = init?.body ? JSON.parse(init.body) : undefined
    posted.push({ path, body })
    if (path === '/users/@me/channels') return new Response(JSON.stringify({ id: 'ownerdm' }), { status: 200 })
    if (path.endsWith('/messages') && init?.method === 'POST') return new Response(JSON.stringify({ id: `m${posted.length}` }), { status: 200 })
    if (path.includes('/messages?')) return new Response('[]', { status: 200 })
    return new Response(null, { status: 204 })
  }) as unknown as typeof fetch
  t.after(() => {
    globalThis.fetch = realFetch
  })
  const bot: DiscordBotEntry = { appId: 'app1', token: 't'.repeat(60), owner: 'did:plc:owner', agent: 'scout', name: 'scout', botUserId: 'bot1', discordOwner: 'u1', addedAt: new Date().toISOString(), dm: 'pairing' }
  const state: State = { pds: '', agents: {}, runners: {}, discordBots: { app1: bot } }
  const sends: { text: string; guest?: string; place?: string }[] = []
  const bots = new DiscordBots({
    quietMs: () => 0,
    load: () => structuredClone(state),
    update: (change) => change(state),
    send: async (_b, input, beforeRun) => {
      sends.push(input)
      beforeRun?.(`th${sends.length}`)
      return { run: '', thread: `th${sends.length}`, accepted: 'queued', since: 0 }
    },
    run: () => undefined,
    answer: async () => false,
    log: () => undefined,
  })
  const onMessage = (m: Record<string, unknown>) => (bots as unknown as { onMessage(app: string, m: Record<string, unknown>): Promise<void> }).onMessage('app1', m)
  await onMessage({ id: '1', type: 0, channel_id: 'dmw', author: { id: 'w1', username: 'wolf', global_name: 'Wolf' }, content: 'hi' })
  assert.equal(sends.length, 0)
  const [req] = bots.pairingRequests('did:plc:owner')
  assert.equal(req.name, 'Wolf')
  assert.match(posted.find((p) => p.path === '/channels/dmw/messages')!.body.content, new RegExp(`Pairing code: ${req.code}`))
  assert.ok(posted.some((p) => p.path === '/channels/ownerdm/messages' && p.body.content.includes(req.code)), 'the owner hears of it')
  assert.equal(await bots.answerPairing('did:plc:owner', 'app1', req.code, true), true)
  assert.match(posted.filter((p) => p.path === '/channels/dmw/messages').at(-1)!.body.content, /^Paired\./)
  await onMessage({ id: '2', type: 0, channel_id: 'dmw', author: { id: 'w1', username: 'wolf', global_name: 'Wolf' }, content: 'what now?' })
  assert.equal(sends.length, 1)
  assert.equal(sends[0].guest, 'Wolf (@wolf) on Discord')
  assert.equal(sends[0].place, 'Discord DM with Wolf')
  assert.equal(state.discordBots!.app1.routes!.dmw, 'th1')
  // Off: nobody's DMs, the owner's included.
  bots.setDm('did:plc:owner', 'app1', 'off')
  await onMessage({ id: '3', type: 0, channel_id: 'dmo', author: { id: 'u1' }, content: 'hi' })
  assert.equal(sends.length, 1)
})

test('the Inbox shows a pairing request with Approve and Deny', () => {
  const html = inboxPage({ items: [], pairings: [{ app: 'discord', bot: 'app1', botName: 'scout', agent: 'scout', code: 'ABCDEFGH', name: 'Wolf', handle: 'wolf', expires: Date.now() + 1000 }], now: Date.now() }).body
  assert.match(html, /Wolf \(@wolf\) wants to message scout on Discord/)
  assert.match(html, /Code ABCDEFGH/)
  assert.match(html, /value="pair-approve"[^>]*>Approve/)
  assert.match(html, /value="pair-deny"[^>]*>Deny/)
  assert.doesNotMatch(html, /Nothing is waiting on you/)
})
