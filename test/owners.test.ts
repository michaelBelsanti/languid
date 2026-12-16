// Owner invites, sign-up, and model budgets. A fake PDS and a fake OAuth protocol: no dev stack.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

/** Just enough PDS for sign-up: a handle domain, invite codes, and accounts. */
function fakePds() {
  const accounts = new Map<string, { did: string; password: string; email: string }>()
  let n = 0
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const input = body ? JSON.parse(body) : {}
    const send = (status: number, out: unknown) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(out)))
    const nsid = new URL(req.url!, 'http://x').pathname.slice(6)
    if (nsid === 'com.atproto.server.describeServer') return send(200, { availableUserDomains: ['.languid.test'] })
    if (nsid === 'com.atproto.server.createInviteCode') {
      if (req.headers.authorization !== 'Basic ' + Buffer.from('admin:pds-admin').toString('base64')) return send(401, { error: 'AuthRequired' })
      return send(200, { code: `invite-${++n}` })
    }
    if (nsid === 'com.atproto.server.createAccount') {
      if (!String(input.inviteCode).startsWith('invite-')) return send(400, { error: 'InvalidInviteCode', message: 'bad invite' })
      if (input.handle === 'down.languid.test') return send(500, { error: 'InternalServerError', message: 'boom' })
      if (accounts.has(input.handle)) return send(400, { error: 'HandleNotAvailable', message: 'Handle already taken' })
      const did = `did:plc:${input.handle.split('.')[0].padEnd(24, 'x')}`
      accounts.set(input.handle, { did, password: input.password, email: input.email })
      return send(200, { did, handle: input.handle })
    }
    send(404, { error: 'NotFound' })
  })
  return { server, accounts }
}

test('owner invites, sign-up, and budgets', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-owners-'))
  process.env.LANGUID_PDS_ADMIN_PASSWORD = 'pds-admin'
  const { loadState, saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { hostStore } = await import('../src/host-store.ts')
  const { ownerLastSeen, ownerSpent } = await import('../src/owners.ts')

  const pds = fakePds()
  const pdsPort = await freePort()
  await new Promise<void>((r) => pds.server.listen(pdsPort, '127.0.0.1', r))

  const alice = { handle: 'alice.languid.test', did: 'did:plc:alicealicealicealiceali' }
  const bob = { handle: 'bob.languid.test', did: 'did:plc:bobbobbobbobbobbobbobbob' }
  const bobToken = `lgs_${'b'.repeat(43)}`
  const aliceWeb = `lgs_${'w'.repeat(43)}`
  const bobWeb = `lgs_${'v'.repeat(43)}`
  saveState({
    pds: `http://127.0.0.1:${pdsPort}`,
    owner: { ...alice, password: 'unused' },
    agents: { scout: { name: 'scout', agent: { handle: 'scout.languid.test', did: 'did:plc:scoutscoutscoutscoutsco', password: 'unused' }, owner: alice.did, space: 'at://x/space/y/scout' } },
    runners: {},
    allowedDids: [bob.did],
    sessions: {
      [hashToken(bobToken)]: { ...bob, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() },
      [hashToken(aliceWeb)]: { ...alice, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() },
      [hashToken(bobWeb)]: { ...bob, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() },
    },
  } as any)

  // A fake OAuth protocol: signs in whichever account on the fake PDS the handle names.
  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => (handles.set(st, handle), new URL(`https://pds.invalid/oauth/authorize?state=${st}`)),
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      const did = pds.accounts.get(handles.get(st) ?? '')?.did
      if (!did) throw new Error('unknown state')
      return { did, state: st }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => {},
  }

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const stops: string[] = []
  const sandboxes = { start: async () => ({ startedAt: Date.now(), done: new Promise<void>(() => {}) }), stop: async (did: string) => void stops.push(did), deleteVolume: async () => {} }
  // Owners' OpenRouter keys, here accepted unchecked: one connected clears the credit step for an open owner.
  const { OpenRouterConnections } = await import('../src/model-keys.ts')
  const secretBefore = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  t.after(() => { if (secretBefore === undefined) delete process.env.LANGUID_SECRET_KEY; else process.env.LANGUID_SECRET_KEY = secretBefore })
  const openrouter = new OpenRouterConnections({ dir: (did) => path.join(process.env.LANGUID_HOME!, 'or-keys', did), check: async () => 'ok' })
  const svc = createService({ host: '127.0.0.1', port, token: 'install-token', url, oauth, sandboxes, openrouter, models: async () => ({ getModel: (p: string) => (p === 'openrouter' ? {} : undefined) }) as any })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    pds.server.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const admin = new LanguidClient(url, 'install-token', '')
  // Only the installation owner invites.
  await assert.rejects(new LanguidClient(url, bobToken, '').inviteOwner({ unlimited: true }), /only the installation owner/)
  await assert.rejects(admin.inviteOwner({ budgetUsd: 1, model: { provider: 'nope', model: 'x' } }), /unknown model nope\/x/)
  await assert.rejects(admin.inviteOwner({ budgetUsd: -1 }), /budgetUsd must be a number/)
  // No budget is unlimited spend, so it has to be asked for, and not alongside an amount.
  await assert.rejects(admin.inviteOwner({}), /budgetUsd is required; pass unlimited: true/)
  await assert.rejects(admin.inviteOwner({ budgetUsd: 5, unlimited: true }), /not both/)
  const inv = await admin.inviteOwner({ budgetUsd: 10, model: { provider: 'openrouter', model: 'deepseek/deepseek-v4-flash' } })
  assert.equal(inv.url, `${url}/signup?code=${inv.code}`)
  assert.equal(inv.budgetUsd, 10)
  assert.ok(!JSON.stringify(loadState()).includes(inv.code), 'state keeps only a hash of the code')

  // The sign-up page.
  const html = { accept: 'text/html' }
  assert.equal((await fetch(`${url}/signup?code=nope`, { headers: html })).status, 410)
  const form = await fetch(inv.url!, { headers: html })
  assert.equal(form.status, 200)
  // POST /signup redirects straight to the PDS: Chrome and Safari check form-action on form redirects.
  assert.match(form.headers.get('content-security-policy') ?? '', /form-action 'self' https: http:/)
  const formHtml = await form.text()
  assert.match(formHtml, /<form class="signup" method="post" action="\/signup">/)
  assert.match(formHtml, /\.languid\.test/)
  assert.match(formHtml, /autocomplete="new-password"/)

  const signup = (fields: Record<string, string>, origin: string | null = url) =>
    fetch(`${url}/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) },
      body: new URLSearchParams({ code: inv.code, ...fields }),
      redirect: 'manual',
    })
  const good = { handle: 'robin', password: 'correct horse battery' }
  assert.equal((await signup(good, null)).status, 403)
  assert.equal((await signup(good, 'https://evil.example')).status, 403)
  const badHandle = await signup({ ...good, handle: '<b>x' })
  assert.equal(badHandle.status, 400)
  assert.match(badHandle.headers.get('content-security-policy') ?? '', /form-action 'self' https: http:/)
  const badHtml = await badHandle.text()
  assert.match(badHtml, /Handles are 3 to 20 characters/)
  assert.doesNotMatch(badHtml, /<b>x/)
  assert.match(await (await signup({ ...good, password: 'short' })).text(), /at least 10 characters/)
  assert.match(await (await signup({ ...good, handle: 'scout' })).text(), /scout\.languid\.test is taken/)
  // The PDS failing leaves the invite usable.
  assert.equal((await signup({ ...good, handle: 'down' })).status, 502)

  // A new account goes straight on to signing in at its PDS, then lands signed in.
  const done = await signup(good)
  assert.equal(done.status, 303)
  const toPds = new URL(done.headers.get('location')!)
  assert.equal(toPds.host, 'pds.invalid')
  const flow = done.headers.get('set-cookie')!.split(';')[0]
  const signedIn = await fetch(`${url}/oauth/callback?state=${toPds.searchParams.get('state')}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  assert.equal(signedIn.status, 303)
  assert.match(signedIn.headers.get('set-cookie') ?? '', /languid_session=lgs_/)
  const made = pds.accounts.get('robin.languid.test')!
  assert.equal(made.password, good.password, 'the account has the password they picked')
  const owner = loadState().owners?.[made.did]
  assert.equal(owner?.handle, 'robin.languid.test')
  assert.equal(owner?.budgetUsd, 10)
  assert.deepEqual(owner?.model, { provider: 'openrouter', model: 'deepseek/deepseek-v4-flash' })

  // An invited owner with no agent yet: straight to the welcome page's agent step, no credit step.
  const robinHomeWeb = `lgs_${'r'.repeat(43)}`
  const addWebSession = (who: { did: string; handle: string }, token: string) => {
    const st = loadState()
    st.sessions = { ...st.sessions, [hashToken(token)]: { ...who, kind: 'web' as const, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } }
    saveState(st)
  }
  addWebSession({ did: made.did, handle: 'robin.languid.test' }, robinHomeWeb)
  const robinHome = await (await fetch(`${url}/`, { headers: { ...html, cookie: `languid_session=${robinHomeWeb}` } })).text()
  assert.match(robinHome, /action="\/agents\/new"/)
  assert.doesNotMatch(robinHome, /Connect a model\./)

  // Open sign-in: Create an account needs no invite. The stepped card, then the same way in; no credit to start.
  // Nothing would pay for their agent's runs, so the welcome page asks for credit or a model before the agent.
  const creditStep = '<div class="wl-foot"><a class="wl-btn" href="/settings/models?next=/">More options</a></div>'
  process.env.LANGUID_OPEN_SIGNIN = '1'
  try {
    const openForm = await (await fetch(`${url}/signup`, { headers: html })).text()
    assert.match(openForm, /<ol class="steps" aria-label="Steps"><li aria-current="step">/)
    assert.match(openForm, /<h1>Create an account<\/h1>/)
    assert.doesNotMatch(openForm, /name="code"/)
    const openDone = await fetch(`${url}/signup`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url }, body: new URLSearchParams({ handle: 'wren', password: 'correct horse battery' }) })
    assert.equal(openDone.status, 303)
    assert.equal(new URL(openDone.headers.get('location')!).host, 'pds.invalid')
    const wren = pds.accounts.get('wren.languid.test')!
    const wrenEntry = loadState().owners?.[wren.did]
    assert.deepEqual(wrenEntry, { ...wrenEntry, handle: 'wren.languid.test', budgetUsd: 0, open: true })
    assert.equal(ownerSpent(loadState(), wren.did), 0)
    const wrenWeb = `lgs_${'n'.repeat(43)}`
    addWebSession({ did: wren.did, handle: 'wren.languid.test' }, wrenWeb)
    const wrenCookie = { ...html, cookie: `languid_session=${wrenWeb}` }
    const gated = await (await fetch(`${url}/`, { headers: wrenCookie })).text()
    assert.ok(gated.includes(creditStep), 'the credit step, with its two buttons')
    assert.match(gated, /<h1>Connect a model\.<\/h1>/)
    // A button per connection: the plans and OpenRouter start their sign-in with next=/, Claude opens its key form.
    // A tile per way: Languid's credit, the plans start their sign-in in the card, Claude and OpenRouter open theirs.
    assert.match(gated, /<li class="wide"><a class="wl-prov" href="\/billing\?next=\/"><svg class="logo"[\s\S]*?<b>Languid credit<\/b><small>Buy credit<\/small><\/span><\/a><details class="wl-info"><summary aria-label="About Languid credit">/)
    for (const action of ['connect', 'grok-connect']) assert.match(gated, new RegExp(`name="action" value="${action}"><input type="hidden" name="from" value="welcome"><input type="hidden" name="next" value="/"><button class="wl-prov"><svg`), action)
    for (const p of ['claude', 'openrouter']) assert.match(gated, new RegExp(`<a class="wl-prov" href="/\\?connect=${p}"><svg`), p)

    assert.match(gated, /<li class="now" aria-current="step"><span class="dot"><\/span>Model<\/li><li><span class="dot"><\/span>Agent<\/li>/)
    assert.doesNotMatch(gated, /action="\/agents\/new"/)
    // Both buttons open for an owner with no agent yet.
    for (const to of ['/billing', '/settings/models']) assert.equal((await fetch(`${url}${to}`, { redirect: 'manual', headers: wrenCookie })).status, 200, to)
    // The agent form posted anyway goes back to the step, and makes no agent.
    const forced = await fetch(`${url}/agents/new`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, cookie: `languid_session=${wrenWeb}` }, body: new URLSearchParams({ where: 'new', name: 'Pip', handle: 'pip' }) })
    assert.equal(forced.status, 303)
    assert.equal(forced.headers.get('location'), '/')
    assert.equal(Object.values(loadState().agents).some((a) => a.owner === wren.did), false)
    // Credit bought: the agent step.
    const credit = (usd: number) => {
      const st = loadState()
      st.owners![wren.did] = { ...st.owners![wren.did], budgetUsd: usd }
      saveState(st)
    }
    // Buy credit keeps next=/ in a cookie through Stripe Checkout; only a path on this site, never another host.
    const get = (path: string, cookie = '') => fetch(`${url}${path}`, { redirect: 'manual', headers: { ...html, cookie: `languid_session=${wrenWeb}${cookie}` } })
    const toBilling = await get('/billing?next=/')
    assert.equal(toBilling.status, 200)
    assert.match(toBilling.headers.get('set-cookie') ?? '', /languid_return=%2F; Max-Age=3600; Path=\/; HttpOnly; SameSite=Lax/)
    const held = '; languid_return=%2F'
    for (const evil of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)']) {
      for (const page of ['/billing', '/settings/models']) {
        const r = await get(`${page}?next=${encodeURIComponent(evil)}`)
        assert.equal(r.status, 200, `${page} ${evil}`)
        assert.doesNotMatch(r.headers.get('set-cookie') ?? '', /languid_return/, `${page} ${evil}`)
      }
    }
    // Back from Stripe before its webhook: the Paid notice, looked at again every 3 seconds.
    const paying = await get('/billing?paid=1', held)
    assert.equal(paying.status, 200)
    assert.equal(paying.headers.get('refresh'), '3')
    assert.equal((await get('/billing?paid=1')).headers.get('refresh'), null, 'no refresh without the Credit step')
    credit(10)
    const paid = await get('/billing?paid=1', held)
    assert.equal(paid.status, 303)
    assert.equal(paid.headers.get('location'), '/')
    assert.match(paid.headers.get('set-cookie') ?? '', /languid_return=; Max-Age=0/)
    // Owners who come to Billing on their own stay there.
    assert.equal((await get('/billing?paid=1')).status, 200)
    assert.equal((await get('/billing')).status, 200)
    assert.match(await (await fetch(`${url}/`, { headers: wrenCookie })).text(), /action="\/agents\/new"/)
    // Spent again, then a model connected (their own OpenRouter key): the agent step too.
    credit(0)
    assert.ok((await (await fetch(`${url}/`, { headers: wrenCookie })).text()).includes(creditStep))
    const openClaude = await get('/settings/models?open=claude')
    assert.equal(openClaude.headers.get('location'), '/settings/models/claude')
    assert.match(await (await get('/settings/models/claude')).text(), /<h1[^>]*>Claude<\/h1>[^]*value="claude-save"/)
    // Connecting happens in the welcome card, never on Model connections.
    const post = (body: Record<string, string>) => fetch(`${url}/settings/models`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, cookie: `languid_session=${wrenWeb}` }, body: new URLSearchParams(body) })
    const claudeCard = await (await fetch(`${url}/?connect=claude`, { headers: wrenCookie })).text()
    assert.match(claudeCard, /<h1>Connecting Claude<\/h1>/)
    assert.match(claudeCard, /name="action" value="claude-save"><input type="hidden" name="from" value="welcome">/)
    const badKey = await post({ action: 'claude-save', from: 'welcome', next: '/', key: 'nope' })
    assert.equal(badKey.status, 303)
    const badAt = badKey.headers.get('location')!
    assert.match(badAt, /^\/\?error=.+&connect=claude$/)
    assert.match(await (await fetch(`${url}${badAt}`, { headers: wrenCookie })).text(), /<p class="error" role="alert">That doesn’t look like an Anthropic API key/)
    assert.match(await (await fetch(`${url}/?connect=openrouter`, { headers: wrenCookie })).text(), /value="openrouter-connect"[\s\S]*<h1>Connecting OpenRouter<\/h1>/)
    const idleGrok = await (await fetch(`${url}/?connect=grok`, { headers: wrenCookie })).text()
    assert.match(idleGrok, /<h1>Connecting Grok<\/h1>[\s\S]*<button>Get a code<\/button>/)
    assert.equal((await post({ action: 'grok-disconnect', from: 'welcome' })).headers.get('location'), '/')
    // Elsewhere a post with next comes back to Model connections with next, so the cookie holds it.
    assert.equal((await post({ action: 'background', next: '/' })).headers.get('location'), '/settings/models?next=%2F')
    const toModels = await get('/settings/models?next=/')
    assert.equal(toModels.status, 200)
    assert.match(toModels.headers.get('set-cookie') ?? '', /languid_return=%2F/)
    assert.equal((await get('/settings/models', held)).status, 200, 'still nothing connected')
    await openrouter.save(wren.did, 'sk-or-v1-' + 'ab12'.repeat(16), { setRuntimeApiKey: async () => undefined } as unknown as Parameters<typeof openrouter.save>[2])
    // Connected: Model connections sends them back to the welcome page, once; later visits stay.
    const connectedBack = await get('/settings/models', held)
    assert.equal(connectedBack.status, 303)
    assert.equal(connectedBack.headers.get('location'), '/')
    assert.match(connectedBack.headers.get('set-cookie') ?? '', /languid_return=; Max-Age=0/)
    assert.equal((await get('/settings/models')).status, 200)
    assert.equal((await get('/settings/models?next=https%3A%2F%2Fevil.example%2F')).status, 200)
    const connected = await (await fetch(`${url}/`, { headers: wrenCookie })).text()
    assert.match(connected, /action="\/agents\/new"/)
    assert.doesNotMatch(connected, /Connect a model\./)
  } finally {
    delete process.env.LANGUID_OPEN_SIGNIN
    // Out of the owner counts below.
    const st = loadState()
    const w = pds.accounts.get('wren.languid.test')
    if (w && st.owners) delete st.owners[w.did]
    saveState(st)
  }
  // Without open sign-in, no invite is no sign-up.
  assert.equal((await fetch(`${url}/signup`, { headers: html })).status, 410)
  // The docs: linked from every page's header, with this service's own URL in the commands.
  const docs = await fetch(`${url}/docs/quickstart`)
  assert.equal(docs.status, 200)
  // Signed out, a docs page is cacheable at the edge and revalidates by ETag; with a session it stays no-store.
  assert.match(docs.headers.get('cache-control') ?? '', /public.*s-maxage=600.*stale-if-error/)
  const etag = docs.headers.get('etag')!
  assert.ok(etag)
  assert.equal((await fetch(`${url}/docs/quickstart`, { headers: { 'if-none-match': etag } })).status, 304)
  assert.equal((await fetch(`${url}/docs/quickstart`, { headers: { 'if-none-match': `"x", W/${etag}` } })).status, 304, 'a tag Cloudflare weakened still matches')
  const withSession = await fetch(`${url}/docs/quickstart`, { headers: { cookie: 'languid_session=nope' } })
  assert.equal(withSession.headers.get('cache-control'), 'no-store, no-transform')
  assert.equal(withSession.headers.get('etag'), null)
  const docsHtml = await docs.text()
  // The signed-out front page is cacheable at the edge too; signed in (a session cookie), never.
  const front = await fetch(`${url}/`)
  assert.equal(front.status, 200)
  assert.match(front.headers.get('cache-control') ?? '', /public.*s-maxage=600/)
  assert.equal((await fetch(`${url}/`, { headers: { 'if-none-match': front.headers.get('etag')! } })).status, 304)
  const frontSession = await fetch(`${url}/`, { headers: { cookie: 'languid_session=nope' } })
  assert.match(frontSession.headers.get('cache-control') ?? '', /no-store/)
  // Another service than languid.ai: the install command names its URL (the quick start has no login step since 2026-12-08).
  // (One-line commands are highlighted, so look at the text.)
  assert.ok(docsHtml.replace(/<[^>]+>/g, '').includes(`curl -fsSL ${url}/install | sh`))
  // The install script it names: this service and the code's tarball filled in, and valid sh.
  const install = await fetch(`${url}/install`)
  assert.equal(install.status, 200)
  assert.match(install.headers.get('content-type')!, /^text\/plain/)
  const script = await install.text()
  assert.ok(script.includes(`SERVICE="\${LANGUID_SERVER:-${url}}"`))
  const releaseResponse = await fetch(`${url}/client-release.json`)
  assert.equal(releaseResponse.status, 200)
  const release = await releaseResponse.json() as { version: string; revision: string; sha256: string; tarball: string }
  assert.match(release.revision, /^[a-f0-9]{40}$/)
  assert.match(release.sha256, /^[a-f0-9]{64}$/)
  assert.ok(script.includes(`TARBALL="\${LANGUID_TARBALL:-${release.tarball}}"`))
  assert.doesNotMatch(release.tarball, /\/archive\/main$/)
  assert.doesNotMatch(script, /@(SERVICE|TARBALL|VERSION|REVISION|SHA256)@/)
  assert.equal(spawnSync('sh', ['-n'], { input: script }).status, 0)
  // The rest of the docs site: a page per file, each also as Markdown, and llms.txt listing them.
  const commands = await (await fetch(`${url}/docs/commands`)).text()
  assert.match(commands, /languid agent create &lt;name&gt;[\s\S]*languid computer setup/)
  assert.ok(commands.includes('href="/docs/computers"'), 'the panel links every page')
  const md = await fetch(`${url}/docs/commands.md`)
  assert.match(md.headers.get('content-type')!, /^text\/markdown/)
  assert.ok((await md.text()).startsWith('# Commands'))
  const llms = await (await fetch(`${url}/llms.txt`)).text()
  assert.ok(llms.includes(`(${url}/docs/self-host.md)`))
  assert.equal((await fetch(`${url}/docs/nope`)).status, 404)
  assert.match(formHtml, /<nav><a href="\/docs" target="_blank" rel="noopener">Docs<svg class="ext" [^>]*>.*?<\/svg><\/a><\/nav>/)
  // One use.
  assert.equal((await signup({ ...good, handle: 'robin2' })).status, 410)
  assert.equal(pds.accounts.has('robin2.languid.test'), false)
  // The browser that used the link, coming back to it (Back after a failed sign-in at the PDS), gets
  // its sign-in step, and once signed in goes home; never "Invite used up".
  const madeCookie = done.headers.getSetCookie().find((c) => c.startsWith('languid_signed_up='))!.split(';')[0]
  const reopened = await fetch(`${url}/signup?code=${inv.code}`, { headers: { ...html, cookie: madeCookie } })
  assert.equal(reopened.status, 201)
  assert.match(await reopened.text(), /Your account is <b>robin\.languid\.test<\/b>/)
  const resubmit = await fetch(`${url}/signup`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url, cookie: madeCookie }, body: new URLSearchParams({ code: inv.code, ...good }) })
  assert.equal(resubmit.status, 201)
  const robinSession = signedIn.headers.get('set-cookie')!.match(/languid_session=[^;]+/)![0]
  const home = await fetch(`${url}/signup?code=${inv.code}`, { redirect: 'manual', headers: { ...html, cookie: robinSession } })
  assert.equal(home.status, 303)
  assert.equal(home.headers.get('location'), '/')

  // Two invites racing for one handle: the second gets "taken", and keeps its invite.
  const inv2 = await admin.inviteOwner({ unlimited: true })
  const taken = await fetch(`${url}/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ code: inv2.code, ...good }),
  })
  assert.equal(taken.status, 409)
  assert.equal((await fetch(inv2.url!, { headers: html })).status, 200, 'the invite is still good')

  // The new owner can sign in on the web (they're on the allow list now), including with a bare handle label, and sees their budget.
  const bareStart = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: 'Robin' }),
  })
  assert.equal(bareStart.status, 303)
  const bareSt = new URL(bareStart.headers.get('location')!).searchParams.get('state')!
  assert.equal(handles.get(bareSt), 'robin.languid.test', 'bare handle expands to the PDS handle domain')

  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: 'robin.languid.test' }),
  })
  assert.equal(started.status, 303)
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: started.headers.get('set-cookie')!.split(';')[0] } })
  assert.equal(back.status, 303)
  const session = back.headers.getSetCookie()[1].split(';')[0]
  const account = await (await fetch(`${url}/`, { headers: { cookie: `${session}; languid_about_skip=1` } })).text()
  // No agent yet: Home is the full-screen welcome.
  assert.match(account, /(?:Where does your agent live\?|Name your agent\.)/, 'a new owner gets the welcome page')
  assert.ok(!account.includes('<aside class="app-nav"'), 'the welcome page has no sidebar')
  // A free name is filled in, so Start works with no typing; the names offered were checked free on the PDS.
  const offered = /data-names="([^"]+)"/.exec(account)![1].split(',')
  assert.ok(offered.length >= 3 && offered.every((n) => /^[A-Z][a-z]+$/.test(n)), 'names to shuffle through')
  assert.match(account, new RegExp(`id="agent-name" name="name"[^>]*value="${offered[0]}"`), 'the first free name, filled in')
  assert.match(account, /id="agent-handle"[^>]*><span>\.languid\.test<\/span>/, 'the handle with its domain')
  // Usage: theirs, signed in only.
  assert.equal((await fetch(`${url}/usage`, { redirect: 'manual' })).status, 303)
  const usageHtml = await (await fetch(`${url}/usage?days=7`, { headers: { cookie: session } })).text()
  assert.ok(usageHtml.includes('robin.languid.test'), 'the rail says who is signed in')
  assert.match(usageHtml, /<span>Credit<\/span><span class="bal">\$10\.00<\/span>/, 'the account menu shows credit left')
  assert.match(usageHtml, /<h1(?: class="dup")?>Usage<\/h1>/)
  assert.match(usageHtml, /Credit left<\/span><span class="num">\$10\.00/)
  assert.match(usageHtml, /Nothing used a model in the last 7 days/)

  // Budgets: listed, changed, removed.
  const list = await admin.listOwners()
  assert.equal(list.owners.length, 1)
  assert.equal(list.owners[0].handle, 'robin.languid.test')
  assert.equal(list.openInvites, 1)
  await assert.rejects(new LanguidClient(url, bobToken, '').listOwners(), /only the installation owner/)
  assert.equal((await admin.setBudget('robin.languid.test', 5)).budgetUsd, 5)
  assert.equal((await admin.setBudget(made.did, 'unlimited')).budgetUsd, undefined)
  const noAmount = await fetch(`${url}/xrpc/ai.languid.admin.setBudget`, { method: 'POST', headers: { authorization: 'Bearer install-token', 'content-type': 'application/json' }, body: JSON.stringify({ owner: made.did }) })
  assert.equal(noAmount.status, 400)
  assert.match(await noAmount.text(), /budgetUsd is required/)
  await assert.rejects(admin.setBudget('nobody.languid.test', 1), /no invited owner/)

  // /admin: the installation owner's page. Everyone else gets not-found, and can't post to it.
  const adminPost = (cookie: string, body: Record<string, string>, origin = url) =>
    fetch(`${url}/admin`, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  const aliceCookie = `languid_session=${aliceWeb}`
  const bobCookie = `languid_session=${bobWeb}`
  assert.equal((await fetch(`${url}/admin`)).status, 404)
  assert.equal((await fetch(`${url}/admin`, { headers: { cookie: bobCookie } })).status, 404)
  assert.equal((await adminPost(bobCookie, { action: 'set', owner: made.did, usd: '999' })).status, 404)
  // Admin is in Settings, for the installation owner only.
  assert.doesNotMatch(await (await fetch(`${url}/settings/apps`, { headers: { cookie: bobCookie } })).text(), /href="\/admin"/)
  assert.match(await (await fetch(`${url}/settings/apps`, { headers: { cookie: aliceCookie } })).text(), /href="\/admin"/)
  let adminHtml = await (await fetch(`${url}/admin`, { headers: { cookie: aliceCookie } })).text()
  assert.match(adminHtml, /robin\.languid\.test/)
  assert.match(adminHtml, /unlimited/)
  // Cross-site and non-form posts are refused.
  assert.equal((await adminPost(aliceCookie, { action: 'set', owner: made.did, usd: '1' }, 'https://evil.example')).status, 403)
  // Add credit to an unlimited owner: a budget of what they've spent plus it.
  if (hostStore()) hostStore()!.addSpend(made.did, 1.5, 0)
  else {
    const before = loadState()
    before.owners![made.did].spentUsd = 1.5
    saveState(before)
  }
  let r = await adminPost(aliceCookie, { action: 'add', owner: made.did, usd: '5' })
  assert.equal(r.status, 303)
  assert.equal(loadState().owners![made.did].budgetUsd, 6.5)
  r = await adminPost(aliceCookie, { action: 'add', owner: 'robin.languid.test', usd: '$2.25' })
  assert.equal(loadState().owners![made.did].budgetUsd, 8.75)
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('done')!, /\$8\.75 now, with \$7\.25 left/)
  await adminPost(aliceCookie, { action: 'set', owner: made.did, usd: '3' })
  assert.equal(loadState().owners![made.did].budgetUsd, 3)
  r = await adminPost(aliceCookie, { action: 'set', owner: made.did, usd: '-1' })
  assert.match(r.headers.get('location')!, /error=/)
  assert.equal(loadState().owners![made.did].budgetUsd, 3)
  assert.match((await adminPost(aliceCookie, { action: 'add', owner: 'nobody', usd: '1' })).headers.get('location')!, /error=/)
  adminHtml = await (await fetch(`${url}/admin`, { headers: { cookie: aliceCookie } })).text()
  assert.match(adminHtml, /\$1\.50 left/)
  await adminPost(aliceCookie, { action: 'unlimited', owner: made.did })
  assert.equal(loadState().owners![made.did].budgetUsd, undefined)
  // A new invite, shown once in the response.
  r = await adminPost(aliceCookie, { action: 'invite', usd: '10', days: '3' })
  assert.equal(r.status, 200)
  const link = /<code>([^<]*\/signup\?code=[A-Za-z0-9_-]{24})<\/code>/.exec(await r.text())?.[1]
  assert.ok(link, 'the invite link is on the page')
  assert.equal((await fetch(link!)).status, 200)
  // One link for a room: it signs up as many people as it says, then it's gone.
  r = await adminPost(aliceCookie, { action: 'invite', usd: '5', days: '1', uses: '2' })
  const roomHtml = await r.text()
  assert.match(roomHtml, /works for 2 people/)
  // With a QR code of the link to project, and both files to download.
  assert.match(roomHtml, /<figure class="qr">[\s\S]*<svg [^>]*viewBox/)
  assert.match(roomHtml, /href="data:image\/png;base64,[^"]+" download="languid-invite\.png"/)
  assert.match(roomHtml, /href="data:image\/svg\+xml;base64,[^"]+" download="languid-invite\.svg"/)
  const room = new URL(/<code>([^<]*\/signup\?code=[A-Za-z0-9_-]{24})<\/code>/.exec(roomHtml)![1]).searchParams.get('code')!
  assert.match((await adminPost(aliceCookie, { action: 'invite', usd: '5', uses: '0' })).headers.get('location')!, /error=/)
  // A blank budget is refused unless Unlimited is ticked, which wins over a typed amount.
  const openInvites = Object.keys(loadState().ownerInvites ?? {}).length
  assert.equal(new URL((await adminPost(aliceCookie, { action: 'invite', usd: ' ' })).headers.get('location')!, url).searchParams.get('error'), 'Type a budget, or tick Unlimited.')
  assert.equal(Object.keys(loadState().ownerInvites ?? {}).length, openInvites)
  assert.match(await (await adminPost(aliceCookie, { action: 'invite', usd: '5', unlimited: 'on' })).text(), /New invite<\/b> \(unlimited,/)
  for (const handle of ['Room-A.languid.test', 'room-b']) assert.equal((await signup({ ...good, code: room, handle })).status, 303)
  assert.match(roomHtml, /<h2[^>]*>Funnel<\/h2>/)
  assert.equal((await signup({ ...good, code: room, handle: 'room-c' })).status, 410)
  const roomOwners = Object.values(loadState().owners!).filter((o) => o.handle.startsWith('room-'))
  assert.deepEqual(roomOwners.map((o) => o.budgetUsd), [5, 5])
  await assert.rejects(admin.inviteOwner({ uses: 1000, budgetUsd: 1 }), /uses must be a whole number/)
  assert.equal((await admin.inviteOwner({ uses: 3, budgetUsd: 1 })).uses, 3)
  // /admin/owners/<handle>: one owner's page, for the installation owner only.
  assert.equal((await fetch(`${url}/admin/owners/robin.languid.test`, { headers: { cookie: bobCookie } })).status, 404)
  assert.equal((await fetch(`${url}/admin/owners/nobody.languid.test`, { headers: { cookie: aliceCookie } })).status, 404)
  const ownerRes = await fetch(`${url}/admin/owners/robin.languid.test`, { headers: { cookie: aliceCookie } })
  assert.equal(ownerRes.status, 200)
  const ownerHtml = await ownerRes.text()
  assert.match(ownerHtml, /<h1(?: class="dup")?>robin\.languid\.test<\/h1>/)
  assert.match(ownerHtml, /Model spend/)
  assert.match(ownerHtml, /Daily run counts/)
  assert.match(adminHtml, /href="\/admin\/owners\/robin\.languid\.test"/)
  // Any signed-in request notes when the owner was last seen, at most every five minutes.
  const robinWeb = `lgs_${'r'.repeat(43)}`
  const withRobin = loadState()
  withRobin.sessions![hashToken(robinWeb)] = { did: made.did, handle: 'robin.languid.test', kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() }
  saveState(withRobin)
  await fetch(`${url}/usage`, { headers: { cookie: `languid_session=${robinWeb}` } })
  const seenAt = ownerLastSeen(loadState(), made.did)
  assert.ok(seenAt && Date.now() - Date.parse(seenAt) < 60_000)
  await fetch(`${url}/usage`, { headers: { cookie: `languid_session=${robinWeb}` } })
  assert.equal(ownerLastSeen(loadState(), made.did), seenAt)
  assert.match(await (await fetch(`${url}/admin/owners/robin.languid.test`, { headers: { cookie: aliceCookie } })).text(), /Last seen<\/dt><dd><span class="num">/)
  // Browser errors: kept only for owners who share usage, scrubbed, ten a minute per session.
  const robinCookie = `languid_session=${robinWeb}`
  const report = (body: unknown, cookie = robinCookie, origin = url) => fetch(`${url}/client-errors`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const clientLogs = async () => (await (await fetch(`${url}/admin/logs?kind=client`, { headers: { cookie: aliceCookie } })).text())
  assert.equal((await report({ message: 'before sharing', route: '/' })).status, 204)
  assert.doesNotMatch(await clientLogs(), /before sharing/)
  assert.match(await (await fetch(`${url}/profile`, { headers: { cookie: robinCookie } })).text(), /Share usage with Languid[\s\S]*href="\/what-we-collect"/)
  assert.match(await (await fetch(`${url}/profile`, { headers: { cookie: robinCookie } })).text(), /role="switch" aria-checked="false" aria-label="Share usage with Languid"/)
  r = await fetch(`${url}/profile`, { method: 'POST', redirect: 'manual', headers: { cookie: robinCookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=telemetry&telemetry=on' })
  assert.equal(r.status, 303)
  assert.equal(loadState().preferences![made.did].telemetry, true)
  assert.equal(r.headers.get('location'), '/profile#sharing')
  assert.match(await (await fetch(`${url}/profile`, { headers: { cookie: robinCookie } })).text(), /role="switch" aria-checked="true" aria-label="Share usage with Languid"/)
  assert.equal((await report({ message: 'TypeError: x token=sk-abcdefghijklmnopqrstuvwxyz near "my private message text"', stack: 'at f (https://languid.test/chat.js:1:2)', route: '/agents/:name' })).status, 204)
  assert.equal((await report({ message: 'not signed in' }, '')).status, 204)
  assert.equal((await report({ message: 'cross site' }, robinCookie, 'https://evil.example')).status, 204)
  let logsHtml = await clientLogs()
  assert.match(logsHtml, /TypeError: x/)
  assert.doesNotMatch(logsHtml, /sk-abcdefghijklmnopqrstuvwxyz/)
  assert.doesNotMatch(logsHtml, /my private message text/)
  assert.match(logsHtml, /\/agents\/:name/)
  assert.doesNotMatch(logsHtml, /not signed in|cross site/)
  for (let i = 0; i < 12; i++) await report({ message: `boom-${i}` })
  logsHtml = await clientLogs()
  assert.equal((logsHtml.match(/boom-\d+/g) ?? []).length, 9, 'ten a minute, the first one included')
  assert.match(await (await fetch(`${url}/admin/owners/robin.languid.test`, { headers: { cookie: aliceCookie } })).text(), /<h2>Browser errors<\/h2>[\s\S]*TypeError: x/)
  // Pages that run scripts load the reporter, with the page's route template.
  assert.match(await (await fetch(`${url}/docs/computers`, { headers: { cookie: robinCookie } })).text(), /<script src="\/errors\.js" data-route="\/docs\/:page"><\/script>/)
  assert.doesNotMatch(await (await fetch(`${url}/docs/computers`, { headers: { cookie: aliceCookie } })).text(), /errors\.js/)
  assert.match(await (await fetch(`${url}/errors.js`)).text(), /unhandledrejection/)
  // Turning it off stops them.
  await fetch(`${url}/profile`, { method: 'POST', redirect: 'manual', headers: { cookie: robinCookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=telemetry' })
  assert.equal(loadState().preferences![made.did].telemetry, undefined)
  // Invites and /admin's Add are in the credit ledger.
  const grants = Object.values(loadState().creditGrants ?? {})
  assert.ok(grants.some((g) => g.source === 'invite' && g.usd === 5))
  assert.ok(grants.some((g) => g.source === 'admin' && g.did === made.did && g.usd === 5))

  // Credit: off until Stripe is configured, then packs, and the webhook grants what was paid.
  assert.match(await (await fetch(`${url}/billing`, { headers: { cookie: session } })).text(), /<h1(?: class="dup")?>Billing<\/h1>[\s\S]*aren't metered[\s\S]*Not on sale yet/)
  assert.equal((await fetch(`${url}/stripe/webhook`, { method: 'POST', body: '{}' })).status, 404)
  process.env.STRIPE_SECRET_KEY = 'sk_test_x'
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_x'
  process.env.STRIPE_WEBHOOK_SECRET_TEST = 'whsec_sandbox'
  try {
    await adminPost(aliceCookie, { action: 'set', owner: made.did, usd: '3' })
    const creditHtml = await (await fetch(`${url}/settings/credits`, { headers: { cookie: session } })).text() // the old address goes to /billing
    assert.match(creditHtml, /Add \$10\.00<\/button>[\s\S]*<button class="small">Add \$25\.00<\/button>/)
    assert.equal((await fetch(`${url}/billing`, { redirect: "manual" })).status, 303, 'signed out goes home')
    const event = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_live', client_reference_id: made.did, amount_total: 1000, payment_status: 'paid', payment_intent: 'pi_1', metadata: { kind: 'credits' } } } })
    const t = Math.floor(Date.now() / 1000)
    const sig = (await import('node:crypto')).createHmac('sha256', 'whsec_x').update(`${t}.${event}`).digest('hex')
    const hook = (signature: string) => fetch(`${url}/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': signature, 'content-type': 'application/json' }, body: event })
    assert.equal((await hook(`t=${t},v1=${'0'.repeat(64)}`)).status, 400)
    assert.equal(loadState().owners![made.did].budgetUsd, 3)
    // The sandbox's endpoint signs with its own secret: acknowledged, never credited.
    const sandboxSig = (await import('node:crypto')).createHmac('sha256', 'whsec_sandbox').update(`${t}.${event}`).digest('hex')
    const sandboxed = await hook(`t=${t},v1=${sandboxSig}`)
    assert.equal(sandboxed.status, 200)
    assert.deepEqual(await sandboxed.json(), { received: true, ignored: 'sandbox' })
    assert.equal(loadState().owners![made.did].budgetUsd, 3, 'a sandbox event grants nothing')
    assert.equal((await hook(`t=${t},v1=${sig}`)).status, 200)
    assert.equal((await hook(`t=${t},v1=${sig}`)).status, 200, 'a redelivery is fine')
    assert.equal(loadState().owners![made.did].budgetUsd, 13)
    assert.match(await (await fetch(`${url}/billing`, { headers: { cookie: session } })).text(), /<span>Payment<\/span><span class="num">\$10\.00/)
    // A cloud sandbox: on sale, and a paid subscription registers the computer for its owner.
    assert.match(await (await fetch(`${url}/billing`, { headers: { cookie: session } })).text(), /Subscribe · \$10\/month/)
    const signed = async (body: string) => {
      const ts = Math.floor(Date.now() / 1000)
      const v1 = (await import('node:crypto')).createHmac('sha256', 'whsec_x').update(`${ts}.${body}`).digest('hex')
      return fetch(`${url}/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': `t=${ts},v1=${v1}` }, body })
    }
    const sub = (status: string) => JSON.stringify({ id: `evt_${status}`, type: status === 'canceled' ? 'customer.subscription.deleted' : 'customer.subscription.updated', data: { object: { id: 'sub_1', customer: 'cus_1', status, metadata: { kind: 'sandbox', did: made.did } } } })
    assert.equal((await signed(sub('active'))).status, 200)
    const cloud = Object.values(loadState().runners).find((r) => r.name === 'languid-cloud')
    assert.equal(cloud?.owner, made.did, 'the computer is registered for its owner')
    const billingHtml = await (await fetch(`${url}/billing`, { headers: { cookie: session } })).text()
    assert.match(billingHtml, />Cancel<\/button>/)
    assert.doesNotMatch(billingHtml, /Subscribe · \$3\/month/, 'no volume to buy')
    assert.match(billingHtml, /href="\/settings\/compute\/languid">Compute</, 'Billing keeps the plan and points to Compute')
    // Its hours, state and volume are on Settings → Compute.
    const sandboxHtml = await (await fetch(`${url}/settings/compute/languid`, { headers: { cookie: session } })).text()
    assert.match(sandboxHtml, /<span>languid-cloud<\/span><span class="k-note">Asleep/)
    assert.match(sandboxHtml, /0\.0 of 100 hours<\/span>/)
    assert.match(sandboxHtml, /<span>10 GB at <code>\/workspace<\/code><\/span>/)
    assert.equal((await signed(sub('canceled'))).status, 200)
    assert.match(await (await fetch(`${url}/billing`, { headers: { cookie: session } })).text(), /Subscribe · \$10\/month/)
    // The installation owner can give a sandbox from /admin, and take it back; Stripe isn't involved.
    assert.match(await (await fetch(`${url}/admin`, { headers: { cookie: aliceCookie } })).text(), /<th>Cloud<\/th>[\s\S]*Give sandbox/)
    assert.equal((await adminPost(aliceCookie, { action: 'give', owner: made.did, plan: 'volume' })).headers.get('location')!.includes('error='), true, 'the sandbox includes its volume')
    assert.equal((await adminPost(aliceCookie, { action: 'give', owner: made.did, plan: 'sandbox' })).status, 303)
    assert.equal(loadState().billing![made.did].sandbox!.id, 'comp')
    assert.match(await (await fetch(`${url}/admin`, { headers: { cookie: aliceCookie } })).text(), /Sandbox: given<\/span> <button class="small">Take back/)
    const given = await (await fetch(`${url}/billing`, { headers: { cookie: session } })).text()
    assert.match(given, /Given by Languid/)
    assert.match(given, /Manage payment method/, 'they paid by card, so the portal is offered')
    assert.equal((await signed(sub('canceled'))).status, 200)
    assert.equal(loadState().billing![made.did].sandbox!.status, 'active', 'a Stripe event leaves a given plan alone')
    await adminPost(aliceCookie, { action: 'take', owner: made.did, plan: 'sandbox' })
    assert.equal(loadState().billing![made.did].sandbox!.status, 'canceled')
    // Give 1 month: a given sandbox with an end date, shown beside the owner and on their billing page.
    assert.match(await (await fetch(`${url}/admin`, { headers: { cookie: aliceCookie } })).text(), /Give 1 month/)
    assert.equal((await adminPost(aliceCookie, { action: 'give', owner: made.did, plan: 'sandbox', for: 'month' })).status, 303)
    const month = loadState().billing![made.did].sandbox!
    assert.equal(month.id, 'comp')
    assert.ok(Math.abs(Date.parse(month.periodEnd!) - Date.now() - 30 * 86_400_000) < 60_000)
    assert.match(await (await fetch(`${url}/admin`, { headers: { cookie: aliceCookie } })).text(), new RegExp(`Sandbox: given until ${month.periodEnd!.slice(0, 10)}`))
    assert.match(await (await fetch(`${url}/billing`, { headers: { cookie: session } })).text(), /Given by Languid until/)
  } finally {
    delete process.env.STRIPE_SECRET_KEY
    delete process.env.STRIPE_WEBHOOK_SECRET
    delete process.env.STRIPE_WEBHOOK_SECRET_TEST
  }
})

test('metered models refuse calls past the budget and add up what calls cost, plus the markup', async () => {
  const { meteredModels, budgetRefusal, BudgetError } = await import('../src/owners.ts')
  let state: any = { owners: { 'did:x': { handle: 'x', createdAt: '', budgetUsd: 1, spentUsd: 0 } } }
  const read = () => structuredClone(state)
  const save = (s: any) => (state = structuredClone(s))
  const priced = { cost: { input: 0.05, output: 0.45 } }
  let calls = 0
  const models: any = {
    streamSimple: () => (calls++, { result: async () => ({ usage: { cost: { total: 0.6 } } }) }),
    getModel: function () {
      return this === models ? 'bound' : 'unbound'
    },
  }
  const m = meteredModels(models, 'did:x', read, save)
  assert.equal(m.getModel('a', 'b'), 'bound', 'other methods still work, on the real runtime')
  await (m.streamSimple(priced as any, {} as any) as any).result()
  await new Promise((r) => setImmediate(r))
  // Charged the provider's cost plus 5%; the cost itself is kept apart.
  assert.ok(Math.abs(state.owners['did:x'].spentUsd - 0.63) < 1e-9)
  assert.ok(Math.abs(state.owners['did:x'].providerCostUsd - 0.6) < 1e-9)
  await (m.streamSimple(priced as any, {} as any) as any).result()
  await new Promise((r) => setImmediate(r))
  assert.ok(Math.abs(state.owners['did:x'].spentUsd - 1.26) < 1e-9)
  assert.ok(Math.abs(state.owners['did:x'].providerCostUsd - 1.2) < 1e-9)
  // Over budget: refused before any call.
  assert.throws(() => m.streamSimple(priced as any, {} as any), BudgetError)
  assert.equal(calls, 2)
  assert.match(budgetRefusal(state, 'did:x', priced)!, /used your \$1 of Languid credit.*\/billing/)
  // A model with no price can't be metered, so budgeted owners can't use it.
  state.owners['did:x'].budgetUsd = 100
  assert.match(budgetRefusal(state, 'did:x', { cost: { input: 0, output: 0 } })!, /no price/)
  // No budget: anything goes, and isn't metered against anyone missing from owners.
  assert.equal(budgetRefusal(state, 'did:install', { cost: { input: 0, output: 0 } }), undefined)
  const free = meteredModels(models, 'did:install', read, save)
  await (free.streamSimple(priced as any, {} as any) as any).result()
  assert.equal(state.owners['did:install'], undefined)
})

test('house models come first and guests may always run them', async () => {
  const { houseModels, guestMayUse } = await import('../src/owners.ts')
  assert.deepEqual(houseModels({ LANGUID_HOUSE_MODELS: 'together/a/B, together/c/D' }), ['together/a/B', 'together/c/D'])
  assert.deepEqual(houseModels({ LANGUID_GUEST_MODEL: 'together/a/B' }), ['together/a/B'])
  assert.deepEqual(houseModels({}), [])
  assert.equal(guestMayUse({ provider: 'together', id: 'c/D' }, ['openrouter/deepseek/'], ['together/c/D']), true)
  assert.equal(guestMayUse({ provider: 'together', id: 'c/E' }, ['openrouter/deepseek/'], ['together/c/D']), false)
})

test('extra models are added to pi models.json without overriding the owner own entries', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { mergedModelsPath } = await import('../src/models.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'models-test-'))
  const src = path.join(dir, 'models.json')
  fs.writeFileSync(src, JSON.stringify({ providers: { together: { models: [{ id: 'x/Mine', name: 'Mine' }] }, ollama: { baseUrl: 'http://l' } } }))
  const extra = { together: [{ id: 'x/Mine', name: 'Theirs' }, { id: 'x/New' }] }
  const out = JSON.parse(fs.readFileSync(mergedModelsPath(extra, src)!, 'utf8'))
  assert.deepEqual(out.providers.together.models.map((m: any) => m.name ?? m.id), ['Mine', 'x/New'])
  assert.equal(out.providers.ollama.baseUrl, 'http://l')
  assert.ok(mergedModelsPath(extra, path.join(dir, 'missing.json')))
  fs.writeFileSync(src, '{ not json')
  assert.equal(mergedModelsPath(extra, src), undefined)
})

test('Inkling on Modal per token is served from Modal and still metered; our own GPUs win', async () => {
  const { modalInkling, inklingRoute, flatRate } = await import('../src/models.ts')
  const modal = { LANGUID_MODAL_INFERENCE_URL: 'https://modal.example/v1', MODAL_INFERENCE_API_KEY: 'wk-1.ws-2' }
  assert.equal(modalInkling({}), undefined)
  assert.equal(modalInkling({ LANGUID_MODAL_INFERENCE_URL: 'https://modal.example/v1' }), undefined)
  assert.deepEqual(modalInkling(modal), { baseUrl: 'https://modal.example/v1', headers: { Authorization: 'Bearer wk-1.ws-2' } })
  assert.equal(inklingRoute({}), 'together')
  assert.equal(inklingRoute(modal), 'modal')
  assert.equal(inklingRoute({ ...modal, LANGUID_INKLING_BASE_URL: 'https://gpu.example/v1', LANGUID_INKLING_API_KEY: 'k' }), 'self-hosted')
  // Billed like Together: not flat rate.
  assert.equal(flatRate({ provider: 'together', id: 'thinkingmachines/Inkling-2-Small' }, modal), false)
})

test('Inkling on our own GPUs is served from that URL and costs nobody anything', async () => {
  const { meteredModels } = await import('../src/owners.ts')
  const { selfHostedInkling, flatRate } = await import('../src/models.ts')
  const on = { LANGUID_INKLING_BASE_URL: 'https://inkling.example/v1', LANGUID_INKLING_API_KEY: 'k' }
  assert.equal(selfHostedInkling({}), undefined)
  assert.deepEqual(selfHostedInkling(on), { baseUrl: 'https://inkling.example/v1', headers: { Authorization: 'Bearer k' }, contextWindow: 131_072 })
  const inkling = { provider: 'together', id: 'thinkingmachines/Inkling-2-Small', cost: { input: 0.3, output: 1 } }
  assert.equal(flatRate(inkling, on), true)
  assert.equal(flatRate(inkling, {}), false)
  assert.equal(flatRate({ provider: 'together', id: 'other' }, on), false)

  let state: any = { owners: { 'did:x': { handle: 'x', createdAt: '', budgetUsd: 1, spentUsd: 1 } } }
  const read = () => structuredClone(state)
  const save = (s: any) => (state = structuredClone(s))
  const models: any = { streamSimple: () => ({ result: async () => ({ usage: { input: 10, output: 5, cost: { total: 0.6 } } }) }) }
  Object.assign(process.env, on)
  try {
    // Budget spent, and still answered: nothing charged, the tokens still counted.
    await (meteredModels(models, 'did:x', read, save).streamSimple(inkling as any, {} as any) as any).result()
    await new Promise((r) => setImmediate(r))
    assert.equal(state.owners['did:x'].spentUsd, 1)
  } finally {
    delete process.env.LANGUID_INKLING_BASE_URL
    delete process.env.LANGUID_INKLING_API_KEY
  }
})

test('an OpenAI-compatible endpoint from the environment becomes a provider; models.json still wins', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { compatibleProvider, mergedModelsPath } = await import('../src/models.ts')
  assert.equal(compatibleProvider({ LANGUID_OPENAI_BASE_URL: 'http://ollama:11434/v1' }), undefined)
  const env = { LANGUID_OPENAI_BASE_URL: 'http://ollama:11434/v1', LANGUID_OPENAI_MODELS: 'qwen3:8b, llama3.3' }
  const local = compatibleProvider(env)!
  assert.equal(local.name, 'local')
  assert.equal(local.provider.apiKey, 'none')
  assert.deepEqual((local.provider.models as { id: string }[]).map((m) => m.id), ['qwen3:8b', 'llama3.3'])
  assert.equal(compatibleProvider({ ...env, LANGUID_OPENAI_API_KEY: 'sk-secret', LANGUID_OPENAI_PROVIDER: 'vllm' })!.provider.apiKey, '$LANGUID_OPENAI_API_KEY')
  assert.throws(() => compatibleProvider({ ...env, LANGUID_OPENAI_PROVIDER: 'Bad Name' }))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'models-test-'))
  const missing = path.join(dir, 'missing.json')
  const out = JSON.parse(fs.readFileSync(mergedModelsPath({}, missing, { ...env, LANGUID_OPENAI_API_KEY: 'sk-secret' })!, 'utf8'))
  assert.equal(out.providers.local.baseUrl, 'http://ollama:11434/v1')
  assert.ok(!JSON.stringify(out).includes('sk-secret'))
  const src = path.join(dir, 'models.json')
  fs.writeFileSync(src, JSON.stringify({ providers: { local: { baseUrl: 'http://mine' } } }))
  assert.equal(JSON.parse(fs.readFileSync(mergedModelsPath({}, src, env)!, 'utf8')).providers.local.baseUrl, 'http://mine')
})

test('LANGUID_DEFAULT_MODEL names a default without limiting the service keys', async () => {
  const { installDefaultModel, houseModels } = await import('../src/owners.ts')
  assert.deepEqual(installDefaultModel({ LANGUID_DEFAULT_MODEL: 'local/qwen3:8b' }), { provider: 'local', model: 'qwen3:8b' })
  assert.equal(installDefaultModel({ LANGUID_DEFAULT_MODEL: 'nonsense' }), undefined)
  assert.deepEqual(houseModels({ LANGUID_DEFAULT_MODEL: 'local/qwen3:8b' }), [])
})
