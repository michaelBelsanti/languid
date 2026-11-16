// Discord bots: splitting long replies, and a bot turning its owner's message into a run whose text
// it posts back, ignoring everyone else. Discord's REST API is a fake fetch; no gateway, no dev stack.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitMessage } from '../src/discord/gateway.ts'
import { DiscordBots, type DiscordBotEntry } from '../src/discord/bots.ts'
import type { State } from '../src/state.ts'

test('splitMessage keeps messages short and code fences balanced', () => {
  assert.deepEqual(splitMessage('hello'), ['hello'])
  const long = Array.from({ length: 50 }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n')
  const parts = splitMessage(long, 500)
  assert.ok(parts.length > 1)
  for (const p of parts) assert.ok(p.length <= 500, `${p.length}`)
  assert.equal(parts.join('\n'), long)
  const code = '```ts\n' + Array.from({ length: 40 }, (_, i) => `const a${i} = ${i} // ${'y'.repeat(30)}`).join('\n') + '\n```\nafter'
  const cparts = splitMessage(code, 400)
  for (const p of cparts) {
    assert.ok(p.length <= 400)
    assert.equal((p.match(/```/g) ?? []).length % 2, 0, p)
  }
  assert.ok(cparts.at(-1)!.endsWith('after'))
  const one = splitMessage('z'.repeat(1200), 500)
  assert.deepEqual(one.map((p) => p.length), [500, 500, 200])
})

test('a bot answers its owner in a thread of the agent and ignores others', async (t) => {
  const posted: { path: string; body: any }[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init: any) => {
    if (String(url).startsWith('https://cdn.discordapp.com/')) return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 })
    const path = String(url).replace('https://discord.com/api/v10', '')
    const body = init?.body ? JSON.parse(init.body) : undefined
    posted.push({ path, body })
    if (path.startsWith('/channels/') && path.endsWith('/messages')) return new Response(JSON.stringify({ id: `m${posted.length}` }), { status: 200 })
    if (path === '/channels/dthread1' && init?.method === 'GET') return new Response(JSON.stringify({ id: 'dthread1', type: 11, name: 'fix the login page' }), { status: 200 })
    if (path.endsWith('/threads')) return new Response(JSON.stringify({ id: 'dthread1' }), { status: 200 })
    return new Response(null, { status: 204 })
  }) as any
  t.after(() => {
    globalThis.fetch = realFetch
  })

  const bot: DiscordBotEntry = { appId: 'app1', token: 't'.repeat(60), owner: 'did:plc:owner', agent: 'scout', name: 'scout', botUserId: 'bot1', discordOwner: 'u1', addedAt: new Date().toISOString() }
  let state: State = { pds: '', agents: {}, runners: {}, discordBots: { app1: bot } }
  const sends: any[] = []
  const run = { status: 'running' as 'running' | 'done', events: [] as any[] }
  const bots = new DiscordBots({
    load: () => structuredClone(state),
    update: (change) => change(state),
    send: async (_b, input) => {
      sends.push(input)
      return { run: `r${sends.length}`, thread: input.thread ?? 'th1', accepted: 'started', since: 0 }
    },
    run: () => run,
    answer: () => false,
    log: () => {},
  })
  const onMessage = (m: any) => (bots as any).onMessage('app1', m)

  await onMessage({ id: '10', type: 0, channel_id: 'dm1', author: { id: 'stranger' }, content: 'hi' })
  assert.equal(sends.length, 0, 'someone other than the owner is ignored')

  await onMessage({ id: '11', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'hello scout' })
  assert.deepEqual(sends[0], { thread: undefined, title: 'Discord DM', text: 'hello scout', clientMessageId: 'discord:11' })
  assert.equal(state.discordBots!.app1.routes!.dm1, 'th1', 'the DM is routed to its thread')

  run.events.push({ seq: 0, type: 'text', text: 'hi Cameron' })
  run.status = 'done'
  for (let i = 0; i < 40 && !posted.some((p) => p.body?.content === 'hi Cameron'); i++) await new Promise((r) => setTimeout(r, 50))
  const reply = posted.find((p) => p.body?.content === 'hi Cameron')
  assert.ok(reply, 'the run text is posted')
  assert.equal(reply!.path, '/channels/dm1/messages')
  assert.equal(reply!.body.message_reference.message_id, '11')

  await onMessage({ id: '12', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'again' })
  assert.equal(sends[1].thread, 'th1', 'the next message goes to the same thread')

  // A mention in a server channel opens a Discord thread on the message, with a languid thread of its own.
  run.events = []
  run.status = 'running'
  await new Promise((r) => setTimeout(r, 100))
  await onMessage({ id: '20', type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, mentions: [{ id: 'bot1' }], content: '<@bot1> fix the login page\nplease' })
  const opened = posted.find((p) => p.path === '/channels/c1/messages/20/threads')
  assert.equal(opened?.body.name, 'fix the login page')
  assert.deepEqual(sends[2], { thread: undefined, title: 'fix the login page', text: 'fix the login page\nplease', clientMessageId: 'discord:20' })
  assert.equal(state.discordBots!.app1.routes!.dthread1, 'th1', 'the Discord thread is routed, not the channel')
  run.events.push({ seq: 0, type: 'text', text: 'Fixed it. The form now checks the handle.' })
  run.status = 'done'
  for (let i = 0; i < 40 && !posted.some((p) => p.path === '/channels/c1/messages'); i++) await new Promise((r) => setTimeout(r, 50))
  assert.ok(posted.some((p) => p.path === '/channels/dthread1/messages' && p.body.content.startsWith('Fixed it')), 'the answer goes in the thread')
  assert.equal(posted.find((p) => p.path === '/channels/c1/messages')?.body.content, '✅ <#dthread1>: Fixed it. The form now checks the handle.', 'and a line in the channel')

  // Further messages in that thread need no mention.
  await onMessage({ id: '21', type: 0, guild_id: 'g1', channel_id: 'dthread1', author: { id: 'u1' }, content: 'thanks' })
  assert.equal(sends[3].thread, 'th1')

  // Unmentioned in a channel: ignored, unless the bot listens; then the agent may stay silent.
  await onMessage({ id: '30', type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, content: 'lunch?' })
  assert.equal(sends.length, 4, 'not mentioned, not listening: ignored')
  state.discordBots!.app1.listen = true
  run.events = []
  run.status = 'running'
  await new Promise((r) => setTimeout(r, 100))
  const before = posted.length
  await onMessage({ id: '31', type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, content: 'lunch?' })
  assert.match(sends[4].text, /^lunch\?\n\n\[Discord: this message was not addressed to you/)
  assert.equal(sends[4].title, 'Discord #c1')
  run.events.push({ seq: 0, type: 'text', text: 'NO_REPLY' })
  run.status = 'done'
  await new Promise((r) => setTimeout(r, 900))
  assert.deepEqual(posted.slice(before).filter((p) => p.body?.content), [], 'NO_REPLY posts nothing, and no thread is opened')

  // An image attachment reaches the model as an image; other files as links.
  await onMessage({
    id: '40', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'look',
    attachments: [
      { filename: 'a.png', content_type: 'image/png', size: 4, url: 'https://cdn.discordapp.com/a.png' },
      { filename: 'notes.pdf', content_type: 'application/pdf', size: 10, url: 'https://cdn.discordapp.com/notes.pdf' },
    ],
  })
  const withImage = sends.at(-1)
  assert.equal(withImage.text, 'look\n[image: a.png]\n[attachment: notes.pdf https://cdn.discordapp.com/notes.pdf]')
  assert.deepEqual(withImage.images, [{ data: Buffer.from([137, 80, 78, 71]).toString('base64'), mimeType: 'image/png' }])
})

test('images are kept by hash, sealed with the key, and read back', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const crypto = await import('node:crypto')
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-images-'))
  process.env.LANGUID_SECRET_KEY = crypto.randomBytes(32).toString('base64')
  const { saveImage, loadImage } = await import('../src/images.ts')
  const bytes = Buffer.from('not really a png')
  const saved = saveImage(bytes, 'image/png')
  assert.equal(saved.size, bytes.length)
  assert.ok(!fs.readFileSync(path.join(process.env.LANGUID_HOME, 'images', saved.sha256), 'utf8').includes(bytes.toString('base64')), 'sealed on disk')
  assert.equal(loadImage(saved.sha256), bytes.toString('base64'))
  assert.equal(loadImage('0'.repeat(64)), undefined)
  assert.throws(() => saveImage(bytes, 'text/plain'), /PNG, JPEG/)
  delete process.env.LANGUID_SECRET_KEY
})

test('send_message posts where the thread talks, or to a place the bot can reach; plain text stays private', async (t) => {
  const posted: { path: string; body: any }[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init: any) => {
    const path = String(url).replace('https://discord.com/api/v10', '')
    const body = init?.body ? JSON.parse(init.body) : undefined
    posted.push({ path, body })
    if (path === '/users/@me/channels') return new Response(JSON.stringify({ id: 'dmchan' }), { status: 200 })
    if (path.endsWith('/messages')) return new Response(JSON.stringify({ id: `m${posted.length}` }), { status: 200 })
    return new Response(null, { status: 204 })
  }) as any
  t.after(() => {
    globalThis.fetch = realFetch
  })
  const bot: DiscordBotEntry = { appId: 'app1', token: 't'.repeat(60), owner: 'did:plc:owner', agent: 'scout', name: 'scout', botUserId: 'bot1', discordOwner: 'u1', addedAt: '', routes: { dm1: 'th1' } }
  const state: State = { pds: '', agents: {}, runners: {}, discordBots: { app1: bot } }
  const run = { status: 'running' as 'running' | 'done', events: [] as any[] }
  const bots = new DiscordBots({
    load: () => structuredClone(state),
    update: (change) => change(state),
    send: async (_b, input) => ({ run: 'r1', thread: input.thread ?? 'th1', accepted: 'started', since: 0 }),
    run: () => run,
    answer: () => false,
    log: () => {},
  })

  assert.equal(await bots.deliver('scout', 'th1', 'hello from the tool'), 'sent')
  assert.deepEqual(posted.pop(), { path: '/channels/dm1/messages', body: { content: 'hello from the tool', allowed_mentions: { parse: [] } } })
  assert.equal(await bots.deliver('scout', 'web-thread', 'not on discord'), 'sent')
  assert.equal(posted.length, 0, 'a thread not on Discord posts nothing')
  assert.equal(await bots.deliver('scout', 'th2', 'ping', 'dm'), 'sent to your DMs')
  assert.equal(posted.at(-1)!.path, '/channels/dmchan/messages')
  assert.equal(state.discordBots!.app1.routes!.dmchan, 'th2', 'replies there come back to the sending thread')
  await assert.rejects(bots.deliver('scout', 'th1', 'x', '#nowhere'), /no Discord channel/)

  // In a run: plain text isn't posted once the agent has called send_message.
  posted.length = 0
  await (bots as any).onMessage('app1', { id: '50', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'hi' })
  run.events.push({ seq: 0, type: 'tool_call', id: 'c1', tool: 'send_message', arguments: JSON.stringify({ text: 'hi back' }) })
  run.events.push({ seq: 1, type: 'text', text: 'private notes' })
  run.status = 'done'
  await new Promise((r) => setTimeout(r, 900))
  assert.ok(!posted.some((p) => p.body?.content === 'private notes'), 'plain text stays private')
})
