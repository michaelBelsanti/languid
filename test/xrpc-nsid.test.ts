// XRPC approvals by method NSID: the rule Always allow saves, how it decides calls, and how each surface shows the question.
import assert from 'node:assert/strict'
import test from 'node:test'
import { decide, DEFAULT_POLICY, isServiceRule, isXrpcRule, serviceRule, XRPC_CALL_METHOD, xrpcRule } from '../src/policy.ts'
import { alwaysRuleFor } from '../src/server.ts'
import { xrpcCallView, xrpcCallWhere } from '../src/xrpc-view.ts'
import { formatStreamToolApprovalPrompt } from '../src/pi-approval.ts'
import { approvalHtml, callDetail } from '../src/web.ts'
import { approvalsList } from '../src/inbox-page.ts'
import { BSKY_APPVIEW_SCOPE, CLIENT_SCOPE, SELF_AGENT_SCOPE } from '../src/oauth.ts'

const args = JSON.stringify({
  service: 'did:web:api.bsky.app',
  fragment: '#bsky_appview',
  nsid: 'app.bsky.feed.getActorLikes',
  method: 'GET',
  params: { actor: 'cameron.stream', limit: 100 },
  call_intention: 'Read what Cameron liked lately',
})

test('Always allow on an xrpc call offers its NSID, and the rule allows that method on any service', () => {
  assert.deepEqual(alwaysRuleFor(XRPC_CALL_METHOD, args), { xrpc: 'app.bsky.feed.getActorLikes' })
  // Floor-refused methods offer nothing to save.
  assert.equal(alwaysRuleFor(XRPC_CALL_METHOD, JSON.stringify({ nsid: 'com.atproto.server.createSession' })), undefined)

  const rule = xrpcRule('app.bsky.feed.getActorLikes', 'allow')
  assert.ok(isXrpcRule(rule) && !isServiceRule(rule))
  const policy = { rules: [rule, ...DEFAULT_POLICY.rules] }
  const req = (xrpc: string, service: string, write = false) => ({ method: XRPC_CALL_METHOD, repo: 'network' as const, service, xrpc, write })
  assert.equal(decide(policy, req('app.bsky.feed.getActorLikes', 'did:web:api.bsky.app')).effect, 'allow')
  assert.equal(decide(policy, req('app.bsky.feed.getActorLikes', 'did:web:other.example')).effect, 'allow')
  assert.equal(decide(policy, req('app.bsky.feed.getActorLikes', 'pds', true)).effect, 'allow')
  assert.equal(decide(policy, req('app.bsky.feed.getTimeline', 'did:web:api.bsky.app')).effect, 'approve')

  // A namespace covers its methods, and nothing outside it.
  const ns = { rules: [xrpcRule('app.bsky.feed.*', 'allow'), ...DEFAULT_POLICY.rules] }
  assert.equal(decide(ns, req('app.bsky.feed.getTimeline', 'did:web:api.bsky.app')).effect, 'allow')
  assert.equal(decide(ns, req('app.bsky.graph.getFollows', 'did:web:api.bsky.app')).effect, 'approve')

  // Older whole-service rules still decide calls to their service.
  const legacy = { rules: [serviceRule('api.bsky.app', 'allow'), ...DEFAULT_POLICY.rules] }
  assert.equal(decide(legacy, req('app.bsky.graph.getFollows', 'did:web:api.bsky.app')).effect, 'allow')
  assert.equal(decide(legacy, req('app.bsky.graph.getFollows', 'did:web:other.example')).effect, 'approve')

  for (const bad of ['', 'app', 'app.*', 'app.bsky', 'com.atproto.server.createSession', 'com.atproto.repo.createRecord', 'ai.languid.memory.write', 'app..bsky.x', 'app.bsky.feed.get*Likes']) {
    assert.throws(() => xrpcRule(bad, 'allow'), undefined, bad)
  }
})

test('an xrpc question reads as the method, the service, the reason and the parameters on every surface', () => {
  const view = xrpcCallView(args)!
  assert.deepEqual(view, { nsid: 'app.bsky.feed.getActorLikes', host: 'api.bsky.app', write: false, signedOut: false, intention: 'Read what Cameron liked lately', lines: 'actor: cameron.stream\nlimit: 100' })
  assert.equal(xrpcCallWhere(view), 'api.bsky.app')
  assert.equal(xrpcCallWhere(xrpcCallView(JSON.stringify({ nsid: 'app.bsky.feed.post', method: 'POST', body: { text: 'hi' } }))!), 'own account · makes a change')
  // Control characters in a value can't break the prompt's lines.
  assert.equal(xrpcCallView(JSON.stringify({ nsid: 'a.b.c', params: { q: 'x\n\u001b[2Jy' } }))!.lines, 'q: x\\u{a}\\u{1b}[2Jy')

  // pi
  const pi = formatStreamToolApprovalPrompt({ agent: 'cameron.stream', tool: XRPC_CALL_METHOD, args })
  assert.equal(pi, 'cameron.stream would like to call app.bsky.feed.getActorLikes\napi.bsky.app\n“Read what Cameron liked lately”\n\nactor: cameron.stream\nlimit: 100')
  assert.doesNotMatch(pi, /[{}"]/)

  // Web chat card
  const card = approvalHtml('run1', 'cameron.stream', { id: 'c1', tool: XRPC_CALL_METHOD, arguments: args, always: { xrpc: 'app.bsky.feed.getActorLikes' } })
  assert.match(card, /cameron\.stream would like to call <code>app\.bsky\.feed\.getActorLikes<\/code>/)
  assert.match(card, /<p class="sub">api\.bsky\.app<\/p>/)
  assert.match(card, /<pre>actor: cameron\.stream\nlimit: 100<\/pre>/)
  assert.match(card, /Always allow <code>app\.bsky\.feed\.getActorLikes<\/code>/)
  assert.doesNotMatch(card, /call_intention|&quot;nsid/)

  // Inbox
  const inbox = approvalsList(
    [{ uri: 'at://x/ai.languid.approval.request/1', agent: 'me', agentName: 'cameron.stream', thread: 't', tool: XRPC_CALL_METHOD, arguments: args, always: { xrpc: 'app.bsky.feed.getActorLikes' }, expiresAt: '9999-12-31T00:00:00Z', createdAt: new Date().toISOString() } as any],
    { action: '/inbox', now: Date.now() },
  )
  assert.match(inbox, /would like to call <code>app\.bsky\.feed\.getActorLikes<\/code>/)
  assert.match(inbox, /Always allow <code>app\.bsky\.feed\.getActorLikes<\/code>/)

  // Discord, Telegram and the chat's call details
  assert.equal(callDetail(XRPC_CALL_METHOD, args), 'app.bsky.feed.getActorLikes · api.bsky.app\nactor: cameron.stream\nlimit: 100')
})

test('own-account sign-ins ask for calls to the Bluesky AppView, and the client metadata declares it', () => {
  assert.equal(BSKY_APPVIEW_SCOPE, 'rpc:*?aud=did:web:api.bsky.app%23bsky_appview')
  assert.ok(SELF_AGENT_SCOPE.split(' ').includes(BSKY_APPVIEW_SCOPE))
  assert.ok(CLIENT_SCOPE.split(' ').includes(BSKY_APPVIEW_SCOPE))
})

