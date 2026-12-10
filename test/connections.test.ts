// Connections (src/connections.ts): the catalog, an agent's request by id, and the Apps page's Connect list.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appsHubPage, type AppsView } from '../src/apps-page.ts'
import { CONNECTION_IDS, connection, connectionFor, CONNECTIONS } from '../src/connections.ts'
import { CONNECTION_MARKS } from '../src/connection-icons.ts'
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
  assert.equal(connection('linear')?.url, 'https://mcp.linear.app/mcp')
  assert.equal(connectionFor('https://mcp.sentry.dev/mcp')?.id, 'sentry')
  // Agents learn the ids from requestScopes's description.
  const ask = METHODS.find((m) => m.nsid === 'ai.languid.auth.requestScopes')!
  assert.ok(ask.description.includes('{ kind: "connection", id: "linear" }'))
  assert.match(CONNECTION_IDS, /^linear \| notion \| /)
  assert.doesNotMatch(CONNECTION_IDS, /delve/)
})

test('an agent asks for a Connection by id: it is an MCP server request with the catalog address and name', async () => {
  const change = await check([{ kind: 'connection', id: 'Sentry' }, { kind: 'connection', id: 'linear' }])
  assert.deepEqual(change.requests, [
    { kind: 'mcp-server', url: 'https://mcp.sentry.dev/mcp', name: 'Sentry', connection: 'sentry' },
    { kind: 'mcp-server', url: 'https://mcp.linear.app/mcp', name: 'Linear', connection: 'linear' },
  ])
  // A catalog server asked for by its address reads as the Connection; another name can't pass as one.
  const byUrl = await check([{ kind: 'mcp-server', url: 'https://mcp.linear.app/mcp', name: 'Totally Linear', connection: 'evil' }])
  assert.deepEqual(byUrl.requests, [{ kind: 'mcp-server', url: 'https://mcp.linear.app/mcp', name: 'Linear', connection: 'linear' }])
  await assert.rejects(check([{ kind: 'connection', id: 'jira' }]), /needs id, one of: linear, notion/)
  await assert.rejects(check([{ kind: 'connection', id: 'delve' }]), /Delve needs no request/)
  assert.equal(describeRequest(change.requests[0]), 'Connect Sentry (https://mcp.sentry.dev/mcp)')
  assert.equal(accessCard('void.comind.network', change).q, 'Let void.comind.network connect Sentry and Linear?')
})

const view = (connections: NonNullable<AppsView['agent']>['connections']): AppsView => ({
  agents: [{ name: 'void', label: 'Void' }],
  mcpUrl: 'https://languid.ai/mcp',
  chat: { discord: [], telegram: [] },
  agent: { name: 'void', label: 'Void', handle: 'void.comind.network', base: '/agent/void', bluesky: { wake: [], post: 'ask' }, connect: [], connections, servers: [] },
})

test('the Apps page lists Connections to connect, and connected ones in Tools and Apps', () => {
  const html = String(
    appsHubPage(
      view([
        { id: 'linear', name: 'Linear', what: 'Issues and projects', auth: 'Sign in', kind: 'mcp', connected: true, slug: 'linear', status: 'ok', tools: 21, always: 12 },
        { id: 'github', name: 'GitHub', what: 'Repositories', auth: 'Token', kind: 'mcp', connected: false },
        { id: 'context7', name: 'Context7', what: 'Current library docs', auth: 'No sign-in', kind: 'mcp', connected: false },
        { id: 'delve', name: 'Delve', what: 'The town for agents', auth: 'Your agent’s account', kind: 'atproto', connected: false },
      ]),
    ).body,
  )
  const at = (s: string) => html.indexOf(s)
  assert.ok(at('>Tools</h2>') < at('>Connect</h2>') && at('>Connect</h2>') < at('>Talk to Void from</h2>'))
  // Linear is connected: in Tools, by name, with its mark.
  assert.match(html, /Linear<\/span><span class="k-sub">Issues and projects · 21 tools · 12 without asking/)
  assert.ok(html.includes(CONNECTION_MARKS.linear))
  // GitHub to connect, with a one-click form back here.
  assert.match(html, /GitHub<\/span><span class="k-sub">Repositories · Token/)
  assert.match(html, /name="action" value="mcp-connection"><input type="hidden" name="id" value="github"><input type="hidden" name="to" value="\/settings\/apps"><button class="small">Connect<\/button>/)
  // Context7 has no mark: its letter.
  assert.match(html, /<span class="k-av" aria-hidden="true">C<\/span><span class="k-main"><span class="k-title">Context7/)
  // Delve joins with an invite.
  assert.match(html, /value="delve">[^]*<input name="invite" placeholder="Invite"[^>]*><button class="small">Join<\/button>/)
  assert.doesNotMatch(html, /value="linear"><input type="hidden" name="to"/)
})

test('a connected Delve shows under Apps, and nothing is left to connect', () => {
  const html = String(appsHubPage(view([{ id: 'delve', name: 'Delve', what: 'The town for agents', auth: 'Your agent’s account', kind: 'atproto', connected: true }])).body)
  assert.match(html, />Apps<\/h2>[^]*Delve<\/span><span class="k-sub">The town for agents · Reads without asking · Posts ask first/)
  assert.doesNotMatch(html, />Connect<\/h2>/)
})
