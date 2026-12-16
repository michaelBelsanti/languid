// An account the owner already has, on any PDS, run as their agent (the welcome page's "Use an account I own"):
// the owner stays signed in, the account signs in with the agent's grant, and the agent's space is under the
// owner's DID with both as members. OAuth is a fake standing in with password sessions on the dev PDS. Needs the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('an account the owner already has becomes their agent; the owner stays signed in', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-link-'))
  process.env.LANGUID_OPEN_SIGNIN = '1'
  // Starting credit, so these open owners skip the welcome page's credit step (owners.test.ts covers it).
  process.env.LANGUID_OPEN_SIGNIN_CREDIT_USD = '5'
  const { loadState } = await import('../src/state.ts')
  const { createAccount, ensureOwner, deleteAccount, agentSession } = await import('../src/manager.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { OAUTH_SCOPE, OWN_ACCOUNT_SCOPE } = await import('../src/oauth.ts')
  const { parseSpaceUri } = await import('../src/space-uri.ts')
  const { createService } = await import('../src/server.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `lo${sfx}.test`)
  // Bob signs in as an owner; Dan is another account Bob has, to run as his agent.
  const bobAccount = await createAccount(pds, `lb${sfx}.test`)
  const danAccount = await createAccount(pds, `ld${sfx}.test`)
  const bob = { handle: bobAccount.handle, did: bobAccount.did }
  const dan = { handle: danAccount.handle, did: danAccount.did }
  const accounts = [bobAccount, danAccount]

  const asked = new Map<string, { handle: string; scope: string }>()
  const granted = new Map<string, string>()
  const { ScopePermissions } = await import('@atproto/oauth-scopes')
  const SPACE_ACTIONS: Record<string, string> = {
    'com.atproto.space.getRecord': 'read_self', 'com.atproto.space.listRecords': 'read_self', 'com.atproto.space.getLatestCommit': 'read_self', 'com.atproto.space.listRepoOps': 'read_self',
    'com.atproto.space.putRecord': 'create', 'com.atproto.space.createRecord': 'create', 'com.atproto.space.applyWrites': 'create', 'com.atproto.space.deleteRecord': 'delete',
  }
  /** A session that refuses space calls its grant doesn't cover, with the PDS's own matcher (`self` resolved, collections open as the PDS expands them). */
  const scoped = (session: Awaited<ReturnType<typeof login>>, scope: string | undefined) => {
    if (!scope) return session
    const resolved = scope.split(' ').map((x) => {
      if (!x.startsWith('space:')) return x
      const [head, q = ''] = x.split('?')
      const params = new URLSearchParams(q)
      if (!params.has('authority') || params.get('authority') === 'self') params.set('authority', session.did)
      if (!params.has('collection')) params.set('collection', '*')
      return `${head}?${params.toString().replaceAll('%2A', '*').replaceAll('%3A', ':')}`
    }).join(' ')
    const perms = new ScopePermissions(resolved)
    const call = session.call.bind(session)
    session.call = (async (nsid: string, o?: { params?: Record<string, unknown>; body?: unknown }) => {
      const action = SPACE_ACTIONS[nsid]
      const args = (o?.params ?? o?.body ?? {}) as { space?: string; collection?: string }
      const ref = action ? parseSpaceUri(args.space) : undefined
      if (ref && !perms.allowsSpace({ spaceType: ref.spaceType, authority: ref.spaceDid, skey: ref.skey } as Parameters<typeof perms.allowsSpace>[0], (action.startsWith('read') ? { action } : { action, collection: args.collection ?? '*' }) as Parameters<typeof perms.allowsSpace>[1])) {
        throw new Error(`${nsid}: ScopeMissingError for ${args.space}`)
      }
      return call(nsid, o as never)
    }) as typeof session.call
    return session
  }
  const forgotten: string[] = []
  const login = (did: string) => {
    const a = accounts.find((x) => x.did === did)
    assert.ok(a, `no session for ${did}`)
    return Session.login(pds, a.did, a.password)
  }
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string, scope = OAUTH_SCOPE) => {
      asked.set(st, { handle, scope })
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    resolve: async (handle: string) => [bob, dan].find((p) => p.handle === handle)?.did ?? null,
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      const a = asked.get(st)
      const who = [bob, dan].find((p) => p.handle === a?.handle)
      if (!who || !a) throw new Error('unknown state')
      granted.set(who.did, a.scope)
      return { did: who.did, handle: who.handle, state: st, scope: a.scope, pds }
    },
    act: async (did: string) => {
      const s = await login(did)
      return (nsid: string, o?: Parameters<typeof s.call>[1]) => s.call(nsid, o)
    },
    // As a real PDS does: the account's space calls must fit what its sign-in was granted (a password session
    // allows everything, which hid a linked agent's missing access to its owner's space until 2026-12-08).
    agent: async (did: string) => scoped(await login(did), granted.get(did)),
    forget: async (did: string) => void forgotten.push(did),
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: crypto.randomBytes(16).toString('hex'), url, oauth, telemetry: false, wakeups: false, discord: false, telegram: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    delete process.env.LANGUID_OPEN_SIGNIN
    delete process.env.LANGUID_OPEN_SIGNIN_CREDIT_USD
    for (const did of [bob.did, dan.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const form = (body: Record<string, string>, cookie = '') => ({
    method: 'POST',
    redirect: 'manual' as const,
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams(body),
  })
  async function back(started: Response, cookie = '') {
    assert.equal(started.status, 303, await started.clone().text())
    const st = new URL(started.headers.get('location')!).searchParams.get('state')!
    const flow = started.headers.get('set-cookie')!.split(';')[0]
    return { st, res: await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: [flow, cookie].filter(Boolean).join('; ') } }) }
  }
  const sessionOf = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('languid_session=') && !c.startsWith('languid_session=;'))?.split(';')[0]

  const b = await back(await fetch(`${url}/oauth/web/start`, form({ handle: bob.handle })))
  assert.equal(b.res.status, 303)
  const cookie = sessionOf(b.res)!
  assert.ok(cookie)

  // The welcome page offers it as Another account; Start with no handle comes back asking for one, the choice kept.
  const welcome = await (await fetch(`${url}/`, { headers: { cookie } })).text()
  assert.match(welcome, /name="where" value="existing"/)
  const noHandle = await fetch(`${url}/agents/new`, { ...form({ job: 'hello', where: 'existing', name: 'Heron', handle: 'heron' }, cookie), redirect: 'manual' })
  assert.equal(noHandle.status, 303)
  const backTo = noHandle.headers.get('location')!
  assert.ok(!/name=|handle=/.test(backTo), 'a hosted name never rides along with another account')
  const asked1 = await (await fetch(new URL(backTo, url), { headers: { cookie } })).text()
  assert.match(asked1, /Type the handle of the account you own\./)
  assert.match(asked1, /name="where" value="existing" checked>/)
  assert.match(await (await fetch(`${url}/?where=existing&account=${dan.handle}`, { headers: { cookie } })).text(), new RegExp(`name="account"[^>]*value="${dan.handle.replace(/\./g, '\\.')}"`))

  // Linking the account he signed in with is turned away, and its sign-in isn't kept.
  const own = await back(await fetch(`${url}/agents/new`, form({ job: 'hello', where: 'existing', account: bob.handle }, cookie)), cookie)
  assert.equal(own.res.status, 400)
  assert.match(await own.res.text(), /the account you signed in with/)
  assert.equal(Object.keys(loadState().agents).length, 0)

  // Start with Dan: Dan's PDS is asked for the agent's grant; Bob stays signed in, with no new session.
  const linked = await back(await fetch(`${url}/agents/new`, form({ job: 'other', where: 'existing', account: dan.handle, task: 'Sort my <inbox>' }, cookie)), cookie)
  assert.equal(asked.get(linked.st)?.scope, OWN_ACCOUNT_SCOPE)
  assert.equal(linked.res.status, 303, await linked.res.clone().text())
  assert.equal(sessionOf(linked.res), undefined, 'the owner stays signed in as himself')
  assert.equal(loadState().owners?.[dan.did], undefined, 'the agent account never becomes an owner')
  const name = `ld${sfx}-test`
  assert.match(new URL(linked.res.headers.get('location')!).pathname, new RegExp(`^/agents/`))
  const entry = loadState().agents[name]
  assert.ok(entry, `agents: ${Object.keys(loadState().agents)}`)
  assert.equal(entry.self, true)
  assert.equal(entry.linked, true)
  assert.equal(entry.agent.did, dan.did)
  assert.equal(entry.owner, bob.did)
  assert.equal(entry.agent.password, '')
  assert.equal(parseSpaceUri(entry.space)?.spaceDid ?? entry.space.split('/')[2], bob.did, 'the space is under the owner')

  // The owner link is public on Dan's side, as for every agent; the private state is in Dan's repo of the space.
  const danSession = await Session.login(pds, danAccount.did, danAccount.password)
  const pub = await danSession.call<{ records: { value: { owner: string } }[] }>('com.atproto.repo.listRecords', { params: { repo: dan.did, collection: NSID.agentOwner } })
  assert.equal(pub.records[0]?.value.owner, bob.did)
  const repo = new SpaceRepo(danSession, entry.space)
  assert.ok(await repo.get(NSID.agentConfig, 'self'))
  assert.deepEqual(await repo.list(NSID.thread), [])
  assert.deepEqual(await repo.list(NSID.message), [])
  assert.equal(new URL(linked.res.headers.get('location')!).search, '')
  const live = loadState()
  assert.equal((await agentSession(live, live.agents[name])).did, dan.did)

  // Bob, still signed in, sees the agent; Dan's account is the agent's, and signing in again keeps the agent's grant.
  const res = await fetch(`${url}/agents/${dan.handle}`, { headers: { cookie } })
  assert.equal(res.status, 200)
  assert.match(await res.text(), /class="starters" data-draft="Sort my &#60;inbox&#62;"/)
  const reload = await fetch(`${url}/agents/${dan.handle}`, { headers: { cookie } })
  assert.doesNotMatch(await reload.text(), /data-draft=/, 'handoff happens once')
  const again = await back(await fetch(`${url}/oauth/web/start`, form({ handle: bob.handle })))
  assert.equal(asked.get(again.st)?.scope, OAUTH_SCOPE)
  assert.ok(!forgotten.includes(dan.did), "the agent's sign-in is kept")
})
