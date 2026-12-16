// Discord bots: splitting long replies, and a bot turning its owner's message into a run whose text
// it posts back, ignoring everyone else. Discord's REST API is a fake fetch; no gateway, no dev stack.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitMessage } from '../src/discord/gateway.ts'
import { threadToolSpecs } from '../src/tools.ts'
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
  const state: State = { pds: '', agents: {}, runners: {}, discordBots: { app1: bot } }
  const sends: any[] = []
  const reaches: { bot: boolean; discordThread: boolean }[] = []
  const runs = new Map<string, { status: 'running' | 'done'; events: any[] }>()
  t.after(() => runs.clear())
  const bots = new DiscordBots({
    quietMs: () => 0,
    load: () => structuredClone(state),
    update: (change) => change(state),
    send: async (_b, input, beforeRun) => {
      sends.push(input)
      const thread = input.thread ?? `th${sends.length}`
      beforeRun?.(thread)
      // Capture the same reach the harness sees as it creates the execution tools.
      reaches.push(bots.reach('scout', thread))
      const id = `r${sends.length}`
      runs.set(id, { status: 'running', events: [] })
      return { run: id, thread, accepted: 'started', since: 0 }
    },
    run: (id) => runs.get(id),
    answer: async () => false,
    log: () => {},
    hear: async (b, audio, mimeType, seconds) => (heard.push({ agent: b.agent, size: audio.length, mimeType, seconds }), { text: 'what is on my calendar' }),
  })
  const heard: { agent: string; size: number; mimeType: string; seconds?: number }[] = []
  const onMessage = (m: any) => (bots as any).onMessage('app1', m)
  const settle = () => new Promise((r) => setTimeout(r, 900))
  /** The run a message started answers with send_message, as the harness tool would deliver it. */
  const answer = async (run: string, thread: string, text: string) => {
    await bots.deliver('scout', thread, text)
    runs.get(run)!.events.push(
      { seq: 0, type: 'tool_call', id: 'c', tool: 'send_message', arguments: JSON.stringify({ text }) },
      { seq: 1, type: 'tool_result', id: 'c', tool: 'send_message', isError: false },
    )
    runs.get(run)!.status = 'done'
  }

  await onMessage({ id: '10', type: 0, channel_id: 'dm1', author: { id: 'stranger' }, content: 'hi' })
  assert.equal(sends.length, 0, 'someone other than the owner is ignored')

  await onMessage({ id: '11', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'hello scout' })
  assert.deepEqual(sends[0], { thread: undefined, title: 'Discord DM', text: 'hello scout', clientMessageId: 'discord:11', place: 'Discord DM with your principal' })
  assert.equal(reaches[0].discordThread, true, 'route registered before run/tool creation')
  const send = threadToolSpecs(reaches[0]).find((s) => s.name === 'send_message')!
  assert.ok(!(send.parameters.required as string[]).includes('to'), 'default reply is allowed on the first run')
  assert.equal(state.discordBots!.app1.routes!.dm1, 'th1', 'the DM is routed to its thread')
  await answer('r1', 'th1', 'hi Cameron')
  await settle()
  assert.equal(posted.find((p) => p.body?.content === 'hi Cameron')?.path, '/channels/dm1/messages', 'send_message posts in the DM')
  assert.equal(sends.length, 1, 'an answered message gets no reminder')

  await onMessage({ id: '12', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'again' })
  assert.equal(sends[1].thread, 'th1', 'the next message goes to the same thread')
  runs.get('r2')!.events.push({ seq: 0, type: 'tool_call', id: 'd', tool: 'dismiss', arguments: JSON.stringify({ reason: 'nothing to add' }) })
  runs.get('r2')!.status = 'done'
  await settle()
  assert.equal(sends.length, 2, 'a dismissed message gets no reminder')

  // A mention in a server channel opens a Discord thread on the message, with a languid thread of its own.
  await onMessage({ id: '20', type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, mentions: [{ id: 'bot1' }], content: '<@bot1> fix the login page\nplease' })
  assert.equal(posted.find((p) => p.path === '/channels/c1/messages/20/threads')?.body.name, 'fix the login page')
  assert.deepEqual(sends[2], { thread: undefined, title: 'fix the login page', text: 'fix the login page\nplease', clientMessageId: 'discord:20', place: 'Discord thread #fix the login page, opened for this message in #c1' })
  assert.equal(reaches.at(-1)!.discordThread, true, 'new Discord task thread is routed before its run')
  assert.equal(state.discordBots!.app1.routes!.dthread1, 'th3', 'the Discord thread is routed, not the channel')
  await answer('r3', 'th3', 'Fixed it. The form now checks the handle.')
  await settle()
  assert.ok(posted.some((p) => p.path === '/channels/dthread1/messages' && p.body.content.startsWith('Fixed it')), 'the answer goes in the thread')
  assert.equal(posted.find((p) => p.path === '/channels/c1/messages')?.body.content, '✅ <#dthread1>: Fixed it. The form now checks the handle.', 'and a line in the channel')

  // Further messages in that thread need no mention.
  await onMessage({ id: '21', type: 0, guild_id: 'g1', channel_id: 'dthread1', author: { id: 'u1' }, content: 'thanks' })
  assert.equal(sends[3].thread, 'th3')
  await answer('r4', 'th3', 'anytime')
  await settle()

  // Spoken to and unanswered: one reminder, then silence. Plain text is never posted.
  const before = posted.length
  await onMessage({ id: '22', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'are you there?' })
  runs.get('r5')!.events.push({ seq: 0, type: 'text', text: 'yes I am here' })
  runs.get('r5')!.status = 'done'
  await settle()
  assert.match(sends[5].text, /^\[Discord: you ended your turn without answering this message: "are you there\?"/)
  assert.equal(sends[5].thread, 'th1')
  runs.get('r6')!.events.push({ seq: 0, type: 'text', text: 'still just text' })
  runs.get('r6')!.status = 'done'
  await settle()
  assert.equal(sends.length, 6, 'only one reminder')
  assert.deepEqual(posted.slice(before).filter((p) => p.body?.content), [], 'plain text is never posted')

  // Unmentioned in a channel: ignored, unless the bot listens; then the agent may stay silent, unreminded.
  await onMessage({ id: '30', type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, content: 'lunch?' })
  assert.equal(sends.length, 6, 'not mentioned, not listening: ignored')
  state.discordBots!.app1.listen = true
  await onMessage({ id: '31', type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, content: 'lunch?' })
  assert.match(sends[6].text, /^lunch\?\n\n<instructions>\n\[Discord: this message was not addressed to you[^\n]*\n<\/instructions>$/)
  assert.equal(sends[6].title, 'Discord #c1')
  runs.get('r7')!.status = 'done'
  await settle()
  assert.equal(sends.length, 7, 'an overheard message may end in silence, with no reminder or thread')
  // A reply to a person: overheard while listening, with a note naming them; ignored when not.
  await onMessage({ id: '32', type: 19, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, content: 'when?', referenced_message: { id: '29', author: { id: 'u9', username: 'wolf' } } })
  assert.match(sends[7].text, /^when\?\n\n<instructions>\n\[Discord: this looks addressed to wolf, not you\.[^\n]*\n<\/instructions>$/)
  runs.get('r8')!.status = 'done'
  await settle()
  state.discordBots!.app1.listen = false
  await onMessage({ id: '33', type: 19, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, content: 'when?', referenced_message: { id: '29', author: { id: 'u9', username: 'wolf' } } })
  assert.equal(sends.length, 8, 'to a person, not listening: ignored')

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
  await answer(`r${sends.length}`, 'th1', 'nice')
  await settle()

  // A voice message reaches the agent as its transcript, with the link to the original.
  await onMessage({
    id: '41', type: 0, flags: 1 << 13, channel_id: 'dm1', author: { id: 'u1' }, content: '',
    attachments: [{ filename: 'voice-message.ogg', content_type: 'audio/ogg', size: 4, duration_secs: 4.2, url: 'https://cdn.discordapp.com/voice-message.ogg' }],
  })
  assert.deepEqual(heard, [{ agent: 'scout', size: 4, mimeType: 'audio/ogg', seconds: 4.2 }])
  assert.equal(sends.at(-1).text, '[voice message, 4s, https://cdn.discordapp.com/voice-message.ogg, transcript: "what is on my calendar"]')
  await answer(`r${sends.length}`, 'th1', 'nothing today')
  await settle()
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
  const multipart: { path: string; form: FormData }[] = []
  let refuseFiles = false
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init: any) => {
    const path = String(url).replace('https://discord.com/api/v10', '')
    if (init.body instanceof FormData) {
      assert.equal(new Headers(init.headers).has('content-type'), false, 'fetch sets the multipart boundary')
      multipart.push({ path, form: init.body })
      if (refuseFiles) return Response.json({ message: 'Missing Permissions' }, { status: 403 })
      return Response.json({ id: 'image-message' })
    }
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
  let reminders = 0
  const bots = new DiscordBots({
    quietMs: () => 0,
    load: () => structuredClone(state),
    update: (change) => change(state),
    send: async (_b, input) => {
      if (input.clientMessageId.startsWith('discord:remind:')) {
        reminders++
        return { run: '', thread: 'th1', accepted: 'duplicate', since: 0 }
      }
      return { run: 'r1', thread: input.thread ?? 'th1', accepted: 'started', since: 0 }
    },
    run: () => run,
    answer: async () => false,
    log: () => {},
  })

  assert.equal(await bots.deliver('scout', 'th1', 'hello from the tool'), 'Sent on Discord.')
  assert.deepEqual(posted.find((p) => p.path === '/channels/dm1/messages'), { path: '/channels/dm1/messages', body: { content: 'hello from the tool', allowed_mentions: { parse: [] } } })
  posted.length = 0
  assert.equal(await bots.deliver('scout', 'web-thread', 'not on discord'), 'sent')
  assert.equal(posted.length, 0, 'a thread not on Discord posts nothing')
  posted.length = 0
  assert.equal(await bots.deliver('scout', 'th2', 'ping', 'dm'), 'Sent on Discord in your DMs.')
  assert.equal(posted.at(-1)!.path, '/channels/dmchan/messages')
  assert.equal(state.discordBots!.app1.routes!.dmchan, 'th2', 'replies there come back to the sending thread')
  await assert.rejects(bots.deliver('scout', 'th1', 'x', '#nowhere'), /no Discord channel/)

  const bytes = new Uint8Array([137, 80, 78, 71])
  const files = [{ filename: 'mockup.png', mimeType: 'image/png', bytes }]
  await assert.rejects(bots.deliver('scout', 'web-thread', '', undefined, files), /no Discord destination/)
  assert.equal(multipart.length, 0, 'no upload without a destination')
  const caption = 'x'.repeat(2100)
  await bots.deliver('scout', 'th2', caption, 'dm', files)
  assert.equal(multipart.length, 1, 'a split caption uploads each attachment once')
  assert.equal(multipart[0].path, '/channels/dmchan/messages')
  assert.equal(JSON.parse(String(multipart[0].form.get('payload_json'))).content, caption.slice(0, 1990))
  assert.equal(posted.at(-1)!.body.content, caption.slice(1990))

  // A receipt, including one without a caption, counts as a reply. Plain text stays private.
  posted.length = 0
  await (bots as any).onMessage('app1', { id: '50', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'send a mockup' })
  await bots.deliver('scout', 'th1', '', undefined, files)
  const sent = multipart.at(-1)!
  assert.equal(sent.path, '/channels/dm1/messages')
  assert.deepEqual(JSON.parse(String(sent.form.get('payload_json'))), { allowed_mentions: { parse: [] }, attachments: [{ id: 0, filename: 'mockup.png' }] })
  const file = sent.form.get('files[0]') as File
  assert.equal(file.name, 'mockup.png')
  assert.equal(file.type, 'image/png')
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes)
  const args = { seq: 0, type: 'tool_call', id: 'c1', tool: 'send_message', arguments: JSON.stringify({ text: '', attachments: [{ ref: 'unused-by-connector' }] }) }
  const receipt = { seq: 1, type: 'tool_result', id: 'c1', tool: 'send_message', isError: false }
  run.events.push(args, receipt, { seq: 2, type: 'text', text: 'private notes' })
  run.status = 'done'
  const settle = () => new Promise((r) => setTimeout(r, 900))
  await settle()
  assert.equal(reminders, 0, 'an attachment-only reply needs no reminder')
  assert.ok(!posted.some((p) => p.body?.content === 'private notes'), 'plain text stays private')

  run.status = 'running'
  run.events = []
  await (bots as any).onMessage('app1', { id: '51', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'send another' })
  refuseFiles = true
  await assert.rejects(bots.deliver('scout', 'th1', 'caption', undefined, files), /403 Missing Permissions/)
  run.events.push({ ...args, arguments: JSON.stringify({ text: 'caption' }) }, { ...receipt, isError: true })
  run.status = 'done'
  await settle()
  assert.equal(reminders, 1, 'a failed send with a caption does not silence the reminder')
})

test('the Discord page: setup steps when empty, a fold when not, the current agent picked, pictures through Languid', async () => {
  const { discordPage } = await import('../src/discord/page.ts')
  const agents = [
    { name: 'scout', handle: 'scout.test', displayName: 'Scout' },
    { name: 'blip', handle: 'blip.test', displayName: 'Blip' },
  ]
  const empty = discordPage({ bots: [], agents, current: 'blip' }).body
  assert.match(empty, /<ol class="dc-steps">/)
  assert.doesNotMatch(empty, /<details/)
  // The Add form is for the current agent: no list of every agent.
  assert.match(empty, /<input type="hidden" name="agent" value="blip"><b class="one-agent" id="agent">Blip<\/b>/)
  assert.doesNotMatch(empty, /<option value="scout"/)
  assert.match(empty, /name="token" class="dc-token" type="password" autocomplete="off"/)
  assert.match(discordPage({ bots: [], agents, current: 'gone' }).body, /name="agent" value="scout"/)
  const row = { appId: '1234567890123', name: 'blipbot', agent: 'blip', online: true, routes: 0, listen: false, threads: true, anyone: false, approvals: true, servers: 0, addedAt: new Date().toISOString(), invite: 'x' }
  const listed = discordPage({ bots: [row, { ...row, appId: '1234567890124', name: 'pic', avatar: '/discord/1234567890124/avatar?v=abc' }], agents, current: 'blip' }).body
  assert.match(listed, /<details class="dc-more"><summary>Add another bot<\/summary>/)
  assert.match(listed, /<span class="k-av" aria-hidden="true">B<\/span>/)
  assert.match(listed, /<img class="k-av" src="\/discord\/1234567890124\/avatar\?v=abc"/)
})

test('a server conversation is answered in the server, approvals go to the owner’s DMs, and others are heard only when allowed', async (t) => {
  const posted: { path: string; body: { content?: string } | undefined }[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
    const path = String(url).replace('https://discord.com/api/v10', '')
    const body = init?.body ? JSON.parse(init.body) : undefined
    posted.push({ path, body })
    if (path === '/users/@me/channels') return new Response(JSON.stringify({ id: 'dm1' }), { status: 200 })
    if (path.startsWith('/channels/') && path.endsWith('/messages')) return new Response(JSON.stringify({ id: `m${posted.length}` }), { status: 200 })
    if (path === '/channels/c1' && init?.method === 'GET') return new Response(JSON.stringify({ id: 'c1', type: 0, name: 'general' }), { status: 200 })
    if (path === '/channels/dthread1' && init?.method === 'GET') return new Response(JSON.stringify({ id: 'dthread1', type: 11, name: 'Hi' }), { status: 200 })
    if (path.endsWith('/threads')) return new Response(JSON.stringify({ id: 'dthread1' }), { status: 200 })
    return new Response(null, { status: 204 })
  }) as unknown as typeof fetch
  t.after(() => {
    globalThis.fetch = realFetch
  })
  const bot: DiscordBotEntry = { appId: 'app1', token: 't'.repeat(60), owner: 'did:plc:owner', agent: 'scout', name: 'scout', botUserId: 'bot1', discordOwner: 'u1', addedAt: new Date().toISOString(), routes: { dm1: 'thdm' } }
  const state: State = { pds: '', agents: {}, runners: {}, discordBots: { app1: bot } }
  const sends: { text: string; guest?: string }[] = []
  const runs = new Map<string, { status: 'running' | 'done'; events: unknown[] }>()
  const bots = new DiscordBots({
    quietMs: () => 0,
    load: () => structuredClone(state),
    update: (change) => change(state),
    send: async (_b, input, beforeRun) => {
      sends.push(input)
      const thread = input.thread ?? `th${sends.length}`
      beforeRun?.(thread)
      const id = `r${sends.length}`
      runs.set(id, { status: 'running', events: [] })
      return { run: id, thread, accepted: 'started', since: 0 }
    },
    run: (id) => runs.get(id),
    answer: async () => false,
    log: () => undefined,
  })
  type Msg = Record<string, unknown>
  const onMessage = (m: Msg) => (bots as unknown as { onMessage(app: string, m: Msg): Promise<void> }).onMessage('app1', m)
  const settle = () => new Promise((r) => setTimeout(r, 900))

  await onMessage({ id: '20', type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u1' }, mentions: [{ id: 'bot1' }], content: '<@bot1> Hi' })
  assert.equal(state.discordBots!.app1.routes!.dthread1, 'th1')
  // An approval asked from the server conversation goes to the owner's DMs.
  runs.get('r1')!.events.push({ seq: 0, type: 'approval', id: 'c9', tool: 'bash', arguments: '{"command":"ls"}', machine: 'clipper' })
  await settle()
  const ask = posted.find((p) => /needs your OK/.test(p.body?.content ?? ''))!
  assert.equal(ask.path, '/channels/dm1/messages')
  assert.match(ask.body?.content ?? '', /^Hi: \*\*bash\*\*/)
  // Sending to "dm" from the server conversation answers in it instead, and leaves the DM's thread alone.
  assert.equal(await bots.deliver('scout', 'th1', 'Hi. I am here.', 'dm'), 'Sent on Discord in #Hi.')
  assert.equal(posted.filter((p) => p.body?.content === 'Hi. I am here.').map((p) => p.path).join(), '/channels/dthread1/messages')
  assert.equal(state.discordBots!.app1.routes!.dm1, 'thdm')
  runs.get('r1')!.events.push({ seq: 9, type: 'tool_call', id: 'x', tool: 'dismiss', arguments: '{}' })
  runs.get('r1')!.status = 'done'
  await settle()

  // Someone else in the server: ignored, until the owner lets the bot answer anyone, and then only when mentioned.
  const other = (id: string, content: string, mentions: { id: string }[] = [{ id: 'bot1' }]) => onMessage({ id, type: 0, guild_id: 'g1', channel_id: 'c1', author: { id: 'u2', username: 'wolf', global_name: 'Wolf' }, mentions, content })
  await other('30', '<@bot1> hello')
  assert.equal(sends.length, 1)
  bots.setOptions('did:plc:owner', 'app1', { anyone: true })
  assert.equal(bots.list('did:plc:owner')[0].anyone, true)
  await other('31', 'not for you', [])
  assert.equal(sends.length, 1)
  await other('32', '<@bot1> hello')
  assert.equal(sends.length, 2)
  // A guest's words reach the agent wrapped and escaped (src/inbound/render.ts), never as the owner's.
  assert.match(sends[1].text, /^<channel_message app="discord" from="Wolf \(@wolf\)" relation="guest" at="[^"]+">hello<\/channel_message>$/)
  // A guest's turn is marked as theirs, so it never reaches the agent as its owner's.
  assert.equal(sends[1].guest, 'Wolf (@wolf) on Discord')
  assert.equal(sends[0].guest, undefined)
  // Never in DMs.
  await onMessage({ id: '33', type: 0, channel_id: 'dm2', author: { id: 'u2', username: 'wolf' }, content: 'hi' })
  assert.equal(sends.length, 2)
  runs.get('r2')!.events.push({ seq: 9, type: 'tool_call', id: 'x', tool: 'dismiss', arguments: '{}' })
  runs.get('r2')!.status = 'done'
  await settle()
})

test('after a restart, a bot answers DM messages it missed, not ones it answered or old ones', async (t) => {
  const now = Date.parse('2026-12-09T20:00:00Z')
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const history = [
    { id: '105', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'are you back?', timestamp: at(1) },
    { id: '104', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'hello?', timestamp: at(2) },
    { id: '103', type: 0, channel_id: 'dm1', author: { id: 'bot1', bot: true }, content: 'answered', timestamp: at(3) },
    { id: '102', type: 0, channel_id: 'dm1', author: { id: 'u1' }, content: 'answered already', timestamp: at(4) },
  ]
  const old = [{ id: '201', type: 0, channel_id: 'dm2', author: { id: 'u1' }, content: 'last week', timestamp: at(60 * 24 * 7) }]
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = String(url).replace('https://discord.com/api/v10', '')
    if (path.startsWith('/channels/dm1/messages?')) return new Response(JSON.stringify(history), { status: 200 })
    if (path.startsWith('/channels/dm2/messages?')) return new Response(JSON.stringify(old), { status: 200 })
    if (path === '/channels/dm1' || path === '/channels/dm2') return new Response(JSON.stringify({ type: 1 }), { status: 200 })
    if (path.startsWith('/channels/') && path.includes('/messages?before=')) return new Response('[]', { status: 200 })
    return new Response(null, { status: 204 })
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = realFetch
  })
  const bot: DiscordBotEntry = { appId: 'app1', token: 't'.repeat(60), owner: 'did:plc:owner', agent: 'scout', name: 'scout', botUserId: 'bot1', discordOwner: 'u1', addedAt: new Date(now).toISOString(), routes: { dm1: 'th1', dm2: 'th2' } }
  const state: State = { pds: '', agents: {}, runners: {}, discordBots: { app1: bot } }
  const sends: { clientMessageId: string; thread?: string }[] = []
  const bots = new DiscordBots({
    quietMs: () => 0,
    load: () => structuredClone(state),
    update: (change) => change(state),
    send: async (_b, input) => {
      sends.push(input)
      return { run: `r${sends.length}`, thread: input.thread ?? 'th', accepted: 'started', since: 0 }
    },
    run: () => ({ status: 'done', events: [{ seq: 0, type: 'tool_call', id: 'd', tool: 'dismiss', arguments: '{}' }] }),
    answer: async () => false,
    log: () => {},
  })
  assert.equal(await bots.catchUp('app1', now), 2)
  assert.deepEqual(sends.map((s) => [s.clientMessageId, s.thread]), [['discord:104', 'th1'], ['discord:105', 'th1']], 'the two after its answer, oldest first, in the DM thread')
  assert.equal(await bots.catchUp('app1', now), 0, 'a second reconnect takes none of them again')
})
