// `languid login` without a handle: the browser says who, from its own session or by asking.
// A fake OAuth protocol stands in for the PDS, so no dev stack is needed.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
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
      return { did: who.did, state: st }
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
  while (!/code: (\S+)/.test(out)) await new Promise((r) => setTimeout(r, 50))
  assert.match(out, /Open this to sign in:/)
  const link = out.match(/(http:\/\/127\.0\.0\.1:\d+\/oauth\/login\?flow=\S+)/)![1]
  const code = out.match(/code: (\S+)/)![1]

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
  assert.match(confirmHtml, /as <b>bob\.test<\/b>/)
  assert.doesNotMatch(confirmHtml, /Use another account/, 'just signed in at the PDS: no other account to offer')
  assert.equal((await form('/oauth/login/decide', { flow, decision: 'approve' }, cookie)).status, 200)
  assert.equal(await exited, 0)
  assert.match(out, /signed in as bob\.test did:plc:bob/)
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
  assert.match(viaHtml, /as <b>alice\.test<\/b>/)
  assert.match(viaHtml, /<summary>Use another account<\/summary>/)
  assert.deepEqual(authorized, [], 'no PDS sign-in')
  const c1 = flowCookie(viaSession)
  assert.equal((await post('/oauth/login/poll', { login: s1.login, secret: s1.secret })).body.status, 'pending', 'nothing until approved')
  assert.equal((await form('/oauth/login/decide', { flow: s1.login, decision: 'approve' }, `${c1}; ${aliceWeb}`)).status, 200)
  const done = (await post('/oauth/login/poll', { login: s1.login, secret: s1.secret })).body
  assert.equal(done.status, 'done')
  assert.equal(done.did, alice.did)
  assert.equal(done.handle, alice.handle)

  // From that page, another account goes to its PDS instead.
  const s2 = (await post('/oauth/login/start', {})).body
  const v2 = await fetch(s2.url, { redirect: 'manual', headers: { cookie: aliceWeb } })
  const c2 = flowCookie(v2)
  const other = await form('/oauth/login/handle', { flow: s2.login, handle: bob.handle }, c2)
  assert.equal(other.status, 303)
  assert.match(await (await callback(other, c2)).text(), /as <b>bob\.test<\/b>/)
  assert.equal((await form('/oauth/login/decide', { flow: s2.login, decision: 'approve' }, c2)).status, 200)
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
})
