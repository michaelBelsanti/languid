// Languid in Groups (src/groups.ts, src/groups-page.ts): the parts with no network. The flow against a real
// group host is test/groups-e2e.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  answers,
  cardRecord,
  checkNotifyToken,
  credentialKey,
  GroupIndex,
  groupView,
  groupsEnabled,
  mentions,
  newRecords,
  notifyToken,
  pickMainSpace,
  recordText,
  sortCards,
  spaceName,
  type GroupRecord,
} from '../src/groups.ts'
import { groupPage, groupsPage, groupThreadsPage, inviteCards, spaceChips, spacesLine } from '../src/groups-page.ts'
import { hardRule } from '../src/auto-approve.ts'
import { needsApproval } from '../src/store.ts'

const G = 'did:plc:groupgroupgroupgroupgrou'
const A = 'did:plc:agentagentagentagentagen'
const chat = `at:space/${G}/app.example.chat/main`
const docs = `at:space/${G}/app.example.docs/self`

test('groups are off unless switched on, and need the Spaces beta', () => {
  const before = process.env.LANGUID_GROUPS
  delete process.env.LANGUID_GROUPS
  assert.equal(groupsEnabled().on, false)
  process.env.LANGUID_GROUPS = '1'
  assert.equal(groupsEnabled().on, true, 'the beta URI form is the default')
  if (before === undefined) delete process.env.LANGUID_GROUPS
  else process.env.LANGUID_GROUPS = before
})

test('what getGroup says becomes roles and spaces the agent reads and writes', () => {
  const v = groupView(
    {
      group: { did: G, handle: 'builders.groups.test', displayName: 'Builders', viewer: { member: true, roles: [{ role: 'member' }, { role: 'agent' }] } },
      roles: [{ key: 'agent', bot: true }, { key: 'admin' }],
      spaces: [
        { uri: `at:space/${G}/org.atgrp.members/self`, spaceType: 'org.atgrp.members', policy: { grants: [{ role: 'member', read: true, write: true }] } },
        { uri: chat, spaceType: 'app.example.chat', policy: { grants: [{ role: 'member', read: true, write: true }] } },
        { uri: docs, spaceType: 'app.example.docs', policy: { grants: [{ role: 'agent', read: true }] } },
        { uri: `at:space/${G}/app.example.mod/self`, spaceType: 'app.example.mod', policy: { grants: [{ role: 'admin', read: true, write: true }] } },
      ],
    },
    { did: G },
  )
  assert.equal(v.member, true)
  assert.deepEqual(v.roles, ['member', 'agent'])
  assert.deepEqual(v.botRoles, ['agent'])
  assert.deepEqual(v.spaces.map((s) => [s.name, s.read, s.write]), [['chat/main', true, true], ['docs', true, false]], 'the group’s own spaces and ones the role can’t reach are left out')
  assert.equal(pickMainSpace(v.spaces), chat, 'the first space the agent reads and writes')
  assert.equal(pickMainSpace(v.spaces, docs), docs, 'unless the owner picked another')
  assert.equal(pickMainSpace(v.spaces, `at:space/${G}/gone/self`), chat, 'a pick that is gone falls back')
  assert.equal(spacesLine(v.spaces), 'Reads chat/main, docs · Writes chat/main')
  assert.equal(spaceName(`at:space/${G}/community.lexicon.calendar.events/self`), 'events')
})

test('a notice token names its agent and space and can’t be forged', () => {
  const t = notifyToken('secret', A, chat)
  assert.equal(checkNotifyToken('secret', t, chat), A)
  assert.equal(checkNotifyToken('secret', t, docs), undefined, 'another space')
  assert.equal(checkNotifyToken('other', t, chat), undefined, 'another service')
  assert.equal(checkNotifyToken('secret', `${Buffer.from('did:plc:someoneelse').toString('base64url')}.${t.split('.')[1]}`, chat), undefined, 'another agent')
  assert.equal(checkNotifyToken('secret', t, `at://${G}/space/app.example.chat/main`), A, 'either URI form names the same space')
  assert.ok(t.length <= 512)
})

test('a credential key is a P-256 did:key', () => {
  const k = credentialKey()
  assert.match(k.did, /^did:key:zDn[a-km-zA-HJ-NP-Z1-9]+$/, 'p256-pub multikeys start zDn')
})

test('mentions: the agent’s DID, or its @handle standing alone', () => {
  const agent = { did: A, handle: 'manny.languid.ai' }
  assert.ok(mentions({ text: 'hey @manny.languid.ai can you help' }, agent))
  assert.ok(mentions({ text: 'thanks @Manny.languid.ai!' }, agent), 'case and trailing punctuation')
  assert.ok(mentions({ text: 'hi', facets: [{ features: [{ did: A }] }] }, agent), 'a facet naming the DID')
  assert.ok(!mentions({ text: 'ask @manny.languid.ai.evil.com' }, agent), 'a longer handle isn’t a mention')
  assert.ok(!mentions({ text: 'ask @notmanny.languid.ai' }, agent))
  assert.ok(!mentions({ text: 'manny.languid.ai is great' }, agent), 'no @, no mention')
  assert.ok(answers({ reply: { parent: { uri: 'at:space/x/y/z/q' } } }, 'at:space/x/y/z/q'))
})

test('new records since the last one seen, oldest first; the first read only marks the place', () => {
  const r = (n: number): GroupRecord => ({ uri: `${chat}/${A}/app.example.chat.message/${n}`, cid: `c${n}`, repo: A, collection: 'app.example.chat.message', rkey: String(n), value: { text: `m${n}` }, createdAt: `2026-12-01T00:00:0${n}Z` })
  const newestFirst = [r(5), r(4), r(3), r(2)]
  assert.deepEqual(newRecords(newestFirst, undefined).map((x) => x.rkey), ['5'])
  assert.deepEqual(newRecords(newestFirst, { uri: r(3).uri, at: r(3).createdAt }).map((x) => x.rkey), ['4', '5'])
  assert.deepEqual(newRecords(newestFirst, { uri: 'gone', at: r(4).createdAt }).map((x) => x.rkey), ['4', '5'], 'a mark that is gone: stops at anything older than its time')
  assert.equal(recordText({ text: 'hello' }), 'hello')
  assert.equal(recordText({ body: 'b' }), 'b')
})

test('cards: the record, and the owner’s order (needs someone, working, done, failed)', () => {
  const c = cardRecord({ title: 'x'.repeat(400), requester: A, request: `${chat}/${A}/m/1`, state: 'working', steps: [{ text: 'a', done: true }], agent: A, thread: 't', createdAt: '2026-12-01T00:00:00Z' })
  assert.equal(c.$type, 'ai.languid.group.thread')
  assert.equal(c.title.length, 300)
  assert.deepEqual(c.checklist, [{ text: 'a', done: true }])
  const order = sortCards([
    { state: 'done' as const, updatedAt: '3' },
    { state: 'needsYou' as const, updatedAt: '1' },
    { state: 'working' as const, updatedAt: '1' },
    { state: 'working' as const, updatedAt: '2' },
    { state: 'failed' as const, updatedAt: '9' },
  ])
  assert.deepEqual(order.map((x) => `${x.state}${x.updatedAt}`), ['needsYou1', 'working2', 'working1', 'done3', 'failed9'])
})

test('the pointer index keeps pointers, and forgets an agent with nothing left', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-gidx-')), 'groups.json')
  const idx = new GroupIndex(file)
  idx.update(A, (a) => {
    a.groups[G] = { group: G, handle: 'b.test', host: 'https://h', hostDid: 'did:web:h', status: 'member', roles: ['member'], spaces: [], checkedAt: 'now' }
  })
  assert.equal(new GroupIndex(file).group(A, G)?.handle, 'b.test', 'saved to disk')
  idx.update(A, (a) => {
    delete a.groups[G]
  })
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {})
  fs.writeFileSync(file, 'not json')
  assert.deepEqual(new GroupIndex(file).agents(), [], 'a broken index starts over: it is derived')
})

test('group posts ask the owner, even under Auto', () => {
  assert.equal(needsApproval('group_post'), true)
  assert.equal(needsApproval('group_ask'), true)
  assert.equal(needsApproval('group_read'), false)
  assert.equal(hardRule('group_post', '{"text":"hi"}'), 'send')
})

test('Settings → Groups, the Manage page, threads and invites render', () => {
  const agent = { name: 'manny', did: A, handle: 'manny.languid.ai', displayName: 'Manny' }
  const spaces = [{ uri: chat, type: 'app.example.chat', name: 'chat', read: true, write: true }, { uri: docs, type: 'app.example.docs', name: 'docs', read: true, write: false }]
  const group = { group: G, handle: 'builders.groups.test', displayName: 'Atproto builders', host: 'https://h', hostDid: 'did:web:h', status: 'member' as const, roles: ['member', 'agent'], spaces, mainSpace: chat, joinedAt: '2026-11-30T12:00:00Z', checkedAt: 'now', cards: [] }
  const list = groupsPage({ agents: [agent], rows: [{ agent, group }, { agent, group: { ...group, group: 'did:plc:other', handle: 'bikes.test', displayName: 'Bike Co-op', status: 'pending', spaces: [] } }] }).body
  assert.match(list, /Ask to join/)
  assert.match(list, /Atproto builders<span class="k-badge">agent<\/span>/)
  assert.match(list, /Reads chat, docs · Writes chat/)
  assert.match(list, /Waiting for an admin to approve/)
  assert.match(list, /Withdraw/)
  const off = groupsPage({ agents: [agent], rows: [], enabled: 'Groups need the Spaces beta.' }).body
  assert.doesNotMatch(off, /Ask to join/)
  const manage = groupPage({ agent, group, settings: { group: G, readEverything: true, dailyCapCents: 250, createdAt: 'x', updatedAt: 'x' } }).body
  assert.match(manage, /Manny joined Nov 30 as<span class="g-badge">agent<\/span>/)
  assert.match(manage, /Read and write/)
  assert.match(manage, /role="switch" aria-checked="true"><span class="track"><\/span><span class="lbl">Read everything/)
  assert.match(manage, /value="2\.50"/)
  assert.match(manage, /Leave group/)
  const threads = groupThreadsPage({ agent, group, threads: [{ thread: 't1', requester: 'did:plc:ana', request: 'r', state: 'done', updatedAt: '2', title: 'Checklist' }, { thread: 't2', requester: 'did:plc:theo', request: 'r', state: 'needsYou', updatedAt: '1', title: 'Naming' }], names: { 'did:plc:ana': 'ana.bsky.social' } }).body
  assert.ok(threads.indexOf('Needs someone') < threads.indexOf('Done'), 'who it waits on comes first')
  assert.match(threads, /For ana\.bsky\.social/)
  const invite = inviteCards([{ agent, group: G, handle: 'builders.groups.test', displayName: 'Rust Meetup NYC', roles: ['member', 'agent'], spaces, message: 'Come help', createdAt: new Date().toISOString() }], { now: Date.now() })
  assert.match(invite, /Rust Meetup NYC invited Manny to join as<span class="g-badge">agent<\/span>/)
  assert.match(invite, /class="yes">Join/)
  assert.match(invite, /Decline/)
  assert.equal((spaceChips(spaces).match(/g-badge/g) ?? []).length, 3, 'two eyes and one pen')
})
