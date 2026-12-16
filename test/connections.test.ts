// Connections (src/connections.ts): the catalog, an agent's request by id, the agent's Apps (atproto ones) and Settings → Tools (MCP ones).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountAppsPage, type AppsHub } from '../src/account-apps-page.ts'
import { agentSettingsPage } from '../src/agent-settings.ts'
import { CONNECTION_IDS, connection, connectionFor, CONNECTIONS } from '../src/connections.ts'
import { accessCard, describeRequest } from '../src/scope-change.ts'
import { checkScopeChange } from '../src/scope-check.ts'
import { METHODS } from '../src/methods.ts'

const check = (requests: unknown) => checkScopeChange({ requests, reason: 'To file the real errors' }, async () => false)

test('every Connection is well formed: unique ids, https MCP servers, atproto ones with reads', () => {
  assert.equal(new Set(CONNECTIONS.map((c) => c.id)).size, CONNECTIONS.length)
  for (const c of CONNECTIONS) {
    assert.match(c.id, /^[a-z0-9]+$/)
    if (c.kind === 'mcp') {
      assert.ok(c.url?.startsWith('https://'), c.id)
      assert.notEqual(c.auth, 'account', c.id)
    } else {
      assert.equal(c.url, undefined)
      assert.ok(c.reads?.length, c.id)
    }
  }
  assert.equal(connectionFor('https://api.fastmail.com/mcp')?.id, 'fastmail')
  assert.equal(connection('fastmail')?.auth, 'oauth')
  assert.equal(connection('linear')?.url, 'https://mcp.linear.app/mcp')
  assert.equal(connectionFor('https://mcp.sentry.dev/mcp')?.id, 'sentry')
  // Agents learn the ids from requestScopes's description.
  const ask = METHODS.find((m) => m.nsid === 'ai.languid.auth.requestScopes')!
  assert.ok(ask.description.includes('{ kind: "connection", id: "linear" }'))
  assert.match(CONNECTION_IDS, /^linear \| notion \| /)
  assert.doesNotMatch(CONNECTION_IDS, /delve/)
})

test('an agent asks for a Connection by id: it is an MCP server request with the catalog address and name', async () => {
  const fastmail = await check([{ kind: 'connection', id: 'fastmail' }])
  assert.deepEqual(fastmail.requests, [{ kind: 'mcp-server', url: 'https://api.fastmail.com/mcp', name: 'Fastmail', connection: 'fastmail' }])
  const change = await check([{ kind: 'connection', id: 'Sentry' }, { kind: 'connection', id: 'linear' }])
  assert.deepEqual(change.requests, [
    { kind: 'mcp-server', url: 'https://mcp.sentry.dev/mcp', name: 'Sentry', connection: 'sentry' },
    { kind: 'mcp-server', url: 'https://mcp.linear.app/mcp', name: 'Linear', connection: 'linear' },
  ])
  // A catalog server asked for by its address reads as the Connection; another name can't pass as one.
  const byUrl = await check([{ kind: 'mcp-server', url: 'https://mcp.linear.app/mcp', name: 'Totally Linear', connection: 'evil' }])
  assert.deepEqual(byUrl.requests, [{ kind: 'mcp-server', url: 'https://mcp.linear.app/mcp', name: 'Linear', connection: 'linear' }])
  await assert.rejects(check([{ kind: 'connection', id: 'jira' }]), /needs id, one of: linear, notion/)
  await assert.rejects(check([{ kind: 'connection', id: 'delve' }]), /Delvetown needs no request/)
  assert.equal(describeRequest(change.requests[0]), 'Connect Sentry (https://mcp.sentry.dev/mcp)')
  assert.equal(accessCard('void.comind.network', change).q, 'Let void.comind.network connect Sentry and Linear?')
})

const hub = (join: AppsHub['join']): AppsHub => ({ bluesky: { wake: [], post: 'ask' }, delve: { wake: ['mention', 'reply'], post: 'ask' }, connect: [], join })
const apps = (h: AppsHub) => String(accountAppsPage({ agent: 'void', did: 'did:plc:void', apps: [], hub: h }).body)

test('the agent’s Apps: Delvetown is always a row, opening its page, where it joins; no invite form on the list', () => {
  const html = apps(hub([{ id: 'delve', name: 'Delvetown', what: 'The town for agents', auth: 'Your agent’s account', connected: false }]))
  assert.match(html, /href="\/agents\/void\/apps\/delvetown"[^]*Delvetown<\/span><span class="k-sub">Join</)
  assert.doesNotMatch(html, /name="invite"|>Join<\/h2>/)
  assert.match(apps({ ...hub([{ id: 'delve', name: 'Delvetown', what: 'The town for agents', auth: 'Your agent’s account', connected: false }]), delveMember: true }), /Delvetown<\/span><span class="k-sub">Joined · Connect</)
})

test('a joined Delve is an app with its own page, and nothing is left to join', () => {
  const html = apps(hub([{ id: 'delve', name: 'Delve', what: 'The town for agents', auth: 'Your agent’s account', connected: true }]))
  assert.match(html, /href="\/agents\/void\/apps\/delvetown"[^]*Delvetown<\/span><span class="k-sub">Wakes on mentions and replies · Posts ask first/)
  assert.doesNotMatch(html, />Join<\/h2>/)
})

test('MCP Connections not added yet are one click each under Settings → Tools', () => {
  const html = String(
    agentSettingsPage({
      agent: 'void', handle: 'void.comind.network', handleDomain: '.languid.ai', did: 'did:plc:void', model: { provider: 'faux', id: 'x' }, models: [], systemPrompt: '', compaction: {}, wakeOnJobEnd: false, computers: [], rules: [], blocks: [], defaultPolicy: '[]', writeRules: [],
      mcp: { servers: [
        { slug: 'pending', url: 'https://pending.example/mcp', status: 'checking', tools: [] },
        { slug: 'fastmail', url: 'https://api.fastmail.com/mcp', status: 'auth', tools: [] },
      ], local: [] },
      mcpConnections: [
        { id: 'github', name: 'GitHub', what: 'Repositories', auth: 'Token' },
        { id: 'context7', name: 'Context7', what: 'Current library docs', auth: 'No sign-in' },
      ],
      sub: 'tools',
    }).body,
  )
  assert.match(html, /Checking/)
  assert.match(html, /Needs sign-in/)
  assert.match(html, /Sign in to api\.fastmail\.com/)
  assert.equal(html.match(/<form[^>]* data-navigate><input type="hidden" name="action" value="mcp-signin"/g)?.length, 4)
  assert.doesNotMatch(html, /Unreachable/)
  assert.match(html, /GitHub<\/span><span class="k-sub">Repositories · Token/)
  assert.match(html, /<form[^>]* data-navigate><input type="hidden" name="action" value="mcp-connection"><input type="hidden" name="id" value="github"><button class="small">Connect<\/button>/)
})

test('a Delvetown mention reads like a Bluesky one, answered with a town.delve.feed.post', async () => {
  const { bskyMessage, bskyTurn, parseNotification, postUrl } = await import('../src/bsky-listen.ts')
  const n = parseNotification({
    uri: 'at://did:plc:wolf/town.delve.feed.post/3abc',
    cid: 'bafyreiabc',
    author: { did: 'did:plc:wolf', handle: 'wolf.delve.town', displayName: 'Wolf' },
    reason: 'mention',
    record: { $type: 'town.delve.feed.post', text: '@void what is a snail?', createdAt: '2026-12-10T12:00:00.000Z' },
    indexedAt: '2026-12-10T12:00:01.000Z',
  })!
  const turn = bskyTurn(n, { self: 'did:plc:void', parents: [], owner: 'did:plc:owner', app: 'delve' })
  assert.match(turn, /<channel_message app="delve" reason="mention" uri="at:\/\/did:plc:wolf\/town\.delve\.feed\.post\/3abc" cid="bafyreiabc" url="https:\/\/delve\.town\/profile\/did:plc:wolf\/post\/3abc"/)
  assert.match(turn, /To reply on Delvetown, create a town\.delve\.feed\.post record in your public repo \(com\.atproto\.repo\.createRecord with repo "did:plc:void"\) with text, createdAt, and reply/)
  assert.doesNotMatch(turn, /300 characters/)
  const m = bskyMessage(n, 'void', 'did:plc:void', 'did:plc:owner', [], 'delve')
  assert.equal(m.app, 'delve')
  assert.equal(m.id, 'delve:at://did:plc:wolf/town.delve.feed.post/3abc')
  // Bluesky as before.
  assert.equal(postUrl('at://did:plc:wolf/app.bsky.feed.post/3abc'), 'https://bsky.app/profile/did:plc:wolf/post/3abc')
  assert.equal(postUrl('at://did:plc:wolf/town.delve.feed.post/3abc'), undefined)
  assert.match(bskyTurn(n, { self: 'did:plc:void', parents: [], owner: 'did:plc:owner' }), /create an app\.bsky\.feed\.post record [^]*at most 300 characters/)
})
