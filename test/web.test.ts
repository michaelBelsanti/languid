// The landing page and web sign-in, with a fake OAuth protocol standing in for the owner's PDS.
// Needs no dev stack: nothing here touches a PDS.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { PdsCall } from '../src/atproto/xrpc.ts'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

/** A request with headers fetch won't send (Host). */
const raw = (port: number, p: string, headers: Record<string, string>) =>
  new Promise<http.IncomingMessage>((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path: p, headers }, (res) => (res.resume(), resolve(res))).on('error', reject).end()
  })

test('landing page and web sign-in', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-web-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')

  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  const bob = { handle: 'bob.test', did: 'did:plc:bobbobbobbobbobbobbobbob' }
  const mallory = { handle: 'mallory.test', did: 'did:plc:mallorymallorymallorym' }
  saveState({
    pds: 'http://127.0.0.1:9',
    owner: { ...alice, password: 'unused' },
    agents: { scout: { name: 'scout', agent: { handle: 'scout.test', did: 'did:plc:scoutscoutscoutscoutsco', password: 'unused' }, owner: alice.did, space: 'at://x/space/y/scout' } },
    runners: {},
    allowedDids: [bob.did],
  } as any)

  // The fake PDS: "signs in" whoever the handle names and echoes the state back.
  const handles = new Map<string, string>()
  const prompts = new Map<string, string | undefined>()
  const forgotten: string[] = []
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string, _scope?: string, o: { prompt?: string } = {}) => {
      if (handle === 'nobody.test') throw new Error('Failed to resolve identity: nobody.test')
      handles.set(st, handle)
      prompts.set(handle, o.prompt)
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      // A sign-in started at a server comes back as bob, whose handle the protocol looks up.
      if (handles.get(st)?.startsWith('https://')) return { did: bob.did, state: st, handle: bob.handle }
      const who = [alice, bob, mallory].find((p) => p.handle === handles.get(st))
      if (!who) throw new Error('unknown state')
      return { did: who.did, state: st, handle: who.handle }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async (did: string) => {
      forgotten.push(did)
    },
  }

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: 'install-token', url, oauth })
  await svc.listen()
  // A service whose URL can't be an OAuth client: no sign-in, but still a landing page.
  const port2 = await freePort()
  const svc2 = createService({ host: '127.0.0.1', port: port2, token: 'install-token', url: 'http://nimbus-host.example.ts.net:2590' })
  await svc2.listen()
  t.after(async () => {
    await svc.close()
    await svc2.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const startWeb = (handle: string, origin: string | null = url) =>
    fetch(`${url}/oauth/web/start`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) },
      body: new URLSearchParams({ handle }),
    })
  /** The browser's whole sign-in: the form, the PDS, the callback. */
  async function signIn(who: { handle: string }) {
    const started = await startWeb(who.handle)
    assert.equal(started.status, 303)
    const flow = started.headers.get('set-cookie')!
    assert.match(flow, /^languid_login=[^;]+; Path=\/oauth; Max-Age=1800; HttpOnly; SameSite=Lax$/)
    const st = new URL(started.headers.get('location')!).searchParams.get('state')!
    const flowCookie = flow.split(';')[0]
    const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flowCookie } })
    return { back, st, flowCookie }
  }
  // Home as an owner who has answered Getting to know you (its cookie), unless `about` is false.
  const home = (cookie?: string, about = true) => fetch(`${url}/`, { headers: cookie ? { cookie: about ? `${cookie}; languid_about_skip=1` : cookie } : {} })

  // Signed out: the landing page with the sign-in form. Its form may redirect off-site (to the PDS).
  const landing = await home()
  assert.equal(landing.status, 200)
  const landingHtml = await landing.text()
  assert.match(landingHtml, /<form class="signin" method="post" action="\/oauth\/web\/start">/)
  assert.match(landing.headers.get('content-security-policy')!, /form-action 'self' https: http:;/)
  assert.match(landing.headers.get('content-security-policy')!, /default-src 'none'/)
  assert.equal(landing.headers.get('referrer-policy'), 'same-origin')
  // Cloudflare adds nothing to a page (its Web Analytics script would break the CSP). Signed out, the edge may keep it.
  assert.match(landing.headers.get('cache-control')!, /no-transform/)
  assert.match(landing.headers.get('cache-control')!, /^public, .*s-maxage=600/)
  assert.equal(landing.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(landing.headers.get('x-frame-options'), 'DENY')
  assert.equal(landing.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.equal(landing.headers.get('permissions-policy'), 'microphone=()')
  assert.equal(landing.headers.get('strict-transport-security'), null, 'no HSTS on HTTP loopback')
  // The snail: inline in the header (no fetch), and the tab icon at /favicon.svg.
  assert.match(landingHtml, /<a class="mark" href="\/"><svg class="logo" viewBox="6.5 18.5 53.5 38.5" fill="none" stroke="currentColor"[^>]*aria-hidden="true"><path d="M/)
  // It says it's open source, and under which license.
  assert.match(landingHtml, /<a href="https:\/\/tangled\.org\/cameron\.stream\/languid">Source code<\/a> · MIT/)
  // The garden sits behind the hero, hidden from screen readers, ahead of the kicker and heading.
  assert.match(landingHtml, /<section class="hero" id="sign-in"><div class="garden" aria-hidden="true">[^]*?<\/div><p class="lede">Your agent, everywhere\.<\/p><h1>AI at a human pace<\/h1><p class="sub">Every conversation and memory in one place, on any model\.<\/p>/)
  assert.match(landingHtml, /<ul class="units" aria-label="What you get"><li><svg [^]*?<\/svg>Yours, wherever you go\.<\/li><li><svg [^]*?<\/svg>Long and short term memory\.<\/li><li><svg [^]*?<\/svg>At home in every app\.<\/li><\/ul>/)
  assert.equal(landingHtml.match(/<li><svg viewBox="0 0 200 200" aria-hidden="true"/g)?.length, 3)
  // Its only script is /docs.js, for the copy button: nothing inline.
  assert.match(landingHtml, /<script src="\/docs\.js\?v=[0-9a-f]{10}" defer><\/script>/)
  assert.doesNotMatch(landingHtml, /<script>/)
  assert.match(landing.headers.get('content-security-policy')!, /script-src 'self'/)
  // Without open sign-in, someone without an invite is told to ask for one; nobody is named, and no host is assumed.
  assert.match(landingHtml, /New here\? This Languid is invite-only\. Ask whoever runs it for an invite link\./)
  assert.doesNotMatch(landingHtml.replace(/<head>[\s\S]*?<\/head>|<meta[^>]*>/g, ''), /cameron\.stream on Bluesky|December 1|placeholder="you\.languid|class="hint"/)
  // The handle field: an @, suggestions as a combobox, and Bluesky CDN avatars allowed.
  assert.match(landingHtml, /<span class="at" aria-hidden="true">@<\/span><input name="handle" id="handle"[^>]*role="combobox"/)
  assert.match(landing.headers.get('content-security-policy')!, /connect-src 'self'/)
  // Versioned by content, so a changed icon replaces cached ones.
  const iconHref = landingHtml.match(/<link rel="icon" href="(\/favicon\.svg\?v=[0-9a-f]{10})" type="image\/svg\+xml">/)?.[1]
  assert.ok(iconHref, 'favicon link carries a content hash')
  assert.equal((await fetch(`${url}${iconHref}`)).status, 200)
  assert.match(landing.headers.get('content-security-policy')!, /img-src 'self' data: https:\/\/cdn\.bsky\.app;/)
  const icon = await fetch(`${url}/favicon.svg`)
  assert.equal(icon.status, 200)
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml')
  assert.equal(icon.headers.get('x-content-type-options'), 'nosniff')
  const iconSvg = await icon.text()
  assert.match(iconSvg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.doesNotMatch(iconSvg, /<script|on[a-z]+=/i)
  // The shared CSS is one stylesheet in the head, at an address versioned by content, cached for good and
  // compressed (src/static-css.ts); pages don't inline it.
  const cssHref = landingHtml.match(/<link rel="stylesheet" href="(\/static\/app\.[0-9a-f]{10}\.css)">/)?.[1]
  assert.ok(cssHref, 'stylesheet URL carries a content hash')
  assert.ok(landingHtml.indexOf(cssHref) < landingHtml.indexOf('<body'))
  assert.match(landing.headers.get('content-security-policy')!, /style-src 'self' 'unsafe-inline';/)
  const sheet = await fetch(`${url}${cssHref}`, { headers: { 'accept-encoding': 'br' } })
  assert.equal(sheet.status, 200)
  assert.equal(sheet.headers.get('content-type'), 'text/css; charset=utf-8')
  assert.equal(sheet.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.equal(sheet.headers.get('content-encoding'), 'br')
  const css = await sheet.text()
  assert.doesNotMatch(landingHtml, /@font-face/)
  // The fonts come from the service too, versioned by content and cached for good: Libre Franklin for
  // text (preloaded), Comfortaa for titles, and Inter as the fallback.
  const fontHref = css.match(/@font-face\{font-family:"Libre Franklin";src:url\((\/fonts\/libre-franklin\.woff2\?v=[0-9a-f]{10})\)/)?.[1]
  assert.ok(fontHref, 'font URL carries a content hash')
  assert.match(landingHtml, new RegExp(`<link rel="preload" href="${fontHref.replace(/[?.]/g, '\\$&')}" as="font" type="font/woff2" crossorigin>`))
  assert.match(css, /@font-face\{font-family:Comfortaa;src:url\(\/fonts\/comfortaa\.woff2\?v=[0-9a-f]{10}\)/)
  assert.match(css, /@font-face\{font-family:Inter;src:url\(\/fonts\/inter\.woff2\?v=[0-9a-f]{10}\)/)
  assert.match(landing.headers.get('content-security-policy')!, /font-src 'self';/)
  const font = await fetch(`${url}${fontHref}`)
  assert.equal(font.status, 200)
  assert.equal(font.headers.get('content-type'), 'font/woff2')
  assert.match(font.headers.get('cache-control')!, /immutable/)
  assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString(), 'wOF2')
  const head = await fetch(`${url}/`, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  // localhost is sent to the origin sign-in is tied to.
  const moved = await raw(port, '/', { host: `localhost:${port}` })
  assert.equal(moved.statusCode, 302)
  assert.equal(moved.headers.location, `${url}/`)
  // A browser asking for a page that doesn't exist gets the 404 page; anything else keeps JSON.
  const missing = await fetch(`${url}/nope<script>`, { headers: { accept: 'text/html,application/xhtml+xml' } })
  assert.equal(missing.status, 404)
  const missingHtml = await missing.text()
  assert.match(missingHtml, /<div class="box-title">404<\/div><pre class="art"/)
  assert.match(missingHtml, /Nothing at \/nope%3Cscript%3E\./)
  assert.doesNotMatch(missingHtml, /<script>/)
  assert.equal((await fetch(`${url}/nope`)).status, 401)
  assert.equal((await fetch(`${url}/xrpc/nope`, { headers: { accept: 'text/html' } })).status, 401)
  // XRPC still needs a bearer token.
  assert.equal((await fetch(`${url}/xrpc/ai.languid.session.get`)).status, 401)

  // No sign-in on this service: the landing page says why and has no form.
  const off = await (await fetch(`http://127.0.0.1:${port2}/`)).text()
  assert.match(off, /Sign-in isn't available on this service: http:\/\/nimbus-host\.example\.ts\.net:2590 is not HTTPS/)
  assert.doesNotMatch(off, /<form/)

  // The form must come from this service's own page.
  assert.equal((await startWeb(alice.handle, null)).status, 403)
  assert.equal((await startWeb(alice.handle, 'https://evil.example')).status, 403)
  // A bad handle comes back to the form, with what was typed (escaped).
  const bad = await startWeb('<script>x</script>')
  assert.equal(bad.status, 400)
  const badHtml = await bad.text()
  assert.match(badHtml, /role="alert">Handle must look like/)
  assert.match(badHtml, /value="&#60;script&#62;x&#60;\/script&#62;"/)
  assert.doesNotMatch(badHtml, /<script>/)
  // A handle the PDS side can't start a sign-in for.
  const unknown = await startWeb('nobody.test')
  assert.equal(unknown.status, 400)
  const unknownHtml = await unknown.text()
  assert.match(unknownHtml, /We couldn&#39;t find nobody\.test\. Check the spelling, including the part after the dot\./)
  assert.match(unknownHtml, /value="nobody\.test"/)

  // Alice signs in: no code to confirm, a session cookie, and back to /.
  const a = await signIn(alice)
  assert.equal(a.back.status, 303)
  assert.equal(a.back.headers.get('location'), `${url}/`)
  const cookies = a.back.headers.getSetCookie()
  assert.equal(cookies.length, 2)
  assert.match(cookies[0], /^languid_login=; Path=\/oauth; Max-Age=0;/)
  assert.match(cookies[1], /^languid_session=lgs_[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/)
  const session = cookies[1].split(';')[0]
  const token = session.split('=')[1]
  // Only the token's hash is kept, marked as a browser session.
  const kept = Object.values(loadState().sessions!)
  assert.deepEqual(kept.map((s) => [s.did, s.kind]), [[alice.did, 'web']])
  assert.ok(!JSON.stringify(loadState()).includes(token))

  // Signed in: her page, with her agents.
  // Getting to know you is its own page.
  assert.match(await (await fetch(`${url}/about`, { headers: { cookie: session } })).text(), /What do you want help with first\?/)
  const mine = await home(session)
  assert.equal(mine.status, 200)
  const mineHtml = await mine.text()
  assert.ok(mineHtml.includes('alice.test'), 'the sidebar says who is signed in')
  // Home is about the agent the sidebar shows: a composer for it, then setup (a computer first), and New agent out of the way.
  assert.match(mineHtml, /<form class="ask" method="post" action="\/home" data-base="[^"]+" data-approval="ask"><input type="hidden" name="action" value="send"><input type="hidden" name="agent" value="scout">/)
  assert.match(mineHtml, /<details class="setup"><summary aria-label="Set up Languid">.*?<details class="step" open><summary><span class="ck"><\/span><span class="t">Connect this computer<\/span>/s)
  assert.ok(mineHtml.indexOf('class="ask"') < mineHtml.indexOf('class="setup"'))
  // What they use Languid for is asked in About you, never on Home, which stays one centered column.
  assert.doesNotMatch(mineHtml, /What brings you to Languid|class="about"/)
  // New agent has its own page, from the switcher.
  assert.match(mineHtml, /<a class="act" href="\/agents\/new">/)
  assert.match(await (await fetch(`${url}/agents/new`, { headers: { cookie: session } })).text(), /<form class="wl-name na-form" id="new-agent" method="post" action="\/agents\/new">/)
  // New agent: only from this service's own page, and a name that's taken comes back as a line under the form.
  const make = (name: string, origin?: string) =>
    fetch(`${url}/agents/new`, { method: 'POST', redirect: 'manual', headers: { cookie: session, ...(origin ? { origin } : {}), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name }) })
  assert.equal((await make('another', 'https://evil.example')).status, 403)
  const taken = await make('  Scout  ', url)
  assert.equal(taken.status, 303)
  assert.match(taken.headers.get('location')!, /^\/agents\/new\?error=/)
  // Server-issued notice renders once (suggesting a free name); forged query-param notices are ignored.
  const takenPath = taken.headers.get('location')!.split('#')[0]
  const takenHtml = await (await fetch(`${url}${takenPath}`, { headers: { cookie: session } })).text()
  assert.match(takenHtml, /scout.*taken.*alice-scout/)
  assert.match(takenHtml, /id="agent-name" name="name"[^>]*value="Scout"/, 'the typed name comes back')
  assert.doesNotMatch(await (await fetch(`${url}${takenPath}`, { headers: { cookie: session } })).text(), /scout.*taken/, 'notice is consumed once')
  const spoofed = await (await fetch(`${url}/?error=Account+suspended+visit+evil.example&deleted=FakeAgent`, { headers: { cookie: session } })).text()
  assert.doesNotMatch(spoofed, /Account suspended/)
  assert.doesNotMatch(spoofed, /FakeAgent/)
  // Home's header has the agent switcher, which lists their agents; the rail's account menu signs them out.
  assert.match(mineHtml, /<header class="app-top"><label[^]*?<div class="top-crumb"><details class="switch agent-switch" id="agent-switch">[^]*?<a class="acct agent [a-z]+" href="\/agents\/scout\.test"/)
  assert.doesNotMatch(mineHtml, /<!--languid:app-agent-->/)
  assert.match(mineHtml, /action="\/oauth\/web\/logout"/)
  // A browser session is never an XRPC bearer token.
  assert.equal((await fetch(`${url}/xrpc/ai.languid.session.get`, { headers: { authorization: `Bearer ${token}` } })).status, 401)
  assert.equal((await fetch(`${url}/xrpc/ai.languid.session.get`, { headers: { cookie: session } })).status, 401)

  // The callback works once, and only for the browser that started it.
  assert.equal((await fetch(`${url}/oauth/callback?state=${a.st}&code=x`, { redirect: 'manual', headers: { cookie: a.flowCookie } })).status, 400)
  const started = await startWeb(bob.handle)
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  // Without the flow cookie it loads itself once more from this origin, then gives up.
  assert.match(await (await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual' })).text(), /languid_retry=1/)
  assert.equal((await fetch(`${url}/oauth/callback?state=${st}&code=x&languid_retry=1`, { redirect: 'manual' })).status, 400)
  assert.equal((await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: 'languid_login=someone-else' } })).status, 400)

  // Someone not invited sees why, gets no session, and nothing is kept.
  const m = await signIn(mallory)
  assert.equal(m.back.status, 403)
  const mHtml = await m.back.text()
  assert.match(mHtml, /doesn't have a Languid account yet/)
  assert.match(mHtml, /Send this account ID to whoever runs the service/)
  assert.ok(mHtml.includes(mallory.did))
  assert.ok(!m.back.headers.getSetCookie().some((c) => c.startsWith('languid_session=')))
  assert.equal(Object.values(loadState().sessions!).filter((s) => s.did === mallory.did).length, 0)

  // Cancelling at the PDS goes back to the landing page with a neutral note.
  const toCancel = await startWeb(alice.handle)
  const cancelSt = new URL(toCancel.headers.get('location')!).searchParams.get('state')!
  const cancelled = await fetch(`${url}/oauth/callback?error=access_denied&state=${cancelSt}`, { redirect: 'manual', headers: { cookie: toCancel.headers.get('set-cookie')!.split(';')[0] } })
  assert.equal(cancelled.status, 303)
  assert.equal(cancelled.headers.get('location'), '/?signin=cancelled')
  assert.match(await (await fetch(`${url}/?signin=cancelled`)).text(), /<p class="notice" role="status">Sign-in cancelled\.<\/p>/)
  // Any other failure coming back shows on the landing page.
  const stale = await fetch(`${url}/oauth/callback?state=nope&code=x&languid_retry=1`, { redirect: 'manual' })
  assert.equal(stale.status, 400)
  assert.match(await stale.text(), /class="hero"[\s\S]*timed out or was started in another browser/)

  // With a resolver, a handle not invited here is told so before anyone goes to their PDS.
  const resolving = oauth as typeof oauth & { resolve?: (h: string) => Promise<string | null> }
  resolving.resolve = async (h: string) => [alice, bob, mallory].find((p) => p.handle === h)?.did ?? null
  const early = await startWeb(mallory.handle)
  assert.equal(early.status, 403)
  const earlyHtml = await early.text()
  assert.match(earlyHtml, /There&#39;s no Languid account for mallory\.test yet\./)
  assert.match(earlyHtml, /invite-only/)
  assert.ok(!early.headers.get('location'))
  const ghost = await startWeb('ghost.test')
  assert.equal(ghost.status, 400)
  assert.match(await ghost.text(), /We couldn&#39;t find ghost\.test/)
  assert.equal((await startWeb(alice.handle)).status, 303, 'an invited account still goes to its PDS')
  delete resolving.resolve

  // A listed DID can sign in too; with no agents yet, Home is the full-screen welcome to a first agent.
  const b = await signIn(bob)
  assert.equal(b.back.status, 303)
  const bobSession = b.back.headers.getSetCookie()[1].split(';')[0]
  const bobHome = await (await home(bobSession)).text()
  assert.match(bobHome, /<title>Welcome · Languid<\/title>/)
  assert.match(bobHome, /(?:Where does your agent live\?|Name your agent\.)/)
  assert.ok(!bobHome.includes('Pick a first job'), 'no job to pick')
  assert.ok(!bobHome.includes('<aside class="app-nav'), 'the welcome page has no rail')
  assert.match(bobHome, /<form method="post" action="\/oauth\/web\/logout">/, 'a new owner can still sign out')
  // One step: a free name filled in (another a click away), and the handle with the PDS's domain; Start makes the agent.
  const nameStep = await fetch(`${url}/`, { headers: { cookie: bobSession } })
  assert.match(nameStep.headers.get('content-security-policy')!, /script-src 'self'; connect-src 'self'/)
  const nameHtml = await nameStep.text()
  // Start posts the welcome form. 'hello' is its empty default, not a message.
  assert.match(nameHtml, /<form method="post" action="\/agents\/new" class="wl-body wl-name"><input type="hidden" name="job" value="hello">/)
  assert.ok(!nameHtml.includes('First message'), 'no First message step')
  const offered = /data-names="([^"]+)"/.exec(nameHtml)![1].split(',')
  assert.ok(offered.length >= 3, 'suggested names')
  assert.ok(!offered.includes('Scout'), 'a taken name is not suggested')
  assert.match(nameHtml, new RegExp(`id="agent-name" name="name"[^>]*value="${offered[0]}"`), 'the first free name, filled in')
  assert.match(nameHtml, new RegExp(`id="agent-handle" name="handle"[^>]*value="${offered[0].toLowerCase()}"[^>]*><span>[^<]*</span>`), "the handle, then its domain (none here: this PDS is down)")
  const welcomeJs = await fetch(`${url}${/<script src="(\/welcome\.js\?v=[0-9a-f]+)"/.exec(nameHtml)![1]}`)
  assert.equal(welcomeJs.status, 200)
  assert.match(welcomeJs.headers.get('content-type')!, /javascript/)
  assert.match(await welcomeJs.text(), /\/agents\/available\?handle=/)
  // Whether a handle is free: signed in only, and a nearby free one when it's taken.
  const available = async (h: string, cookie = bobSession) => {
    const r = await fetch(`${url}/agents/available?handle=${encodeURIComponent(h)}`, { headers: cookie ? { cookie } : {} })
    assert.equal(r.headers.get('cache-control'), 'no-store')
    return { status: r.status, body: await r.json() }
  }
  assert.equal((await available('scout', '')).status, 401)
  assert.deepEqual((await available('basil-bot')).body, { available: true })
  assert.deepEqual((await available('scout')).body, { available: false, suggestion: 'scout-2' })
  assert.deepEqual((await available('Bad Handle')).body, { available: false })
  assert.deepEqual((await available('a--b')).body, { available: false })

  // Signing out needs this service's page; then the session is gone and the cookie cleared.
  const logout = (cookie: string, origin?: string) =>
    fetch(`${url}/oauth/web/logout`, { method: 'POST', redirect: 'manual', headers: { cookie, ...(origin ? { origin } : {}) } })
  assert.equal((await logout(session, 'https://evil.example')).status, 403)
  assert.match(await (await home(session)).text(), /<form class="ask"/)
  const out = await logout(session, url)
  assert.equal(out.status, 303)
  assert.equal(out.headers.get('location'), '/')
  assert.match(out.headers.get('set-cookie')!, /^languid_session=; Path=\/; Max-Age=0;/)
  assert.match(await (await home(session)).text(), /action="\/oauth\/web\/start"/)
  assert.deepEqual(Object.values(loadState().sessions!).map((s) => s.did), [bob.did])
  assert.deepEqual(forgotten, [alice.did], 'logging out the last session forgets the ATProto OAuth session')

  // Another account: Bob is signed in, and adds Alice. Both stay signed in, Alice in use.
  {
    const bobToken = bobSession.split('=')[1]
    const started = await startWeb(alice.handle)
    const st = new URL(started.headers.get('location')!).searchParams.get('state')!
    const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: `${started.headers.get('set-cookie')!.split(';')[0]}; ${bobSession}` } })
    assert.equal(back.status, 303)
    const set = back.headers.getSetCookie()
    assert.equal(set.length, 3)
    assert.match(set[1], /^languid_session=lgs_/)
    assert.equal(set[2].split(';')[0], `languid_accounts=${bobToken}`)
    assert.match(set[2], /; HttpOnly; SameSite=Lax$/)
    const aliceSession = set[1].split(';')[0]
    const both = `${aliceSession}; languid_accounts=${bobToken}`
    // The account menu: Alice in use, Bob a click away, adding another, and signing out.
    const html = await (await home(both)).text()
    assert.match(html, /<div class="acct current" aria-current="true">.*?alice\.test/)
    assert.ok(html.includes(`<form method="post" action="/oauth/web/switch"><input type="hidden" name="did" value="${bob.did}">`))
    assert.match(html, /href="\/\?add">.*?Add another account/)
    assert.doesNotMatch(html, /@(alice|bob)\.test/)
    // Adding another shows the sign-in form, still signed in.
    assert.match(await (await fetch(`${url}/?add`, { headers: { cookie: both } })).text(), /Add another account.*action="\/oauth\/web\/start"/s)
    // Switching: only from this service's page, and only to an account this browser holds.
    const sw = (cookie: string, did: string, origin = url) =>
      fetch(`${url}/oauth/web/switch`, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ did }) })
    assert.equal((await sw(both, bob.did, 'https://evil.example')).status, 403)
    assert.equal((await sw(aliceSession, bob.did)).headers.getSetCookie().length, 0)
    const switched = await sw(both, bob.did)
    assert.equal(switched.status, 303)
    const sc = switched.headers.getSetCookie().map((c) => c.split(';')[0])
    assert.deepEqual(sc, [bobSession, `languid_accounts=${aliceSession.split('=')[1]}`])
    // Bob has no agent, so Home is the welcome page; the account menu is on every other page.
    assert.match(await (await fetch(`${url}/usage`, { headers: { cookie: sc.join('; ') } })).text(), /<div class="acct current" aria-current="true">.*?bob\.test/)
    // Signing out of Alice leaves Bob signed in, in use.
    const out = await logout(both, url)
    assert.deepEqual(out.headers.getSetCookie().map((c) => c.split(';')[0]), [bobSession, 'languid_accounts='])
    assert.deepEqual(Object.values(loadState().sessions!).map((s) => s.did), [bob.did])
  }

  // A CLI session token in the cookie doesn't open the pages (and still works as a bearer token).
  const { hashToken } = await import('../src/hub.ts')
  const cliToken = `lgs_${'a'.repeat(43)}`
  const st2 = loadState()
  st2.sessions![hashToken(cliToken)] = { did: alice.did, handle: alice.handle, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }
  saveState(st2)
  const whoResp = await fetch(`${url}/xrpc/ai.languid.session.get`, { headers: { authorization: `Bearer ${cliToken}` } })
  assert.equal(whoResp.status, 200)
  assert.equal(whoResp.headers.get('x-content-type-options'), 'nosniff')
  assert.match(await (await home(`languid_session=${cliToken}`)).text(), /action="\/oauth\/web\/start"/)

  // Signing out a web session when another active session (the CLI session) remains must NOT call oauth.forget.
  {
    const beforeForget = forgotten.length
    const a2 = await signIn(alice)
    const a2Session = a2.back.headers.getSetCookie()[1].split(';')[0]
    const out2 = await logout(a2Session, url)
    assert.equal(out2.status, 303)
    assert.equal(forgotten.length, beforeForget, 'another active session remains for Alice')
  }

  // An expired browser session doesn't open them either.
  assert.match(await (await home(bobSession)).text(), /(?:Where does your agent live\?|Name your agent\.)/, 'still signed in (Bob has no agent, so the welcome page)')
  // Bob's first agent: a handle that's taken comes back with a free one to try; then "Basil Bot" makes basil-bot, named as typed.
  const first = (body: Record<string, string>) =>
    fetch(`${url}/agents/new`, { method: 'POST', redirect: 'manual', headers: { cookie: bobSession, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ job: 'plan', ...body }) })
  const takenHandle = await first({ name: 'Scout' })
  assert.equal(takenHandle.status, 303)
  const takenAt = new URL(takenHandle.headers.get('location')!, url)
  assert.equal(takenAt.searchParams.get('name'), 'Scout')
  assert.equal(takenAt.searchParams.get('handle'), 'scout')
  assert.match(takenAt.searchParams.get('error')!, /^The handle scout is taken\. Try scout-2\.$/)
  const backHtml = await (await fetch(takenAt, { headers: { cookie: bobSession } })).text()
  assert.match(backHtml, /is taken\. Try scout-2\./)
  assert.match(backHtml, /name="name"[^>]*value="Scout"/)
  assert.match(backHtml, /<input type="hidden" name="job" value="plan">/, 'the draft choice goes along to the next step')
  const made = await first({ name: '  Basil Bot ', handle: '' })
  assert.equal(made.status, 200)
  // This test's PDS is down, so making the account fails after the waking page; the way back keeps the name as typed and its handle.
  const waking = await made.text()
  assert.ok(waking.includes('Basil Bot'), 'the waking page names the agent as typed')
  const madeBack = new URL(/url=([^"]+)"/.exec(waking)![1].replaceAll('&#38;', '&'), url)
  assert.equal(madeBack.searchParams.get('name'), 'Basil Bot')
  assert.equal(madeBack.searchParams.get('handle'), 'basil-bot')
  assert.equal(loadState().agents['basil-bot'], undefined)
  const st3 = loadState()
  for (const s of Object.values(st3.sessions!)) s.expiresAt = new Date(Date.now() - 1000).toISOString()
  saveState(st3)
  assert.match(await (await home(bobSession)).text(), /action="\/oauth\/web\/start"/)

  // A server's address in the handle field signs in there; the handle comes back from the account.
  const atServer = await startWeb('https://pds.example.com')
  assert.equal(atServer.status, 303)
  assert.equal(prompts.get('https://pds.example.com'), undefined)
  const sst = new URL(atServer.headers.get('location')!).searchParams.get('state')!
  const sBack = await fetch(`${url}/oauth/callback?state=${sst}&code=x`, { redirect: 'manual', headers: { cookie: atServer.headers.get('set-cookie')!.split(';')[0] } })
  assert.equal(sBack.status, 303)
  assert.ok(sBack.headers.getSetCookie().some((c) => c.startsWith('languid_session=')))
  // Create an account: the chosen server with prompt=create; a bad address goes back to the form with why.
  const create = (server: string) => fetch(`${url}/oauth/web/create`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url }, body: new URLSearchParams({ server }) })
  assert.equal((await create('bsky.social')).status, 303)
  assert.equal(prompts.get('https://bsky.social'), 'create')
  const badServer = await create('not a server')
  assert.equal(badServer.status, 400)
  assert.match(await badServer.text(), /Enter a server address, like bsky\.social/)
  // A bare word that isn't a handle here asks for the whole handle.
  assert.match(await (await startWeb('marigold')).text(), /Type your whole handle, including the part after the dot, like marigold\.bsky\.social\./)
})

test('a public service: www goes to the origin, other names link to it', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-web-public-'))
  const { saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')
  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  saveState({ pds: 'http://127.0.0.1:9', owner: { ...alice, password: 'unused' }, agents: {}, runners: {} } as any)
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async () => new URL('https://pds.invalid/'),
    callback: async () => ({ did: alice.did, state: null }),
    act: async () => {
      throw new Error('unused')
    },
    forget: async () => {},
  }
  const port = await freePort()
  const svc = createService({ host: '127.0.0.1', port, token: 'install-token', url: 'https://languid.example', oauth })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const body = (res: http.IncomingMessage) =>
    new Promise<string>((resolve) => {
      let s = ''
      res.on('data', (d) => (s += d))
      res.on('end', () => resolve(s))
    })
  const get = (host: string) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      http.request({ host: '127.0.0.1', port, path: '/', headers: { host } }, resolve).on('error', reject).end()
    })

  const www = await get('www.languid.example')
  www.resume()
  assert.equal(www.statusCode, 301)
  assert.equal(www.headers.location, 'https://languid.example/')
  // Another name (the tailnet's, say): no redirect, no form; a link to where sign-in works.
  const other = await get('nimbus-host.example.ts.net:2590')
  assert.equal(other.statusCode, 200)
  const otherHtml = await body(other)
  assert.match(otherHtml, /Sign in at <a href="https:\/\/languid\.example\/">languid\.example<\/a>/)
  assert.doesNotMatch(otherHtml, /<form/)
  const origin = await get('languid.example')
  assert.equal(origin.statusCode, 200)
  assert.equal(origin.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains')
  assert.equal(origin.headers['x-content-type-options'], 'nosniff')
  assert.equal(origin.headers['x-frame-options'], 'DENY')
  assert.equal(origin.headers['cross-origin-opener-policy'], 'same-origin')
  assert.equal(origin.headers['permissions-policy'], 'microphone=()')
  assert.match(await body(origin), /action="\/oauth\/web\/start"/)

  // Invites carry the service's own address, for the join command.
  const inv = await fetch(`http://127.0.0.1:${port}/xrpc/ai.languid.computer.invite`, {
    method: 'POST',
    headers: { authorization: 'Bearer install-token', 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(inv.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(inv.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains')
  assert.equal(((await inv.json()) as any).url, 'https://languid.example')
})

test('clients on the service host get a direct address when the URL is public', async () => {
  const { localClientUrl } = await import('../src/server.ts')
  assert.equal(localClientUrl('https://languid.ai', '0.0.0.0', 2590, 'nimbus-host.x.ts.net'), 'http://127.0.0.1:2590')
  assert.equal(localClientUrl('https://languid.ai', '100.101.1.2', 2590, 'nimbus-host.x.ts.net'), 'http://nimbus-host.x.ts.net:2590')
  assert.equal(localClientUrl('https://languid.ai', '::1', 2590), 'http://[::1]:2590')
  // Not public: unchanged.
  assert.equal(localClientUrl('http://nimbus-host.x.ts.net:2590', '100.101.1.2', 2590, 'nimbus-host.x.ts.net'), 'http://nimbus-host.x.ts.net:2590')
  assert.equal(localClientUrl('http://127.0.0.1:2590', '127.0.0.1', 2590), 'http://127.0.0.1:2590')
})

test('chatPage allows microphone=(self) while other pages deny microphone', async () => {
  const { chatPage, simplePage } = await import('../src/web.ts')
  const chat = chatPage({
    agent: 'scout', handle: 'scout.test', thread: undefined, threads: [], items: [], hidden: 0,
    computers: [], model: 'faux/faux-1', models: [], favoriteModels: [], recentModels: [], houseModels: [],
  })
  assert.equal(chat.headers['permissions-policy'], 'microphone=(self)')
  assert.equal(chat.headers['x-content-type-options'], 'nosniff')
  assert.equal(chat.headers['x-frame-options'], 'DENY')
  assert.equal(chat.headers['cross-origin-opener-policy'], 'same-origin')
  const other = simplePage(200, 'Hi', '<p>ok</p>')
  assert.equal(other.headers['permissions-policy'], 'microphone=()')
})

test('an agent on the owner\'s own account reads as You, its handle and Working', async () => {
  const { chatPage, agentSwitch, appRail, isOwnAccountAgent, workingLabel } = await import('../src/web.ts')
  assert.equal(isOwnAccountAgent('did:plc:me', 'did:plc:me'), true)
  assert.equal(isOwnAccountAgent('did:plc:other', 'did:plc:me'), false)
  assert.equal(isOwnAccountAgent(undefined, undefined), false)
  assert.equal(workingLabel('cameron-stream', true), 'Working')
  assert.equal(workingLabel('scout'), 'scout is working')
  const base = { thread: undefined, threads: [], items: [], hidden: 0, computers: [], model: 'faux/faux-1', models: [], favoriteModels: [], recentModels: [], houseModels: [] }
  const own = String(chatPage({ ...base, agent: 'cameron-stream', handle: 'cameron.stream', you: true }).body)
  assert.match(own, /placeholder="Message cameron\.stream"/)
  assert.match(own, /data-you /)
  const other = String(chatPage({ ...base, agent: 'scout', handle: 'scout.test' }).body)
  assert.match(other, /placeholder="Message scout"/)
  assert.doesNotMatch(other, /data-you/)
  const nav = agentSwitch({ handle: 'cameron.stream', path: '/agents/cameron-stream', agents: [{ name: 'cameron-stream', handle: 'cameron.stream', you: true }, { name: 'scout', handle: 'scout.test' }] })
  // The switcher names the owner's own account by its handle (Cameron, 2026-12-03).
  assert.match(nav, /<summary title="Switch agent" data-nav="switch-agent"><span class="name">cameron\.stream<\/span>/)
  assert.match(nav, /<span class="name">cameron\.stream<\/span>/)
  assert.doesNotMatch(nav, />You<|>cameron-stream</)
  assert.match(nav, /<span class="name">scout<\/span>/)
  // Profile stays on the button. In the account list the picture sits over the initial in case it fails to load.
  const pic = '/avatar/did:plc:abcdefghijklmnopqrstuvwx?v=bafkreiabc'
  const withPic = appRail({ handle: 'cameron.stream', avatar: pic, path: '/', agents: [{ name: 'scout', handle: 'scout.test', avatar: pic }] })
  assert.match(withPic, /<summary title="cameron\.stream" aria-label="Account: cameron\.stream" data-nav="account" class="rb"><svg [^>]+><path [^>]+><\/svg><span class="rl">cameron\.stream<\/span><\/summary>/)
  assert.match(withPic, /class="acct current" aria-current="true"><span class="avatar" aria-hidden="true">C<img src="\/avatar\/did:plc:abcdefghijklmnopqrstuvwx\?v=bafkreiabc" alt=""/)
  // The header's agent switcher shows no pictures (Cameron, 2026-12-08).
  assert.doesNotMatch(agentSwitch({ handle: 'cameron.stream', path: '/', agents: [{ name: 'scout', handle: 'scout.test', avatar: pic }] }), /<img/)
  // No shell anywhere on the rail but the snail at its top.
  assert.doesNotMatch(appRail({ handle: 'cameron.stream', path: '/', agents: [{ name: 'cameron-stream', handle: 'cameron.stream', you: true, avatar: pic, state: 'running' }] }), /class="shell/)
  // Approvals ask as the handle, and the tab shows the thread (or Languid), not the agent's name.
  const call = { id: 'c1', tool: 'bash', arguments: '{"command":"ls"}' }
  const threads = [{ rkey: 't1', title: 'Friendly greeting', name: 'Friendly greeting', preview: '', updatedAt: new Date().toISOString() }]
  const run = { id: 'r1', since: 0, calls: [], approvals: [call] }
  const ownRun = String(chatPage({ ...base, agent: 'cameron-stream', handle: 'cameron.stream', you: true, thread: 't1', threads, run }).body)
  assert.match(ownRun, /<p class="q">cameron\.stream would like to /)
  assert.match(ownRun, /<title>Friendly greeting · Languid<\/title>/)
  // Always allow's hover text names the handle too.
  const ownAlways = String(chatPage({ ...base, agent: 'cameron-stream', handle: 'cameron.stream', you: true, thread: 't1', threads, run: { ...run, approvals: [{ ...call, computer: 'mac', always: { command: 'ls' } }] } }).body)
  assert.match(ownAlways, /title="Allow, and from now on let cameron\.stream run /)
  assert.doesNotMatch(ownAlways, /let cameron-stream /)
  assert.match(own, /<title>Languid<\/title>/)
  const otherRun = String(chatPage({ ...base, agent: 'scout', handle: 'scout.test', thread: 't1', threads, run }).body)
  assert.match(otherRun, /<p class="q">scout would like to /)
  assert.match(otherRun, /<title>scout · Languid<\/title>/)
  const { approvalsList } = await import('../src/inbox-page.ts')
  const item = { uri: 'at://x/y/z', agent: 'cameron-stream', agentName: 'cameron-stream', thread: 't1', tool: 'bash', arguments: '{"command":"ls"}', createdAt: new Date().toISOString() }
  assert.match(approvalsList([{ ...item, askName: 'cameron.stream' }], { action: '/inbox', now: Date.now() }), /<p class="q">cameron\.stream would like to /)
  assert.match(approvalsList([item], { action: '/inbox', now: Date.now() }), /<p class="q">cameron-stream would like to /)
  assert.match(approvalsList([{ ...item, askName: 'cameron.stream', threadTitle: 'Hi' }], { action: '/inbox', now: Date.now() }), />cameron\.stream&nbsp;·&nbsp;Hi<\/a>/)
  assert.match(approvalsList([{ ...item, threadTitle: 'Hi' }], { action: '/inbox', now: Date.now() }), />cameron-stream&nbsp;·&nbsp;Hi<\/a>/)
})

test('C1, H1, M9, M11, and L6 server security regressions (no dev stack)', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-sec-'))
  const beforeStripeKey = process.env.STRIPE_SECRET_KEY
  const beforeStripeHook = process.env.STRIPE_WEBHOOK_SECRET
  process.env.STRIPE_SECRET_KEY = 'sk_test_dummy'
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy'
  t.after(() => {
    if (beforeStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY
    else process.env.STRIPE_SECRET_KEY = beforeStripeKey
    if (beforeStripeHook === undefined) delete process.env.STRIPE_WEBHOOK_SECRET
    else process.env.STRIPE_WEBHOOK_SECRET = beforeStripeHook
  })

  const { loadState, saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { checkAgentName, normalizeAgentName } = await import('../src/manager.ts')
  const { suggestedAgentName } = await import('../src/web.ts')

  // M9: checkAgentName rejects -- and trailing -
  assert.doesNotThrow(() => checkAgentName('scout-1'))
  assert.doesNotThrow(() => checkAgentName('a'))
  for (const bad of ['foo--bar', 'xn--puny', 'scout-', '-scout', 'Scout', 'a_b', '']) {
    assert.throws(() => checkAgentName(bad), /Agent name/, `expected rejection for "${bad}"`)
  }
  assert.equal(normalizeAgentName('  My_Agent  '), 'my-agent')
  assert.equal(normalizeAgentName('Scout -- One'), 'scout-one')
  assert.equal(normalizeAgentName('---'), '')
  // Suggested first-agent names stay within the 31-character limit even with a `-2` suffix.
  const longSuggested = suggestedAgentName('a'.repeat(30) + '.languid.ai')
  assert.ok(`${longSuggested}-2`.length <= 31)
  assert.doesNotThrow(() => checkAgentName(`${longSuggested}-2`))

  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  const bob = { handle: 'bob.test', did: 'did:plc:bobbobbobbobbobbobbobbob' }
  const bobToken = `lgs_${'b'.repeat(43)}`
  const runnerToken = 'runner-secret-token'
  const origRunnerHash = hashToken(runnerToken)
  const startedAgo = new Date(Date.now() - 125_000).toISOString()

  saveState({
    pds: 'http://127.0.0.1:9',
    owner: { ...alice, password: 'unused' },
    agents: {},
    // M9: Bob has 5 deleted agents -> must count toward MAX_AGENTS_PER_OWNER (default 5).
    deletedAgents: Object.fromEntries(
      [1, 2, 3, 4, 5].map((i) => [
        `gone-${i}`,
        {
          name: `gone-${i}`,
          agent: { handle: `gone-${i}.test`, did: `did:plc:gone${i}gone${i}gone${i}gone${i}g`, password: 'x' },
          owner: bob.did,
          space: `at://${bob.did}/space/ai.languid.space.agent/gone-${i}`,
          deletedAt: new Date().toISOString(),
          purgeAfter: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ]),
    ),
    runners: {
      box: { name: 'box', tokenHash: origRunnerHash, registeredAt: new Date().toISOString(), owner: alice.did },
    },
    invites: {
      'bad-date': { expiresAt: 'not-a-date', agents: [], owner: alice.did },
      'bad-agents': { expiresAt: new Date(Date.now() + 60_000).toISOString(), agents: 'not-an-array' as any, owner: alice.did },
    },
    sessions: {
      [hashToken(bobToken)]: { did: bob.did, handle: bob.handle, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() },
    },
    billing: {
      [alice.did]: {
        sandbox: { id: 'sub_1', status: 'active', usedMonth: new Date().toISOString().slice(0, 7), usedSeconds: 10, startedAt: startedAgo } as any,
      },
    },
  } as any)

  const { XrpcError } = await import('../src/atproto/xrpc.ts')
  let savedProfile: any
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async () => new URL('https://pds.invalid/'),
    callback: async () => ({ did: alice.did, state: null }),
    act: async () => async (nsid: string, opts?: any): Promise<any> => {
      if (nsid === 'com.atproto.space.getSpace') return { space: opts?.params?.space }
      if (nsid === 'com.atproto.memberspace.putMembers') return {}
      if (nsid === 'com.atproto.space.getRecord' || nsid === 'com.atproto.repo.getRecord') throw new XrpcError(nsid, 400, 'RecordNotFound', 'not found')
      if (nsid === 'com.atproto.space.putRecord' || nsid === 'com.atproto.repo.putRecord') {
        savedProfile = opts?.body?.record
        return { uri: 'at://x/y/z', cid: 'c' }
      }
      if (nsid === 'com.atproto.repo.deleteRecord') return {}
      throw new Error(`unexpected ${nsid}`)
    },
    forget: async () => {},
  }
  const fakeSandbox = {
    start: async () => ({ startedAt: Date.now(), done: new Promise<void>(() => {}) }),
    stop: async () => {},
    deleteVolume: async () => {},
  }

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: 'install-token', url, oauth, sandboxes: fakeSandbox, limits: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // L6: Sandbox elapsed time persisted in startedAt before restart is reconciled on startup.
  const afterStart = loadState().billing?.[alice.did]?.sandbox as any
  assert.equal(afterStart?.startedAt, undefined, 'startedAt cleared after reconciliation')
  assert.ok((afterStart?.usedSeconds ?? 0) >= 130, `expected reconciled usedSeconds >= 130, got ${afterStart?.usedSeconds}`)

  // C1: Prototype keys, NaN expiresAt, and non-array agents are all rejected without touching state.runners.
  for (const code of ['constructor', 'toString', '__proto__', 'valueOf', 'bad-date', 'bad-agents']) {
    const r = await fetch(`${url}/xrpc/ai.languid.computer.register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name: 'box' }),
    })
    assert.equal(r.status, 403, `expected 403 for invite code=${code}`)
    assert.equal(((await r.json()) as any).error, 'InvalidInvite')
  }
  assert.equal(loadState().runners.box.tokenHash, origRunnerHash, 'existing runner must remain intact')

  // H1: Malformed URL returns 400 cleanly; oversized Stripe webhook and /agents/new return 413 with connection: close without crashing.
  const badUrl = await raw(port, '//[::1', { host: `127.0.0.1:${port}` })
  assert.equal(badUrl.statusCode, 400)

  const bigWebhook = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'POST', path: '/stripe/webhook', headers: { 'content-type': 'application/json', 'content-length': String(600 * 1024) } },
      (res) => (res.resume(), resolve(res)),
    )
    req.on('error', reject)
    req.end('x'.repeat(600 * 1024))
  })
  assert.equal(bigWebhook.statusCode, 413)
  assert.equal(bigWebhook.headers.connection, 'close')

  const bigForm = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const body = 'name=' + 'a'.repeat(20 * 1024)
    const req = http.request(
      {
        host: '127.0.0.1', port, method: 'POST', path: '/agents/new',
        headers: { cookie: `languid_session=${bobToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(body.length) },
      },
      (res) => (res.resume(), resolve(res)),
    )
    req.on('error', reject)
    req.end(body)
  })
  assert.equal(bigForm.statusCode, 413)
  assert.equal(bigForm.headers.connection, 'close')

  // Server is still alive after all malformed / oversized requests.
  assert.equal((await fetch(`${url}/xrpc/_health`)).status, 200)

  // M9: Bob's deletedAgents count toward MAX_AGENTS_PER_OWNER on POST /agents/new.
  const limitRes = await fetch(`${url}/agents/new`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: `languid_session=${bobToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'sixth-agent' }),
  })
  assert.equal(limitRes.status, 303)
  assert.match(decodeURIComponent(limitRes.headers.get('location') ?? ''), /the most this service allows/)

  // M11: Prototype keys in XRPC dispatch, jobDone, and /profile workRaw.
  for (const nsid of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const g = await fetch(`${url}/xrpc/${nsid}`, { headers: { authorization: 'Bearer install-token' } })
    assert.equal(g.status, 404, `GET /xrpc/${nsid} should be 404`)
    const p = await fetch(`${url}/xrpc/${nsid}`, { method: 'POST', headers: { authorization: 'Bearer install-token', 'content-type': 'application/json' }, body: '{}' })
    assert.equal(p.status, 404, `POST /xrpc/${nsid} should be 404`)
  }
  const job = await fetch(`${url}/xrpc/ai.languid.runner.jobDone`, {
    method: 'POST',
    headers: { authorization: `Bearer ${runnerToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'job_1', origin: { agent: 'constructor' }, status: 'done' }),
  })
  assert.equal(job.status, 404)

  // Getting to know you is never on the way in: Home doesn't send them there, answered or not.
  const notAbout = await fetch(`${url}/`, { redirect: 'manual', headers: { cookie: `languid_session=${bobToken}` } })
  assert.notEqual(notAbout.headers.get('location'), '/about')
  // Every question is optional: Next with nothing picked goes on, with no error.
  const bare = await fetch(`${url}/about?s=tech&goal=look`, { headers: { cookie: `languid_session=${bobToken}` } })
  assert.equal(bare.status, 200)
  const bareHtml = await bare.text()
  assert.match(bareHtml, /How technical should/)
  assert.doesNotMatch(bareHtml, /Pick one to go on/)
  const prof = await fetch(`${url}/about`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: `languid_session=${bobToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams([['action', 'save'], ['next', '/profile'], ['goal', 'constructor'], ['pick', '__proto__']]),
  })
  assert.equal(prof.status, 303)
  assert.equal((savedProfile as { goal?: string } | undefined)?.goal, undefined, 'a prototype key is no goal: nothing answered is a skip')
  const ok = await fetch(`${url}/about`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: `languid_session=${bobToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams([['action', 'save'], ['next', '/profile'], ['goal', 'job'], ['pick', 'constructor'], ['pick', 'Design'], ['tech', 'toString']]),
  })
  assert.equal(ok.status, 303)
  assert.equal(savedProfile?.goal, 'job')
  assert.deepEqual(savedProfile?.picks, ['Design'], 'only the question’s own chips are kept')
  assert.equal(savedProfile?.tech, undefined)
  // Skip is kept in the profile (answers before it stay), so Home doesn't send them back, in any browser.
  const skipped = await fetch(`${url}/about`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: `languid_session=${bobToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'skip' }),
  })
  assert.equal(skipped.status, 303)
  assert.equal(skipped.headers.get('location'), '/')
  assert.ok(savedProfile?.skippedAt, 'skip is saved in the profile')
  assert.equal(savedProfile?.goal, 'job')
  const afterSkip = await fetch(`${url}/`, { redirect: 'manual', headers: { cookie: `languid_session=${bobToken}` } })
  assert.notEqual(afterSkip.headers.get('location'), '/about')
  // About you's text box: saved as the note (the answers stay), shown back as written.
  const noted = await fetch(`${url}/profile`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: `languid_session=${bobToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'note', note: ' I’m Bob.\r\nPlain words, please. <b> ' }),
  })
  assert.equal(noted.status, 303)
  assert.equal(noted.headers.get('location'), '/profile?saved')
  assert.equal(savedProfile?.note, 'I’m Bob.\nPlain words, please. <b>')
  assert.equal(savedProfile?.goal, 'job')
  assert.match(await (await fetch(`${url}/profile?saved`, { headers: { cookie: `languid_session=${bobToken}` } })).text(), />I’m Bob\.\nPlain words, please\. &#60;b&#62;<\/textarea>/)
})

test('M9: createAgent deletes newly created PDS account if openAgentSpace fails', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-m9-cleanup-'))
  const beforePw = process.env.LANGUID_PDS_ADMIN_PASSWORD
  process.env.LANGUID_PDS_ADMIN_PASSWORD = 'test-admin-password'
  t.after(() => {
    if (beforePw === undefined) delete process.env.LANGUID_PDS_ADMIN_PASSWORD
    else process.env.LANGUID_PDS_ADMIN_PASSWORD = beforePw
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const deletedDids: string[] = []
  const createdDid = 'did:plc:orphanagentorphanagent001'
  const mockPds = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    const u = new URL(req.url ?? '/', 'http://localhost')
    const json = (status: number, data: unknown) => (res.writeHead(status, { 'content-type': 'application/json' }), res.end(JSON.stringify(data)))
    if (u.pathname === '/xrpc/com.atproto.server.describeServer') return json(200, { availableUserDomains: ['.test'] })
    if (u.pathname === '/xrpc/com.atproto.identity.resolveHandle') return json(400, { error: 'InvalidRequest', message: 'Unable to resolve handle' })
    if (u.pathname === '/xrpc/com.atproto.server.createInviteCode') return json(200, { code: 'inv-1' })
    if (u.pathname === '/xrpc/com.atproto.server.createAccount') return json(200, { did: createdDid, handle: body.handle })
    if (u.pathname === '/xrpc/com.atproto.admin.deleteAccount') {
      deletedDids.push(body.did)
      return json(200, {})
    }
    return json(404, { error: 'NotFound' })
  })
  await new Promise<void>((r) => mockPds.listen(0, '127.0.0.1', () => r()))
  t.after(() => new Promise<void>((r) => mockPds.close(() => r())))
  const pdsUrl = `http://127.0.0.1:${(mockPds.address() as net.AddressInfo).port}`

  const { createAgent } = await import('../src/manager.ts')
  const { XrpcError } = await import('../src/atproto/xrpc.ts')
  const state: any = { pds: pdsUrl, agents: {}, runners: {} }
  const ownerCall = async (nsid: string) => {
    if (nsid === 'com.atproto.space.getSpace') throw new XrpcError(nsid, 400, 'SpaceNotFound', 'not found')
    if (nsid === 'com.atproto.space.createSpace') throw new XrpcError(nsid, 500, 'InternalError', 'boom')
    throw new Error(`unexpected ${nsid}`)
  }

  await assert.rejects(
    createAgent(state, 'orphan-bot', { owner: { did: 'did:plc:owner123', handle: 'owner.test', call: ownerCall } }),
    /boom/,
  )
  assert.deepEqual(deletedDids, [createdDid], 'newly created PDS account is cleaned up on openAgentSpace failure')
})

test('openAgentSpace retries a rate-limited putMembers, and deletes a space it made when putMembers still fails', async () => {
  const { openAgentSpace, agentSpaceRef } = await import('../src/manager.ts')
  const { XrpcError } = await import('../src/atproto/xrpc.ts')
  const limited = (nsid: string, ms: number) => Object.assign(new XrpcError(nsid, 429, 'RateLimitExceeded', 'Rate Limit Exceeded'), { retryAfterMs: ms })
  const run = (opts: { exists: boolean; fails: number; retryAfterMs?: number }) => {
    const calls: string[] = []
    let failures = 0
    const call = async (nsid: string, o?: { body?: { skey?: string } }) => {
      calls.push(nsid)
      if (nsid === 'com.atproto.space.getSpace') {
        if (opts.exists) return {}
        throw new XrpcError(nsid, 400, 'SpaceNotFound', 'not found')
      }
      if (nsid === 'com.atproto.space.createSpace') return { space: agentSpaceRef('did:plc:owner123', String(o?.body?.skey)) }
      if (nsid === 'com.atproto.memberspace.putMembers') {
        if (failures++ < opts.fails) throw limited(nsid, opts.retryAfterMs ?? 1)
        return {}
      }
      if (nsid === 'com.atproto.space.deleteSpace') return {}
      throw new Error(`unexpected ${nsid}`)
    }
    return { calls, open: () => openAgentSpace({ did: 'did:plc:owner123', call: call as unknown as PdsCall }, 'demo-bot', ['did:plc:owner123']) }
  }
  const puts = (calls: string[]) => calls.filter((c) => c === 'com.atproto.memberspace.putMembers').length

  // Two 429s, then it goes through.
  const ok = run({ exists: false, fails: 2 })
  await ok.open()
  assert.equal(puts(ok.calls), 3)
  assert.ok(!ok.calls.includes('com.atproto.space.deleteSpace'))

  // Still limited after every try: the new space goes, so the name isn't used up.
  const gaveUp = run({ exists: false, fails: 99 })
  await assert.rejects(gaveUp.open(), /Rate Limit/)
  assert.equal(puts(gaveUp.calls), 4)
  assert.equal(gaveUp.calls.at(-1), 'com.atproto.space.deleteSpace')

  // A Retry-After longer than the cap fails at once (and still cleans up).
  const long = run({ exists: false, fails: 99, retryAfterMs: 10 * 60_000 })
  await assert.rejects(long.open(), /Rate Limit/)
  assert.equal(puts(long.calls), 1)
  assert.equal(long.calls.at(-1), 'com.atproto.space.deleteSpace')

  // A space that was already there is never deleted.
  const reopened = run({ exists: true, fails: 99 })
  await assert.rejects(reopened.open(), /Rate Limit/)
  assert.ok(!reopened.calls.includes('com.atproto.space.deleteSpace'))
})

test('straySpaces deletes only an empty space no agent uses, and says why it keeps the rest', async () => {
  const { straySpaces, agentSpaceRef } = await import('../src/manager.ts')
  const { XrpcError } = await import('../src/atproto/xrpc.ts')
  const me = 'did:plc:owner123'
  const spaces: Record<string, { members: string[]; records: number }> = {
    empty: { members: [], records: 0 },
    'only-me': { members: [me], records: 0 },
    'has-agent': { members: [me, 'did:plc:someagent'], records: 0 },
    'has-records': { members: [], records: 2 },
    'in-use': { members: [], records: 0 },
  }
  const nameOf = (space: unknown) => String(space).split('/').pop()!
  const deleted: string[] = []
  const call = (async (nsid: string, o?: { params?: Record<string, unknown>; body?: Record<string, unknown> }) => {
    const name = nameOf(o?.params?.space ?? o?.body?.space)
    const s = spaces[name]
    if (nsid === 'com.atproto.space.getSpace') {
      if (!s || deleted.includes(name)) throw new XrpcError(nsid, 400, 'SpaceNotFound', 'not found')
      return {}
    }
    if (nsid === 'com.atproto.memberspace.listMembers') return { members: s.members.map((did) => ({ did, read: true, write: true })) }
    if (nsid === 'com.atproto.space.listRecords') {
      assert.equal(o?.params?.repo, me)
      return { records: Array.from({ length: Math.min(s.records, 1) }, () => ({})) }
    }
    if (nsid === 'com.atproto.space.deleteSpace') return void deleted.push(name)
    throw new Error(`unexpected ${nsid}`)
  }) as unknown as PdsCall
  const names = ['empty', 'only-me', 'has-agent', 'has-records', 'in-use', 'never-made', 'Bad Name']
  const inUse = (n: string) => n === 'in-use'

  const look = await straySpaces({ did: me, call }, names, inUse)
  assert.deepEqual(look.map((x) => x.status), ['empty', 'empty', 'kept', 'kept', 'kept', 'gone', 'kept'])
  assert.deepEqual(deleted, [], 'without remove nothing is deleted')
  assert.equal(look[0].space, agentSpaceRef(me, 'empty'))
  assert.match(look[2].reason!, /did:plc:someagent/)
  assert.match(look[3].reason!, /records/)
  assert.match(look[4].reason!, /agent uses/)

  const done = await straySpaces({ did: me, call }, names, inUse, true)
  assert.deepEqual(done.map((x) => x.status), ['deleted', 'deleted', 'kept', 'kept', 'kept', 'gone', 'kept'])
  assert.deepEqual(deleted, ['empty', 'only-me'])
})

test('pages link the home-screen manifest and icon, and the CSP lets the manifest load', async () => {
  const { page, appManifest, APP_ICON } = await import('../src/web.ts')
  const p = page(200, 'Languid', '<p>x</p>', { app: true })
  assert.match(String(p.body), /<link rel="manifest" href="\/manifest.webmanifest">/)
  assert.match(String(p.body), /<link rel="apple-touch-icon" href="\/icon.png">/)
  assert.match(String(p.headers['content-security-policy']), /manifest-src 'self'/)
  // Chrome on Android colours the installed app's navigation bar from theme_color (white without it), so pages ask for the
  // colour-scheme hint and the manifest's colours match the page background in each theme.
  assert.equal(p.headers['accept-ch'], 'Sec-CH-Prefers-Color-Scheme')
  const body = String(p.body)
  for (const dark of [false, true]) {
    const m = JSON.parse(appManifest(dark))
    const meta = body.match(new RegExp(`<meta name="theme-color" content="(#[0-9a-f]+)" media="\\(prefers-color-scheme:${dark ? 'dark' : 'light'}\\)">`))
    assert.ok(meta, 'the page has a theme-color for this scheme')
    assert.equal(m.theme_color, meta[1])
    assert.equal(m.background_color, meta[1])
  }
  const m = JSON.parse(appManifest(false))
  assert.equal(m.display, 'standalone')
  assert.equal(m.icons[0].src, '/icon.png')
  assert.equal(APP_ICON.subarray(1, 4).toString(), 'PNG')
})
