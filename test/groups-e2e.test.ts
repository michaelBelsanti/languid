// Languid in Groups, end to end (src/groups-service.ts): a real group host (github.com/bluesky-social/group-host)
// and a Spaces beta PDS that can reach it and this machine. The test plays the group's admin and a member; the
// agent's model is scripted. It covers an invite reaching the Inbox, joining, the role and spaces, a mention
// reaching the coordinator, a task thread and its card, the owner approving the post, and leaving.
//
// Needs LANGUID_GROUP_HOST (the host's URL) and LANGUID_PDS pointing at a PDS that can call the host and this
// machine; the dev stack's PDS sits on a bridged network and can't. docs/context/runbook.md#groups says how to
// start both. Skipped otherwise.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const host = process.env.LANGUID_GROUP_HOST
const skip = host ? false : 'set LANGUID_GROUP_HOST to a group host (and LANGUID_PDS to a PDS it can reach)'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

async function eventually<T>(what: string, check: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const until = Date.now() + ms
  let last: unknown
  while (Date.now() < until) {
    try {
      const v = await check()
      if (v) return v
    } catch (e) {
      last = e
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last instanceof Error ? last.message : last}` : ''}`)
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
type Call = (nsid: string, opts?: { params?: Record<string, unknown>; body?: unknown }) => Promise<{ token: string }>
/** A JSON answer, read loosely. */
type Answer = Record<string, unknown> & { error?: string; message?: string; accessJwt?: string }

/** Act as the group at its host: a group token for one space (getGroupAuth: the admin's service auth and a DPoP key), then DPoP-bound calls. */
async function asGroup(hostUrl: string, hostDid: string, adminCall: Call, group: string, space: string) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' })
  let nonce: string | undefined
  const proof = (method: string, url: string, token?: string) => {
    const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } }
    const payload = { jti: crypto.randomUUID(), htm: method, htu: url, iat: Math.floor(Date.now() / 1000), ...(nonce ? { nonce } : {}), ...(token ? { ath: b64(crypto.createHash('sha256').update(token).digest()) } : {}) }
    const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(payload))}`
    return `${input}.${b64(crypto.sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }))}`
  }
  const send = async (nsid: string, body: unknown, auth: (url: string) => Record<string, string>) => {
    const url = `${hostUrl}/xrpc/${nsid}`
    for (let i = 0; ; i++) {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(url) }, body: JSON.stringify(body) })
      const n = res.headers.get('dpop-nonce')
      const data = (await res.json().catch(() => ({}))) as Answer
      if (n) nonce = n
      if (!res.ok && data.error === 'use_dpop_nonce' && i === 0) continue
      if (!res.ok) throw new Error(`${nsid}: ${res.status} ${data.error} ${data.message}`)
      return data
    }
  }
  const lxm = 'org.atgrp.internal.getGroupAuth'
  const accessJwt = await (async () => {
    for (let i = 0; i < 2; i++) {
      const { token } = await adminCall('com.atproto.server.getServiceAuth', { params: { aud: hostDid, lxm } })
      try {
        return (await send(lxm, { group, space }, (url) => ({ authorization: `Bearer ${token}`, dpop: proof('POST', url) }))).accessJwt as string
      } catch (e) {
        if (i === 1 || !/use_dpop_nonce|nonce/.test(String(e))) throw e
      }
    }
    throw new Error('no group token')
  })()
  return (nsid: string, body: Record<string, unknown>) => send(nsid, body, (url) => ({ authorization: `DPoP ${accessJwt}`, dpop: proof('POST', url, accessJwt) }))
}

test('an agent in a group: invite, join, mention, task and card, approved post, leave', { skip, timeout: 300_000 }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-groups-'))
  process.env.LANGUID_GROUPS = '1'
  process.env.LANGUID_GROUP_HOSTS = host!
  const { loadState } = await import('../src/state.ts')
  const { createAgent, createAccount, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { Session, xrpc } = await import('../src/atproto/xrpc.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { detectSpaceUriForm, formatSpaceUri } = await import('../src/space-uri.ts')
  const { GROUP_NSID } = await import('../src/groups.ts')
  assert.equal(await detectSpaceUriForm(pds), 'new', 'the PDS speaks the Spaces beta')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `go${sfx}.test`)
  const agent = await createAgent(state, `g${sfx}`)
  const founderAcct = await createAccount(pds, `gf${sfx}.test`)
  const memberAcct = await createAccount(pds, `gm${sfx}.test`)
  t.after(async () => {
    for (const did of [agent.agent.did, founderAcct.did, memberAcct.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const founder = await Session.login(pds, founderAcct.handle, founderAcct.password)
  const member = await Session.login(pds, memberAcct.handle, memberAcct.password)
  const described = await xrpc(host!, 'com.atproto.server.describeServer')
  const hostDid = described.did as string
  const serviceAuth = async (s: InstanceType<typeof Session>, nsid: string, body: unknown) => {
    const { token } = await s.call('com.atproto.server.getServiceAuth', { params: { aud: hostDid, lxm: nsid } })
    return xrpc(host!, nsid, { headers: { authorization: `Bearer ${token}` }, body })
  }

  // The group: approval to join, an agent role (marked a bot), a chat space everyone reads and writes, a docs space the agent only reads.
  const made = await serviceAuth(founder, 'org.atgrp.internal.createGroup', { handle: `t${sfx}${described.availableUserDomains[0]}`, displayName: `Builders ${sfx}`, joinPolicy: 'approval' })
  const group = made.did as string
  const membersSpace = made.members as string
  const founderCall: Call = (nsid, opts) => founder.call(nsid, opts)
  await (await asGroup(host!, hostDid, founderCall, group, membersSpace))('com.atproto.space.putRecord', { space: membersSpace, repo: group, collection: 'org.atgrp.role', rkey: 'agent', record: { $type: 'org.atgrp.role', displayName: 'Agent', bot: true, permissions: [], canAssign: [] } })
  const chat = formatSpaceUri({ spaceDid: group, spaceType: 'app.example.chat', skey: 'main' }, 'new')
  const docs = formatSpaceUri({ spaceDid: group, spaceType: 'app.example.docs', skey: 'self' }, 'new')
  await (await asGroup(host!, hostDid, founderCall, group, chat))('com.atproto.space.createSpace', { spaceType: 'app.example.chat', skey: 'main', policy: { $type: 'org.atgrp.policy', grants: [{ role: 'admin', read: true, write: true }, { role: 'member', read: true, write: true }, { role: 'agent', read: true, write: true }] } })
  await (await asGroup(host!, hostDid, founderCall, group, docs))('com.atproto.space.createSpace', { spaceType: 'app.example.docs', skey: 'self', policy: { $type: 'org.atgrp.policy', grants: [{ role: 'admin', read: true, write: true }, { role: 'agent', read: true }] } })

  // The service, with groups on, telling hosts to notify it here.
  const faux = fauxProvider({ tokensPerSecond: 1000 })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  // A PDS's fetch refuses IP addresses: hosts reach this service by name.
  process.env.LANGUID_GROUPS_NOTIFY_URL = `http://localhost:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => undefined }
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, discord: false, ...(process.env.LANGUID_TEST_LOG ? { log: (l: string) => console.log(`# ${l}`) } : {}) } as unknown as Parameters<typeof createService>[0])
  await svc.listen()
  t.after(() => svc.close())
  const client = new LanguidClient(url, token, agent.name)
  await client.setModel(faux.provider.id, faux.getModel().id)

  // ---- the invite: the group writes it into the agent's inbox; the host tells the agent's PDS, which tells Languid ----
  assert.deepEqual((await client.listGroups()).groups, [], 'no groups yet (and the inbox is made)')
  const inbox = formatSpaceUri({ spaceDid: agent.agent.did, spaceType: 'org.atgrp.inbox', skey: 'self' }, 'new')
  await (await asGroup(host!, hostDid, founderCall, group, inbox))('com.atproto.space.createRecord', { space: inbox, repo: group, collection: 'org.atgrp.invite', record: { $type: 'org.atgrp.invite', message: 'Come help us keep the threads tidy.', createdAt: new Date().toISOString() } })
  const invited = await eventually('the invite in the agent’s list', async () => (await client.listGroups()).invites.find((i) => i.did === group))
  assert.match(invited.handle, new RegExp(`^t${sfx}`))

  // ---- joining redeems the invite; an admin gives the agent the agent role ----
  const joined = await client.joinGroup(group)
  assert.equal(joined.status, 'admitted', 'an invite admits under an approval policy')
  assert.equal((await client.listGroups()).invites.length, 0, 'the invite is gone once redeemed')
  await (await asGroup(host!, hostDid, founderCall, group, membersSpace))('com.atproto.space.putRecord', { space: membersSpace, repo: group, collection: 'org.atgrp.membership', rkey: agent.agent.did, record: { $type: 'org.atgrp.membership', roles: ['member', 'agent'], createdAt: new Date().toISOString() } })
  const seen = await eventually('the agent role and spaces', async () => {
    const res = await fetch(`${url}/xrpc/ai.languid.group.getGroup?agent=${agent.name}&group=${group}`, { headers: { authorization: `Bearer ${token}` } })
    const g = (await res.json()).group
    return g?.roles.includes('agent') && g.spaces.length === 2 && g
  })
  assert.deepEqual((seen.spaces as { name: string; read: boolean; write: boolean }[]).map((s) => [s.name, s.read, s.write]).sort(), [['chat/main', true, true], ['docs', true, false]])
  assert.equal(seen.mainSpace, chat, 'the main space is the one the agent reads and writes')

  // ---- a member mentions the agent in the chat space ----
  const memberCall: Call = (nsid, opts) => member.call(nsid, opts)
  void memberCall
  await serviceAuth(member, 'org.atgrp.requestJoin', { group })
  await (await asGroup(host!, hostDid, founderCall, group, membersSpace))('com.atproto.space.putRecord', { space: membersSpace, repo: group, collection: 'org.atgrp.membership', rkey: member.did, record: { $type: 'org.atgrp.membership', roles: ['member'], createdAt: new Date().toISOString() } })
  // The first message only marks where the agent came in; then the mention.
  await new SpaceRepo(member, chat).create('app.example.chat.message', { text: 'hello all', createdAt: new Date().toISOString() })
  await new Promise((r) => setTimeout(r, 1500))

  type Msg = { role: string; content?: string | { text?: string }[] }
  const brain = (ctx: { messages: Msg[] }) => {
    const msgs = ctx.messages.filter((m) => m.role !== 'system')
    const text = (m: Msg | undefined) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((c) => c.text ?? '').join('\n'))
    const all = msgs.map(text).join('\n')
    const last = msgs.at(-1)
    if (all.includes('This is a request from')) {
      if (last?.role === 'toolResult') return fauxAssistantMessage([fauxText('Found 7 open questions; 3 have no owner.')])
      return fauxAssistantMessage([fauxToolCall('group_progress', { call_intention: 'Show progress', steps: [{ text: 'Read the notes', done: true }, { text: 'List the questions', done: false }] })], { stopReason: 'toolUse' })
    }
    if (last?.role === 'toolResult') return fauxAssistantMessage([fauxText('Done.')])
    const finished = /Task ([a-z0-9]+) \("[^"]*"\) finished/.exec(text(last))
    if (finished) return fauxAssistantMessage([fauxToolCall('group_post', { call_intention: 'Post the result', text: 'The open questions are ready: 7, 3 without an owner.', resultOf: finished[1] })], { stopReason: 'toolUse' })
    const m = /<group_message [^>]*uri="([^"]+)"[^>]*author="([^"]+)"/.exec(text(last))
    if (m) return fauxAssistantMessage([fauxToolCall('group_task', { call_intention: 'Open a thread', request: m[1], requester: m[2], title: 'Collect open questions', prompt: 'Collect the open questions from the last call.' })], { stopReason: 'toolUse' })
    return fauxAssistantMessage([fauxText('Nothing for me.')])
  }
  faux.setResponses(Array(50).fill(brain))
  const mention = await new SpaceRepo(member, chat).create('app.example.chat.message', { text: `@${agent.agent.handle} can you pull together the open questions from last week?`, createdAt: new Date().toISOString() })

  // ---- the coordinator opens a task; its card shows in the chat space ----
  const session = await agentSession(loadState(), agent)
  const cards = () => new SpaceRepo(session, chat).list(GROUP_NSID.thread)
  const card = await eventually('a card for the request', async () => (await cards()).find((c) => c.value.request === mention.uri), 60_000)
  assert.equal(card.value.requester, member.did)
  assert.equal(card.value.title, 'Collect open questions')

  // ---- the task finishes; the coordinator's post waits for the owner, who allows it ----
  const ask = await eventually('the post asking the owner', async () => (await client.listApprovals()).find((a) => a.tool === 'group_post'), 60_000)
  const done = await eventually('the card done', async () => (await cards()).find((c) => c.rkey === card.rkey && c.value.state === 'done'), 30_000)
  assert.deepEqual(done.value.checklist, [{ text: 'Read the notes', done: true }, { text: 'List the questions', done: false }])
  await client.answerApproval(ask.uri, true)
  const posted = await eventually('the post in the chat space', async () => (await new SpaceRepo(session, chat).list()).find((r) => r.collection === 'app.example.chat.message'))
  assert.match(posted.value.text, /open questions are ready/)
  const linked = await eventually('the card linking the result', async () => (await cards()).find((c) => c.rkey === card.rkey && c.value.result === posted.uri))
  assert.ok(linked)
  // Members see the agent's post through the host, as any member's.
  const { token: memberToken } = await member.call('com.atproto.server.getServiceAuth', { params: { aud: hostDid, lxm: 'org.atgrp.internal.listSpaceRecords' } })
  const listed = await xrpc(host!, 'org.atgrp.internal.listSpaceRecords', { params: { group, space: chat, limit: 20 }, headers: { authorization: `Bearer ${memberToken}` } })
  assert.ok((listed.records as { uri: string }[]).some((r) => r.uri === posted.uri), 'the host indexed the agent’s post')

  // ---- leaving purges what Languid kept ----
  const left = await client.leaveGroup(group)
  assert.equal(left.withdrawn, false)
  assert.deepEqual((await client.listGroups()).groups, [])
  const notes = formatSpaceUri({ spaceDid: agent.agent.did, spaceType: GROUP_NSID.notesSpace, skey: group }, 'new')
  await assert.rejects(session.call('com.atproto.space.getSpace', { params: { space: notes } }), /SpaceNotFound/, 'the notes space is deleted')
  const index = JSON.parse(fs.readFileSync(path.join(process.env.LANGUID_HOME!, 'groups.json'), 'utf8'))
  assert.equal(index[agent.agent.did]?.groups?.[group], undefined, 'the pointer index forgot the group')
})
