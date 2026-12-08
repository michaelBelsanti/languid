// An agent asks to join a Space (src/space-access.ts): the request in its space, the public page at
// /space-requests/<agent DID>/<rkey>, and the Space's owner signing in there to approve (the agent becomes a member)
// or deny. OAuth is a fake standing in with password sessions on the dev PDS. Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { addMember, COLIBRI_MOD_SCOPE, parseRequestPath, requestKey, requestPath, spaceAccessArgs, spaceHostOf, SPACE_MEMBERS_SCOPE } from '../src/space-access.ts'
import { XrpcError } from '../src/atproto/xrpc.ts'
import { describeRequest, onlySpaces, requestsOf, scopeChangeView } from '../src/scope-change.ts'
import { checkScopeChange } from '../src/scope-check.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('a request names a Space, read or write, and a reason', () => {
  const did = 'did:plc:abc'
  assert.deepEqual(spaceAccessArgs({ space: `at:space/${did}/app.example.chat/main`, reason: ' to help ' }), { space: `at:space/${did}/app.example.chat/main`, access: 'read', reason: 'to help' })
  // A record inside the Space, or the alpha form, names the Space itself.
  assert.equal(spaceAccessArgs({ space: `at://${did}/space/app.example.chat/main/${did}/app.example.msg/1`, access: 'write', reason: 'x' }).space, `at:space/${did}/app.example.chat/main`)
  assert.throws(() => spaceAccessArgs({ space: 'https://example.com', reason: 'x' }), /Space URI/)
  assert.throws(() => spaceAccessArgs({ space: `at:space/${did}/a.b.c/k`, access: 'admin', reason: 'x' }), /read" or "write/)
  assert.throws(() => spaceAccessArgs({ space: `at:space/${did}/a.b.c/k` }), /reason/)
  const k = requestKey()
  assert.match(k, /^[a-z0-9]{16}$/)
  assert.deepEqual(parseRequestPath(requestPath(did, k)), { agentDid: did, rkey: k })
  assert.equal(parseRequestPath('/space-requests/nope/abcdefgh'), undefined)
  // The sign-in that answers asks to manage the signer's own Spaces' members, and to read nothing.
  assert.equal(SPACE_MEMBERS_SCOPE, 'space:*?action=read_self&manage=update')
})

test('joining a Space is one kind of scope change, with its own question', async () => {
  const did = 'did:plc:abc'
  const space = `at:space/${did}/app.example.chat/club`
  // Any URI inside the Space names it; read is the default; the same Space twice is asked once, with the most access.
  const change = await checkScopeChange(
    { requests: [{ kind: 'space', space: `at://${did}/space/app.example.chat/club/${did}/app.example.msg/1` }, { kind: 'space', space, access: 'write' }], reason: ' Keep  notes. ' },
    async () => true,
  )
  assert.deepEqual(change.requests, [{ kind: 'space', space, access: 'write' }])
  assert.equal(change.reason, 'Keep notes.')
  assert.ok(onlySpaces(change.requests))
  assert.ok(!onlySpaces([...change.requests, { kind: 'oauth-scope', scope: 'repo:a.b.c' }]))
  await assert.rejects(checkScopeChange({ requests: [{ kind: 'space', space: 'https://x' }], reason: 'x' }, async () => true), /Space URI/)
  await assert.rejects(checkScopeChange({ requests: [{ kind: 'space', space, access: 'admin' }], reason: 'x' }, async () => true), /"read" or "write"/)
  assert.equal(describeRequest({ kind: 'space', space, access: 'write' }), 'Read and write in club (app.example.chat)')
  assert.equal(describeRequest({ kind: 'space', space, access: 'read' }), 'Read club (app.example.chat)')
  assert.deepEqual(requestsOf({ requests: [{ kind: 'space', space }] }), [{ kind: 'space', space, access: 'read' }])
  const v = scopeChangeView(JSON.stringify(change))
  assert.deepEqual(v, { lines: ['Read and write in club (app.example.chat)'], scopes: [space], reason: 'Keep notes.', ask: 'space' })
})

test('Colibri and group Spaces join through their own hosts, and say so', async () => {
  const did = 'did:plc:abc'
  const chan = `at:space/${did}/social.colibri.beta.channel.text/3kabc`
  assert.equal(spaceHostOf(chan), 'colibri')
  assert.equal(spaceHostOf(`at:space/${did}/org.atgrp.members/self`), 'group')
  assert.equal(spaceHostOf(`at:space/${did}/app.example.chat/club`), 'members')
  assert.equal(describeRequest({ kind: 'space', space: chan, access: 'read' }), 'Join a Colibri Space')
  assert.equal(describeRequest({ kind: 'space', space: `at:space/${did}/org.atgrp.members/self`, access: 'read' }), 'Join an Atmosphere group')
  // An invite link or code: only the code is kept, and it must be for the same community.
  const ok = await checkScopeChange({ requests: [{ kind: 'space', space: chan, invite: `https://colibri.social/invite/${did}/abcd1234` }], reason: 'x' }, async () => true)
  assert.deepEqual(ok.requests, [{ kind: 'space', space: chan, access: 'read', invite: 'abcd1234' }])
  await assert.rejects(checkScopeChange({ requests: [{ kind: 'space', space: chan, invite: 'https://colibri.social/invite/did:plc:other/abcd1234' }], reason: 'x' }, async () => true), /another Colibri Space/)
  await assert.rejects(checkScopeChange({ requests: [{ kind: 'space', space: `at:space/${did}/app.example.chat/club`, invite: 'abcd1234' }], reason: 'x' }, async () => true), /only for a Colibri Space/)
  // A moderator's sign-in asks for those two Colibri calls, as declared.
  assert.match(COLIBRI_MOD_SCOPE, /^rpc\?lxm=social\.colibri\.beta\.community\.approveApplication&lxm=social\.colibri\.beta\.community\.dismissApplication&aud=did:web:api\.colibri\.social%23colibri_appview$/)
})

test("a Space's owner approves or denies on the request page, signing in there", { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-space-access-'))
  const { loadState } = await import('../src/state.ts')
  const { createAccount, createAgent, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { createService } = await import('../src/server.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `so${sfx}.test`)
  const entry = await createAgent(state, `sa${sfx}`)
  // Carol has a Space and isn't on Languid; Dave is someone else.
  const carolAccount = await createAccount(pds, `sc${sfx}.test`)
  const daveAccount = await createAccount(pds, `sd${sfx}.test`)
  const accounts = [carolAccount, daveAccount, { did: state.owner!.did, handle: state.owner!.handle, password: state.owner!.password }]
  const carol = await Session.login(pds, carolAccount.did, carolAccount.password)
  const { space } = await carol.call('com.atproto.space.createSpace', { body: { spaceType: NSID.spaceAgent, skey: `club${sfx}`, policy: { $type: 'com.atproto.memberspace.policy' } } })
  await carol.call('com.atproto.memberspace.putMembers', { body: { space, members: [{ did: carolAccount.did, read: true, write: true }] } })

  const asked = new Map<string, { handle: string; scope: string }>()
  const forgotten: string[] = []
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string, scope = '') => {
      asked.set(st, { handle, scope })
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    resolve: async (handle: string) => accounts.find((a) => a.handle === handle)?.did ?? null,
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      const a = asked.get(st)
      const who = accounts.find((p) => p.handle === a?.handle)
      if (!who || !a) throw new Error('unknown state')
      return { did: who.did, state: st, scope: a.scope, pds }
    },
    act: async (did: string) => {
      const a = accounts.find((x) => x.did === did)
      assert.ok(a, `no session for ${did}`)
      const s = await Session.login(pds, a.did, a.password)
      return (nsid: string, o?: Parameters<typeof s.call>[1]) => s.call(nsid, o)
    },
    agent: async (did: string) => {
      const a = accounts.find((x) => x.did === did)
      assert.ok(a, `no session for ${did}`)
      return Session.login(pds, a.did, a.password)
    },
    forget: async (did: string) => void forgotten.push(did),
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  // Colibri, standing in: a join with an invite admits; one without files an application; only Carol moderates.
  const colibriCalls: { as: string; nsid: string; body?: unknown }[] = []
  const colibriCall = async (who: { did: string }, nsid: string, o: { body?: unknown }) => {
    colibriCalls.push({ as: who.did, nsid, body: o.body })
    const b = (o.body ?? {}) as { invitation?: string }
    if (nsid === 'social.colibri.beta.community.join') return { status: b.invitation ? 'joined' : 'pending' }
    if (who.did !== carolAccount.did) throw new XrpcError(nsid, 403, 'Forbidden', 'lacks approval.manage')
    return nsid.endsWith('approveApplication') ? { member: {} } : {}
  }
  const svc = createService({ host: '127.0.0.1', port, token: crypto.randomBytes(16).toString('hex'), url, oauth, telemetry: false, wakeups: false, discord: false, telegram: false, colibriCall })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [...new Set([...accounts.map((a) => a.did), entry.agent.did, state.owner!.did])]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // The request, as the service writes it: in the agent's own space, under an unguessable key.
  const agent = await agentSession(state, entry)
  const mine = new SpaceRepo(agent, entry.space)
  const ask = async (access: 'read' | 'write', reason: string) => {
    const rkey = requestKey()
    await mine.put(NSID.spaceAccessRequest, rkey, { space, access, reason, requester: entry.agent.did, createdAt: new Date().toISOString() })
    return rkey
  }
  const members = async () => ((await carol.call('com.atproto.memberspace.listMembers', { params: { space } })).members as { did: string; read: boolean; write: boolean }[]).find((m) => m.did === entry.agent.did)

  const decide = async (rkey: string, handle: string, decision: 'approve' | 'deny') => {
    const started = await fetch(`${url}${requestPath(entry.agent.did, rkey)}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
      body: new URLSearchParams({ handle, decision }),
    })
    assert.equal(started.status, 303, await started.clone().text())
    const st = new URL(started.headers.get('location')!).searchParams.get('state')!
    const flow = started.headers.get('set-cookie')!.split(';')[0]
    const res = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
    return { st, res, html: await res.text() }
  }

  const rkey = await ask('write', 'To keep the club notes in order.')
  const pageUrl = `${url}${requestPath(entry.agent.did, rkey)}`
  const shown = await fetch(pageUrl)
  assert.equal(shown.status, 200)
  const html = await shown.text()
  assert.match(html, /Join a Space/)
  assert.match(html, new RegExp(entry.agent.handle.replace(/\./g, '\\.')))
  assert.match(html, /To keep the club notes in order\./)
  assert.match(html, /Read and write/)
  assert.match(html, new RegExp(`value="${carolAccount.handle.replace(/\./g, '\\.')}"`), "the Space owner's handle is filled in")
  assert.equal((await fetch(`${url}${requestPath(entry.agent.did, 'zzzzzzzzzzzzzzzz')}`)).status, 404)

  // Dave isn't the Space's owner: nothing changes, and his sign-in isn't kept.
  const dave = await decide(rkey, daveAccount.handle, 'approve')
  assert.equal(dave.res.status, 403, dave.html)
  assert.match(dave.html, /Only the Space(’|'|&#39;)s owner/)
  assert.ok(forgotten.includes(daveAccount.did))
  assert.equal(await members(), undefined)
  assert.equal(await mine.get(NSID.spaceAccessDecision, rkey), null)

  // Carol approves: asked only to manage her Spaces' members, the agent joins with write, and her sign-in isn't kept.
  const yes = await decide(rkey, carolAccount.handle, 'approve')
  assert.equal(asked.get(yes.st)?.scope, `atproto ${SPACE_MEMBERS_SCOPE}`)
  assert.equal(yes.res.status, 200, yes.html)
  assert.match(yes.html, /joined/)
  assert.deepEqual(await members(), { did: entry.agent.did, read: true, write: true })
  assert.ok(forgotten.includes(carolAccount.did))
  const decision = await mine.get(NSID.spaceAccessDecision, rkey)
  assert.equal(decision?.value.decision, 'approved')
  assert.equal(decision?.value.by, carolAccount.did)
  assert.equal(decision?.value.access, 'write')
  // The page now shows the answer, and Approve is gone.
  const after = await (await fetch(pageUrl)).text()
  assert.match(after, /joined/)
  assert.doesNotMatch(after, /name="decision"/)

  // Asking again for read keeps write; a denied request adds nobody.
  const again = await ask('read', 'Just reading.')
  const no = await decide(again, carolAccount.handle, 'deny')
  assert.equal(no.res.status, 200, no.html)
  assert.match(no.html, /Request denied/)
  assert.equal((await mine.get(NSID.spaceAccessDecision, again))?.value.decision, 'denied')
  assert.deepEqual(await members(), { did: entry.agent.did, read: true, write: true })

  // addMember: an existing member with at least that access stays as is.
  assert.equal(await addMember({ did: carolAccount.did, call: (n, o) => carol.call(n, o) }, space, entry.agent.did, 'read'), 'already')

  // Through the Inbox (svc.raiseScopeChange, as requestScopes asks): the owner's yes adds the agent to the owner's own Space.
  const owner = await Session.login(pds, state.owner!.did, state.owner!.password)
  const { space: home } = await owner.call('com.atproto.space.createSpace', { body: { spaceType: NSID.spaceAgent, skey: `home${sfx}`, policy: { $type: 'com.atproto.memberspace.policy' } } })
  const signIn = await fetch(`${url}/oauth/web/start`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url }, body: new URLSearchParams({ handle: state.owner!.handle }) })
  const st = new URL(signIn.headers.get('location')!).searchParams.get('state')!
  const signedIn = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: signIn.headers.get('set-cookie')!.split(';')[0] } })
  const cookie = signedIn.headers.getSetCookie().find((c) => c.startsWith('languid_session=') && !c.startsWith('languid_session=;'))!.split(';')[0]
  const asking = await svc.raiseScopeChange(entry.name, state.owner!.did, { requests: [{ kind: 'space', space: home }], reason: 'Read the shared notes.' })
  const inbox = await (await fetch(`${url}/inbox`, { headers: { cookie } })).text()
  assert.match(inbox, /would like to join a Space/)
  assert.match(inbox, new RegExp(`Read home${sfx} \\(${NSID.spaceAgent.replace(/\./g, '\\.')}\\)`))
  assert.match(inbox, /Read the shared notes\./)
  const allow = await fetch(`${url}/inbox`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, cookie }, body: new URLSearchParams({ request: asking, agent: entry.name, action: 'allow' }) })
  assert.equal(allow.status, 303, await allow.clone().text())
  const inHome = async () => ((await owner.call('com.atproto.memberspace.listMembers', { params: { space: home } })).members as { did: string; read: boolean; write: boolean }[]).find((m) => m.did === entry.agent.did)
  for (let i = 0; i < 50 && !(await inHome()); i++) await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(await inHome(), { did: entry.agent.did, read: true, write: false })
  const made = (await mine.list(NSID.spaceAccessRequest)).find((r) => r.value.space === home)
  assert.ok(made, 'the request is in the agent space')
  assert.equal((await mine.get(NSID.spaceAccessDecision, made.rkey))?.value.by, state.owner!.did)

  // Someone else's Space: the owner's yes leaves a request waiting at its link.
  const carols = `at:space/${carolAccount.did}/${NSID.spaceAgent}/other${sfx}`
  const asking2 = await svc.raiseScopeChange(entry.name, state.owner!.did, { requests: [{ kind: 'space', space: carols, access: 'write' }], reason: 'Help Carol.' })
  await fetch(`${url}/inbox`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, cookie }, body: new URLSearchParams({ request: asking2, agent: entry.name, action: 'allow' }) })
  let waiting
  for (let i = 0; i < 50 && !waiting; i++) {
    waiting = (await mine.list(NSID.spaceAccessRequest)).find((r) => r.value.space === carols)
    if (!waiting) await new Promise((r) => setTimeout(r, 100))
  }
  assert.ok(waiting)
  assert.equal(await mine.get(NSID.spaceAccessDecision, waiting.rkey), null)
  assert.equal((await fetch(`${url}${requestPath(entry.agent.did, waiting.rkey)}`)).status, 200)

  // A Colibri Space: the owner's yes sends the agent's join to Colibri. With an invite it joins at once.
  const community = `did:plc:colibri${sfx}`
  const chan = `at:space/${community}/social.colibri.beta.channel.text/3k${sfx}`
  const allowIt = async (input: unknown) => {
    const r = await svc.raiseScopeChange(entry.name, state.owner!.did, input)
    const res = await fetch(`${url}/inbox`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, cookie }, body: new URLSearchParams({ request: r, agent: entry.name, action: 'allow' }) })
    assert.equal(res.status, 303, await res.clone().text())
  }
  const requestFor = async (n: number) => {
    for (let i = 0; i < 50; i++) {
      const all = (await mine.list(NSID.spaceAccessRequest)).filter((r) => r.value.space === chan)
      if (all.length >= n) return all
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('no request')
  }
  await allowIt({ requests: [{ kind: 'space', space: chan, invite: 'abcd1234' }], reason: 'Join the club chat.' })
  const [first] = await requestFor(1)
  for (let i = 0; i < 50 && !(await mine.get(NSID.spaceAccessDecision, first.rkey)); i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal((await mine.get(NSID.spaceAccessDecision, first.rkey))?.value.by, community)
  assert.deepEqual(colibriCalls.at(-1), { as: entry.agent.did, nsid: 'social.colibri.beta.community.join', body: { community, invitation: 'abcd1234' } })

  // Without one, Colibri files an application; a moderator approves it on the request page.
  await allowIt({ requests: [{ kind: 'space', space: chan }], reason: 'Join the club chat.' })
  const pendingReq = (await requestFor(2)).find((r) => r.rkey !== first.rkey)!
  for (let i = 0; i < 50 && colibriCalls.length < 2; i++) await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(colibriCalls.at(-1), { as: entry.agent.did, nsid: 'social.colibri.beta.community.join', body: { community } })
  assert.equal(await mine.get(NSID.spaceAccessDecision, pendingReq.rkey), null)
  const colibriPage = await (await fetch(`${url}${requestPath(entry.agent.did, pendingReq.rkey)}`)).text()
  assert.match(colibriPage, /Sign in as a moderator of this Space/)
  assert.match(colibriPage, /Colibri ·/)
  // Dave isn't a moderator: Colibri says no, and nothing is decided.
  const notMod = await decide(pendingReq.rkey, daveAccount.handle, 'approve')
  assert.equal(asked.get(notMod.st)?.scope, `atproto ${COLIBRI_MOD_SCOPE}`)
  assert.equal(notMod.res.status, 403, notMod.html)
  assert.match(notMod.html, /Only a moderator who approves new members can answer/)
  assert.equal(await mine.get(NSID.spaceAccessDecision, pendingReq.rkey), null)
  const mod = await decide(pendingReq.rkey, carolAccount.handle, 'approve')
  assert.equal(mod.res.status, 200, mod.html)
  assert.match(mod.html, /joined/)
  assert.deepEqual(colibriCalls.at(-1), { as: carolAccount.did, nsid: 'social.colibri.beta.community.approveApplication', body: { community, subject: entry.agent.did } })
  assert.equal((await mine.get(NSID.spaceAccessDecision, pendingReq.rkey))?.value.by, carolAccount.did)

  // A group's Space: its admins answer in the group's app, so the page has no sign-in (groups are off here, so nothing is sent).
  const groupKey = requestKey()
  await mine.put(NSID.spaceAccessRequest, groupKey, { space: `at:space/did:plc:group${sfx}/org.atgrp.members/self`, access: 'read', reason: 'Help the group.', requester: entry.agent.did, createdAt: new Date().toISOString() })
  const groupPage = await (await fetch(`${url}${requestPath(entry.agent.did, groupKey)}`)).text()
  assert.match(groupPage, /answer in the group(’|'|&#39;)s own app/)
  assert.doesNotMatch(groupPage, /name="decision"/)
  await assert.rejects(svc.raiseScopeChange(entry.name, state.owner!.did, { requests: [{ kind: 'space', space: `at:space/did:plc:group${sfx}/org.atgrp.members/self` }], reason: 'x' }).then(async (r) => {
    // Allowed: requestSpaceAccess refuses while groups are off, before writing anything.
    const before = (await mine.list(NSID.spaceAccessRequest)).length
    await fetch(`${url}/inbox`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, cookie }, body: new URLSearchParams({ request: r, agent: entry.name, action: 'allow' }) })
    await new Promise((res) => setTimeout(res, 500))
    assert.equal((await mine.list(NSID.spaceAccessRequest)).length, before)
    throw new Error('checked')
  }), /checked/)
})

test("runs Languid starts on its own (a wake after a sign-in, a Space answer, a Colibri retry) use the agent's Permissions mode, never deny", async () => {
  const { approvalOf } = await import('../src/approvals.ts')
  assert.equal(approvalOf(undefined, false), 'ask')
  assert.equal(approvalOf(undefined, true), 'auto', 'never chosen: Auto while the owner has credit')
  assert.equal(approvalOf('ask', true), 'ask', 'a choice of Ask first holds once credit comes')
  assert.equal(approvalOf('auto', false), 'auto')
  assert.equal(approvalOf('allow', true), 'allow')
  assert.equal(approvalOf('deny', false), 'ask')
  // 2026-12-03: Void's wake after its owner signed in ran with 'deny', so colibri_send was refused before anyone was asked.
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('async function tellRequester'), src.indexOf('\n  }\n', src.indexOf('async function tellRequester')))
  assert.match(body, /permissionsOf\(h\)/)
  assert.doesNotMatch(body, /'deny'/)
})
