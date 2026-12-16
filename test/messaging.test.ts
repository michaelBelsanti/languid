import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gate, ReplyCap, VISITOR_EXCLUDED, VISITOR_TOOLS, visitorNote } from '../src/messaging.ts'
import { decide, DEFAULT_POLICY, withBuiltins, WRITE_METHOD, XRPC_CALL_METHOD } from '../src/policy.ts'
import { hardRule } from '../src/auto-approve.ts'
import { needsApproval } from '../src/store.ts'

const no = async () => false
const yes = async () => true

test('who gets through: the owner’s list, then the setting; Never always wins', async () => {
  assert.equal(await gate({ who: 'me' }, 'did:plc:a', yes), 'no')
  assert.equal(await gate({ who: 'chosen' }, 'did:plc:a', yes), 'ask')
  assert.equal(await gate({ who: 'chosen', allow: ['did:plc:a'] }, 'did:plc:a', no), 'yes')
  assert.equal(await gate({ who: 'follows' }, 'did:plc:a', yes), 'yes')
  assert.equal(await gate({ who: 'follows' }, 'did:plc:a', no), 'ask')
  assert.equal(await gate({ who: 'follows' }, 'did:plc:a', async () => { throw new Error('down') }), 'ask')
  assert.equal(await gate({ who: 'anyone' }, 'did:plc:a', no), 'yes')
  assert.equal(await gate({ who: 'anyone', deny: ['did:plc:a'] }, 'did:plc:a', yes), 'no')
  assert.equal(await gate({ who: 'me', allow: ['did:plc:a'] }, 'did:plc:a', no), 'yes')
})

test('a sender gets 20 replies a day from one agent', () => {
  const cap = new ReplyCap(2)
  const day = new Date('2026-12-03T10:00:00Z')
  assert.ok(cap.take('void', 'did:plc:a', day))
  assert.ok(cap.take('void', 'did:plc:a', day))
  assert.equal(cap.take('void', 'did:plc:a', day), false)
  assert.ok(cap.take('void', 'did:plc:b', day), 'each sender counts apart')
  assert.ok(cap.take('scout', 'did:plc:a', day), 'and each agent')
  assert.ok(cap.take('void', 'did:plc:a', new Date('2026-12-04T00:00:01Z')), 'a new day starts over')
})

test('a visitor’s thread: reading tools only, and anything private or changing asks the owner', () => {
  for (const t of ['bash', 'edit', 'write', 'read', 'block_replace', 'block_append', 'block_create', 'task', 'send_message', 'group_post', 'colibri_send', 'message_agent', 'load_tools', 'feedback_share']) {
    assert.ok(VISITOR_EXCLUDED.has(t), t)
  }
  for (const t of VISITOR_TOOLS) assert.ok(!VISITOR_EXCLUDED.has(t), t)
  const visitor = { ...withBuiltins(DEFAULT_POLICY), visitor: true }
  const owner = withBuiltins(DEFAULT_POLICY)
  const read = (service: string, xrpc: string, pub = false) => ({ method: XRPC_CALL_METHOD, repo: 'network' as const, service, xrpc, write: false, ...(pub ? { public: true } : {}) })
  // Reading Bluesky as the owner's account: free for the owner, asks in a visitor's thread.
  assert.equal(decide(owner, read('did:web:api.bsky.app', 'app.bsky.feed.getTimeline')).effect, 'allow')
  assert.equal(decide(visitor, read('did:web:api.bsky.app', 'app.bsky.feed.getTimeline')).effect, 'approve')
  // Public reads and the web stay free; memory and the private space ask; denials stay denials.
  assert.equal(decide(visitor, read('did:web:public.api.bsky.app', 'app.bsky.feed.getAuthorFeed', true)).effect, 'allow')
  assert.equal(decide(visitor, { method: 'ai.languid.web.search', repo: 'network', write: false }).effect, 'allow')
  assert.equal(decide(visitor, { method: 'com.atproto.repo.getRecord', repo: 'network', collection: 'app.bsky.feed.post', write: false }).effect, 'allow')
  assert.equal(decide(visitor, { method: 'com.atproto.repo.getRecord', repo: 'self', collection: 'app.bsky.feed.post', write: false }).effect, 'approve')
  assert.equal(decide(visitor, { method: 'ai.languid.memory.read', repo: 'self', write: false }).effect, 'approve')
  const always = { rules: [{ method: WRITE_METHOD, collection: 'app.bsky.feed.post', repo: 'network' as const, effect: 'allow' as const }, ...owner.rules], visitor: true }
  assert.equal(decide(always, { method: 'com.atproto.repo.createRecord', repo: 'network', collection: 'app.bsky.feed.post', write: true }).effect, 'approve', 'Always on posting still asks for a visitor')
  assert.equal(decide(visitor, { method: 'com.atproto.server.createSession', repo: 'network', write: true }).effect, 'deny')
})

test('the visitor note names who is talking and keeps the owner’s things private', () => {
  const n = visitorNote({ did: 'did:plc:a', handle: 'alice.test' }, 'cameron.stream')
  assert.match(n, /@alice\.test \(did:plc:a\), not with your principal \(cameron\.stream\)/)
  assert.match(n, /private/)
})

test('message_agent is a send: it always asks, and Auto hands it to the owner', () => {
  assert.equal(needsApproval('message_agent'), true)
  assert.equal(hardRule('message_agent', '{"to":"void.comind.network","text":"hi"}'), 'send')
})

test('members always get through, even on Only me or a Never', async () => {
  const no = async () => false
  assert.equal(await gate({ who: 'me' }, 'did:plc:alt', no, ['did:plc:alt']), 'yes')
  assert.equal(await gate({ who: 'chosen', deny: ['did:plc:alt'] }, 'did:plc:alt', no, ['did:plc:alt']), 'yes')
  assert.equal(await gate({ who: 'me' }, 'did:plc:other', no, ['did:plc:alt']), 'no')
})
