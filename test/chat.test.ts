// The web chat: a signed-in browser talks to its agent at /agents/<name>, and approves or denies its
// computer tool calls there. A fake OAuth protocol signs the browser in; the agent, its records and a
// runner are real, on the dev stack. The model is scripted.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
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

test('owners chat with their agents in the browser', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-chat-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount, resolveHandle } = await import('../src/manager.ts')
  const { connect, register } = await import('../src/runner.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `ch${sfx}.test`)
  const entry = await createAgent(state, `c${sfx}`)
  const alice = { handle: state.owner!.handle, did: state.owner!.did }
  const bob = { handle: 'bob.test', did: 'did:plc:bobbobbobbobbobbobbobbob' }
  const fresh = loadState()
  fresh.allowedDids = [bob.did]
  saveState(fresh)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-chat-dir-'))

  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => {
      handles.set(st, handle)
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

  const faux = fauxProvider({
    models: [{ id: 'faux-1' }, { id: 'faux-2', name: 'Faux <Two>', cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 } }],
  })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const { ChatGPTConnections } = await import('../src/chatgpt.ts')
  const { OpenRouterConnections } = await import('../src/model-keys.ts')
  const account = Object.assign(createModels(), { listCredentials: async () => [], hasConfiguredAuth: () => false })
  const chatgpt = new ChatGPTConnections(async () => account as unknown as ModelRuntime)
  const openrouter = new OpenRouterConnections()
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, chatgpt, openrouter, models: async () => models })
  await svc.listen()
  const stopRunner = new AbortController()
  t.after(async () => {
    stopRunner.abort()
    await svc.close()
    await Promise.all([entry.agent.did, state.owner!.did].map((did) => deleteAccount(pds, did).catch(() => {})))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // A new agent with no model asked for gets the first of Languid's picks it can run: never one
  // this service can't call (an anthropic model with no Anthropic key, here).
  const houseBefore = process.env.LANGUID_HOUSE_MODELS
  process.env.LANGUID_HOUSE_MODELS = 'anthropic/claude-haiku-5-5,faux/faux-2'
  const picked = await new LanguidClient(url, token, entry.name).createAgent({ name: `d${sfx}` })
  if (houseBefore === undefined) delete process.env.LANGUID_HOUSE_MODELS
  else process.env.LANGUID_HOUSE_MODELS = houseBefore
  t.after(() => deleteAccount(pds, picked.did).catch(() => {}))
  assert.equal((await new LanguidClient(url, token, picked.name).describe()).model.id, 'faux-2')

  // The agent runs the scripted model, and has a computer.
  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)
  const invite = await client.inviteComputer([entry.name], 5)
  const joined = await register(url, invite.code, 'box')
  void connect({ serviceUrl: url, token: joined.token, signal: stopRunner.signal, log: () => {} })
  await waitFor(async () => (await client.listComputers()).find((m) => m.name === 'box')?.online, { label: 'the computer box online', timeoutMs: 30_000 })

  /** The browser's sign-in: the form, the PDS, the callback. Returns its session cookie. */
  async function signIn(handle: string) {
    const started = await fetch(`${url}/oauth/web/start`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
      body: new URLSearchParams({ handle }),
    })
    const st = new URL(started.headers.get('location')!).searchParams.get('state')!
    const flow = started.headers.get('set-cookie')!.split(';')[0]
    const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
    return back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]
  }
  const cookie = await signIn(alice.handle)
  const base = `${url}/agents/${entry.agent.handle}`
  const page = (q = '', c: string | null = cookie) => fetch(`${base}${q}`, { redirect: 'manual', headers: c ? { cookie: c, accept: 'text/html' } : { accept: 'text/html' } })
  // An agent on a model its owner can't run moves to the default when its chat opens; nothing says "unavailable".
  const stale = await new LanguidClient(url, token, entry.name).createAgent({ name: `e${sfx}` }, { provider: 'anthropic', model: 'claude-haiku-5-5' })
  t.after(() => deleteAccount(pds, stale.did).catch(() => {}))
  // `languid agent create` sends the full handle: a bare name is refused with the handle it would want,
  // a full one makes that handle, and the installation owner (an admin) may take a reserved name.
  const owned = new LanguidClient(url, token, entry.name)
  await assert.rejects(owned.createAgent({ handle: `g${sfx}` }), /full handle, like g[0-9a-f]+\.test/)
  await assert.rejects(owned.createAgent({ handle: `g${sfx}.example.com` }), /ending in \.test/)
  const full = await owned.createAgent({ handle: `g${sfx}.test` })
  t.after(() => deleteAccount(pds, full.did))
  assert.equal(full.handle, `g${sfx}.test`)
  assert.equal(full.name, `g${sfx}`)
  const gone = await resolveHandle(pds, 'support.test')
  if (gone) await deleteAccount(pds, gone)
  const support = await owned.createAgent({ handle: 'support.test' })
  t.after(() => deleteAccount(pds, support.did))
  assert.equal(support.handle, 'support.test')
  assert.equal(await resolveHandle(pds, 'support.test'), support.did)
  const staleHtml = await (await fetch(`${url}/agents/${stale.handle}`, { headers: { cookie, accept: 'text/html' } })).text()
  assert.doesNotMatch(staleHtml, /unavailable|claude-haiku-5-5/)
  assert.notEqual((await new LanguidClient(url, token, stale.name).describe()).model.provider, 'anthropic')
  const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${p}`, { method: 'POST', headers: { cookie, origin: url, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  const getRun = async (run: string, since = 0, c = cookie) => {
    const r = await fetch(`${base}/runs/${run}?since=${since}`, { headers: { cookie: c } })
    assert.equal(r.status, 200)
    return (await r.json()) as any
  }
  const until = (run: string, done: (st: any) => boolean) =>
    waitFor(async () => {
      const st = await getRun(run)
      return done(st) && st
    }, { label: `run ${run}`, timeoutMs: 60_000 })

  // Home links to her chat in the agent switcher, and its composer can start a thread with her agent.
  const homeResponse = await fetch(`${url}/`, { headers: { cookie: `${cookie}; languid_about_skip=1` } })
  assert.equal(homeResponse.status, 200)
  const home = await homeResponse.text()
  const switcher = home.match(/<details[^>]*id="agent-switch"[^>]*>.*?<\/details>/)?.[0]
  assert.ok(switcher?.includes(`href="/agents/${entry.agent.handle}"`), 'agent switcher links to the chat')
  const composer = home.match(/<form class="ask"[^>]*>.*?<\/form>/)?.[0]
  assert.ok(composer?.includes(`<input type="hidden" name="agent" value="${entry.name}">`), "Home's composer is for the sidebar's agent")

  // Signed out: the page sends you home, and its calls are refused.
  const out = await page('', null)
  assert.equal(out.status, 303)
  assert.equal(out.headers.get('location'), '/')
  assert.equal((await fetch(`${base}/send`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: '{"text":"hi"}' })).status, 401)
  // A bearer token doesn't open the chat; only the browser session does.
  assert.equal((await fetch(`${base}/send`, { method: 'POST', headers: { authorization: `Bearer ${token}`, origin: url, 'content-type': 'application/json' }, body: '{"text":"hi"}' })).status, 401)

  // The page: no threads yet, a box to type in, and its script, the only one it may run.
  const empty = await page()
  assert.equal(empty.status, 200)
  const csp = empty.headers.get('content-security-policy')!
  assert.match(csp, /default-src 'none'/)
  assert.match(csp, /script-src 'self'; connect-src 'self'/)
  const emptyHtml = await empty.text()
  assert.match(emptyHtml, new RegExp(`<div id="chat" data-agent="${entry.name}" data-base="/agents/${entry.agent.handle}" data-name="${entry.name}" data-handle="[^"]+" data-who="[^"]+" data-thread="" data-viewer="did:[^"]+">`))
  assert.match(emptyHtml, /<section class="empty" aria-label="New thread"><h2>/)
  assert.doesNotMatch(emptyHtml, /<footer>/, 'nothing below the composer')
  // A picker for the computer the agent works on: any (the service places each call), or one of its computers.
  assert.match(emptyHtml, /<button type="button" role="menuitem" class="row" id="computer" aria-haspopup="listbox" aria-expanded="false" aria-controls="computer-menu" data-value=""[^>]*>.*?<b>Computer<\/b><span>Any computer<\/span>/)
  assert.match(emptyHtml, /<div class="menu" id="computer-menu" role="listbox" aria-label="Works on" hidden>.*?<button type="button" role="option" class="opt" data-value="box" data-label="box" aria-selected="false"><span class="mdot on"><\/span><span class="opt-name">box<\/span>/)
  const src = emptyHtml.match(/<script src="(\/chat\.js\?v=[0-9a-f]{10})" defer><\/script>/)?.[1]
  assert.ok(src, 'the page loads its script by a versioned address')
  assert.doesNotMatch(emptyHtml.replace(/<script src="[^"]+"( defer)?><\/script>/g, ''), /<script/, 'no inline script')
  const js = await fetch(`${url}${src}`)
  assert.equal(js.status, 200)
  assert.match(js.headers.get('content-type')!, /^text\/javascript/)
  assert.equal(js.headers.get('x-content-type-options'), 'nosniff')
  assert.doesNotMatch(await js.text(), /innerHTML/, 'the script never writes HTML')
  // The landing runs only /docs.js, for its copy button and the handle suggestions: fetches to itself only, no blob: images.
  const landingCsp = (await fetch(`${url}/`)).headers.get('content-security-policy')!
  assert.match(landingCsp, /script-src 'self'; connect-src 'self'$|script-src 'self'; connect-src 'self';/)
  assert.doesNotMatch(landingCsp, /blob:/)

  // Changes must come from this service's own page, as JSON.
  assert.equal((await post('/send', { text: 'hi' }, { origin: 'https://evil.example' })).status, 403)
  const form = await fetch(`${base}/send`, { method: 'POST', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: 'text=hi' })
  assert.equal(form.status, 400)
  assert.equal((await post('/send', { text: '  ' })).status, 400)
  // The model picker: a pill naming the agent's model, and a menu of the service's models,
  // with prices, under the connection that pays (here, Languid); names escaped.
  assert.match(emptyHtml, /<button type="button" role="menuitem" class="row" id="model" [^>]*data-value="faux\/faux-1"[^>]*>.*?<b>Model<\/b><span>faux-1<\/span><span class="pill-note" hidden>[^<]*<\/span>/)
  assert.match(
    emptyHtml,
    // faux-2 under Languid; faux-1, the current model, once, under Recent.
    /<div role="group" aria-label="Languid" data-connection="languid"><div class="menu-label">Languid<\/div><div class="model-row" data-maker="Faux"><button type="button" role="option" class="opt" data-value="faux\/faux-2" data-label="Faux &#60;Two&#62;" data-image aria-selected="false"><span class="opt-name">Faux &#60;Two&#62;<\/span><span class="opt-note">\$1 \/ \$5<\/span>/,
  )
  assert.equal((emptyHtml.match(/data-value="faux\/faux-1" data-label="faux-1" data-image aria-selected="true"/g) ?? []).length, 1)
  // Picking one saves it to the agent's config, for every client; only models the service can call.
  const unknownModel = await post('/model', { provider: 'faux', model: 'faux-9' })
  assert.equal(unknownModel.status, 400)
  assert.match(((await unknownModel.json()) as any).message, /can't call faux\/faux-9/)
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-2' }, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-2' })).status, 200)
  assert.equal((await client.describe()).model.id, 'faux-2')
  assert.match(await (await page()).text(), /data-value="faux\/faux-2" data-label="Faux &#60;Two&#62;" data-image aria-selected="true"/)
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-1' })).status, 200)
  assert.equal((await client.describe()).model.id, 'faux-1')
  // Picks are remembered for the Recent list, newest first.
  assert.match(await (await page()).text(), /aria-label="Recent" data-top data-recent><div class="menu-label">Recent<\/div><div class="model-row" data-maker="Faux"><button type="button" role="option" class="opt" data-value="faux\/faux-1".*?data-value="faux\/faux-2"/)

  const nowhere = await post('/send', { text: 'hi', computer: 'nowhere' })
  assert.equal(nowhere.status, 400)
  assert.match(((await nowhere.json()) as any).message, /no computer named "nowhere"/)

  // ---- a run that asks: approve one bash call ----
  const marker = path.join(dir, 'approved')
  let firstRequest = ''
  faux.setResponses([
    (context) => {
      firstRequest = JSON.stringify(context)
      return fauxAssistantMessage([fauxText('Making it.'), fauxToolCall('bash', { call_intention: 'Make <the> file', command: `touch ${marker}` })], { stopReason: 'toolUse' })
    },
    fauxAssistantMessage([fauxText('Done.')]),
  ])
  const sent = await post('/send', { text: 'make <the> file', computer: 'box' })
  assert.equal(sent.status, 200)
  const { run, thread } = (await sent.json()) as any
  assert.ok(run && thread)
  // A second message into the thread joins its run, which answers both.
  const joinRes = await post('/send', { text: 'and say done', thread })
  assert.equal(joinRes.status, 200)
  const queued = (await joinRes.json()) as any
  assert.equal(queued.accepted, 'queued')
  assert.equal(queued.run, run)
  const waiting = await until(run, (st) => st.events.some((e: any) => e.type === 'approval'))
  const ask = waiting.events.find((e: any) => e.type === 'approval')
  assert.equal(ask.tool, 'bash')
  assert.equal(ask.computer, 'box')
  // The computer picked in the page is the run's computer: the agent is told it works there.
  assert.match(firstRequest, /<computer>[^<]*working on box/)
  assert.equal(JSON.parse(ask.arguments).command, `touch ${marker}`)
  assert.equal(fs.existsSync(marker), false, 'nothing runs before the owner answers')
  // A reload while it waits shows the question, and picks the run up where the page is.
  const reloaded = await (await page(`?thread=${thread}`)).text()
  assert.match(reloaded, new RegExp(`data-run="${run}" data-since="${waiting.next}"`))
  assert.match(reloaded, new RegExp(`<details class="tool awaiting" data-id="${ask.id}"><summary><span class="dot" role="img" aria-label="needs approval"`))
  // The agent's intention heads the question, escaped; the command is still shown in full.
  assert.match(
    reloaded,
    new RegExp(
      `<div class="approval" data-id="${ask.id}" data-run="${run}"><p class="need"><svg[^]*?</svg>Approval request</p><p class="q">${entry.name} would like to make &#60;the&#62; file</p><p class="sub">bash on box</p><pre>touch [^<]*approved</pre>` +
        `<div class="buttons"><button type="button" class="yes" data-approve="yes">Allow</button><button type="button" data-approve="always" title="[^"]+">Always allow <code>touch</code></button><button type="button" data-approve="no">Deny</button></div>`,
    ),
  )
  // Someone else's agent and runs don't exist for her browser, and hers don't for theirs.
  const bobCookie = await signIn(bob.handle)
  assert.equal((await page('', bobCookie)).status, 404)
  assert.equal(
    (await fetch(`${base}/model`, { method: 'POST', headers: { cookie: bobCookie, origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'faux', model: 'faux-2' }) })).status,
    404,
  )
  assert.equal((await fetch(`${base}/runs/${run}`, { headers: { cookie: bobCookie } })).status, 404)
  assert.equal(
    (await fetch(`${base}/runs/${run}/approve`, { method: 'POST', headers: { cookie: bobCookie, origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ id: ask.id, approved: true }) })).status,
    404,
  )
  assert.equal((await post(`/runs/${run}/approve`, { id: 'not-a-call', approved: true })).status, 409)
  assert.equal((await post(`/runs/${run}/approve`, { id: ask.id, approved: true })).status, 200)
  assert.equal((await post(`/runs/${run}/approve`, { id: ask.id, approved: true })).status, 409, 'an answer counts once')
  const done = await until(run, (st) => st.status !== 'running')
  assert.equal(done.status, 'done', done.error ?? '')
  // `saved`: the reply is a record now, so the page can offer 👍/👎 on it.
  assert.deepEqual(done.events.map((e: any) => e.type), ['text', 'saved', 'tool_call', 'approval', 'decision', 'tool_result', 'text', 'saved'])
  assert.equal(done.events[4].approved, true)
  assert.equal(done.events[5].id, ask.id, 'results name their call')
  assert.equal(done.events[5].isError, false, done.events[5].output)
  assert.ok(fs.existsSync(marker), 'the approved call ran on the computer')

  // The thread, rendered from its records, escaped.
  const transcript = await (await page(`?thread=${thread}`)).text()
  assert.match(transcript, /<div class="msg user"><span class="who">You<\/span>make &#60;the&#62; file<\/div>/)
  assert.match(transcript, /<div class="msg assistant">Making it\.<\/div><details class="work/, 'said before the call, outside the fold')
  assert.match(
    transcript,
    new RegExp(
      `<details class="tool ok" data-id="${ask.id}"><summary><span class="dot" role="img" aria-label="done"></span><span class="what">Make &#60;the&#62; file</span> <span class="tool-name"><code>bash</code> · box</span></summary><div class="io"><pre class="args">touch [^<]*approved</pre>`,
    ),
  )
  assert.match(transcript, /<div class="msg assistant">Done\.<\/div>/)
  assert.doesNotMatch(transcript, /data-run=/, 'no run to pick up once it ended')

  // 👍/👎 under each reply. Saving the last one makes a case in the agent's space, written by her.
  const lastReply = done.events.filter((e: any) => e.type === 'saved').at(-1).message
  assert.match(transcript, new RegExp(`<div class="feedback" data-message="${lastReply}">`))
  assert.equal((await post('/evals/save', { thread, message: lastReply, verdict: 'meh' })).status, 400)
  const savedCase = await post('/evals/save', { thread, message: lastReply, verdict: 'bad', note: 'Say which file you made.' })
  assert.equal(savedCase.status, 200, await savedCase.clone().text())
  assert.deepEqual(await savedCase.json(), { case: `saved-${lastReply}`, holdout: false, changedBlocks: [] })
  const oldPath = await page('/standards?run=x')
  assert.equal(oldPath.status, 308)
  assert.match(oldPath.headers.get('location') ?? '', /\/evals\?run=x$/)
  const evalsPage = await (await page('/evals?tab=cases')).text()
  assert.match(evalsPage, /<a class="rb" href="[^"]+\/evals" title="Evals" data-nav="evals" aria-current="page">/)
  // The list is short: each case links to its own page, which has the rest.
  assert.match(evalsPage, new RegExp(`<a class="k-row" href="/agents/[^"]+/evals/cases/saved-${lastReply}"><span class="sp-glyph" aria-hidden="true"><svg[^]*?</svg></span><span class="k-main"><span class="k-title">[^<]+</span>`))
  assert.match(evalsPage, /<p class="cc-head">Not checked yet<\/p><p class="sp-sub">One test from your feedback<\/p>/)
  assert.match(evalsPage, /<button class="k-primary">Check now<\/button><span class="cp-cost">Uses model credit<\/span>/)
  assert.doesNotMatch(evalsPage, /👍|👎|not run|held-out|Run the gate/)
  const casePage = await (await page(`/evals/cases/saved-${lastReply}`)).text()
  // Written from the owner's side: their words as the title, the reply they flagged, then the details folded away.
  assert.match(casePage, /<p class="sub-crumbs"><a href="[^"]+\/evals">Feedback<\/a> \/<\/p><h2 class="cp-title"><span class="sp-glyph" role="img" aria-label="Flagged"><svg[^]*?<\/svg><\/span>“Say which file you made\.”<\/h2>/)
  assert.doesNotMatch(casePage, /👍|👎/)
  assert.match(casePage, new RegExp(`<p class="cp-meta">You, [A-Z][a-z]{2} \\d+, \\d{4} · from <a href="/agents/[^"]+\\?thread=${thread}">[^<]+</a></p>`))
  assert.match(casePage, /<h2>The reply you flagged<\/h2><\/header><div class="cp-reply">Done\.<\/div>/)
  assert.match(casePage, /<p class="cp-use">Shared test\./)
  assert.match(casePage, /<button class="k-primary">Check now<\/button><span class="cp-cost">Uses model credit<\/span>/)
  assert.match(casePage, /<input type="hidden" name="trials" value="3">/)
  assert.match(casePage, /data-ask>Delete feedback<\/button>/)
  assert.doesNotMatch(casePage, /Checks so far/)
  assert.match(casePage, /<details class="cp-dev"><summary>Developer details<\/summary>[^]*<code>fixed<\/code><\/b> <span class="tag">judge<\/span><span class="tag">gate<\/span>/)
  assert.match(casePage, /<pre class="code">The owner marked the agent&#39;s original reply|<pre class="code">The owner marked the agent/)
  assert.match(casePage, /<input type="hidden" name="back" value="case">/)
  // Feedback from the chat goes to the holdout: its page says so, and Undo deletes it.
  const held = await post('/evals/save', { thread, message: lastReply, verdict: 'good', note: 'Short and clear.', holdout: true })
  assert.deepEqual(await held.json(), { case: `saved-${lastReply}`, holdout: true, changedBlocks: [] })
  const heldPage = await (await page(`/evals/cases/saved-${lastReply}?by=holdout`)).text()
  assert.match(heldPage, /<h2 class="cp-title"><span class="sp-glyph" role="img" aria-label="Liked"><svg[^]*?<\/svg><\/span>“Short and clear\.”<\/h2>/)
  assert.doesNotMatch(heldPage, /👍|👎/)
  assert.match(heldPage, /<h2>The reply you liked<\/h2>/)
  assert.match(heldPage, /<p class="cp-use">Private test\. [^<]+ never sees this/)
  assert.match(heldPage, /<input type="hidden" name="by" value="holdout">/)
  assert.equal((await post('/evals/delete', { case: 'not-saved', holdout: true })).status, 400)
  assert.equal((await post('/evals/delete', { case: `saved-${lastReply}`, holdout: true })).status, 200)
  assert.equal((await page(`/evals/cases/saved-${lastReply}?by=holdout`)).status, 404)
  assert.equal((await page(`/evals/cases/saved-${lastReply}`)).status, 200, 'the shared one stays')
  assert.equal((await page('/evals/cases/no-such-case')).status, 404)
  // And it's the default thread now, listed by its first message.
  assert.match(await (await page()).text(), new RegExp(`data-thread="${thread}"`))
  // The turn came through the web, from her.
  const records = await client.getContext(thread)
  assert.match(String(records.find((m: any) => m.role === 'user')?.content), new RegExp(`did="${alice.did}" relation="owner" via="web"`))

  // ---- deny ----
  const denied = path.join(dir, 'denied')
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('bash', { call_intention: 'Test the tool', command: `touch ${denied}` })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('Okay, not doing that.')]),
  ])
  const second = (await (await post('/send', { text: 'try again', thread })).json()) as any
  assert.equal(second.thread, thread, 'the message continues the thread it names')
  const ask2 = (await until(second.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  assert.equal((await post(`/runs/${second.run}/approve`, { id: ask2.id, approved: false })).status, 200)
  const after = await until(second.run, (st) => st.status !== 'running')
  const result = after.events.find((e: any) => e.type === 'tool_result')
  assert.equal(result.isError, true)
  assert.match(result.output, /denied/)
  assert.equal(fs.existsSync(denied), false)

  // ---- stop while it waits ----
  faux.setResponses([fauxAssistantMessage([fauxToolCall('bash', { call_intention: 'Test the tool', command: 'true' })], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('never')])])
  const third = (await (await post('/send', { text: 'one more' })).json()) as any
  assert.notEqual(third.thread, thread, 'no thread: a new one')
  await until(third.run, (st) => st.events.some((e: any) => e.type === 'approval'))
  assert.equal((await post(`/runs/${third.run}/stop`, {})).status, 200)
  const stopped = await until(third.run, (st) => st.status !== 'running')
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.status, 'done')
  assert.deepEqual(stopped.events.filter((e: any) => e.type === 'decision').map((e: any) => [e.approved, e.reason]), [[false, 'the run was stopped']])
  // Reloaded, the stopped call shows as interrupted, and nothing is waiting.
  const stoppedPage = await (await page(`?thread=${third.thread}`)).text()
  assert.match(stoppedPage, /<details class="tool err" data-id="[^"]+"><summary><span class="dot" role="img" aria-label="failed"><\/span>/)
  assert.doesNotMatch(stoppedPage, /class="approval"/)
  // A thread can have its own model; the agent's stays the default for other threads.
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-2', thread: third.thread })).status, 200)
  assert.equal((await client.describe()).model.id, 'faux-1')
  assert.match(await (await page(`?thread=${third.thread}`)).text(), /id="model" [^>]*data-value="faux\/faux-2"/)
  assert.match(await (await page('?new')).text(), /id="model" [^>]*data-value="faux\/faux-1"/)
  // A reasoning level goes with the thread's model; a level that isn't one is refused.
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-2', thread: third.thread, reasoning: 'loud' })).status, 400)
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-2', thread: third.thread, reasoning: 'high' })).status, 200)
  assert.match(await (await page(`?thread=${third.thread}`)).text(), /id="model" [^>]*data-value="faux\/faux-2"/)
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-1', thread: third.thread })).status, 200)
  // The agent is free again.
  faux.setResponses([fauxAssistantMessage([fauxText('hi')])])
  const fourth = (await (await post('/send', { text: 'hello', thread: third.thread })).json()) as any
  const fourthDone = await until(fourth.run, (st) => st.status !== 'running')
  assert.equal(fourthDone.status, 'done', `the run after a stopped one: ${fourthDone.error ?? JSON.stringify(fourthDone.events?.at(-1))}`)

  // ---- a pasted image ----
  // It goes to the agent's space as a blob, shows over the message, and only its owner can load it.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  assert.equal((await post('/send', { text: 'x', images: [{ data: 'aGk=', mimeType: 'text/html' }] })).status, 400, 'only PNG, JPEG, GIF or WebP')
  assert.equal((await post('/send', { text: 'x', images: Array(5).fill({ data: png.toString('base64'), mimeType: 'image/png' }) })).status, 400, 'four at most')
  faux.setResponses([fauxAssistantMessage([fauxText('A dot.')])])
  const pictured = (await (await post('/send', { text: '', thread: third.thread, images: [{ data: png.toString('base64'), mimeType: 'image/png' }] })).json()) as any
  assert.equal((await until(pictured.run, (st) => st.status !== 'running')).status, 'done')
  const pictures = await (await page(`?thread=${third.thread}`)).text()
  const picSrc = pictures.match(/<div class="pics"><img src="([^"]+)"/)?.[1]
  assert.ok(picSrc && /\/images\/b[a-z2-7]{50,}$/.test(picSrc), 'served by its blob CID')
  const image = await fetch(url + picSrc, { headers: { cookie } })
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
  assert.equal((await fetch(url + picSrc, { headers: { cookie: bobCookie } })).status, 404, "another owner can't load it")
  // The PDS keeps it out of public sync: only a space member can read it, with com.atproto.space.getBlob.
  const picCid = picSrc.split('/').pop()!
  for (const did of [entry.agent.did, alice.did]) {
    assert.equal((await fetch(`${pds}/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${picCid}`)).status, 400, 'not public')
  }

  // ---- a call with no intention ----
  // It's refused before the owner is asked, and nothing runs.
  const unlabeled = path.join(dir, 'unlabeled')
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('bash', { command: `touch ${unlabeled}` })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('Sorry.')]),
  ])
  const fifth = (await (await post('/send', { text: 'no label', thread: third.thread })).json()) as any
  const refused = await until(fifth.run, (st) => st.status !== 'running')
  assert.equal(refused.status, 'done', refused.error ?? '')
  assert.ok(!refused.events.some((e: any) => e.type === 'approval'), 'not asked')
  const why = refused.events.find((e: any) => e.type === 'tool_result')
  assert.equal(why.isError, true)
  assert.match(why.output, /call_intention/)
  assert.equal(fs.existsSync(unlabeled), false)
  // It has no label of its own, so the page shows the tool and its command.
  assert.match(
    await (await page(`?thread=${third.thread}`)).text(),
    /<details class="tool err" data-id="[^"]+"><summary><span class="dot" role="img" aria-label="failed"><\/span><span class="what"><code>touch [^<]*unlabeled<\/code><\/span> <span class="tool-name"><code>bash<\/code> · box · <span class="why">[^<]+<\/span><\/span><\/summary>/,
  )

  // ---- allow all ----
  // The permissions pill set to "Allow all": the call runs without a question, as with --yes.
  assert.equal((await post('/send', { text: 'hi', approval: 'deny' })).status, 400, 'only ask or allow')
  const allowed = path.join(dir, 'allowed')
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('bash', { call_intention: 'Make the file', command: `touch ${allowed}` })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('Made it.')]),
  ])
  const sixth = (await (await post('/send', { text: 'go ahead', thread: third.thread, computer: 'box', approval: 'allow' })).json()) as any
  const ran = await until(sixth.run, (st) => st.status !== 'running')
  assert.equal(ran.status, 'done', ran.error ?? '')
  assert.deepEqual(ran.events.map((e: any) => e.type), ['tool_call', 'tool_result', 'text', 'saved'], 'not asked')
  assert.equal(ran.events[1].isError, false, ran.events[1].output)
  assert.ok(fs.existsSync(allowed), 'the call ran on the computer')

  // ---- always allow ----
  // One click allows the call, saves a narrow rule (the command's program, here `touch`), and
  // covers the run's other touch on box.
  const first = path.join(dir, 'always-1')
  const second2 = path.join(dir, 'always-2')
  faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall('bash', { call_intention: 'Make one', command: `touch ${first}` }), fauxToolCall('bash', { call_intention: 'Make two', command: `touch ${second2}` })],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxText('Both made.')]),
  ])
  const seventh = (await (await post('/send', { text: 'make two', thread: third.thread, computer: 'box' })).json()) as any
  const askAlways = (await until(seventh.run, (st) => st.events.some((e: any) => e.type === 'approval'))).events.find((e: any) => e.type === 'approval')
  assert.match(await (await page(`?thread=${third.thread}`)).text(), /<button type="button" data-approve="always" title="Allow, and from now on let [^"]+ run “touch” on box without asking">Always allow <code>touch<\/code><\/button>/)
  assert.equal((await post(`/runs/${seventh.run}/approve`, { id: askAlways.id, approved: false, always: true })).status, 400, 'always means allow')
  const saved = await post(`/runs/${seventh.run}/approve`, { id: askAlways.id, approved: true, always: true })
  assert.equal(saved.status, 200)
  assert.deepEqual(((await saved.json()) as any).rule, { computer: 'box', tool: 'bash', command: 'touch' })
  const both = await until(seventh.run, (st) => st.status !== 'running')
  assert.equal(both.status, 'done', both.error ?? '')
  // The calls are checked in parallel, so both were asked about; the one click answered both.
  const decisions = both.events.filter((e: any) => e.type === 'decision')
  assert.equal(decisions.length, both.events.filter((e: any) => e.type === 'approval').length)
  for (const d of decisions) {
    assert.equal(d.approved, true)
    assert.match(d.reason, /from now on, `touch` runs on box without asking/)
  }
  assert.ok(fs.existsSync(first) && fs.existsSync(second2), 'both calls ran')
  // A command rule isn't a whole-tool rule, so pi's /approvals (tools only) doesn't list it.
  assert.deepEqual(await client.listPermissions(), [])
  // A later run doesn't ask.
  const later = path.join(dir, 'always-3')
  faux.setResponses([fauxAssistantMessage([fauxToolCall('bash', { call_intention: 'Make three', command: `touch ${later}` })], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('Made.')])])
  const eighth = (await (await post('/send', { text: 'and another', thread: third.thread, computer: 'box' })).json()) as any
  const quiet = await until(eighth.run, (st) => st.status !== 'running')
  assert.ok(!quiet.events.some((e: any) => e.type === 'approval'), 'not asked')
  assert.ok(fs.existsSync(later))
  // A whole-tool rule is listed in the permissions menu, escaped.
  assert.deepEqual(await client.allowTool('box', 'bash'), [{ computer: 'box', tool: 'bash' }])
  assert.match(
    await (await page()).text(),
    /<div class="rules" data-rules><div class="menu-label">Runs without asking<\/div><div class="rule" data-computer="box" data-tool="bash"><span>Commands on box<\/span><button type="button" class="rule-remove" aria-label="Ask before bash on box again">Ask again<\/button><\/div><\/div>/,
  )
  // `languid run` without --yes has no one to ask, but the saved rule still lets the call run.
  const viaRun = path.join(dir, 'always-run')
  faux.setResponses([fauxAssistantMessage([fauxToolCall('bash', { call_intention: 'Make it', command: `touch ${viaRun}` })], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('Made.')])])
  const fromCli = await client.runToCompletion('from the terminal', { computer: 'box', pollMs: 50 })
  assert.equal(fromCli.status, 'done', fromCli.error ?? '')
  assert.ok(fs.existsSync(viaRun), 'the rule applies with no one to ask')
  // Only the owner can remove it; "Ask again" does, and the next call is asked about.
  assert.equal(
    (await fetch(`${base}/approvals/revoke`, { method: 'POST', headers: { cookie: bobCookie, origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ computer: 'box', tool: 'bash' }) })).status,
    404,
  )
  const revoked = await post('/approvals/revoke', { computer: 'box', tool: 'bash' })
  assert.equal(revoked.status, 200)
  assert.deepEqual(((await revoked.json()) as any).alwaysAllowed, [])
  assert.match(await (await page()).text(), /<div class="rules" data-rules hidden>/)
  faux.setResponses([fauxAssistantMessage([fauxToolCall('bash', { call_intention: 'Test the tool', command: 'true' })], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('never')])])
  const ninth = (await (await post('/send', { text: 'once more', thread: third.thread, computer: 'box' })).json()) as any
  await until(ninth.run, (st) => st.events.some((e: any) => e.type === 'approval'))
  assert.equal((await post(`/runs/${ninth.run}/stop`, {})).status, 200)
  await until(ninth.run, (st) => st.status !== 'running')

  // ---- pi reads and saves the same rules ----
  // Only tools that ask, and only computers the agent has.
  await assert.rejects(client.allowTool('box', 'read'), /doesn't ask/)
  await assert.rejects(client.allowTool('nowhere', 'bash'), /UnknownComputer/)
  assert.deepEqual(await client.allowTool('box', 'write'), [{ computer: 'box', tool: 'write' }])
  // A call the rule covers comes back needing no approval, and runs without pi's yes.
  const piThread = await client.createThread('pi')
  const covered = await client.recordMessage(piThread, {
    role: 'assistant',
    content: [
      { type: 'toolCall', id: 'pi-write-1', name: 'write', arguments: { call_intention: 'Write a note', path: path.join(dir, 'pi-note'), content: 'hi' } },
      { type: 'toolCall', id: 'pi-bash-1', name: 'bash', arguments: { call_intention: 'Test the tool', command: 'true' } },
    ],
    api: 'faux', provider: 'faux', model: 'faux-1', stopReason: 'toolUse', timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  } as any, { computer: 'box' })
  assert.deepEqual(covered.calls!.map((c: any) => [c.tool, c.needsApproval]), [['write', false], ['bash', true]])
  const wrote = await client.executeTool('pi-write-1', 'write', { call_intention: 'Write a note', path: path.join(dir, 'pi-note'), content: 'hi' })
  assert.equal(wrote.isError, false, wrote.output)
  assert.equal(fs.readFileSync(path.join(dir, 'pi-note'), 'utf8'), 'hi')
  const refusedBash = await client.executeTool('pi-bash-1', 'bash', { call_intention: 'Test the tool', command: 'true' })
  assert.match(refusedBash.output, /did not approve/)
  await client.allowTool('box', 'bash')
  const mintArgs = { call_intention: 'Create a password', command: 'languid agent app-password create scout Delvetown' }
  const mint = await client.recordMessage(piThread, {
    role: 'assistant', content: [{ type: 'toolCall', id: 'pi-mint-1', name: 'bash', arguments: mintArgs }],
    api: 'faux', provider: 'faux', model: 'faux-1', stopReason: 'toolUse', timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  } as any, { computer: 'box' })
  assert.equal(mint.calls![0].needsApproval, false)
  assert.match(mint.calls![0].blocked ?? '', /temporarily blocked for security/)
  const minted = await client.executeTool('pi-mint-1', 'bash', mintArgs, true)
  assert.equal(minted.isError, true)
  assert.match(minted.output, /tell us what you’re trying to do/)
  // Another call's arguments don't ride on an approved call: it runs what was recorded (`true`).
  const swapped = await client.executeTool('pi-bash-1', 'bash', mintArgs, true)
  assert.equal(swapped.isError, false, swapped.output)
  assert.doesNotMatch(swapped.output, /password/i)
  await client.revokeTool('box', 'bash')
  // The web chat lists what pi saved.
  assert.match(await (await page()).text(), /<div class="rule" data-computer="box" data-tool="write">/)
  assert.deepEqual(await client.revokeTool('box', 'write'), [])

  // Removing a computer removes its permissions, so a computer named box later starts by asking.
  await client.allowTool('box', 'bash')
  stopRunner.abort() // its token stops working once the computer is removed
  await client.removeComputer('box')
  assert.deepEqual(await client.listPermissions(), [])

  // An owner-funded OpenRouter call can fail without using any tokens. The live run and the
  // stored message agree, even after the thread changes models. No real key or network provider.
  const router = fauxProvider({ provider: 'openrouter', models: [{ id: 'local-test' }] })
  account.setProvider(router.provider)
  t.mock.method(openrouter, 'has', (did: string) => did === alice.did)
  router.setResponses([fauxAssistantMessage([], { stopReason: 'error', errorMessage: '402 Payment Required' })])
  assert.equal((await post('/model', { provider: 'openrouter', model: 'local-test' })).status, 200)
  const rejected = await (await post('/send', { text: 'try another model' })).json() as { thread: string; run: string }
  const failure = await until(rejected.run, (st) => st.status !== 'running')
  assert.equal(failure.errorLink?.href, 'https://openrouter.ai/settings/credits', failure.error)
  assert.equal(failure.retry, true)
  assert.equal(failure.switchModel, true)
  assert.equal((await post('/model', { provider: 'faux', model: 'faux-1', thread: rejected.thread })).status, 200)
  const reopen = async () => (await page(`?thread=${rejected.thread}`)).text()
  assert.match(await reopen(), /Not enough OpenRouter credit<\/span><a href="https:\/\/openrouter.ai\/settings\/credits"[^]*?data-switch-model[^]*?data-resume/)
  faux.setResponses([fauxAssistantMessage([fauxText('Recovered.')])])
  const resumed = await (await post('/resume', { thread: rejected.thread })).json() as { run: string }
  assert.equal((await until(resumed.run, (st) => st.status !== 'running')).status, 'done')
  const recovered = await reopen()
  assert.match(recovered, /Recovered\./)
  assert.doesNotMatch(recovered, /Not enough OpenRouter credit|data-resume/)

  // A page for an agent that doesn't exist, or a thread that doesn't.
  assert.equal((await fetch(`${url}/agents/nope`, { headers: { cookie, accept: 'text/html' } })).status, 404)
  assert.equal((await page('?thread=nope')).status, 400)
})
