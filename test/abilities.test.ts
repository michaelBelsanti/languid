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

test('a row of several rules is one choice: Always on posting allows every kind of Bluesky write, and only those', () => {
  const post = ability('bluesky-post')
  const base = withBuiltins(DEFAULT_POLICY).rules
  assert.equal(abilityChoice(base, post), 'ask')
  const rules = setAbility(base, post, 'always')
  assert.equal(abilityChoice(rules, post), 'always')
  const write = (collection: string) => ({ method: 'com.atproto.repo.createRecord', repo: 'network' as const, collection, write: true })
  for (const c of ['app.bsky.feed.post', 'app.bsky.feed.like', 'app.bsky.feed.repost', 'app.bsky.graph.follow']) assert.equal(decide({ rules }, write(c)).effect, 'allow', c)
  assert.equal(decide({ rules }, write('app.bsky.graph.block')).effect, 'approve')
  // Rules that disagree (one changed elsewhere) read as Ask.
  assert.equal(abilityChoice([{ ...rules[0], effect: 'deny' }, ...rules.slice(1)], post), 'ask')
})
