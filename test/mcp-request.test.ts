// An agent asks its owner to add a remote MCP server (ai.languid.auth.requestScopes, kind "mcp-server"): checked before
// anyone is asked (https only, no repeats), a question of its own on every surface, and added only after the owner's yes.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_POLICY, decide } from '../src/policy.ts'
import { askKind, describeRequest, needsSignIn, requestsOf, scopeChangeView, scopeQuestion } from '../src/scope-change.ts'
import { checkScopeChange } from '../src/scope-check.ts'
import { formatStreamToolApprovalPrompt as approvalPrompt } from '../src/pi-approval.ts'
import { scopeQuestionHtml } from '../src/web.ts'

const check = (requests: unknown, reason = 'To read papers') => checkScopeChange({ requests, reason }, async () => false)

test('an MCP server request takes https servers on the public internet, once each, with an optional name', async () => {
  const change = await check([
    { kind: 'mcp-server', url: 'https://api.alphaxiv.org/mcp/v1', name: '  alphaXiv  ' },
    { kind: 'mcp-server', url: 'https://api.alphaxiv.org/mcp/v1' },
  ])
  assert.deepEqual(change.requests, [{ kind: 'mcp-server', url: 'https://api.alphaxiv.org/mcp/v1', name: 'alphaXiv' }])
  await assert.rejects(check([{ kind: 'mcp-server', url: 'http://api.alphaxiv.org/mcp/v1' }]), /only https/)
  await assert.rejects(check([{ kind: 'mcp-server', url: 'https://localhost/mcp' }]), /local name/)
  await assert.rejects(check([{ kind: 'mcp-server', url: 'https://10.0.0.1/mcp' }]), /private address/)
  await assert.rejects(check([{ kind: 'mcp-server', url: 'https://user:pw@example.com/mcp' }]), /user name and password/)
  await assert.rejects(check([{ kind: 'mcp-server' }]), /needs url/)
  await assert.rejects(check([{ kind: 'mcp-server', url: 'https://example.com/mcp', name: 3 }]), /name is a string/)
  assert.deepEqual(requestsOf({ requests: [{ kind: 'mcp-server', url: 'https://example.com/mcp', name: ' ' }] }), [{ kind: 'mcp-server', url: 'https://example.com/mcp' }])
})

test('an MCP server needs no sign-in, and reads as its own question', async () => {
  const mcp = { kind: 'mcp-server' as const, url: 'https://api.alphaxiv.org/mcp/v1', name: 'alphaXiv' }
  const space = { kind: 'space' as const, space: 'at:space/did:plc:abc/app.example.chat/club', access: 'read' as const }
  assert.ok(!needsSignIn([mcp, space]))
  assert.ok(needsSignIn([mcp, { kind: 'oauth-scope', scope: 'repo:a.b.c' }]))
  assert.equal(askKind([mcp]), 'mcp-server')
  assert.equal(askKind([space]), 'space')
  assert.equal(askKind([mcp, space]), 'mixed')
  assert.equal(askKind([mcp, { kind: 'oauth-scope', scope: 'repo:a.b.c' }]), 'oauth')
  assert.equal(describeRequest(mcp), 'Add the MCP server alphaXiv at https://api.alphaxiv.org/mcp/v1')
  assert.equal(describeRequest({ kind: 'mcp-server', url: 'https://example.com/mcp' }), 'Add the MCP server https://example.com/mcp')
  assert.deepEqual(scopeQuestion('finch', 'mcp-server'), { q: 'finch would like to add an MCP server', sub: 'Allow, then choose what its tools may do in Settings' })
  const args = JSON.stringify({ requests: [mcp], reason: 'To read papers' })
  assert.deepEqual(scopeChangeView(args), { lines: ['Add the MCP server alphaXiv at https://api.alphaxiv.org/mcp/v1'], scopes: ['https://api.alphaxiv.org/mcp/v1'], reason: 'To read papers', ask: 'mcp-server' })
  // The chat and Inbox card, and pi's prompt.
  const html = scopeQuestionHtml('finch', args)!
  assert.match(html, /finch would like to add an MCP server/)
  assert.match(html, /<code>https:\/\/api\.alphaxiv\.org\/mcp\/v1<\/code>/)
  assert.match(approvalPrompt({ agent: 'finch', tool: 'ai.languid.auth.requestScopes', args }), /^finch would like to add an MCP server\nAllow, then choose what its tools may do in Settings\n“To read papers”/)
})

test('the owner is asked first, and only their yes adds the server', async () => {
  const { METHODS } = await import('../src/methods.ts')
  const request = METHODS.find((m) => m.nsid === 'ai.languid.auth.requestScopes')!
  assert.equal(decide(DEFAULT_POLICY, { method: request.nsid, ...request.target({}, {} as never) }).effect, 'approve')
  const added: { agent: string; url: string; name?: string }[] = []
  const have = new Set(['https://example.com/mcp'])
  // A hosted agent (its own password) may ask too: an MCP server isn't OAuth access.
  const store = {
    entry: { name: 'finch', agent: { handle: 'finch.languid.ai' } },
    scopeHost: {
      check: async (input: unknown) => {
        const change = await checkScopeChange(input, async () => false)
        for (const r of change.requests) if (r.kind === 'mcp-server' && have.has(r.url)) throw new Error(`${new URL(r.url).host} is in finch.languid.ai's MCP servers already`)
        return change
      },
      allow: async () => assert.fail('no sign-in for an MCP server'),
      addMcp: async (agent: string, url: string, name?: string) => {
        added.push({ agent, url, ...(name ? { name } : {}) })
        return { slug: 'alphaxiv', note: 'Added alphaxiv (3 tools). Every tool is off until your owner turns it on in Settings → Tools; they apply from the next message after that.' }
      },
    },
  } as never
  const args = { requests: [{ kind: 'mcp-server', url: 'https://api.alphaxiv.org/mcp/v1', name: 'alphaXiv' }], reason: 'To read papers' }
  const asked = (await request.approval!(args, store)) as { intention: string; args: { summary: string[] } }
  assert.equal(asked.intention, 'ask to add the MCP server api.alphaxiv.org')
  assert.deepEqual(asked.args.summary, ['Add the MCP server alphaXiv at https://api.alphaxiv.org/mcp/v1'])
  assert.equal(added.length, 0, 'asking adds nothing')
  const out = (await request.run(args, { store } as never)) as { note: string; mcpServers: unknown }
  assert.deepEqual(added, [{ agent: 'finch', url: 'https://api.alphaxiv.org/mcp/v1', name: 'alphaXiv' }])
  assert.deepEqual(out.mcpServers, [{ url: 'https://api.alphaxiv.org/mcp/v1', slug: 'alphaxiv' }])
  assert.match(out.note, /Every tool is off/)
  // A server the agent has already is turned away before anyone is asked.
  await assert.rejects(async () => request.approval!({ requests: [{ kind: 'mcp-server', url: 'https://example.com/mcp' }], reason: 'x' }, store), /already/)
})
