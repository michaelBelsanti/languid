// Settings → Apps → Delvetown (src/routes/bluesky.ts): agents that joined Delve, with which notifications wake them
// there and what they may do there, as on Bluesky's page; and a Network routine on Delvetown posts skipping a post the
// Delvetown wakes already answer (src/network-listen.ts postNotification), so one reply starts one run.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { postNotification, type SocketLike } from '../src/network-listen.ts'
import { skipWithoutStack } from './stack.ts'
import { waitFor } from './wait.ts'

const AGENT = 'did:plc:agentdelve'
const now = () => new Date().toISOString()

test('the notification a post makes for an agent: reply, quote, mention, or none', () => {
  const post = (x: Record<string, unknown>) => ({ $type: 'town.delve.feed.post', text: 'hi', createdAt: now(), ...x })
  const mine = `at://${AGENT}/town.delve.feed.post/3abc`
  assert.equal(postNotification(post({ reply: { parent: { uri: mine, cid: 'c' }, root: { uri: mine, cid: 'c' } } }), AGENT), 'reply')
  assert.equal(postNotification(post({ embed: { $type: 'town.delve.embed.record', record: { uri: mine, cid: 'c' } } }), AGENT), 'quote')
  assert.equal(postNotification(post({ embed: { $type: 'town.delve.embed.recordWithMedia', record: { record: { uri: mine, cid: 'c' } } } }), AGENT), 'quote')
  assert.equal(postNotification(post({ facets: [{ features: [{ $type: 'town.delve.richtext.facet#mention', did: AGENT }] }] }), AGENT), 'mention')
  // Deeper in a thread (the root is the agent's, the parent someone else's): no notification for the agent.
  assert.equal(postNotification(post({ reply: { parent: { uri: 'at://did:plc:x/town.delve.feed.post/1', cid: 'c' }, root: { uri: mine, cid: 'c' } } }), AGENT), undefined)
  assert.equal(postNotification('not a record', AGENT), undefined)
})

test('a Delvetown record goes to the public repo, where Delvetown reads it, and Post and reply: Always covers it', async () => {
  // spelunker's reply to Cameron (2026-12-16): createRecord of a town.delve.feed.post with no repo went to its private space,
  // asked for approval (the Always rule is for the public repo), and never showed on Delvetown.
  const { writesSelf } = await import('../src/methods.ts')
  const { DELVE_ABILITIES, setAbility } = await import('../src/abilities.ts')
  const { decide, DEFAULT_POLICY, parsePolicy } = await import('../src/policy.ts')
  assert.equal(writesSelf({ collection: 'town.delve.feed.post' }), false)
  assert.equal(writesSelf({ repo: 'self', collection: 'town.delve.feed.like' }), false)
  assert.equal(writesSelf({ collection: 'app.bsky.feed.post' }), false)
  // Anything else stays private unless the agent names its repo.
  assert.equal(writesSelf({ collection: 'org.example.note' }), true)
  const always = { rules: setAbility(parsePolicy(DEFAULT_POLICY).rules, DELVE_ABILITIES[0], 'always') }
  const req = { method: 'com.atproto.repo.createRecord', collection: 'town.delve.feed.post', repo: writesSelf({ collection: 'town.delve.feed.post' }) ? 'self' : 'network', write: true }
  assert.equal(decide(always as never, req as never).effect, 'allow')
  assert.equal(decide(parsePolicy(DEFAULT_POLICY) as never, req as never).effect, 'approve')
})

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('Delvetown on the agent’s Apps: its wakes and abilities, and a Network routine skips what the wakes answer', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-delvetown-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { connection } = await import('../src/connections.ts')
  const { xrpcRule } = await import('../src/policy.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  let state = loadState()
  await ensureOwner(state, `dt${sfx}.test`)
  const entry = await createAgent(state, `d${sfx}`)
  // A second agent: the page shows one at a time, never a list of every agent.
  const other = await createAgent(loadState(), `e${sfx}`)
  state = loadState()
  const ownerWeb = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  saveState({ ...state, sessions: { ...state.sessions, [hashToken(ownerWeb)]: { handle: state.owner!.handle, did: state.owner!.did, kind: 'web', createdAt: now(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } } } as never)
  state = loadState()

  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  faux.setResponses(Array.from({ length: 5 }, () => fauxAssistantMessage([fauxText('Done.')])))
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => undefined }
  const token = crypto.randomBytes(16).toString('hex')
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })
  const url = `http://127.0.0.1:${port}`
  let onMessage: ((ev: { data?: unknown }) => void) | undefined
  let member: boolean | undefined = false
  const socket = (): SocketLike => ({ readyState: 1, close: () => undefined, addEventListener: (type, fn) => void (type === 'message' && (onMessage = fn)) })
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, wakeups: false, log: () => undefined, networkSocket: socket, delveMember: async () => member } as never)
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, other.agent.did, ...Object.values(state.authorities ?? {}).map((x) => x.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)

  const cookie = { cookie: `languid_session=${ownerWeb}` }
  const delvePage = async () => (await fetch(`${url}/agents/${entry.agent.handle}/apps/delvetown`, { headers: { ...cookie, accept: 'text/html' } })).text()
  const appsPage = async () => (await fetch(`${url}/agents/${entry.agent.handle}/apps`, { headers: { ...cookie, accept: 'text/html' } })).text()
  const back = `/agents/${entry.agent.handle}/apps/delvetown`.replace(/\./g, '\\.').replace(/\//g, '\\/')
  // Not joined: the agent's page has the invite form, no settings, and a change for the agent is refused.
  let html = await delvePage()
  assert.match(html, new RegExp(`<input type="hidden" name="action" value="mcp-connection"><input type="hidden" name="id" value="delve"><input type="hidden" name="to" value="${back}"><input name="invite" placeholder="Invite code"[^>]*><button>Join</button>`))
  assert.doesNotMatch(html, /wakes on replies/)
  // The agent's Apps: Delvetown is always a row, opening its page.
  assert.match(await appsPage(), /href="\/agents\/[^"]+\/apps\/delvetown"[\s\S]*?Delvetown<\/span><span class="k-sub">Join</)
  const post = (body: Record<string, string>) => fetch(`${url}/settings/apps/delvetown`, { method: 'POST', redirect: 'manual', headers: { ...cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ agent: entry.name, ...body }) })
  assert.equal((await post({ wake: 'quote', value: 'off' })).status, 404)

  // In Delvetown already (joined in the browser), not connected here: the row says so, and the page offers Connect, no invite.
  member = true
  assert.match(await appsPage(), /Delvetown<\/span><span class="k-sub">Joined · Connect</)
  html = await delvePage()
  assert.match(html, new RegExp(`>Joined</h2>[^]*<input type="hidden" name="id" value="delve"><input type="hidden" name="to" value="${back}"><button>Connect</button>`))
  assert.doesNotMatch(html, /name="invite"/)

  // Connected: Delve's read rules, as connecting adds them.
  const c = connection('delve')!
  await client.setPolicy({ rules: c.reads!.map((n) => xrpcRule(n, 'allow')) } as never)
  html = await delvePage()
  assert.match(html, />Wakes on<\/h2>/)
  assert.match(html, /aria-checked="true" aria-label="[^"]+ wakes on quotes"/)
  assert.match(html, /Post and reply[\s\S]*Like[\s\S]*Repost[\s\S]*Follow/)
  assert.match(html, /Disconnect/)
  // A wake off: saved in the sealed config, the others stay on, and the listener reads the agent's notifications.
  const saved = await post({ wake: 'quote', value: 'off' })
  assert.equal(saved.status, 303)
  assert.match(saved.headers.get('location') ?? '', new RegExp(`^/agents/[^/]+/apps/delvetown\\?done=`))
  assert.equal(loadState().agents[entry.name].delve?.listen, true)
  html = await delvePage()
  assert.match(html, /aria-checked="false" aria-label="[^"]+ wakes on quotes"/)
  assert.match(html, /aria-checked="true" aria-label="[^"]+ wakes on replies"/)
  // An ability: a policy rule, as Bluesky's rows write theirs.
  assert.equal((await post({ ability: 'delve-post', choice: 'always' })).status, 303)
  assert.match(await delvePage(), /<option value="always" selected>Always<\/option>/)
  // The agent's Apps links its Delvetown row here, with what wakes it; the old address moves here.
  const apps = await (await fetch(`${url}/agents/${entry.agent.handle}/apps`, { headers: { ...cookie, accept: 'text/html' } })).text()
  assert.match(apps, /href="\/agents\/[^"]+\/apps\/delvetown"[\s\S]*?Wakes on mentions and replies · Posts without asking/)
  const old = await fetch(`${url}/settings/apps/delvetown?agent=${entry.name}`, { redirect: 'manual', headers: { ...cookie, accept: 'text/html' } })
  assert.equal(old.status, 301)
  assert.match(old.headers.get('location') ?? '', /\/apps\/delvetown$/)
  // Every wake off: nothing to listen for.
  for (const r of ['mention', 'reply']) assert.equal((await post({ wake: r, value: 'off' })).status, 303)
  assert.equal(loadState().agents[entry.name].delve?.listen, undefined)
  for (const r of ['mention', 'reply']) assert.equal((await post({ wake: r, value: 'on' })).status, 303)
  assert.equal(loadState().agents[entry.name].delve?.listen, true)

  // A fleet file's delvetown: true connects an agent that joined already; one that hasn't is refused, naming it.
  assert.deepEqual((await client.applyAgent({ name: other.name, delvetown: true }, true)).changes, ['connect Delvetown'])
  assert.deepEqual((await client.applyAgent({ name: other.name, delvetown: 'no' }, true)).changes, [])
  await assert.rejects(client.applyAgent({ name: other.name, delvetown: true }), /isn’t in Delvetown yet/)
  assert.deepEqual((await client.applyAgent({ name: entry.name, delvetown: true })).changes, [], 'connected already: nothing to do')

  // A Network routine on Delvetown posts naming the agent: the reply (which the Delvetown wakes answer) starts no
  // run of its own; the quote (quotes are off there) does.
  const watch = await client.createRoutine({ name: 'Delvetown', goal: 'Answer.', trigger: { type: 'networkRecord', collection: 'town.delve.feed.post', mentions: true } })
  await waitFor(() => onMessage, { label: 'the listener connects' })
  const mineUri = `at://${entry.agent.did}/town.delve.feed.post/3abc`
  const send = (record: Record<string, unknown>, n: number) =>
    onMessage!({ data: JSON.stringify({ did: 'did:plc:someone', time_us: Date.now() * 1000 + n, kind: 'commit', commit: { operation: 'create', collection: 'town.delve.feed.post', rkey: `3net${n}`, cid: `bafynet${n}`, record: { $type: 'town.delve.feed.post', text: 'hi', createdAt: now(), ...record } } }) })
  send({ reply: { parent: { uri: mineUri, cid: 'c' }, root: { uri: mineUri, cid: 'c' } } }, 1)
  send({ embed: { $type: 'town.delve.embed.record', record: { uri: mineUri, cid: 'c' } } }, 2)
  const fired = await waitFor(async () => {
    await svc.networkListener.work()
    const w = (await client.listWakeups()).wakeups.filter((x) => x.value.source.uri === watch.machine.uri)
    return w.length ? w : undefined
  }, { label: 'the quote fires the routine' })
  await svc.networkListener.work()
  assert.equal(fired.length, 1)
  assert.match(fired[0].value.prompt, /3net2/)
  // The reply woke the agent through Delvetown's own path, from Jetstream: a thread of its own, the post in its turn.
  const thread = await waitFor(async () => (await client.listThreads()).find((t) => t.title?.startsWith('Delvetown: @')), { label: 'the reply wakes the agent in a Delvetown thread' })
  assert.ok(thread)
})
