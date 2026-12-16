// An agent's settings page: its owner sees and changes every setting at /agents/<name>/settings.
// A fake OAuth protocol signs the browser in; the agent, its records and a runner are real, on the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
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

test('owners change an agent\'s settings in the browser', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-settings-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { connect, register } = await import('../src/runner.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cp${sfx}.test`)
  // A faux model: the eval check below runs a whole trial and judges it, which a real provider made take minutes.
  const faux = fauxProvider()
  const fauxModel = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  faux.setResponses(Array.from({ length: 50 }, () => fauxAssistantMessage([fauxText('Done.')])))
  const entry = await createAgent(state, `p${sfx}`, { model: { provider: fauxModel.provider, model: fauxModel.id } })
  const alice = { handle: state.owner!.handle, did: state.owner!.did }

  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => {
      handles.set(st, handle)
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      if (handles.get(st) !== alice.handle) throw new Error('unknown state')
      return { did: alice.did, state: st }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => {},
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models })
  await svc.listen()
  const stopRunner = new AbortController()
  t.after(async () => {
    stopRunner.abort()
    await svc.close()
    await Promise.all([entry.agent.did, state.owner!.did].map((did) => deleteAccount(pds, did).catch(() => {})))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  const invite = await client.inviteComputer([entry.name], 5)
  const joined = await register(url, invite.code, 'box')
  void connect({ serviceUrl: url, token: joined.token, signal: stopRunner.signal, log: () => {} })
  await waitFor(async () => (await client.listComputers()).find((m) => m.name === 'box')?.online, { label: 'the computer box online', timeoutMs: 30_000 })

  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: alice.handle }),
  })
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]

  let page = `${url}/agents/${entry.agent.handle}/settings`
  const tabView = async (tab = '') => (await fetch(`${page}${tab ? `?tab=${tab}` : ''}`, { headers: { cookie, accept: 'text/html' } })).text()
  // Every card: each section has its own page now (the index links them); read them all as one.
  const { SETTINGS_SECTIONS } = await import('../src/agent-settings.ts')
  const view = async () => (await Promise.all(SETTINGS_SECTIONS.filter((x) => x !== 'apps').map(async (x) => (await fetch(`${page}/${x}`, { headers: { cookie, accept: 'text/html' } })).text()))).join('\n')
  const post = (body: Record<string, string | string[]>, origin = url) => {
    const form = new URLSearchParams()
    for (const [k, v] of Object.entries(body)) for (const x of [v].flat()) form.append(k, x)
    return fetch(page, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  }
  // Read back through the page, which reads the service's own store.
  const fresh = view

  // Signed out: back to the front page. Someone else's agent, or none: not found.
  assert.equal((await fetch(page, { redirect: 'manual' })).status, 303)
  // /settings/tools: the current agent's Tools tab, or the front page when signed out.
  const tools = async (headers: Record<string, string> = {}) => {
    const r = await fetch(`${url}/settings/tools`, { redirect: 'manual', headers })
    assert.equal(r.status, 303)
    return r.headers.get('location')
  }
  assert.equal(await tools(), '/')
  assert.equal(await tools({ cookie }), `/agents/${entry.agent.handle}/settings?tab=tools#mcp`)
  assert.equal((await fetch(`${url}/agents/nobody${sfx}/settings`, { headers: { cookie, accept: 'text/html' } })).status, 404)

  // The page, with the full handle, the computer ticked and the default blocks.
  let html = await view()
  assert.match(html, new RegExp(`${entry.agent.handle.replace(/\./g, '\\.')}`))
  assert.match(html, /name="computer" value="box" checked/)
  // Script permissions is a page of its own, a row on Permissions.
  assert.match(html, /href="\/agents\/[^"]+\/settings\/scripts"><span class="k-main"><span class="k-title">Script permissions<\/span><span class="k-sub">Default rules/)
  assert.match(await (await fetch(`${url}/agents/${entry.agent.handle}/settings/scripts`, { headers: { cookie, accept: 'text/html' } })).text(), /uses the default rules/)
  // The index: a row per section with its value, each opening its own page; ?tab= (old links) lands on the section's page.
  const index = await tabView()
  assert.deepEqual([...index.matchAll(/<a class="k-row" href="[^"]+\/(settings\/[a-z]+|apps)"><span class="k-main"><span class="k-title">([A-Za-z]+)/g)].map((m) => m[2]), ['Model', 'Profile', 'Instructions', 'Apps', 'Tools', 'Computers', 'Permissions', 'Threads', 'Advanced'])
  assert.match(await tabView('tools'), /<h1[^>]*>Tools<\/h1>[^]*id="mcp"/)
  const general = await view()
  assert.match(general, /name="computer"/)
  assert.ok(general.includes(`id="app-passwords" data-endpoint="/api/agents/${encodeURIComponent(entry.name)}/app-passwords"`))
  assert.match(general, /<script src="\/agent-app-passwords\.js" defer><\/script>/)
  assert.match(general, /<code><\/code><\/p>.*data-done/)
  const passwordScript = await fetch(`${url}/agent-app-passwords.js`)
  assert.equal(passwordScript.status, 200)
  assert.match(passwordScript.headers.get('content-type')!, /^text\/javascript/)
  assert.match(await passwordScript.text(), /querySelector\('#app-passwords'\)/)
  // The agent's pages link here: the gear in the header, on every one of its pages.
  assert.match(await (await fetch(`${url}/agents/${entry.agent.handle}/memory`, { headers: { cookie, accept: 'text/html' } })).text(), new RegExp(`<a class="top-gear" href="/agents/${entry.agent.handle}/settings"`))

  // Only from this service's own page.
  assert.equal((await post({ action: 'prompt', systemPrompt: 'evil' }, 'https://evil.example')).status, 403)

  // Instructions.
  let r = await post({ action: 'prompt', systemPrompt: 'You are a test agent.\r\nBe brief.' })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location')!, /\/settings\?done=/)
  assert.match(await fresh(), /You are a test agent.\nBe brief.<\/textarea>/)
  r = await post({ action: 'prompt', systemPrompt: '   ' })
  assert.match(r.headers.get('location')!, /error=/)
  // Saved as you go (form[data-autosave]): asked for JSON, the reply says what happened and where the page is, with no redirect.
  {
    const json = (body: Record<string, string>) =>
      fetch(page, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
    let j = await json({ action: 'prompt', systemPrompt: 'You are a test agent.\nBe brief, always.' })
    assert.equal(j.status, 200)
    assert.deepEqual(await j.json(), { ok: true, text: 'Saved. ' + entry.name + ' follows the new instructions from the next turn.', at: new URL(page).pathname })
    j = await json({ action: 'prompt', systemPrompt: ' ' })
    assert.equal(j.status, 400)
    assert.equal((await j.json()).ok, false)
    await json({ action: 'prompt', systemPrompt: 'You are a test agent.\nBe brief.' })
  }
  // General: the model first, every field saving as it changes, with no Save buttons and no helper sentences.
  {
    const g = await view()
    assert.ok(g.indexOf('id="model"') < g.indexOf('id="name"') && g.indexOf('id="name"') < g.indexOf('id="instructions"'))
    assert.equal((g.match(/<form method="post" action="[^"]*" data-autosave>/g) ?? []).length >= 3, true)
    assert.doesNotMatch(g, /Leave it empty/)
    assert.doesNotMatch(g.slice(g.indexOf('id="model"'), g.indexOf('id="app-passwords"') > 0 ? g.indexOf('id="app-passwords"') : undefined), />Save</)
  }

  // Checking a change against the standards (no button in Settings; the routes stay): tried on a copy, then Switch anyway.
  {
    const evals = await import('../src/evals.ts')
    const { SpaceRepo } = await import('../src/atproto/space.ts')
    const { installationAuthority } = await import('../src/manager.ts')
    const owner = await installationAuthority(state)
    const [k] = evals.readCaseFiles([path.join(import.meta.dirname, '..', 'evals', 'cases', 'pin-block.json')])
    await new SpaceRepo(owner, entry.space).put('ai.languid.eval.case', k.rkey, k.value)
  }
  assert.doesNotMatch(await tabView(), /Check against evals/)
  const confirm = await post({ action: 'prompt', systemPrompt: 'You are a checked agent.', check: '1' })
  assert.equal(confirm.status, 200)
  const confirmHtml = await confirm.text()
  assert.match(confirmHtml, /against 1 eval\?/)
  assert.match(confirmHtml, /name="action" value="check-start"><input type="hidden" name="kind" value="prompt"><input type="hidden" name="systemPrompt" value="You are a checked agent\.">/)
  assert.match(await fresh(), /You are a test agent.\nBe brief.<\/textarea>/, 'nothing changes before the check')
  r = await post({ action: 'check-start', kind: 'prompt', systemPrompt: 'You are a checked agent.' })
  assert.equal(r.status, 303, await r.clone().text())
  const checkAt = r.headers.get('location')!
  assert.match(checkAt, /\/settings\?check=[a-z0-9]+$/)
  const checkKey = new URL(checkAt, url).searchParams.get('check')!
  // The trial runs on the faux model, which says "Done." and pins nothing, so it fails; either way the page says which.
  let checked = ''
  await waitFor(
    async () => {
      checked = await (await fetch(new URL(checkAt, url), { headers: { cookie, accept: 'text/html' } })).text()
      return !/Reload to see how it went/.test(checked)
    },
    { label: 'the check to finish', timeoutMs: 60_000, everyMs: 250 },
  )
  const outcome = /Passes ([01]) of 1 eval<\/b> on the new instructions\./.exec(checked)
  assert.ok(outcome, checked.match(/<section class="card">.*?<\/section>/s)?.[0] ?? checked.slice(0, 500))
  if (outcome[1] === '0') assert.match(checked, /Failed:<\/p><ul class="failing"><li>Pin a block<\/li>/)
  assert.match(checked, new RegExp(`name="run" value="${checkKey}"><button class="small fill">${outcome[1] === '1' ? 'Switch' : 'Switch anyway'}</button>`))
  assert.match(checked, /settings#instructions">Keep current<\/a>/)
  assert.match(await fresh(), /You are a test agent.\nBe brief.<\/textarea>/, 'the check changed nothing')
  r = await post({ action: 'check-apply', run: checkKey })
  assert.match(r.headers.get('location')!, /\/settings\?done=/)
  assert.match(await fresh(), /You are a checked agent\.<\/textarea>/)
  assert.match((await post({ action: 'check-apply', run: 'nope' })).headers.get('location')!, /error=/)
  assert.equal((await fetch(`${page}?check=nope`, { headers: { cookie, accept: 'text/html' } })).status, 404)

  // Long threads: numbers saved, out-of-range refused, empty boxes back to the defaults.
  r = await post({ action: 'compaction', reserveTokens: '30,000', keepRecentTokens: '' })
  assert.match(r.headers.get('location')!, /done=/)
  assert.match(await fresh(), /name="reserveTokens"[^>]*value="30000"/)
  r = await post({ action: 'compaction', reserveTokens: '5', keepRecentTokens: '' })
  assert.match(r.headers.get('location')!, /error=/)
  r = await post({ action: 'compaction', reserveTokens: '', keepRecentTokens: '' })
  assert.match(await fresh(), /name="reserveTokens"[^>]*value=""/)

  // Quiet conversations: on by default for a model on Languid's credit (a dev stack names no house models).
  assert.match(await fresh(), /name="idleEnabled" value="on" checked/)
  r = await post({ action: 'idle-compaction' })
  assert.match(r.headers.get('location')!, /\/settings\?done=/)
  assert.doesNotMatch(await fresh(), /name="idleEnabled" value="on" checked/)
  // Saving the other numbers keeps it off.
  await post({ action: 'compaction', reserveTokens: '', keepRecentTokens: '' })
  assert.doesNotMatch(await fresh(), /name="idleEnabled" value="on" checked/)
  await post({ action: 'idle-compaction', idleEnabled: 'on', idleMinutes: '10' })
  html = await fresh()
  assert.match(html, /name="idleEnabled" value="on" checked/)
  assert.match(html, /name="idleMinutes"[^>]*value="10"/)
  r = await post({ action: 'idle-compaction', idleEnabled: 'on', idleMinutes: '0' })
  assert.match(r.headers.get('location')!, /error=/)
  await post({ action: 'idle-compaction', idleEnabled: 'on', idleMinutes: '' })

  // Background jobs.
  await post({ action: 'jobs', wakeOnJobEnd: 'on' })
  assert.match(await fresh(), /name="wakeOnJobEnd" value="on" checked/)
  await post({ action: 'jobs' })
  assert.doesNotMatch(await fresh(), /name="wakeOnJobEnd" value="on" checked/)
  // Rubric-aware (the graders in the agent's prompt) and memory after conversations moved to Evals and Memory: their
  // switches post here and go back there.
  assert.doesNotMatch(await fresh(), /id="graders"|name="rubricAware"|name="memoryAfter"/)
  const rubric = await post({ action: 'rubric', rubricAware: 'on', to: `/agents/${entry.agent.handle}/evals` })
  assert.match(rubric.headers.get('location')!, new RegExp(`^/agents/${entry.agent.handle.replace(/\./g, '\\.')}/evals\\?`))
  await post({ action: 'rubric', rubricAware: 'off' })
  const mem = await post({ action: 'memory', memoryAfter: 'on', to: `/agents/${entry.agent.handle}/memory` })
  assert.match(mem.headers.get('location')!, /\/memory\?/)
  assert.match(await (await fetch(`${url}/agents/${entry.agent.handle}/memory`, { headers: { cookie, accept: 'text/html' } })).text(), /role="switch" aria-checked="true" aria-label="Update memory after conversations"/)
  await post({ action: 'memory', memoryAfter: 'off', to: `/agents/${entry.agent.handle}/memory` })

  // A display name: saved to its public profile, shown above its handle in the chat, the sidebar and Home.
  r = await post({ action: 'name', displayName: '  Scout   the  Second ' })
  assert.match(r.headers.get('location')!, /\/settings\?done=/)
  assert.match(await fresh(), /name="displayName" value="Scout the Second"/)
  const profile = await fetch(`${pds}/xrpc/com.atproto.repo.getRecord?repo=${entry.agent.did}&collection=app.bsky.actor.profile&rkey=self`).then((x) => x.json())
  assert.equal(profile.value.displayName, 'Scout the Second')
  const chat = await (await fetch(`${url}/agents/${entry.agent.handle}`, { headers: { cookie, accept: 'text/html' } })).text()
  // The sidebar's row for it carries the name, with the handle as its title.
  assert.match(chat, new RegExp(`title="${entry.agent.handle.replace(/\./g, '\\.')}"[^>]*>(?:(?!</a>).)*<span class="name">Scout the Second</span>`))
  const homeResponse = await fetch(`${url}/`, { headers: { cookie: `${cookie}; languid_about_skip=1` } })
  assert.equal(homeResponse.status, 200)
  const home = await homeResponse.text()
  const composer = home.match(/<form class="ask"[^>]*>.*?<\/form>/)?.[0]
  assert.ok(composer?.includes('placeholder="What should Scout the Second work on?"'), 'Home composer addresses the renamed agent')

  // Getting to know you: saving the answers teaches every existing agent, in its owner block.
  const about = await fetch(`${url}/about`, {
    method: 'POST', redirect: 'manual',
    headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams([['action', 'save'], ['goal', 'home'], ['pick', 'Money'], ['tech', 'plain'], ['pace', 'ask']]),
  })
  assert.equal(about.status, 303)
  const taught = await (await fetch(`${url}/agents/${entry.agent.handle}/memory`, { headers: { cookie, accept: 'text/html' } })).text()
  assert.match(taught, /What my owner told Languid about themselves:[^]*?At home, they&#39;d like help with money\.[^]*?I use plain, everyday words/)
  assert.match(home, /<span class="name">Scout the Second<\/span>/)
  r = await post({ action: 'name', displayName: 'x'.repeat(65) })
  assert.match(r.headers.get('location')!, /error=/)
  r = await post({ action: 'name', displayName: '' })
  assert.match(r.headers.get('location')!, /done=/)
  assert.match(await fresh(), /name="displayName" value=""/)
  const cleared = await fetch(`${pds}/xrpc/com.atproto.repo.getRecord?repo=${entry.agent.did}&collection=app.bsky.actor.profile&rkey=self`).then((x) => x.json())
  assert.equal(cleared.value.displayName, undefined)

  // Memory blocks, on their own page: pin and unpin, by flag only. Pinned blocks are listed before the rest.
  const memory = `${url}/agents/${entry.agent.handle}/memory`
  const memoryView = async () => (await fetch(memory, { headers: { cookie, accept: 'text/html' } })).text()
  const pin = (body: Record<string, string>) =>
    fetch(memory, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  const pinnedPart = (html: string) => html.slice(html.indexOf('id="pinned"'), html.indexOf('id="unpinned"'))
  assert.equal((await fetch(memory, { redirect: 'manual' })).status, 303)
  assert.match(pinnedPart(await memoryView()), /id="block-persona"/)
  assert.doesNotMatch(pinnedPart(await memoryView()), /id="block-notes"/)
  r = await pin({ action: 'pin', label: 'notes', pinned: 'on' })
  assert.match(r.headers.get('location')!, /done=.*#block-notes$/)
  assert.match(pinnedPart(await memoryView()), /id="block-notes"/)
  await pin({ action: 'pin', label: 'notes', pinned: 'off' })
  assert.doesNotMatch(pinnedPart(await memoryView()), /id="block-notes"/)
  r = await pin({ action: 'pin', label: 'nope', pinned: 'on' })
  assert.match(r.headers.get('location')!, /error=/)
  const elsewhere = await fetch(memory, { method: 'POST', redirect: 'manual', headers: { cookie, origin: 'https://evil.invalid', 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=pin&label=notes&pinned=on' })
  assert.equal(elsewhere.status, 403)

  // Computers: untick and tick.
  await post({ action: 'computers' })
  assert.deepEqual((await client.describe()).computers, [])
  await post({ action: 'computers', computer: 'box' })
  assert.deepEqual((await client.describe()).computers, ['box'])

  // What runs without asking on box: asks by default; tool modes and command rules saved as a
  // record pi sees; a rule that isn't one plain command refused; a computer it doesn't have refused.
  assert.match(await fresh(), /<select name="tool:bash" aria-label="bash on box"><option value="ask" selected>/)
  r = await post({ action: 'rules', computer: 'box', 'tool:bash': 'ask', 'tool:edit': 'allow', 'tool:write': 'deny', allowCommands: 'git status\r\n  npm   test \n\ngit status', denyCommands: 'rm -rf' })
  assert.match(r.headers.get('location')!, /\/settings\?done=/)
  html = await fresh()
  assert.match(html, /name="tool:edit"[^>]*>(<option[^>]*>[^<]*<\/option>)*<option value="allow" selected>/)
  assert.match(html, /name="tool:write"[^>]*>(<option[^>]*>[^<]*<\/option>)*<option value="deny" selected>/)
  assert.match(html, /name="allowCommands"[^>]*>git status\nnpm test<\/textarea>/)
  assert.match(html, /name="denyCommands"[^>]*>rm -rf<\/textarea>/)
  assert.deepEqual(await client.listPermissions(), [{ computer: 'box', tool: 'edit' }])
  r = await post({ action: 'rules', computer: 'box', allowCommands: 'git status; rm -rf /' })
  assert.match(r.headers.get('location')!, /\/settings\?error=/)
  assert.match(await fresh(), /name="allowCommands"[^>]*>git status\nnpm test<\/textarea>/, 'unchanged')
  r = await post({ action: 'rules', computer: 'elsewhere', 'tool:bash': 'allow' })
  assert.match(r.headers.get('location')!, /error=/)
  // All back to asking deletes the record.
  await post({ action: 'rules', computer: 'box', 'tool:bash': 'ask', 'tool:edit': 'ask', 'tool:write': 'ask', allowCommands: '', denyCommands: '' })
  assert.deepEqual(await client.listPermissions(), [])

  // The same rules through the service's methods, as `languid permissions` uses them.
  let perms = await client.getPermissions()
  assert.deepEqual(perms.computers, [{ computer: 'box', attached: true, rules: { allow: [], deny: [], allowCommands: [], denyCommands: [] } }])
  assert.equal(perms.defaultPolicy, true)
  await client.setComputerRules('box', { allow: ['bash'], deny: ['write'], allowCommands: [' git   status '], denyCommands: ['rm -rf'] })
  perms = await client.getPermissions()
  assert.deepEqual(perms.computers[0].rules, { allow: ['bash'], deny: ['write'], allowCommands: ['git status'], denyCommands: ['rm -rf'] })
  assert.match(await fresh(), /name="denyCommands"[^>]*>rm -rf<\/textarea>/, 'the page shows what the CLI set')
  await assert.rejects(client.setComputerRules('box', { allow: ['read'], deny: [], allowCommands: [], denyCommands: [] }), /only cover/)
  await assert.rejects(client.setComputerRules('box', { allow: ['bash'], deny: ['bash'], allowCommands: [], denyCommands: [] }), /not both/)
  await assert.rejects(client.setComputerRules('box', { allow: [], deny: [], allowCommands: ['ls; rm'], denyCommands: [] }), /plain command/)
  await assert.rejects(client.setComputerRules('elsewhere', { allow: ['bash'], deny: [], allowCommands: [], denyCommands: [] }), /UnknownComputer/)
  await client.setComputerRules('box', { allow: [], deny: [], allowCommands: [], denyCommands: [] })
  assert.deepEqual((await client.getPermissions()).computers[0].rules, { allow: [], deny: [], allowCommands: [], denyCommands: [] })
  const custom = await client.setPolicy({ rules: [{ method: 'com.atproto.repo.*Record', collection: 'app.bsky.feed.post', effect: 'approve' }] })
  assert.equal(custom.defaultPolicy, false)
  await assert.rejects(client.setPolicy({ rules: [{ method: '', effect: 'allow' }] } as any), /method/)
  assert.equal((await client.setPolicy(null)).defaultPolicy, true)

  // Script permissions and More rules are pages of their own (/settings/scripts, /settings/rules).
  const sub = async (p: string) => (await fetch(`${url}/agents/${entry.agent.handle}/settings/${p}`, { headers: { cookie, accept: 'text/html' } })).text()
  // Script permissions: bad JSON and bad rules refused; good rules saved; back to the default.
  r = await post({ action: 'policy', policy: '{nope' })
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('error')!, /not valid JSON/)
  r = await post({ action: 'policy', policy: JSON.stringify({ rules: [{ method: 'x', effect: 'maybe' }] }) })
  assert.match(r.headers.get('location')!, /error=/)
  r = await post({ action: 'policy', policy: JSON.stringify({ rules: [{ method: 'com.atproto.repo.getRecord', effect: 'allow' }] }) })
  assert.match(r.headers.get('location')!, /done=/)
  assert.match(await sub('scripts'), /uses custom rules/)
  await post({ action: 'policy-default' })
  assert.match(await sub('scripts'), /uses the default rules/)

  // Record writes: the default asks before any collection; add one (first, so it decides), see it listed, refuse languid's own, remove it.
  assert.match(await sub('rules'), /id="writes"[^]*?<code>\*<\/code><span class="tag">asks first<\/span>/)
  r = await post({ action: 'write-add', collection: ' com.example.note ', rkey: '', where: 'network', effect: 'approve' })
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('done')!, /may write com\.example\.note, asking you first/)
  assert.match(r.headers.get('location')!, /\/settings\/rules\?.*#writes$/)
  html = await sub('rules')
  assert.match(html, /<code>com\.example\.note<\/code><span class="tag">asks first<\/span><small>Create, replace and delete this kind of data on the public account/)
  assert.match(await sub('scripts'), /uses custom rules/)
  r = await post({ action: 'write-add', collection: 'ai.languid.agent.config', where: 'self', effect: 'allow' })
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('error')!, /ai\.languid/)
  r = await post({ action: 'write-add', collection: 'com.example.note', where: 'network', effect: 'allow' })
  html = await sub('rules')
  assert.equal(html.match(/<code>com\.example\.note<\/code>/g)!.length, 1, 'the same rule with a new effect replaces the old one')
  assert.match(html, /<code>com\.example\.note<\/code><span class="tag on">allowed/)
  const rule = JSON.stringify({ method: 'com.atproto.repo.*Record', collection: 'com.example.note', repo: 'network', effect: 'allow' })
  r = await post({ action: 'write-remove', rule })
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('done')!, /no longer write com\.example\.note/)
  assert.match(await sub('scripts'), /uses the default rules/, 'back to the default')

  // Handle: a new label under the same domain; the DID stays, and the agent still signs in.
  const oldHandle = entry.agent.handle
  const domain = oldHandle.slice(oldHandle.indexOf('.'))
  const label = `h${crypto.randomBytes(4).toString('hex')}`
  r = await post({ action: 'handle', handle: 'no' })
  assert.match(r.headers.get('location')!, /\/settings\?error=/)
  r = await post({ action: 'handle', handle: oldHandle.slice(0, -domain.length) })
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('done')!, /No change/)
  r = await post({ action: 'handle', handle: label })
  assert.equal(new URL(r.headers.get('location')!, url).searchParams.get('done'), `Saved. The handle is ${label}${domain} now.`)
  // Its pages moved with it.
  assert.equal(new URL(r.headers.get('location')!, url).pathname, `/agents/${label}${domain}/settings`)
  page = `${url}/agents/${label}${domain}/settings`
  assert.match(await tabView('profile'), new RegExp(`<input name="handle" value="${label}"[^>]*><span class="handle-domain">${domain.replace(/\./g, '\\.')}</span>`))
  const resolved = await fetch(`${pds}/xrpc/com.atproto.identity.resolveHandle?handle=${label}${domain}`).then((x) => x.json())
  assert.equal(resolved.did, entry.agent.did)
  r = await post({ action: 'handle', handle: oldHandle.slice(0, -domain.length) })
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('done')!, /Saved\. The handle is/)
  page = `${url}/agents/${oldHandle}/settings`

  // Deleting: only with the handle typed out; then gone from Languid, its account deactivated, restorable.
  const { deactivateAgent, restoreAgent, purgeDeletedAgents } = await import('../src/manager.ts')
  const repoStatus = () => fetch(`${pds}/xrpc/com.atproto.sync.getRepoStatus?did=${entry.agent.did}`).then((x) => x.json())
  assert.match(await fresh(), new RegExp(`id="delete"[^]*?Type <b>${entry.agent.handle.replace(/\./g, '\\.')}</b> to confirm`))
  r = await post({ action: 'delete', confirm: entry.name })
  assert.match(new URL(r.headers.get('location')!, url).searchParams.get('error')!, /Not deleted/)
  assert.ok(loadState().agents[entry.name], 'a wrong handle deletes nothing')
  r = await post({ action: 'delete', confirm: `@${entry.agent.handle.toUpperCase()}` })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location')!, /^\/\?deleted=/)
  assert.match(await (await fetch(`${url}${r.headers.get('location')}`, { headers: { cookie } })).text(), /<p class="notice" role="status">Deleted [^<]+\. Its account can be restored for 30 days/)
  assert.equal((await fetch(page, { headers: { cookie, accept: 'text/html' } })).status, 404)
  let s = loadState()
  assert.equal(s.agents[entry.name], undefined)
  assert.equal(s.deletedAgents?.[entry.name]?.agent.did, entry.agent.did)
  assert.equal((await repoStatus()).active, false)
  await assert.rejects(createAgent(s, entry.name), /was deleted/)
  // Restored within the grace period: listed and active again.
  await restoreAgent(s, entry.name)
  s = loadState()
  assert.ok(s.agents[entry.name])
  assert.equal(s.deletedAgents?.[entry.name], undefined)
  assert.equal((await repoStatus()).active, true)
  // Past the grace period, the sweep deletes the account for good.
  await deactivateAgent(s, entry.name, new Date(Date.now() - 31 * 86400000))
  assert.deepEqual(await purgeDeletedAgents(loadState()), [entry.name])
  assert.equal(loadState().deletedAgents?.[entry.name], undefined)
  assert.equal((await fetch(`${pds}/xrpc/com.atproto.sync.getRepoStatus?did=${entry.agent.did}`)).status, 400)
})

test('only an account Languid made on its own PDS gets the handle editor', async () => {
  const { agentSettingsPage } = await import('../src/agent-settings.ts')
  const { hostedHere } = await import('../src/agent-tier.ts')
  const base = {
    agent: 'scout', handle: 'scout.languid.ai', handleDomain: '.languid.ai', tab: 'general', sub: 'profile' as const, did: 'did:plc:x', model: { provider: 'a', id: 'b' }, models: [], systemPrompt: '', compaction: {},
    wakeOnJobEnd: false, computers: [], rules: [], blocks: [], defaultPolicy: '{}', writeRules: [],
  }
  const handleCard = (html: string) => html.match(/<section class="card" id="handle">[^]*?<\/section>/)![0]
  const editable = handleCard(agentSettingsPage({ ...base, handleEditable: true }).body)
  assert.match(editable, /<input name="handle" value="scout"/)
  assert.match(editable, /class="handle-domain">\.languid\.ai</)
  assert.doesNotMatch(editable, /stop working/)
  const own = handleCard(agentSettingsPage({ ...base, handle: 'cameron.stream' }).body)
  assert.doesNotMatch(own, /<input|<form|languid\.ai|Save/)
  assert.match(own, /<p>cameron\.stream<\/p>/)

  const servicePds = 'https://pds.languid.ai'
  assert.equal(hostedHere({}, servicePds), true, 'one Languid made')
  assert.equal(hostedHere({ self: true }, servicePds), false, "the owner's own account")
  assert.equal(hostedHere({ self: true, linked: true, pds: 'https://bsky.social' }, servicePds), false, 'an account on another PDS')
})

test('an agent that is its owner’s own account has no App passwords card', async () => {
  const { agentSettingsPage } = await import('../src/agent-settings.ts')
  const base = {
    agent: 'void', handle: 'void.comind.network', handleDomain: '.languid.ai', tab: 'general', sub: 'profile' as const, did: 'did:plc:x', model: { provider: 'a', id: 'b' }, models: [], systemPrompt: '', compaction: {},
    wakeOnJobEnd: false, computers: [], rules: [], blocks: [], defaultPolicy: '{}', writeRules: [],
  }
  const made = agentSettingsPage(base).body
  assert.match(made, /id="app-passwords"/)
  assert.match(made, /<input id="app-password-name" required maxlength="32"/)
  assert.doesNotMatch(made, /Sign in as your agent in another app|Use up to 32 characters/)
  assert.doesNotMatch(agentSettingsPage({ ...base, ownAccount: true }).body, /id="app-passwords"/)
})

test('Limit guests is a row under People, Off unless the owner turned it on', async () => {
  const { agentSettingsPage } = await import('../src/agent-settings.ts')
  const base = {
    agent: 'void', handle: 'void.comind.network', handleDomain: '.languid.ai', tab: 'permissions', sub: 'permissions' as const, did: 'did:plc:x', model: { provider: 'a', id: 'b' }, models: [], systemPrompt: '', compaction: {},
    wakeOnJobEnd: false, computers: [], rules: [], blocks: [], defaultPolicy: '{}', writeRules: [],
  }
  const row = (body: string) => /<li id="limit-guests">[\s\S]*?<\/li>/.exec(body)?.[0] ?? ''
  assert.match(row(agentSettingsPage(base).body), /Limit guests[\s\S]*value="off" checked/)
  assert.match(row(agentSettingsPage({ ...base, limitGuests: true }).body), /value="on" checked/)
})
