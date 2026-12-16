// `languid login` without a handle: the browser says who, from its own session or by asking.
// A fake OAuth protocol stands in for the PDS, so no dev stack is needed.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { LoginPollReply } from '../src/main.ts'
import { waitFor } from './wait.ts'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

const cli = path.resolve(import.meta.dirname, '../src/cli.ts')

test('a terminal signs in without naming an account', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-terminal-login-'))
  // This walks through more sign-ins than one address may start in a burst.
  process.env.LANGUID_RATE_LIMITS = 'off'
  const { saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')

  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  const bob = { handle: 'bob.test', did: 'did:plc:bobbobbobbobbobbobbobbob' }
  saveState({ pds: 'http://127.0.0.1:9', owner: { ...alice, password: 'unused' }, agents: {}, runners: {}, allowedDids: [bob.did] } as any)

  const handles = new Map<string, string>()
  const authorized: string[] = []
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => {
      if (handle === 'nobody.test') throw new Error('handle not found')
      handles.set(st, handle)
      authorized.push(handle)
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      const who = [alice, bob].find((p) => p.handle === handles.get(st))
      if (!who) throw new Error('unknown state')
      return { did: who.did, handle: who.handle, state: st }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => {},
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: 'install-token', url, oauth })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const post = async (p: string, body: unknown) => {
    const r = await fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, body: (await r.json()) as any }
  }
  const form = (p: string, fields: Record<string, string>, cookie?: string, origin: string | null = url) =>
    fetch(url + p, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) },
      body: new URLSearchParams(fields),
    })
  const flowCookie = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith('languid_login='))!.split(';')[0]
  const stateOf = (r: Response) => new URL(r.headers.get('location')!).searchParams.get('state')!
  const callback = (r: Response, cookie: string) => fetch(`${url}/oauth/callback?state=${stateOf(r)}&code=x`, { headers: { cookie } })
  /** A browser session for `who`, from the web sign-in form. */
  async function webSession(who: { handle: string }) {
    const started = await form('/oauth/web/start', { handle: who.handle })
    const back = await fetch(`${url}/oauth/callback?state=${stateOf(started)}&code=x`, { redirect: 'manual', headers: { cookie: flowCookie(started) } })
    return back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]
  }

  // The real CLI, with no handle: it prints the link and the code, and waits for the approval.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-terminal-login-cli-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const child = spawn(process.execPath, [cli, 'login', '--url', url], { env: { ...process.env, LANGUID_HOME: home, LANGUID_NO_BROWSER: '1' } })
  let out = ''
  // Without the terminal's colors.
  const add = (d: Buffer) => (out += String(d).replace(/\u001b\[[0-9;]*m/g, ''))
  child.stdout.on('data', add)
  child.stderr.on('data', add)
  const exited = new Promise<number | null>((resolve) => child.on('exit', resolve))
  await waitFor(() => /Terminal code\s+(\S+)/.test(out), { label: '/Terminal code\s+(\S+)/.test(out)' })
  assert.match(out, /^Sign in your terminal\n/)
  assert.match(out, /Open the link in your browser\. Approve when the codes match\./)
  const link = out.match(/(http:\/\/127\.0\.0\.1:\d+\/oauth\/login\?flow=\S+)/)![1]
  const code = out.match(/Terminal code\s+(\S+)/)![1]

  // A browser not signed in here is asked which account; that form may go on to any PDS.
  const opened = await fetch(link, { redirect: 'manual' })
  assert.equal(opened.status, 200)
  const asking = await opened.text()
  assert.match(asking, /action="\/oauth\/login\/handle"/)
  assert.match(opened.headers.get('content-security-policy')!, /form-action 'self' https: http:;/)
  const cookie = flowCookie(opened)
  const flow = new URL(link).searchParams.get('flow')!
  // The form must come from the browser that opened the link, on this service's own page.
  assert.equal((await form('/oauth/login/handle', { flow, handle: bob.handle })).status, 403)
  assert.equal((await form('/oauth/login/handle', { flow, handle: bob.handle }, cookie, null)).status, 403)
  // A handle that doesn't resolve comes back to the form, with what was typed.
  const missing = await form('/oauth/login/handle', { flow, handle: 'nobody.test' }, cookie)
  assert.equal(missing.status, 400)
  const again = await missing.text()
  assert.match(again, /could not start sign-in for nobody\.test/i)
  assert.match(again, /value="nobody\.test"/)
  const toPds = await form('/oauth/login/handle', { flow, handle: bob.handle }, cookie)
  assert.equal(toPds.status, 303)
  const confirm = await callback(toPds, cookie)
  const confirmHtml = await confirm.text()
  assert.ok(confirmHtml.includes(code), 'the confirmation page shows the code the terminal shows')
  assert.match(confirmHtml, /<span class="h">bob\.test<\/span>/)
  assert.doesNotMatch(confirmHtml.replace(/title="[^"]*"/g, ''), /did:plc:/, 'the account is shown by handle; the DID stays out of the text')
  assert.match(confirmHtml, /<button class="go" name="decision" value="approve">Approve<\/button><button class="quiet" name="decision" value="deny">Deny<\/button>/, 'one filled Approve, a quiet Deny')
  assert.match(confirmHtml, /Terminal code<\/span><code[^>]*>[A-Z0-9-]+<\/code>/, 'the code under the label the terminal prints')
  assert.doesNotMatch(confirmHtml, /<footer>/)
  assert.doesNotMatch(confirmHtml, /Use another account/, 'just signed in at the PDS: no other account to offer')
  assert.equal((await form('/oauth/login/decide', { flow, decision: 'approve' }, cookie)).status, 200)
  assert.equal(await exited, 0)
  assert.match(out, /signed in as bob\.test until \d{4}-\d\d-\d\d/)
  assert.doesNotMatch(out, /did:plc:/, 'the terminal names the account by handle only')
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'))
  assert.equal(saved.server.url, url)
  assert.deepEqual(saved.login, { did: bob.did, handle: bob.handle })

  // A browser already signed in here confirms the code as itself, with no trip to the PDS.
  const aliceWeb = await webSession(alice)
  authorized.length = 0
  const s1 = (await post('/oauth/login/start', {})).body
  const viaSession = await fetch(s1.url, { redirect: 'manual', headers: { cookie: aliceWeb } })
  assert.equal(viaSession.status, 200)
  const viaHtml = await viaSession.text()
  assert.ok(viaHtml.includes(s1.code))
  assert.match(viaHtml, /<span class="h">alice\.test<\/span>/)
  assert.match(viaHtml, /<details class="tl-other"><summary>Use another account<svg/, 'another account: folded away, with a chevron')
  assert.deepEqual(authorized, [], 'no PDS sign-in')
  const c1 = flowCookie(viaSession)
  assert.equal((await post('/oauth/login/poll', { login: s1.login, secret: s1.secret })).body.status, 'pending', 'nothing until approved')
  assert.equal((await form('/oauth/login/decide', { flow: s1.login, decision: 'approve' }, `${c1}; ${aliceWeb}`)).status, 200)
  const done = (await post('/oauth/login/poll', { login: s1.login, secret: s1.secret })).body
  assert.equal(done.status, 'done')
  assert.equal(done.did, alice.did)
  assert.equal(done.handle, alice.handle)

  // Desktop uses the same approval, even when adding another account via its PDS.
  const startDesktop = async () => (await fetch(`${url}/oauth/login/start`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'languid-desktop/0.0.14' }, body: '{}',
  })).json() as Promise<typeof s1>
  const s2 = await startDesktop()
  const first = await fetch(s2.url)
  assert.match(await first.text(), /Sign in to Languid Desktop<\/h1>/)
  const v2 = await fetch(s2.url, { redirect: 'manual', headers: { cookie: aliceWeb } })
  const choose = await v2.text()
  assert.match(choose, /alice\.test[\s\S]*Use another account/)
  assert.match(choose, /Desktop code/)
  assert.doesNotMatch(choose, /your terminal|languid login/i)
  const c2 = flowCookie(v2)
  const other = await form('/oauth/login/handle', { flow: s2.login, handle: bob.handle }, c2)
  assert.equal(other.status, 303)
  const confirmDesktop = await (await callback(other, c2)).text()
  assert.match(confirmDesktop, /<span class="h">bob\.test<\/span>/)
  assert.match(confirmDesktop, /Languid Desktop and the app shows this code.*full access.*If someone sent you this link, deny it/)
  assert.ok(confirmDesktop.includes(s2.code))
  assert.equal((await post('/oauth/login/poll', { login: s2.login, secret: s2.secret })).body.status, 'pending')
  const approved = await form('/oauth/login/decide', { flow: s2.login, decision: 'approve' }, c2)
  assert.equal(approved.status, 200)
  assert.match(await approved.text(), /Return to Languid Desktop/)
  assert.equal((await post('/oauth/login/poll', { login: s2.login, secret: s2.secret })).body.did, bob.did)

  // Naming an account other than the browser's own goes to that account's PDS.
  const s3 = (await post('/oauth/login/start', { handle: bob.handle })).body
  const v3 = await fetch(s3.url, { redirect: 'manual', headers: { cookie: aliceWeb } })
  assert.equal(v3.status, 302)
  assert.match(v3.headers.get('location')!, /^https:\/\/pds\.invalid\//)
  // Naming the browser's own account skips the PDS.
  const s4 = (await post('/oauth/login/start', { handle: alice.handle })).body
  assert.equal((await fetch(s4.url, { redirect: 'manual', headers: { cookie: aliceWeb } })).status, 200)
  // A malformed handle is still refused when one is given.
  assert.equal((await post('/oauth/login/start', { handle: 'not a handle' })).status, 400)

  // The link lasts 30 minutes, and says so in seconds for the terminal's own clock.
  const s5 = (await post('/oauth/login/start', { handle: bob.handle })).body
  assert.equal(s5.expiresIn, 1800)
  assert.ok(Math.abs(Date.parse(s5.expiresAt) - Date.now() - 1800_000) < 60_000)
  // Opening the link doesn't use it up: a link checker or preview that fetched it first, or a second
  // click, leaves it working in the browser that opened it last.
  const scanner = await fetch(s5.url, { redirect: 'manual' })
  assert.equal(scanner.status, 302)
  const person = await fetch(s5.url, { redirect: 'manual' })
  assert.equal(person.status, 302)
  assert.equal((await callback(scanner, flowCookie(scanner))).status, 400, 'the earlier opener is no longer bound to it')
  const p5 = await callback(person, flowCookie(person))
  assert.equal(p5.status, 200)
  assert.ok((await p5.text()).includes(s5.code))
  assert.equal((await form('/oauth/login/decide', { flow: s5.login, decision: 'approve' }, flowCookie(person))).status, 200)
  // Opened after approval: the page says the terminal is signed in.
  const late = await fetch(s5.url, { redirect: 'manual' })
  assert.equal(late.status, 200)
  assert.match(await late.text(), /Your terminal is signed in/)
  assert.equal((await post('/oauth/login/poll', { login: s5.login, secret: s5.secret })).body.did, bob.did)
  // Once collected, or run out: the browser is told in plain words what to do, and the terminal gets a 404 to start a new one.
  const gone = await fetch(s5.url, { redirect: 'manual' })
  assert.equal(gone.status, 404)
  const goneHtml = await gone.text()
  assert.match(goneHtml, /This sign-in link timed out\. Go back to the window where you typed languid login/)
  assert.match(goneHtml, /<a href="\/">Sign in on the web<\/a>/)
  const polled = await post('/oauth/login/poll', { login: s5.login, secret: s5.secret })
  assert.equal(polled.status, 404)
  assert.match(polled.body.message, /timed out/)
})

test('pollLogin: a link that runs out is expired, and a restart or network drop is waited out', async () => {
  const { pollLogin, LOGIN_LINKS } = await import('../src/main.ts')
  assert.ok(LOGIN_LINKS >= 2, 'a timed-out link is replaced at least once')
  const started = { login: 'l', secret: 's', expiresIn: 60 }
  const http = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status })
  // The service no longer has the link (run out, or restarted without it): a new one is needed.
  assert.deepEqual(await pollLogin(started, async () => Promise.reject(http(404)), { every: 1 }), { status: 'expired' })
  // A deploy (connection refused, 502) or rate limit in the middle: keep polling until it's approved.
  const answers: (() => Promise<LoginPollReply>)[] = [
    () => Promise.reject(new Error('fetch failed')),
    () => Promise.reject(http(502)),
    () => Promise.reject(http(429)),
    async () => ({ status: 'pending' }),
    async () => ({ status: 'done', did: 'did:plc:x', handle: 'x.test', token: 't', expiresAt: '2027-01-01T00:00:00Z' }),
  ]
  const done = await pollLogin(started, () => answers.shift()!(), { every: 1 })
  assert.equal(done.status, 'done')
  assert.equal(answers.length, 0)
  assert.deepEqual(await pollLogin(started, async () => ({ status: 'denied', message: 'no' }), { every: 1 }), { status: 'denied', message: 'no' })
  // A wrong secret is a real error.
  await assert.rejects(pollLogin(started, async () => Promise.reject(http(403)), { every: 1 }), /HTTP 403/)
  // The deadline counts on this computer's clock from expiresIn, whatever the service's clock says.
  let t = 0
  const ticking = await pollLogin({ login: 'l', secret: 's', expiresIn: 60, expiresAt: '1970-01-01T00:00:00Z' }, async () => {
    t += 30_000
    return { status: 'pending' }
  }, { every: 1, now: () => t })
  assert.deepEqual(ticking, { status: 'expired' })
  assert.equal(t, 60_000)
})

test('validateBrowserLoginUrl and browserOpener reject unsafe URLs and avoid shell launchers (H10)', async () => {
  const { browserOpener, isLoopbackOrTailnetHost, validateBrowserLoginUrl, validateServiceUrl } = await import('../src/main.ts')

  // OS browser opener prefixes: -- on macOS, rundll32 (no cmd /c) on Windows, xdg-open on Linux.
  assert.deepEqual(browserOpener('darwin'), ['open', '--'])
  assert.deepEqual(browserOpener('win32'), ['rundll32', 'url.dll,FileProtocolHandler'])
  assert.ok(!browserOpener('win32').includes('cmd'))
  assert.deepEqual(browserOpener('linux'), ['xdg-open'])

  // Loopback & Tailscale host classification.
  for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '[::1]', '100.64.0.1', '100.127.255.254', 'desk.tailnet.ts.net', '[fd7a:115c:a1e0::1]', '[fd7a:115c:a1e0:1234::5]']) {
    assert.equal(isLoopbackOrTailnetHost(host), true, `expected ${host} to be loopback/tailnet`)
  }
  for (const host of ['example.com', '192.168.1.10', '100.63.255.255', '100.128.0.1', 'ts.net', 'evilts.net', '[fd7a:115c:a1e1::1]', '[::ffff:8.8.8.8]']) {
    assert.equal(isLoopbackOrTailnetHost(host), false, `expected ${host} NOT to be loopback/tailnet`)
  }

  // Valid login URLs matching the selected service origin.
  assert.equal(
    validateBrowserLoginUrl('https://languid.ai/oauth/login?flow=abc', 'https://languid.ai'),
    'https://languid.ai/oauth/login?flow=abc',
  )
  assert.equal(
    validateBrowserLoginUrl('http://127.0.0.1:2590/oauth/login?flow=abc', 'http://127.0.0.1:2590'),
    'http://127.0.0.1:2590/oauth/login?flow=abc',
  )
  assert.equal(
    validateBrowserLoginUrl('http://localhost:2590/oauth/login?flow=abc', 'http://localhost:2590'),
    'http://localhost:2590/oauth/login?flow=abc',
  )
  assert.equal(
    validateBrowserLoginUrl('http://[::1]:2590/oauth/login?flow=abc', 'http://[::1]:2590'),
    'http://[::1]:2590/oauth/login?flow=abc',
  )
  assert.equal(
    validateBrowserLoginUrl('http://box.tail123.ts.net:2590/oauth/login?flow=abc', 'http://box.tail123.ts.net:2590'),
    'http://box.tail123.ts.net:2590/oauth/login?flow=abc',
  )
  assert.equal(
    validateBrowserLoginUrl('http://100.100.1.2:2590/oauth/login?flow=abc', 'http://100.100.1.2:2590'),
    'http://100.100.1.2:2590/oauth/login?flow=abc',
  )
  assert.equal(
    validateBrowserLoginUrl('http://[fd7a:115c:a1e0::42]:2590/oauth/login?flow=abc', 'http://[fd7a:115c:a1e0::42]:2590'),
    'http://[fd7a:115c:a1e0::42]:2590/oauth/login?flow=abc',
  )

  // Reject wrong origins, dangerous schemes, flags, control chars, whitespace, credentials, and cleartext public HTTP.
  const badUrls: [unknown, string][] = [
    ['https://evil.example/oauth/login?flow=abc', 'https://languid.ai'],
    ['https://languid.ai:8443/oauth/login?flow=abc', 'https://languid.ai'],
    ['http://languid.ai/oauth/login?flow=abc', 'https://languid.ai'],
    ['http://languid.ai/oauth/login?flow=abc', 'http://languid.ai'],
    ['file:///Applications/Calculator.app', 'https://languid.ai'],
    ['javascript:alert(1)', 'https://languid.ai'],
    ['smb://evil.example/share/run.app', 'https://languid.ai'],
    ['-a Calculator', 'https://languid.ai'],
    ['https://languid.ai/oauth/login?flow=a&b=c & calc.exe', 'https://languid.ai'],
    ['https://languid.ai/oauth/login\nhttps://evil.example', 'https://languid.ai'],
    ['https://languid.ai/oauth/login\r\n', 'https://languid.ai'],
    ['https://languid.ai/oauth/login\x1b[31m', 'https://languid.ai'],
    ['https://languid.ai/oauth/login\t', 'https://languid.ai'],
    ['https://user:pass@languid.ai/oauth/login?flow=abc', 'https://languid.ai'],
    ['', 'https://languid.ai'],
    [undefined, 'https://languid.ai'],
  ]
  for (const [candidate, service] of badUrls) {
    assert.throws(() => validateBrowserLoginUrl(candidate, service), `expected rejection for ${JSON.stringify(candidate)}`)
  }
  // A saved tailnet address whose service signs in at its public origin: the refusal says how to sign in there.
  assert.throws(
    () => validateBrowserLoginUrl('https://languid.ai/oauth/login?flow=abc', 'http://box.tail123.ts.net:2590'),
    /run: languid login --url https:\/\/languid\.ai$/,
  )

  // validateServiceUrl enforces HTTPS for non-loopback/non-Tailscale hosts unless --insecure-http is set (L7).
  assert.equal(validateServiceUrl('https://languid.ai').origin, 'https://languid.ai')
  assert.equal(validateServiceUrl('http://127.0.0.1:2590').origin, 'http://127.0.0.1:2590')
  assert.equal(validateServiceUrl('http://localhost:2590').origin, 'http://localhost:2590')
  assert.equal(validateServiceUrl('http://[::1]:2590').origin, 'http://[::1]:2590')
  assert.equal(validateServiceUrl('http://100.64.0.5:2590').origin, 'http://100.64.0.5:2590')
  assert.equal(validateServiceUrl('http://node.tailnet.ts.net:2590').origin, 'http://node.tailnet.ts.net:2590')
  assert.equal(validateServiceUrl('http://[fd7a:115c:a1e0::1]:2590').origin, 'http://[fd7a:115c:a1e0::1]:2590')
  assert.throws(() => validateServiceUrl('http://example.com'), /--insecure-http/)
  assert.throws(() => validateServiceUrl('http://192.168.1.5:2590'), /--insecure-http/)
  assert.equal(validateServiceUrl('http://example.com', { insecureHttp: true }).origin, 'http://example.com')
  assert.throws(() => validateServiceUrl('file:///etc/passwd', { insecureHttp: true }), /unsupported service URL scheme/)
  assert.throws(() => validateServiceUrl('https://languid.ai\n'), /control characters or whitespace/)
})

test('languid login refuses cleartext http:// for non-loopback/non-Tailscale URLs without --insecure-http (L7)', async (t) => {
  const { spawnSync } = await import('node:child_process')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-login-http-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const res = spawnSync(process.execPath, [cli, 'login', '--url', 'http://example.com'], {
    encoding: 'utf8',
    env: { ...process.env, LANGUID_HOME: home, LANGUID_NO_BROWSER: '1' },
  })
  assert.equal(res.status, 1)
  assert.match(res.stderr, /uses plain http:\/\/.*--insecure-http/)
})
