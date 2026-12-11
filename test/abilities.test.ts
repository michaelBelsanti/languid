import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ABILITIES, abilityChoice, setAbility } from '../src/abilities.ts'
import { decide, DEFAULT_POLICY, withBuiltins, XRPC_CALL_METHOD } from '../src/policy.ts'

const ability = (id: string) => ABILITIES.find((a) => a.id === id)!
const read = (service: string, xrpc = 'app.bsky.feed.getTimeline') => ({ method: XRPC_CALL_METHOD, repo: 'network' as const, service, xrpc, write: false })

test('reading Bluesky never asks, on its AppView only; an owner’s Ask or Never decides instead', () => {
  const policy = withBuiltins(DEFAULT_POLICY)
  assert.equal(decide(policy, read('did:web:api.bsky.app')).effect, 'allow')
  // Another host could carry what the agent read away: it still asks.
  assert.equal(decide(policy, read('did:web:evil.example')).effect, 'approve')
  assert.equal(decide(policy, read('did:web:api.bsky.chat', 'chat.bsky.convo.listConvos')).effect, 'approve')
  assert.equal(abilityChoice(policy.rules, ability('bluesky-read')), 'always')

  const never = withBuiltins({ rules: setAbility(policy.rules, ability('bluesky-read'), 'never') })
  assert.equal(decide(never, read('did:web:api.bsky.app')).effect, 'deny')
  assert.equal(abilityChoice(never.rules, ability('bluesky-read')), 'never')
  const ask = withBuiltins({ rules: setAbility(never.rules, ability('bluesky-read'), 'ask') })
  assert.equal(decide(ask, read('did:web:api.bsky.app')).effect, 'approve')
  assert.equal(ask.rules.filter((r) => r.xrpc === 'app.bsky.*').length, 1, 'one rule for the row, never a builtin beside it')
})

test('each kind of Bluesky write is its own row: Always on Post and reply allows posts only', () => {
  const post = ability('bluesky-post')
  const base = withBuiltins(DEFAULT_POLICY).rules
  assert.equal(abilityChoice(base, post), 'ask')
  const rules = setAbility(base, post, 'always')
  assert.equal(abilityChoice(rules, post), 'always')
  const write = (collection: string) => ({ method: 'com.atproto.repo.createRecord', repo: 'network' as const, collection, write: true })
  assert.equal(decide({ rules }, write('app.bsky.feed.post')).effect, 'allow')
  for (const c of ['app.bsky.feed.like', 'app.bsky.feed.repost', 'app.bsky.graph.follow', 'app.bsky.graph.block']) assert.equal(decide(withBuiltins({ rules }), write(c)).effect, 'approve', c)
  const liked = setAbility(rules, ability('bluesky-like'), 'never')
  assert.equal(decide({ rules: liked }, write('app.bsky.feed.like')).effect, 'deny')
  assert.equal(abilityChoice(liked, post), 'always')
})

test('Read Bluesky reads only, and an owner’s broad deny of xrpc.call beats it', () => {
  const policy = withBuiltins(DEFAULT_POLICY)
  const post = { method: XRPC_CALL_METHOD, repo: 'network' as const, service: 'did:web:api.bsky.app', xrpc: 'app.bsky.feed.sendInteractions', write: true }
  assert.equal(decide(policy, post).effect, 'approve', 'a POST procedure on the AppView is not a read')
  // A deny covering every xrpc.call, put first by the owner: the built-in read rule doesn't go before it.
  const denied = withBuiltins({ rules: [{ method: XRPC_CALL_METHOD, effect: 'deny' }, { method: 'com.atproto.repo.getRecord', effect: 'allow' }] })
  assert.equal(decide(denied, read('did:web:api.bsky.app')).effect, 'deny')
  const wildcard = withBuiltins({ rules: [{ method: 'ai.languid.*', effect: 'deny' }] })
  assert.equal(decide(wildcard, read('did:web:api.bsky.app')).effect, 'deny')
  // A rule saved before `write` existed (exact shape, no write) reads only too.
  const legacy = withBuiltins({ rules: [{ method: XRPC_CALL_METHOD, xrpc: 'app.bsky.*', service: 'did:web:api.bsky.app', effect: 'allow' }, { method: XRPC_CALL_METHOD, effect: 'approve' }] })
  assert.equal(decide(legacy, read('did:web:api.bsky.app')).effect, 'allow')
  assert.equal(decide(legacy, post).effect, 'approve')
  assert.equal(abilityChoice(legacy.rules, ability('bluesky-read')), 'always')
  // An allow of an app.bsky namespace doesn't take the built-in read rule away from the rest of app.bsky.*.
  const ns = withBuiltins({ rules: [{ method: XRPC_CALL_METHOD, xrpc: 'app.bsky.feed.*', effect: 'allow' }] })
  assert.equal(decide(ns, read('did:web:api.bsky.app', 'app.bsky.actor.getProfile')).effect, 'allow')
  // The Abilities row still sets it.
  const never = withBuiltins({ rules: setAbility(legacy.rules, ability('bluesky-read'), 'never') })
  assert.equal(decide(never, read('did:web:api.bsky.app')).effect, 'deny')
  assert.equal(never.rules.filter((r) => r.xrpc === 'app.bsky.*').length, 1)
})

test('the Web rows: Never takes web_search or web_fetch away, one without the other', async () => {
  const { visible } = await import('../src/policy.ts')
  const shape = { collection: false, repos: ['network' as const] }
  const base = withBuiltins(DEFAULT_POLICY)
  for (const id of ['web-search', 'web-fetch']) assert.equal(abilityChoice(base.rules, ability(id)), 'always', id)
  assert.ok(visible(base, 'ai.languid.web.fetch', shape))
  const off = withBuiltins({ rules: setAbility(base.rules, ability('web-fetch'), 'never') })
  assert.equal(abilityChoice(off.rules, ability('web-fetch')), 'never')
  assert.ok(!visible(off, 'ai.languid.web.fetch', shape))
  assert.equal(decide(off, { method: 'ai.languid.web.fetch', repo: 'network', write: false }).effect, 'deny')
  assert.ok(visible(off, 'ai.languid.web.search', shape))
  assert.equal(decide(off, { method: 'ai.languid.web.search', repo: 'network', write: false }).effect, 'allow')
  const ask = withBuiltins({ rules: setAbility(off.rules, ability('web-search'), 'ask') })
  assert.equal(decide(ask, { method: 'ai.languid.web.search', repo: 'network', write: false }).effect, 'approve')
})
