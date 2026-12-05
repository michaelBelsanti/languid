// XRPC approvals by method NSID: the rule Always allow saves, how it decides calls, and how each surface shows the question.
import assert from 'node:assert/strict'
import test from 'node:test'
import { decide, DEFAULT_POLICY, isServiceRule, isXrpcRule, serviceRule, XRPC_CALL_METHOD, xrpcRule } from '../src/policy.ts'
import { alwaysRuleFor } from '../src/server.ts'
import { xrpcCallView, xrpcCallWhere } from '../src/xrpc-view.ts'
import { formatStreamToolApprovalPrompt } from '../src/pi-approval.ts'
import { approvalHtml, callDetail } from '../src/web.ts'
import { approvalsList } from '../src/inbox-page.ts'
import { BSKY_APPVIEW_SCOPE, CLIENT_SCOPE, OWN_ACCOUNT_SCOPE, SELF_AGENT_SCOPE } from '../src/oauth.ts'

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
  // Reading Bluesky on its AppView never asks (READ_BLUESKY_RULE); elsewhere a method needs its own rule.
  assert.equal(decide(policy, req('app.bsky.feed.getTimeline', 'did:web:api.bsky.app')).effect, 'allow')
  assert.equal(decide(policy, req('app.bsky.feed.getTimeline', 'did:web:other.example')).effect, 'approve')

  // A namespace covers its methods, and nothing outside it.
  const ns = { rules: [xrpcRule('app.bsky.feed.*', 'allow'), ...DEFAULT_POLICY.rules] }
  assert.equal(decide(ns, req('app.bsky.feed.getTimeline', 'did:web:api.bsky.app')).effect, 'allow')
  assert.equal(decide(ns, req('app.bsky.graph.getFollows', 'did:web:other.example')).effect, 'approve')

  // Older whole-service rules still decide calls to their service.
  const legacy = { rules: [serviceRule('api.bsky.app', 'allow'), ...DEFAULT_POLICY.rules] }
  assert.equal(decide(legacy, req('app.bsky.graph.getFollows', 'did:web:api.bsky.app')).effect, 'allow')
  assert.equal(decide(legacy, req('app.bsky.graph.getFollows', 'did:web:other.example')).effect, 'approve')

  for (const bad of ['', 'app', 'app.*', 'app.bsky', 'com.atproto.server.createSession', 'com.atproto.repo.createRecord', 'ai.languid.memory.write', 'app..bsky.x', 'app.bsky.feed.get*Likes']) {
    assert.throws(() => xrpcRule(bad, 'allow'), Error, bad)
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
    [{ uri: 'at://x/ai.languid.approval.request/1', agent: 'me', agentName: 'cameron.stream', thread: 't', tool: XRPC_CALL_METHOD, arguments: args, always: { xrpc: 'app.bsky.feed.getActorLikes' }, expiresAt: '9999-12-31T00:00:00Z', createdAt: new Date().toISOString() } as never],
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


test('an agent on its owner’s account asks only for access Languid declares, and the next sign-in asks for it', async () => {
  const { BSKY_CHAT_SCOPE, EXTRA_SCOPES, extraScope, grantedExtras, Logins } = await import('../src/oauth.ts')
  // Every grantable scope is in the client metadata, so asking for one can't turn the sign-in away.
  for (const e of EXTRA_SCOPES) assert.ok(CLIENT_SCOPE.split(' ').includes(e.scope), e.id)
  assert.equal(extraScope('bluesky-chat')?.scope, BSKY_CHAT_SCOPE)
  // A ScopeMissingError's scope names the entry for its service.
  assert.equal(extraScope('rpc:app.bsky.feed.getActorLikes?aud=did:web:api.bsky.app#bsky_appview')?.id, 'bluesky')
  assert.equal(extraScope('rpc:chat.bsky.convo.listConvos?aud=did:web:api.bsky.chat%23bsky_chat')?.id, 'bluesky-chat')
  assert.equal(extraScope('rpc:*?aud=did:web:evil.example%23x'), undefined)
  assert.equal(extraScope('space:com.example.thing'), undefined)
  assert.deepEqual(grantedExtras(`atproto ${BSKY_APPVIEW_SCOPE}`).map((e) => e.id), ['bluesky'])

  const asked: (string | undefined)[] = []
  const did = 'did:plc:outsideoutsideoutside01'
  const logins = new Logins({
    protocol: {
      metadata: () => ({}),
      authorize: async (_input, state, scope) => {
        asked.push(scope)
        return new URL(`https://host.invalid/oauth/authorize?state=${state}`)
      },
      resolve: async () => did,
      callback: async () => ({ did: '', state: null }),
      act: async () => {
        throw new Error('not used')
      },
      forget: async () => undefined,
    },
    origin: 'https://languid.example',
    allowed: () => true,
    agentScope: () => true,
    // An undeclared scope from anywhere is dropped, never sent.
    extraScopes: () => [BSKY_CHAT_SCOPE, 'rpc:*?aud=did:web:evil.example%23x'],
    mint: () => ({ token: 't', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  })
  await logins.startWeb('cameron.stream', 'https://languid.example')
  assert.equal(asked[0], OWN_ACCOUNT_SCOPE, 'every service up front; an undeclared scope is dropped')
})

test('requestScopes and Bluesky notifications are methods agents see, and the policy lets notifications run and asks about access', async () => {
  const { METHODS } = await import('../src/methods.ts')
  const request = METHODS.find((m) => m.nsid === 'ai.languid.auth.requestScopes')!
  const notifications = METHODS.find((m) => m.nsid === 'ai.languid.bsky.notifications')!
  assert.ok(request && notifications)
  assert.equal(decide(DEFAULT_POLICY, { method: notifications.nsid, ...notifications.target({}, {} as never) }).effect, 'allow')
  assert.equal(decide(DEFAULT_POLICY, { method: request.nsid, ...request.target({}, {} as never) }).effect, 'approve')
  const { checkScopeChange } = await import('../src/scope-check.ts')
  const store = { entry: { self: true, agent: { handle: 'cameron.stream' } }, scopeHost: { check: (i: unknown) => checkScopeChange(i, async () => false), allow: async () => ({ link: '' }) } } as never
  const asked = (await request.approval!({ requests: [{ kind: 'oauth-scope', scope: 'rpc:*?aud=did:web:api.bsky.chat#bsky_chat' }], reason: 'Read my DMs' }, store)) as { intention: string; args: { summary: string[]; requests: unknown } }
  assert.equal(asked.intention, 'ask for more access on cameron.stream')
  assert.deepEqual(asked.args.summary, ['Call any method on Bluesky chat'])
  assert.deepEqual(asked.args.requests, [{ kind: 'oauth-scope', scope: 'rpc:*?aud=did:web:api.bsky.chat%23bsky_chat' }])
  // A hosted agent (its own password) has no OAuth access to ask for; joining a Space it may ask for.
  const hosted = (requests: unknown[]) => ({ entry: { agent: { handle: 'a.example' } }, scopeHost: { check: async () => ({ requests, reason: 'x' }) } }) as never
  await assert.rejects(async () => request.approval!({}, hosted([{ kind: 'oauth-scope', scope: 'repo:a.b.c' }])), /own password/)
  const space = 'at:space/did:plc:abc/app.example.chat/club'
  const join = (await request.approval!({}, hosted([{ kind: 'space', space, access: 'write' }]))) as { intention: string; args: { summary: string[] } }
  assert.equal(join.intention, 'ask to read and write in the Space club (app.example.chat)')
  assert.deepEqual(join.args.summary, ['Read and write in club (app.example.chat)'])
})

test('a scope change is checked so no sign-in is turned away, and reads in words on every surface', async () => {
  const { checkScopeChange } = await import('../src/scope-check.ts')
  const { describeScope, scopeChangeView } = await import('../src/scope-change.ts')
  const no = async () => false
  const check = (requests: unknown, reason = 'why') => checkScopeChange({ requests, reason }, no)
  await assert.rejects(check([{ kind: 'oauth-scope', scope: 'not a scope' }]), /isn't an OAuth scope/)
  await assert.rejects(check([{ kind: 'oauth-scope', scope: 'rpc:*?aud=*' }]), /isn't an OAuth scope/)
  await assert.rejects(check([{ kind: 'oauth-scope', scope: 'include:app.bsky.authFullApp?aud=did:web:api.bsky.app%23bsky_appview' }]), /one by one/)
  await assert.rejects(check([{ kind: 'oauth-scope', scope: 'space:com.example.space' }]), /no published lexicon/)
  await assert.rejects(check([{ kind: 'space-access', space: 'at://x' }]), /isn't one Languid can ask for/)
  await assert.rejects(check([{ kind: 'oauth-scope', scope: 'repo:a.b.c' }], ''), /reason is required/)
  await assert.rejects(check([{ kind: 'oauth-scope', scope: 'atproto' }]), /has that already/)
  // A ScopeMissingError's scope, # and all, comes back normalized.
  const other = await check([{ kind: 'oauth-scope', scope: 'rpc:com.example.getThing?aud=did:web:api.example.com#example' }])
  assert.deepEqual(other.requests, [{ kind: 'oauth-scope', scope: 'rpc:com.example.getThing?aud=did:web:api.example.com%23example' }])
  // One method of a service Languid declares up front (Bluesky, Bluesky chat, Colibri): that service's whole scope, so the
  // sign-in can ask at once and the next method doesn't fail too (2026-12-03, Void's Colibri join).
  const whole = await check([{ kind: 'oauth-scope', scope: 'rpc:app.bsky.feed.getActorLikes?aud=did:web:api.bsky.app#bsky_appview' }, { kind: 'oauth-scope', scope: 'rpc:social.colibri.beta.community.join?aud=did:web:api.colibri.social#colibri_appview' }])
  const colibriAll = [
    { kind: 'oauth-scope', scope: 'rpc:*?aud=did:web:api.colibri.social%23colibri_appview' },
    { kind: 'oauth-scope', scope: 'space:social.colibri.beta.channel.text?authority=*&collection=social.colibri.beta.message&collection=social.colibri.beta.reaction&action=create&action=update&action=delete' },
    { kind: 'oauth-scope', scope: 'space:social.colibri.beta.channel.thread?authority=*&collection=social.colibri.beta.message&collection=social.colibri.beta.reaction&action=create&action=update&action=delete' },
  ]
  assert.deepEqual(whole.requests, [{ kind: 'oauth-scope', scope: 'rpc:*?aud=did:web:api.bsky.app%23bsky_appview' }, ...colibriAll])
  // Colibri is all of it at once, whichever part is named (2026-12-03: Void joined, then posting needed a second sign-in).
  assert.deepEqual((await check([{ kind: 'oauth-scope', scope: 'colibri' }])).requests, colibriAll)
  assert.deepEqual((await check([{ kind: 'oauth-scope', scope: 'space:social.colibri.beta.channel.text?authority=*&collection=social.colibri.beta.message&action=create' }])).requests, colibriAll)
  assert.equal(describeScope('rpc:*?aud=did:web:api.colibri.social%23colibri_appview'), 'Call any method on Colibri')
  const ok = { requests: [{ kind: 'oauth-scope', scope: 'rpc:app.bsky.feed.getActorLikes?aud=did:web:api.bsky.app%23bsky_appview' }] }
  const spaced = await checkScopeChange({ requests: [{ kind: 'oauth-scope', scope: 'space:com.example.space' }], reason: 'join', context: { space: 'at://did:plc:x/com.example.space/s' } }, async () => true)
  assert.deepEqual(spaced.context, { space: 'at://did:plc:x/com.example.space/s' })

  assert.equal(describeScope('rpc:app.bsky.feed.getActorLikes?aud=did:web:api.bsky.app%23bsky_appview'), 'Call app.bsky.feed.getActorLikes on Bluesky')
  assert.equal(describeScope('repo:com.example.note?action=create&action=update'), 'Create and change com.example.note on your account')
  assert.equal(describeScope('blob:image/*'), 'Upload files (image/*)')
  assert.equal(describeScope('space:com.example.space?action=read'), 'Read com.example.space spaces')

  const args = JSON.stringify({ ...ok, reason: 'See what you liked' })
  assert.deepEqual(scopeChangeView(args), { lines: ['Call app.bsky.feed.getActorLikes on Bluesky'], scopes: ['rpc:app.bsky.feed.getActorLikes?aud=did:web:api.bsky.app%23bsky_appview'], reason: 'See what you liked', ask: 'oauth' })
  const pi = formatStreamToolApprovalPrompt({ agent: 'cameron.stream', tool: 'ai.languid.auth.requestScopes', args })
  assert.match(pi, /^cameron\.stream would like more access\n/)
  assert.match(pi, /- Call app\.bsky\.feed\.getActorLikes on Bluesky/)
  const card = approvalHtml('run1', 'cameron.stream', { id: 'c1', tool: 'ai.languid.auth.requestScopes', arguments: args })
  assert.match(card, /cameron\.stream would like more access/)
  assert.match(card, /<p class="said">See what you liked<\/p>/)
  assert.match(card, /<code>rpc:app\.bsky\.feed\.getActorLikes\?aud=did:web:api\.bsky\.app#bsky_appview<\/code>/)
})
