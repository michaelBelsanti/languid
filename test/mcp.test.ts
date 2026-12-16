// The MCP server: another agent signs in (a bearer token, or OAuth through the browser) and talks to
// an owner's agent at /mcp. The agent and its records are real, on the dev stack; the model is scripted
// and the atproto sign-in is a fake.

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

test('parseAuthRequest ignores Object.prototype keys in clients', async () => {
  const { parseAuthRequest } = await import('../src/mcp.ts')
  for (const id of ['constructor', 'toString', '__proto__', 'valueOf']) {
    const out = parseAuthRequest(new URLSearchParams({ client_id: id, response_type: 'code' }), {})
    assert.ok('page' in out, `expected unregistered page for client_id=${id}`)
  }
})

test('2026-07-28 requests: discover, versions, headers and the Tasks extension', async () => {
  const { answerRpc, headerMismatch, httpStatusFor, mcpTaskId, mcpTaskRef, TASKS_EXT } = await import('../src/mcp.ts')
  // biome-ignore lint/suspicious/noExplicitAny: JSON-RPC answers read field by field in asserts
  type Answer = { result: any; error: { code: number; data: { supported: string[] } } }
  const meta = (ext = false) => ({ 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': ext ? { extensions: { [TASKS_EXT]: {} } } : {} })
  let cancelled = ''
  const views: Record<string, import('../src/mcp.ts').McpTaskView> = {
    t1: { status: 'working', createdAt: '2026-01-01T00:00:00Z', lastUpdatedAt: '2026-01-01T00:00:01Z' },
    t2: { status: 'completed', createdAt: '2026-01-01T00:00:00Z', lastUpdatedAt: '2026-01-01T00:00:02Z', result: { reply: 'pong' } },
  }
  const { McpToolError } = await import('../src/mcp.ts')
  const tasks = {
    get: async (id: string) => {
      if (!views[id]) throw new McpToolError('Task not found')
      return views[id]
    },
    cancel: async (id: string) => void (cancelled = id),
  }
  const tools = [{ name: 'slow', description: 'd', inputSchema: { type: 'object' }, run: async () => ({ done: true }), startTask: async () => 't1' }]
  const ask = (method: string, params: Record<string, unknown>) => answerRpc({ jsonrpc: '2.0', id: 1, method, params }, tools, {}, () => undefined, { instructions: 'hi', tasks }) as Promise<Answer>

  const discover = await ask('server/discover', { _meta: meta() })
  assert.equal(discover.result.resultType, 'complete')
  assert.deepEqual(discover.result.supportedVersions, ['2026-07-28'])
  assert.ok(Object.hasOwn(discover.result.capabilities.extensions, TASKS_EXT))
  assert.equal(discover.result._meta['io.modelcontextprotocol/serverInfo'].name, 'languid')
  assert.equal(discover.result.instructions, 'hi')

  const list = await ask('tools/list', { _meta: meta() })
  assert.equal(list.result.resultType, 'complete')
  assert.equal(list.result.cacheScope, 'public')

  // An old version is refused with the versions this server speaks.
  const old = await ask('tools/list', { _meta: { ...meta(), 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } })
  assert.equal(old.error.code, -32022)
  assert.equal(httpStatusFor(old), 400)
  assert.ok(old.error.data.supported.includes('2026-07-28'))

  // Without the extension: an ordinary result. With it: a task, then its status and result.
  assert.deepEqual((await ask('tools/call', { name: 'slow', arguments: {}, _meta: meta() })).result.structuredContent, { done: true })
  const task = (await ask('tools/call', { name: 'slow', arguments: {}, _meta: meta(true) })).result
  assert.equal(task.resultType, 'task')
  assert.equal(task.taskId, 't1')
  assert.equal(task.status, 'working')
  assert.equal(task.ttlMs, null)
  assert.ok(task.pollIntervalMs > 0)
  const done = (await ask('tasks/get', { taskId: 't2', _meta: meta(true) })).result
  assert.equal(done.resultType, 'complete')
  assert.equal(done.status, 'completed')
  assert.deepEqual(done.result.structuredContent, { reply: 'pong' })
  assert.equal((await ask('tasks/get', { taskId: 'nope', _meta: meta(true) })).error.code, -32602)
  const undeclared = await ask('tasks/get', { taskId: 't2', _meta: meta() })
  assert.equal(undeclared.error.code, -32021)
  assert.equal(httpStatusFor(undeclared), 400)
  assert.equal((await ask('tasks/get', { taskId: 't2' })).error.code, -32601)
  assert.deepEqual((await ask('tasks/cancel', { taskId: 't1', _meta: meta(true) })).result, { resultType: 'complete' })
  assert.equal(cancelled, 't1')
  assert.deepEqual((await ask('tasks/update', { taskId: 't1', inputResponses: {}, _meta: meta(true) })).result, { resultType: 'complete' })

  // 2025 clients see nothing new.
  const init = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
  assert.equal(init.result.resultType, undefined)
  assert.equal(init.result.protocolVersion, '2025-06-18')

  // Headers must match the body.
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slow', _meta: meta() } }
  const h = (o: Record<string, string>) => (n: string) => o[n]
  assert.equal(headerMismatch(body, h({ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'slow' })), undefined)
  assert.equal(headerMismatch(body, h({ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': `=?base64?${Buffer.from('slow').toString('base64')}?=` })), undefined)
  assert.match(headerMismatch(body, h({ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'other' }))!, /Mcp-Name|mcp-name/)
  assert.match(headerMismatch(body, h({}))!, /missing/)
  assert.equal(headerMismatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, h({})), undefined)

  // Task ids bind to the caller.
  const id = mcpTaskId('secret', 'did:plc:a', 'scout/3abc')
  assert.equal(mcpTaskRef('secret', 'did:plc:a', id), 'scout/3abc')
  assert.equal(mcpTaskRef('secret', 'did:plc:b', id), undefined)
  assert.equal(mcpTaskRef('other', 'did:plc:a', id), undefined)
  assert.equal(mcpTaskRef('secret', 'did:plc:a', 'scout/3abc~AAAA'), undefined)
})

test('outside agents talk to an owner’s agents over MCP', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-mcp-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `mc${sfx}.test`)
  const entry = await createAgent(state, `m${sfx}`)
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
      return { did: alice.did, handle: alice.handle, state: st }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => {},
  }

  const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  await new LanguidClient(url, token, entry.name).setModel(faux.provider.id, faux.getModel().id)

  let id = 0
  const rpc = async (auth: string | undefined, method: string, params?: unknown) => {
    const r = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) }),
    })
    return { status: r.status, headers: r.headers, body: r.status === 202 ? undefined : ((await r.json()) as any) }
  }
  const call = async (auth: string, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(auth, 'tools/call', { name, arguments: args })
    assert.equal(r.status, 200)
    return r.body.result as { isError: boolean; structuredContent?: any; content: { text: string }[] }
  }

  // Without a token: 401, pointing at the resource metadata, so a client knows where to sign in.
  const bare = await rpc(undefined, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.equal(bare.status, 401)
  assert.match(bare.headers.get('www-authenticate') ?? '', /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/)
  assert.equal((await fetch(`${url}/mcp`)).status, 405)

  // The protocol, with a bearer token.
  const init = await rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.equal(init.body.result.protocolVersion, '2025-06-18')
  assert.equal(init.body.result.serverInfo.name, 'languid')
  const note = await fetch(`${url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' })
  assert.equal(note.status, 202)
  const names = (await rpc(token, 'tools/list')).body.result.tools.map((x: any) => x.name).sort()
  assert.deepEqual(names, ['find_agent', 'get_reply', 'list_agents', 'list_revisions', 'list_threads', 'memory', 'memory_query', 'memory_search', 'read_thread', 'restore_revision', 'send_message', 'start_thread', 'whoami'])
  // The memory files, as the owner: view, change, search, query, undo.
  assert.match((await call(token, 'memory', { agent: entry.name, command: 'view' })).structuredContent.result, /ai\.languid\.file\/notes\.md/)
  const made = await call(token, 'memory', { agent: entry.name, command: 'create', path: 'ai.languid.file/people/zed.md', file_text: '---\nhandle: zed.test\nrank: 3\n---\nPlays the oboe.' })
  assert.equal(made.isError, false, JSON.stringify(made))
  const found = (await call(token, 'memory_search', { agent: entry.name, query: 'oboe' })).structuredContent
  assert.deepEqual(found.hits.map((x: { path: string }) => x.path), ['ai.languid.file/people/zed.md'])
  const rows = (await call(token, 'memory_query', { agent: entry.name, path: 'people', where: { rank: { gte: 2 } } })).structuredContent
  assert.deepEqual(rows.files.map((x: { props: unknown }) => x.props), [{ handle: 'zed.test', rank: 3 }])
  await call(token, 'memory', { agent: entry.name, command: 'str_replace', path: 'people/zed.md', old_str: 'oboe', new_str: 'tuba' })
  const revs = (await call(token, 'list_revisions', { agent: entry.name, path: 'people/zed.md' })).structuredContent.revisions
  assert.equal(revs[0].via, 'api')
  await call(token, 'restore_revision', { agent: entry.name, rkey: revs[0].rkey })
  assert.match((await call(token, 'memory', { agent: entry.name, command: 'view', path: 'people/zed.md' })).structuredContent.result, /Plays the oboe\./)
  assert.equal((await call(token, 'memory', { agent: entry.name, command: 'view', path: 'nope.md' })).isError, true)
  assert.equal((await rpc(token, 'nope')).body.error.code, -32601)

  assert.equal((await call(token, 'whoami')).structuredContent.did, alice.did)
  const agents = (await call(token, 'list_agents')).structuredContent.agents
  assert.deepEqual(agents.map((a: any) => a.agent), [entry.name])

  // Send, and the reply comes back in the same call.
  faux.setResponses([fauxAssistantMessage([fauxText('pong')])])
  const sent = (await call(token, 'send_message', { agent: entry.agent.handle, text: 'ping', client_message_id: 'k1' })).structuredContent
  // On a slow machine the reply can outlast send_message's wait: then, as the instructions say, get_reply waits on.
  const replied = sent.status === 'done' ? sent
    : await waitFor(async () => {
      const r = (await call(token, 'get_reply', { message_id: sent.message_id, wait_ms: 25_000 })).structuredContent
      return r.status === 'done' && r
    }, { label: 'the reply to ping', timeoutMs: 60_000 })
  assert.equal(replied.status, 'done')
  assert.equal(replied.reply, 'pong')
  assert.equal(sent.accepted, 'started')
  assert.match(sent.message_id, new RegExp(`^${entry.name}/`))

  // The message is a record, from the caller, through "mcp".
  const s = await (await import('../src/state.ts')).loadState()
  assert.ok(s.agents[entry.name])
  const read = (await call(token, 'read_thread', { agent: entry.name, thread: sent.thread })).structuredContent
  assert.deepEqual(read.messages.map((m: any) => [m.role, m.text]), [['user', 'ping'], ['assistant', 'pong']])
  assert.equal(read.messages[0].via, 'mcp')
  assert.equal(read.messages[0].from, alice.did)

  // get_reply reads the same answer from the records; sending the same key again doesn't send twice.
  assert.equal((await call(token, 'get_reply', { message_id: sent.message_id, wait_ms: 0 })).structuredContent.reply, 'pong')
  const again = (await call(token, 'send_message', { agent: entry.name, text: 'ping', client_message_id: 'k1', wait_ms: 0 })).structuredContent
  assert.equal(again.accepted, 'duplicate')
  assert.equal(again.message_id, sent.message_id)

  // A titled thread, then a second message in it.
  const th = (await call(token, 'start_thread', { agent: entry.name, title: 'From Claude' })).structuredContent
  faux.setResponses([fauxAssistantMessage([fauxText('second')])])
  const second = (await call(token, 'send_message', { agent: entry.name, thread: th.thread, text: 'again' })).structuredContent
  assert.equal(second.thread, th.thread)
  assert.equal(second.reply, 'second')
  const threads = (await call(token, 'list_threads', { agent: entry.name })).structuredContent.threads
  assert.ok(threads.some((x: any) => x.thread === th.thread && x.title === 'From Claude'))

  // Refusals are tool errors the model can read, not protocol errors.
  const other = await call(token, 'send_message', { agent: 'nobody-here', text: 'hi' })
  assert.equal(other.isError, true)
  assert.match(other.content[0].text, /no agent "nobody-here"/)
  assert.equal((await call(token, 'find_agent', { agent: 'did:plc:nothing' })).structuredContent.found, false)

  // ---- 2026-07-28, statelessly, with the Tasks extension ----
  const modern = async (method: string, params: Record<string, unknown>, tasks = true) => {
    const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': tasks ? { extensions: { 'io.modelcontextprotocol/tasks': {} } } : {} }
    const r = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': method,
        ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: { ...params, _meta: meta } }),
    })
    return { status: r.status, body: (await r.json()) as Answer }
  }
  // biome-ignore lint/suspicious/noExplicitAny: JSON-RPC answers read field by field in asserts
  type Answer = { result: any; error: { code: number } }
  assert.equal((await modern('server/discover', {})).body.result.capabilities.extensions['io.modelcontextprotocol/tasks'] !== undefined, true)
  faux.setResponses([fauxAssistantMessage([fauxText('tasked')])])
  const created = (await modern('tools/call', { name: 'send_message', arguments: { agent: entry.name, text: 'as a task' } })).body.result
  assert.equal(created.resultType, 'task')
  assert.ok(['working', 'completed'].includes(created.status))
  let polled: Answer['result']
  await waitFor(async () => {
    polled = (await modern('tasks/get', { taskId: created.taskId })).body.result
    return polled.status !== 'working'
  }, { label: 'the MCP task to finish', everyMs: 100 })
  assert.equal(polled.status, 'completed')
  assert.equal(polled.result.structuredContent.reply, 'tasked')
  assert.equal(polled.result.structuredContent.status, 'done')
  // Another account's token, or a forged id, can't read it.
  assert.equal((await modern('tasks/get', { taskId: created.taskId.replace(/~.*/, '~xxxxxxxxxxxxxxxxxxxxxx') })).body.error.code, -32602)
  // Headers that don't match the body: 400.
  const mismatched = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'whoami', _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } }),
  })
  assert.equal(mismatched.status, 400)
  assert.equal(((await mismatched.json()) as Answer).error.code, -32020)

  // ---- OAuth, the way Claude and ChatGPT connect ----
  const prm = (await (await fetch(`${url}/.well-known/oauth-protected-resource/mcp`)).json()) as any
  assert.equal(prm.resource, `${url}/mcp`)
  const asm = (await (await fetch(`${url}/.well-known/oauth-authorization-server`)).json()) as any
  assert.equal(asm.registration_endpoint, `${url}/mcp/register`)

  const redirect = 'https://app.example/callback'
  const reg = await fetch(`${url}/mcp/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Test App', redirect_uris: [redirect] }) })
  assert.equal(reg.status, 201)
  const { client_id } = (await reg.json()) as any
  assert.equal((await fetch(`${url}/mcp/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }) })).status, 400)

  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'agents' })
  const authorizePath = `/mcp/authorize?${q}`

  // Signed out: a sign-in form that comes back here.
  const first = await (await fetch(`${url}${authorizePath}`)).text()
  assert.ok(first.includes('Test App'))
  assert.ok(first.includes(`name="next"`))
  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: alice.handle, next: authorizePath }),
  })
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  assert.equal(back.headers.get('location'), `${url}${authorizePath}`)
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]

  // Signed in: the approval page, then Allow sends the code back to the app.
  const consent = await fetch(`${url}${authorizePath}`, { headers: { cookie } })
  const html = await consent.text()
  assert.ok(html.includes('Allow') && html.includes(alice.handle))
  assert.match(consent.headers.get('content-security-policy') ?? '', /form-action 'self' https:\/\/app\.example/)
  // Its script shows the press is working while the app's own page loads.
  const script = html.match(/<script src="(\/mcp\/authorize\.js\?v=[0-9a-f]+)"/)?.[1]
  assert.ok(script && html.includes('class="mcp-pending"'))
  const js = await fetch(`${url}${script}`)
  assert.equal(js.status, 200)
  assert.match(js.headers.get('content-type') ?? '', /javascript/)
  assert.match(consent.headers.get('content-security-policy') ?? '', /script-src 'self'/)
  const form = new URLSearchParams(q)
  form.set('decision', 'allow')
  // Not from Languid's own page: refused.
  assert.equal((await fetch(`${url}/mcp/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, body: form })).status, 403)
  const allowed = await fetch(`${url}/mcp/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  assert.equal(allowed.status, 303)
  const to = new URL(allowed.headers.get('location')!)
  assert.equal(to.origin + to.pathname, redirect)
  assert.equal(to.searchParams.get('state'), 'xyz')
  const code = to.searchParams.get('code')!

  const exchange = (body: Record<string, string>) => fetch(`${url}/mcp/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  // The wrong verifier is refused, and burns the code.
  const bad = await exchange({ grant_type: 'authorization_code', code, client_id, redirect_uri: redirect, code_verifier: crypto.randomBytes(32).toString('base64url') })
  assert.equal(mismatched.status, 400)
  assert.equal(((await bad.json()) as any).error, 'invalid_grant')
  // So sign in again, and exchange it properly.
  const again2 = await fetch(`${url}/mcp/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  const code2 = new URL(again2.headers.get('location')!).searchParams.get('code')!
  const tok = await exchange({ grant_type: 'authorization_code', code: code2, client_id, redirect_uri: redirect, code_verifier: verifier })
  assert.equal(tok.status, 200)
  const tokens = (await tok.json()) as any
  assert.equal(tokens.token_type, 'Bearer')
  assert.equal(tokens.scope, 'agents')
  assert.ok(!(await rpc(tokens.access_token, 'tools/list')).body.result.tools.some((x: { name: string }) => x.name === 'memory'), 'the agents scope has no memory tools')

  // The app's token works at /mcp, and nowhere else.
  assert.equal((await call(tokens.access_token, 'whoami')).structuredContent.did, alice.did)
  assert.equal((await fetch(`${url}/xrpc/ai.languid.session.get`, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status, 401)
  assert.equal((await rpc(tokens.refresh_token, 'tools/list')).status, 401)

  // Refreshing replaces both tokens; the old refresh token is spent.
  const refreshed = await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id })
  assert.equal(refreshed.status, 200)
  const fresh = (await refreshed.json()) as any
  assert.equal((await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id })).status, 400)
  assert.equal((await call(fresh.access_token, 'whoami')).structuredContent.did, alice.did)

  // Revoking ends the app's sign-in.
  await fetch(`${url}/mcp/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: fresh.refresh_token }) })
  assert.equal((await rpc(fresh.access_token, 'tools/list')).status, 401)

  // The files scope: the memory tools only.
  form.set('scope', 'files')
  const filesAllowed = await fetch(`${url}/mcp/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  const code3 = new URL(filesAllowed.headers.get('location')!).searchParams.get('code')!
  const ftok = (await (await exchange({ grant_type: 'authorization_code', code: code3, client_id, redirect_uri: redirect, code_verifier: verifier })).json()) as { scope: string; access_token: string }
  assert.equal(ftok.scope, 'files')
  assert.deepEqual((await rpc(ftok.access_token, 'tools/list')).body.result.tools.map((x: { name: string }) => x.name).sort(), ['list_revisions', 'memory', 'memory_query', 'memory_search', 'restore_revision'])
  assert.deepEqual(((await (await fetch(`${url}/.well-known/oauth-protected-resource/mcp/files`)).json()) as { scopes_supported: string[] }).scopes_supported, ['files'])

  // Deny goes back to the app as access_denied.
  form.set('decision', 'deny')
  const denied = await fetch(`${url}/mcp/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  assert.equal(new URL(denied.headers.get('location')!).searchParams.get('error'), 'access_denied')
})
