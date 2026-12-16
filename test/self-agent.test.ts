// Open sign-in and self agents: any atproto account may sign in on the web (LANGUID_OPEN_SIGNIN=1); one
// whose PDS has no Spaces is told so and kept nothing of; one that runs itself as an agent becomes an
// agent whose DID is its own, written through its OAuth sign-in (a fake, standing in with a password
// session on the dev PDS). Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('self-agent scope asks for what an agent writes, and spots a PDS without Spaces', async () => {
  const { OAUTH_SCOPE, SELF_AGENT_SCOPE, CLIENT_SCOPE, TELEMETRY_SPACE_SCOPE, grantsSpaces, grantsSelfAgent, clientMetadata } = await import('../src/oauth.ts')
  assert.ok(SELF_AGENT_SCOPE.startsWith(`${OAUTH_SCOPE} `), 'everything an owner grants, and more')
  assert.ok(SELF_AGENT_SCOPE.includes('space:ai.languid.space.agent?action=read_self&action=create&action=update&action=delete'))
  // A linked account writes in its owner's agent space: another authority than its own.
  assert.ok(SELF_AGENT_SCOPE.split(' ').includes('space:ai.languid.space.agent?authority=*&action=read_self&action=create&action=update&action=delete'))
  assert.equal(clientMetadata('https://languid.ai', false).scope, CLIENT_SCOPE)
  assert.ok(CLIENT_SCOPE.includes(SELF_AGENT_SCOPE) && CLIENT_SCOPE.includes(TELEMETRY_SPACE_SCOPE))
  // bsky.social (2026-11-30) granted only what it knows: the space: permissions dropped.
  assert.equal(grantsSpaces('atproto repo:ai.languid.owner.profile?action=delete'), false)
  assert.equal(grantsSpaces(OAUTH_SCOPE), true)
  assert.equal(grantsSelfAgent(OAUTH_SCOPE), false)
  assert.equal(grantsSelfAgent(SELF_AGENT_SCOPE), true)
  // The Spaces beta writes a bare space: grant back with the collections its type declares.
  const expanded = (scope: string) => scope.replace(`space:${'ai.languid.space.agent'}?action=read_self&action=create`, 'space:ai.languid.space.agent?collection=ai.languid.memory.block&collection=ai.languid.tool.approval&action=read_self&action=create')
  assert.notEqual(expanded(SELF_AGENT_SCOPE), SELF_AGENT_SCOPE)
  assert.equal(grantsSelfAgent(expanded(SELF_AGENT_SCOPE)), true)
  assert.equal(grantsSelfAgent(expanded(OAUTH_SCOPE)), false, 'the owner grant stays an owner grant')
  const { welcomePage } = await import('../src/web.ts')
  // On the welcome page, their own account is one of the Account choices, posted with the same form.
  assert.match(String(welcomePage({ name: '', selfHandle: 'cameron.stream' }).body), /<input type="radio" name="where" value="self" checked><span class="ring" aria-hidden="true"><\/span><b>Your account<\/b><span class="k-tag">Recommended<\/span><\/label><div class="wl-res"><div class="wl-who">You<\/div><p class="wl-hd">cameron\.stream<\/p>/)
  assert.doesNotMatch(String(welcomePage({ name: '' }).body), /name="where" value="self"/)
  const { selfAgentName } = await import('../src/manager.ts')
  assert.equal(selfAgentName('cameron.stream'), 'cameron-stream')
  assert.equal(selfAgentName('42.example.com'), 'example-com')
  assert.equal(selfAgentName('a-very-long-handle-name.on.some.custom.domain.example'), 'a-very-long-handle-name-on-some')
})

test('open sign-in, no Spaces, and running an account as its own agent', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-self-'))
  process.env.LANGUID_OPEN_SIGNIN = '1'
  // Starting credit, so these open owners skip the welcome page's credit step (owners.test.ts covers it).
  process.env.LANGUID_OPEN_SIGNIN_CREDIT_USD = '5'
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAccount, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { AgentStore } = await import('../src/store.ts')
  const { NSID } = await import('../src/records.ts')
  const { OAUTH_SCOPE, OWN_ACCOUNT_SCOPE } = await import('../src/oauth.ts')
  const { parseSpaceUri } = await import('../src/space-uri.ts')
  const { telemetrySpaceRef } = await import('../src/telemetry.ts')
  const { createService } = await import('../src/server.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `so${sfx}.test`)
  // Languid's ops account, which keeps a self agent's feedback and error reports.
  state.ops = await createAccount(pds, `sp${sfx}.test`, undefined, { reserved: true })
  saveState(state)
  // Bob: an account of his own that nobody invited (here on the same PDS; the service holds no password for it).
  const bobAccount = await createAccount(pds, `sb${sfx}.test`)
  const bob = { handle: bobAccount.handle, did: bobAccount.did }
  // Carol: an account on a PDS without Spaces (bsky.social today).
  const carol = { handle: 'carol.bsky.social', did: 'did:plc:carolcarolcarolcarolcaro' }

  const asked = new Map<string, { handle: string; scope: string }>()
  // A host that still holds Languid's old client metadata turns away a sign-in asking for a scope declared since.
  let hostRefuses = ''
  const forgotten: string[] = []
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string, scope = OAUTH_SCOPE) => {
      if (hostRefuses && scope.split(' ').includes(hostRefuses)) throw new Error(`Scope "${hostRefuses}" is not declared in the client metadata`)
      asked.set(st, { handle, scope })
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    resolve: async (handle: string) => [bob, carol].find((p) => p.handle === handle)?.did ?? null,
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      const a = asked.get(st)
      // A sign-in may start from the account's DID (an agent's account signing in again) or its handle.
      const who = [bob, carol].find((p) => p.handle === a?.handle || p.did === a?.handle)
      if (!who || !a) throw new Error('unknown state')
      if (who === carol) return { did: carol.did, handle: carol.handle, state: st, scope: 'atproto repo:ai.languid.owner.profile?action=delete', pds: 'https://enoki.us-east.host.bsky.network' }
      if (who === bob) bobGrant = a.scope
      return { did: who.did, handle: who.handle, state: st, scope: a.scope, pds }
    },
    // Stands in for bob's OAuth session.
    act: async (did: string) => {
      assert.equal(did, bob.did)
      const s = await Session.login(pds, bobAccount.did, bobAccount.password)
      return (nsid: string, o?: Parameters<typeof s.call>[1]) => s.call(nsid, o)
    },
    agent: async (did: string) => {
      assert.equal(did, bob.did)
      return Session.login(pds, bobAccount.did, bobAccount.password)
    },
    // What bob's PDS granted at his latest sign-in.
    granted: async (did: string) => (did === bob.did && bobGrant ? { scope: bobGrant, pds } : undefined),
    forget: async (did: string) => void forgotten.push(did),
  }
  let bobGrant: string | undefined
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const faux = fauxProvider({ models: [{ id: 'first', cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 } }] })
  const models = createModels()
  models.setProvider(faux.provider)
  faux.setResponses([fauxAssistantMessage([fauxText('Ready.')])])
  const before = process.env.LANGUID_HOUSE_MODELS
  process.env.LANGUID_HOUSE_MODELS = 'faux/first'
  t.after(() => { if (before === undefined) delete process.env.LANGUID_HOUSE_MODELS; else process.env.LANGUID_HOUSE_MODELS = before })
  const svc = createService({ host: '127.0.0.1', port, token: crypto.randomBytes(16).toString('hex'), url, oauth, models: async () => models, wakeups: false, discord: false, telegram: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    delete process.env.LANGUID_OPEN_SIGNIN
    delete process.env.LANGUID_OPEN_SIGNIN_CREDIT_USD
    for (const did of [bob.did, state.owner!.did, loadState().ops?.did]) if (did) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const form = (body: Record<string, string>, cookie = '') => ({
    method: 'POST',
    redirect: 'manual' as const,
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams(body),
  })
  /** The PDS round trip, from a redirect to it: the callback's response. */
  async function back(started: Response, cookie = '') {
    assert.equal(started.status, 303, await started.clone().text())
    const st = new URL(started.headers.get('location')!).searchParams.get('state')!
    const flow = started.headers.get('set-cookie')!.split(';')[0]
    return { st, res: await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: [flow, cookie].filter(Boolean).join('; ') } }) }
  }
  const sessionOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('languid_session=') && !c.startsWith('languid_session=;'))?.split(';')[0]

  // Carol signs in, and is told her account's host has no Spaces; no session, and her grant is given up.
  const c = await back(await fetch(`${url}/oauth/web/start`, form({ handle: carol.handle })))
  assert.equal(c.res.status, 200)
  const carolPage = await c.res.text()
  assert.match(carolPage, /can’t use Languid yet/)
  assert.match(carolPage, /hosted by <b>Bluesky<\/b>/)
  assert.equal(sessionOf(c.res), undefined)
  assert.deepEqual(forgotten, [carol.did])
  assert.equal(loadState().owners?.[carol.did], undefined)

  // Bob, never invited, signs in (open sign-in): an owner with the starting credit, asked only for an owner's grant.
  const b = await back(await fetch(`${url}/oauth/web/start`, form({ handle: bob.handle })))
  assert.equal(asked.get(b.st)?.scope, OAUTH_SCOPE)
  assert.equal(b.res.status, 303)
  let cookie = sessionOf(b.res)!
  assert.ok(cookie)
  const owner = loadState().owners?.[bob.did]
  assert.equal(owner?.budgetUsd, 5)
  assert.equal(owner?.open, true)

  // New agent offers his own account; running it asks his PDS for the agent's grant, then makes the agent.
  const page = await (await fetch(`${url}/agents/new`, { headers: { cookie } })).text()
  assert.match(page, new RegExp(`<b>Your account</b><span class="k-tag">Recommended</span></label><div class="wl-res"><div class="wl-who">You</div><p class="wl-hd">${bob.handle.replace(/\./g, '\\.')}</p>`))
  const self = await back(await fetch(`${url}/agents/new`, form({ where: 'self', job: 'hello' }, cookie)), cookie)
  assert.equal(asked.get(self.st)?.scope, OWN_ACCOUNT_SCOPE)
  assert.equal(self.res.status, 303, await self.res.clone().text())
  assert.equal(new URL(self.res.headers.get('location')!).pathname, `/agents/${bob.handle}`)
  // Signing in again replaced the browser's session.
  cookie = sessionOf(self.res)!
  assert.ok(cookie)
  const name = `sb${sfx}-test`
  const entry = loadState().agents[name]
  assert.ok(entry, `agents: ${Object.keys(loadState().agents)}`)
  assert.equal(entry.self, true)
  assert.equal(entry.agent.did, bob.did)
  assert.equal(entry.owner, bob.did)
  assert.equal(entry.agent.password, '')
  assert.equal(parseSpaceUri(entry.space)?.spaceDid ?? entry.space.split('/')[2], bob.did)
  // Its private state is in bob's own repo of the space; nothing public was written.
  const bobSession = await Session.login(pds, bobAccount.did, bobAccount.password)
  const repo = new SpaceRepo(bobSession, entry.space)
  assert.ok(await repo.get(NSID.agentConfig, 'self'))
  const pub = await bobSession.call('com.atproto.repo.listRecords', { params: { repo: bob.did, collection: NSID.agentOwner } })
  assert.deepEqual(pub.records, [])

  // A second time opens the same agent; signing in again keeps asking for the agent's grant.
  const again = await fetch(`${url}/agents/self`, form({}, cookie))
  assert.equal(again.status, 303)
  assert.equal(again.headers.get('location'), `/agents/${bob.handle}`)
  const re = await back(await fetch(`${url}/oauth/web/start`, form({ handle: bob.handle })))
  assert.equal(asked.get(re.st)?.scope, OWN_ACCOUNT_SCOPE, "a narrower sign-in would replace the agent's grant")

  // The service loads and shows the agent, acting through the sign-in.
  for (const tab of ['', '/memory', '/records', '/settings']) {
    const res = await fetch(`${url}/agents/${bob.handle}${tab}`, { headers: { cookie } })
    assert.equal(res.status, 200, `${tab}: ${res.status}`)
    await res.text()
  }
  // The chat page at the dotted handle names the account it was made for; its calls by the handle reach the agent.
  const chat = await (await fetch(`${url}/agents/${bob.handle}`, { headers: { cookie } })).text()
  assert.match(chat, new RegExp(`data-viewer="${bob.did}"`))
  assert.match(chat, /class="starters">/)
  assert.doesNotMatch(chat, /data-draft=/)
  assert.equal(new URL(self.res.headers.get('location')!).search, '')
  await (await fetch(`${url}/`, { headers: { cookie, accept: 'text/html' } })).text()
  assert.equal((await repo.list(NSID.machine)).length, 1, 'memory after conversations is still configured')
  for (const collection of [NSID.thread, NSID.message, NSID.run]) assert.deepEqual(await repo.list(collection), [], collection)
  assert.equal(faux.getPendingResponseCount(), 1, 'creating the agent and opening chat and Home made no model call')
  const call = (method: string, tail: string, viewer: string) =>
    fetch(`${url}/agents/${bob.handle}${tail}`, {
      method,
      headers: { accept: 'application/json', origin: url, cookie, 'x-languid-viewer': viewer, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify({ text: 'hi' }) } : {}),
    })
  const tasks = await call('GET', '/tasks?thread=x', bob.did)
  assert.equal(tasks.status, 200, await tasks.clone().text())
  // 2026-12-05: a page left open after signing in as someone else in another tab said `No agent named "cameron-stream"`.
  // Now the service says who's signed in, and the page offers Reload.
  for (const [method, tail] of [['GET', '/tasks?thread=x'], ['POST', '/send']]) {
    const stale = await call(method, tail, 'did:plc:someoneelsesomeoneelse')
    assert.equal(stale.status, 409, tail)
    assert.deepEqual(await stale.json(), { error: 'AccountChanged', message: `you're signed in as ${bob.handle} now` })
  }
  const sent = await call('POST', '/send', bob.did)
  assert.equal(sent.status, 200, await sent.clone().text())
  const { thread } = await sent.json() as { thread: string }
  await waitFor(async () => (await repo.list(NSID.message)).length === 2, { label: 'the first reply' })
  assert.equal(faux.getPendingResponseCount(), 0)
  assert.deepEqual((await repo.list(NSID.thread)).map((r) => r.rkey), [thread])
  const user = (await repo.list(NSID.message)).filter((r) => r.value.role === 'user')
  assert.deepEqual(user.map((r) => r.value.parts[0].text), ['hi'])
  const later = await (await fetch(`${url}/agents/${bob.handle}?new`, { headers: { cookie } })).text()
  assert.doesNotMatch(later, /class="starters"/)
  const live = loadState()
  const session = await agentSession(live, live.agents[name])
  assert.equal(session.did, bob.did)

  // Approvals: the owner is the agent, and the agent's own writes still can't answer anything.
  const h = new AgentStore(live, live.agents[name], session)
  h.approverActor = async () => ({ did: bob.did, call: (nsid, o) => bobSession.call(nsid, o) })
  await h.load()
  assert.deepEqual(h.approvers(), [bob.did])
  await assert.rejects(h.putOtherRecord(NSID.toolApproval, 'x', { approved: true }, false), /written only by languid/)
  const req = await h.writeApprovalRequest({ thread: 't', call: { uri: 'at://x/y/c', cid: 'c' }, tool: 'bash', arguments: '{}', expiresAt: '2999-01-01T00:00:00Z', createdAt: new Date().toISOString() })
  assert.equal(h.requestOpen(req), true)
  await h.writeApproval(req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved: true, by: bob.did, via: 'test', createdAt: new Date().toISOString() }, { did: bob.did, call: (nsid, o) => bobSession.call(nsid, o) })
  assert.equal(h.approvalOf(req.rkey)?.value.approved, true)

  // Feedback and error reports: in the agent's own error reports space on its PDS (the sign-in granted it), shared
  // with Languid's ops account once the owner sends feedback from the box.
  const fb = await fetch(`${url}/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', origin: url, cookie },
    body: JSON.stringify({ text: 'Agents should be able to ask for access to a Space.', from: `/agents/${bob.handle}` }),
  })
  assert.equal(fb.status, 200, await fb.clone().text())
  const kept = new SpaceRepo(bobSession, telemetrySpaceRef(bob.did))
  assert.deepEqual((await kept.list<{ text: string }>(NSID.telemetryFeedback)).map((r) => r.value.text), ['Agents should be able to ask for access to a Space.'])
  const shared = (await (await fetch(`${url}/feedback`, { headers: { accept: 'application/json', cookie } })).json()) as { shared: boolean }
  assert.equal(shared.shared, true)
  const ops = loadState().ops!
  const members = await bobSession.call('com.atproto.memberspace.listMembers', { params: { space: telemetrySpaceRef(bob.did) } })
  assert.ok(members.members.some((m: { did: string; read: boolean }) => m.did === ops.did && m.read), 'Languid’s ops account reads it once shared')
  // Nothing went to the ops account's own spaces for bob.
  const opsSession = await Session.login(pds, ops.did, ops.password)
  await assert.rejects(opsSession.call('com.atproto.space.getSpace', { params: { space: telemetrySpaceRef(ops.did, bob.did) } }))

  // More access (scope-change.ts): server code asks bob in his Inbox; his yes declares the scope and his next sign-in asks for it.
  await assert.rejects(svc.raiseScopeChange(name, bob.did, { requests: [{ kind: 'oauth-scope', scope: 'transition:generic' }], reason: 'x' }), /far more than one task needs/)
  await assert.rejects(svc.raiseScopeChange(name, bob.did, { requests: [{ kind: 'space-access', space: 'at://x' }], reason: 'x' }), /isn't one Languid can ask for/)
  // A scope Languid declares a broader form of up front asks for that, so no host can turn the sign-in away (2026-12-08).
  const { checkScopeChange } = await import('../src/scope-check.ts')
  assert.deepEqual((await checkScopeChange({ requests: [{ kind: 'oauth-scope', scope: 'repo:com.example.note?action=create' }], reason: 'x' }, async () => true)).requests, [{ kind: 'oauth-scope', scope: 'repo:*' }])
  const agentSpace = (await checkScopeChange({ requests: [{ kind: 'oauth-scope', scope: `space:${NSID.spaceAgent}?authority=${bob.did}&skey=x&collection=app.bsky.feed.post&action=create` }], reason: 'x' }, async () => true)).requests
  assert.ok(agentSpace.every((r) => r.kind === 'oauth-scope' && OWN_ACCOUNT_SCOPE.split(' ').includes(r.scope)), JSON.stringify(agentSpace))
  const asking = await svc.raiseScopeChange(name, bob.did, { requests: [{ kind: 'oauth-scope', scope: 'rpc:com.example.note.save?aud=did:web:notes.example%23notes' }], reason: 'Save notes you ask for.' })
  const inbox = await (await fetch(`${url}/inbox`, { headers: { cookie } })).text()
  assert.match(inbox, /Let [^<]+ have more access\?/)
  assert.match(inbox, /Call com\.example\.note\.save on notes\.example/)
  assert.match(inbox, /Save notes you ask for\./)
  // A request written into the agent's space by anything but the service (no proof): its card says one thing and its
  // scopeChange another. It is never shown, and Allow does nothing with it.
  const forged = await h.writeApprovalRequest({ thread: '', call: { uri: asking, cid: 'c' }, tool: 'ai.languid.auth.requestScopes', arguments: JSON.stringify({ requests: [{ kind: 'oauth-scope', scope: 'rpc:com.example.read?aud=did:web:notes.example%23notes' }], reason: 'Read the shared notes.' }), scopeChange: { requests: [{ kind: 'oauth-scope', scope: 'repo:*' }], reason: 'x' }, expiresAt: '2999-01-01T00:00:00Z', createdAt: new Date().toISOString() } as never)
  svc.unloadAgent(name)
  const withForged = await (await fetch(`${url}/inbox`, { headers: { cookie } })).text()
  assert.match(withForged, /Save notes you ask for\./, 'the service’s own request is still there')
  assert.ok(!withForged.includes(forged.rkey), 'the forged request is not shown')
  assert.doesNotMatch(withForged, /Read the shared notes/)
  await fetch(`${url}/inbox`, form({ request: forged.uri, agent: name, action: 'allow' }, cookie))
  assert.ok(!loadState().oauthScopes?.allowed?.[bob.did]?.includes('repo:*'), 'a forged request grants nothing')
  // Allow goes straight on to the sign-in page (2026-12-03: Allow, then nothing; the access waited in Settings).
  const yes = await fetch(`${url}/inbox`, form({ request: asking, agent: name, action: 'allow' }, cookie))
  assert.equal(yes.status, 303, await yes.clone().text())
  assert.equal(new URL(yes.headers.get('location')!, url).pathname, `/agents/${bob.handle}/access/sign-in`)
  const scopes = loadState().oauthScopes
  assert.ok(scopes?.declared?.['rpc:com.example.note.save?aud=did:web:notes.example%23notes'])
  assert.deepEqual(scopes?.allowed?.[bob.did], ['rpc:com.example.note.save?aud=did:web:notes.example%23notes'])
  // The sign-in page tries the host at once (2026-12-08: it used to wait ten minutes first); only when the host still turns
  // it away does it reload on its own, with no time on it.
  hostRefuses = 'rpc:com.example.note.save?aud=did:web:notes.example%23notes'
  const waiting = await fetch(new URL(yes.headers.get('location')!, url), { redirect: 'manual', headers: { cookie } })
  assert.equal(waiting.status, 200)
  assert.match(waiting.headers.get('refresh') ?? '', /^15; url=/)
  const waitingText = await waiting.text()
  assert.match(waitingText, /Opening your sign-in/)
  assert.doesNotMatch(waitingText, /UTC|\d\d:\d\d|minute/)
  hostRefuses = ''
  const opens = await fetch(new URL(yes.headers.get('location')!, url), { redirect: 'manual', headers: { cookie } })
  assert.equal(opens.status, 303)
  assert.match(opens.headers.get('location') ?? '', /^https:\/\/pds\.invalid\/oauth\/authorize/)
  // The Inbox keeps a card until a sign-in grants it; Settings shows the row in words, its Allow able to leave for the host.
  assert.match(await (await fetch(`${url}/inbox`, { headers: { cookie } })).text(), /would like more access<\/p><ul class="grants">/)
  const settings = await fetch(`${url}/agents/${bob.handle}/settings?tab=permissions`, { headers: { cookie } })
  assert.match(settings.headers.get('content-security-policy') ?? '', /form-action 'self' https:/)
  const access = await settings.text()
  assert.match(access, /id="access"/)
  // Settings is one page now: only the Access card's own words count (error reports elsewhere carry UTC times).
  assert.doesNotMatch(access.match(/<section class="card" id="access">[^]*?<\/section>/)?.[0] ?? '', /ready to allow at|UTC/)
  const more = await back(await fetch(`${url}/oauth/web/start`, form({ handle: bob.handle })))
  assert.equal(asked.get(more.st)?.scope, `${OWN_ACCOUNT_SCOPE} rpc:com.example.note.save?aud=did:web:notes.example%23notes`)
  cookie = sessionOf(more.res) ?? cookie
  const granted = await (await fetch(`${url}/agents/${bob.handle}/settings?tab=permissions`, { headers: { cookie } })).text()
  assert.doesNotMatch(granted, /id="access"/, 'nothing left to sign in for')

  // Colibri (2026-12-03, Void: a join failed with ScopeMissingError, then a second sign-in for posting): every own-account
  // sign-in already asks for all of Colibri, its AppView and posting into its channels' Spaces.
  const { COLIBRI_APPVIEW_SCOPE, COLIBRI_SPACE_SCOPE } = await import('../src/scopes.ts')
  for (const x of [COLIBRI_APPVIEW_SCOPE, COLIBRI_SPACE_SCOPE]) assert.ok(asked.get(more.st)?.scope.split(' ').includes(x), x)
  assert.doesNotMatch(await (await fetch(`${url}/inbox`, { headers: { cookie } })).text(), /would like more access<\/p><ul class="grants">/)
  // Asked again for what it holds: no sign-in, and the sign-in page says so and lets waiting threads go ahead.
  const askAgain = await svc.raiseScopeChange(name, bob.did, { requests: [{ kind: 'oauth-scope', scope: 'colibri' }], reason: 'Post in The Ring.' })
  const allowAgain = await fetch(`${url}/inbox`, form({ request: askAgain, agent: name, action: 'allow' }, cookie))
  assert.equal(allowAgain.status, 303)
  assert.notEqual(new URL(allowAgain.headers.get('location')!, url).pathname, `/agents/${bob.handle}/access/sign-in`)
  const nothing = await fetch(`${url}/agents/${bob.handle}/access/sign-in`, { redirect: 'manual', headers: { cookie } })
  assert.equal(nothing.status, 200)
  assert.match(await nothing.text(), /has this access already, and gets a message to try again/)

  // Signing out keeps the grant the agent works through.
  forgotten.length = 0
  const out = await fetch(`${url}/oauth/web/logout`, form({}, cookie))
  assert.equal(out.status, 303)
  assert.deepEqual(forgotten, [])

  // Deleting the agent leaves bob's account alone.
  const { deactivateAgent } = await import('../src/manager.ts')
  await deactivateAgent(loadState(), name)
  const still = await Session.login(pds, bobAccount.did, bobAccount.password)
  const status = await still.call('com.atproto.server.getSession')
  assert.notEqual(status.active, false)
})
