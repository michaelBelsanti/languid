// Where an agent's record writes go (src/methods.ts): exactly where it says, with no routing underneath (Cameron,
// 2026-12-16, after spelunker's Delvetown reply landed in its private space). A record of another app's type with no repo
// is refused before anything is asked or written, naming both choices; "self" is private for every collection, the
// agent's DID or handle public; ai.languid.* records still default to the private space.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DELVE_ABILITIES, setAbility } from '../src/abilities.ts'
import { METHODS, repoChoice, writesSelf } from '../src/methods.ts'
import { decide, DEFAULT_POLICY, parsePolicy } from '../src/policy.ts'

const DID = 'did:plc:rwxcjli3y2irycawamyon7jq'
const self = { did: DID, handle: 'spelunker.languid.ai' }
const method = (nsid: string) => METHODS.find((m) => m.nsid === nsid)!

test('another app\'s record with no repo: nothing written, and the agent is told both choices', () => {
  const why = repoChoice({ collection: 'town.delve.feed.post' }, DID)
  assert.equal(why, `Nothing was written. town.delve.feed.post belongs to another app, so choose where it goes: repo: "${DID}" publishes to your public repo, where anyone can read it, or repo: "self" keeps it in your private space.`)
  assert.ok(repoChoice({ collection: 'app.bsky.feed.post' }, DID), 'Bluesky too: no hidden routing')
  assert.ok(repoChoice({ collection: 'org.example.note', repo: '' }, DID))
  assert.equal(repoChoice({ collection: 'ai.languid.file' }, DID), undefined, 'Languid records default to the space')
  assert.equal(repoChoice({ collection: 'town.delve.feed.post', repo: 'self' }, DID), undefined)
  assert.equal(repoChoice({ collection: 'town.delve.feed.post', repo: DID }, DID), undefined)
  // Refused before anyone is asked: the policy target throws, so no approval card is made.
  for (const nsid of ['com.atproto.repo.createRecord', 'com.atproto.repo.putRecord', 'com.atproto.repo.deleteRecord'])
    assert.throws(() => method(nsid).target!({ collection: 'town.delve.feed.post', rkey: '3abc', record: { text: 'hi' } }, self as never), /Nothing was written\. town\.delve\.feed\.post belongs to another app/)
})

test('"self" is private for every collection, the agent\'s own DID or handle public', () => {
  assert.equal(writesSelf({ repo: 'self', collection: 'app.bsky.feed.post' }), true)
  assert.equal(writesSelf({ repo: 'self', collection: 'town.delve.feed.post' }), true)
  assert.equal(writesSelf({ collection: 'ai.languid.file' }), true)
  assert.equal(writesSelf({ repo: DID, collection: 'app.bsky.feed.post' }), false)
  const target = (args: Record<string, unknown>) => method('com.atproto.repo.createRecord').target!({ record: { text: 'hi' }, ...args }, self as never)
  assert.equal(target({ repo: 'self', collection: 'app.bsky.feed.post' }).repo, 'self')
  assert.equal(target({ repo: DID, collection: 'town.delve.feed.post' }).repo, 'network')
  assert.equal(target({ repo: 'spelunker.languid.ai', collection: 'town.delve.feed.post' }).repo, 'network')
})

test('a public Delvetown post follows the owner\'s Post and reply: Always without asking; the default still asks', () => {
  const req = { method: 'com.atproto.repo.createRecord', ...method('com.atproto.repo.createRecord').target!({ repo: DID, collection: 'town.delve.feed.post', record: { text: 'hi' } }, self as never) }
  const always = { rules: setAbility(parsePolicy(DEFAULT_POLICY).rules, DELVE_ABILITIES[0], 'always') }
  assert.equal(decide(always as never, req as never).effect, 'allow')
  assert.equal(decide(parsePolicy(DEFAULT_POLICY) as never, req as never).effect, 'approve')
})
