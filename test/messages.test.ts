// Messages from Languid: sent to everyone or one owner, shown to owners who had signed up by then,
// hidden once dismissed, and read back from the space after a restart. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { messageBody } from '../src/inbox-page.ts'
import { MESSAGE_COLLECTION, MESSAGE_READ_COLLECTION, OpsMessages, readKey } from '../src/messages.ts'

function fakeRepo() {
  const records = new Map<string, any>()
  const repo = {
    put: async (collection: string, rkey: string, value: any) => void records.set(`${collection}/${rkey}`, structuredClone(value)),
    list: async (collection: string) =>
      [...records].filter(([k]) => k.startsWith(collection + '/')).map(([k, value]) => ({ uri: `at://x/${k}`, collection, rkey: k.slice(collection.length + 1), value })),
    delete: async (collection: string, rkey: string) => void records.delete(`${collection}/${rkey}`),
    get: async (collection: string, rkey: string) => (records.has(`${collection}/${rkey}`) ? { uri: `at://x/${collection}/${rkey}`, collection, rkey, value: structuredClone(records.get(`${collection}/${rkey}`)) } : null),
  } as unknown as SpaceRepo
  return { repo, records }
}

test('messages: everyone, one owner, dismiss, delete, reload', async () => {
  const { repo, records } = fakeRepo()
  let t = Date.parse('2026-11-20T12:00:00Z')
  const m = new OpsMessages(async () => repo, () => {}, () => t)
  const alice = 'did:plc:alice', bob = 'did:plc:bob'
  const all = await m.send({ title: ' New: Machines ', body: 'Hello\r\n\r\nthere' })
  assert.equal(all.title, 'New: Machines')
  assert.equal(all.body, 'Hello\n\nthere')
  t += 1000
  const one = await m.send({ title: 'Hi Bob', body: 'Just you', to: bob })
  assert.equal(records.size, 2)

  assert.deepEqual((await m.for(alice, '2026-11-01T00:00:00Z')).map((x) => x.rkey), [all.rkey])
  assert.deepEqual((await m.for(bob, '2026-11-01T00:00:00Z')).map((x) => x.rkey), [one.rkey, all.rkey])
  // Someone who signed up after a message to everyone doesn't get it; one sent to them they do.
  assert.deepEqual((await m.for(bob, '2026-11-20T12:00:00.500Z')).map((x) => x.rkey), [one.rkey])
  assert.equal(m.count(bob), 2)

  assert.equal(await m.dismiss(alice, one.rkey), false, "not alice's")
  assert.equal(await m.dismiss(alice, all.rkey), true)
  assert.equal(m.count(alice), 0)
  assert.deepEqual(records.get(`${MESSAGE_READ_COLLECTION}/${readKey(alice)}`).dismissed, [all.rkey])
  assert.equal(m.dismissals().get(all.rkey), 1)

  // A fresh process reads it all back from the space.
  const again = new OpsMessages(async () => repo, () => {}, () => t)
  assert.equal(again.count(alice), 0, 'nothing in memory before the first read')
  assert.deepEqual((await again.for(alice)).length, 0)
  assert.deepEqual((await again.for(bob)).length, 2)

  await again.remove(one.rkey)
  assert.equal(records.has(`${MESSAGE_COLLECTION}/${one.rkey}`), false)
  assert.deepEqual((await again.for(bob)).map((x) => x.rkey), [all.rkey])

  await assert.rejects(m.send({ title: ' ', body: 'x' }))
})

test('messages: a failed read keeps going and retries later', async () => {
  let fail = true
  const { repo } = fakeRepo()
  let t = 0
  const m = new OpsMessages(async () => {
    if (fail) throw new Error('down')
    return repo
  }, () => {}, () => t)
  assert.deepEqual(await m.for('did:plc:a'), [])
  fail = false
  await m.send({ title: 'x', body: 'y' })
  t += 61_000
  assert.equal((await m.for('did:plc:a')).length, 1)
})

test('message body: paragraphs, breaks, links, escaped', () => {
  assert.equal(
    messageBody('One <b>\nline\n\nSee https://languid.ai/docs.'),
    '<p>One &#60;b&#62;<br>line</p><p>See <a href="https://languid.ai/docs" target="_blank" rel="noopener noreferrer">https://languid.ai/docs</a>.</p>',
  )
  assert.equal(readKey('did:plc:abc'), 'did:plc:abc')
  assert.match(readKey('did:web:a%3A1'), /^h-[0-9a-f]{40}$/)
})

test('messages: opening marks read, archiving hides, restoring brings back, and a fresh process remembers', async () => {
  const { repo, records } = fakeRepo()
  const t = Date.parse('2026-11-20T12:00:00Z')
  const m = new OpsMessages(async () => repo, () => {}, () => t)
  const alice = 'did:plc:alice'
  const a = await m.send({ title: 'One', body: 'x' })
  const b = await m.send({ title: 'Two', body: 'y' })
  assert.equal(m.unread(alice), 2)
  assert.equal(await m.markRead(alice, a.rkey), true)
  assert.equal(m.isRead(alice, a.rkey), true)
  assert.equal(m.unread(alice), 1)
  await m.dismiss(alice, b.rkey)
  assert.deepEqual((await m.for(alice)).map((x) => x.rkey), [a.rkey])
  assert.deepEqual((await m.archivedFor(alice)).map((x) => x.rkey), [b.rkey])
  assert.equal(m.unread(alice), 0)
  assert.equal((await m.one(alice, b.rkey))?.title, 'Two')
  const rec = records.get(`${MESSAGE_READ_COLLECTION}/${readKey(alice)}`)
  assert.deepEqual([rec.dismissed, rec.read.sort()], [[b.rkey], [a.rkey, b.rkey].sort()])
  await m.restore(alice, b.rkey)
  const again = new OpsMessages(async () => repo, () => {}, () => t)
  assert.equal((await again.for(alice)).length, 2)
  assert.equal(again.unread(alice), 0, 'both were opened')
})

test('messages: a keyed send is sent once', async () => {
  const { repo, records } = fakeRepo()
  const m = new OpsMessages(async () => repo)
  const first = await m.send({ title: 'Fixed: one', body: 'Body', to: 'did:plc:bob', rkey: 'fbr-abc' })
  assert.equal(first.existing, undefined)
  const second = await m.send({ title: 'Fixed: one, again', body: 'Other', to: 'did:plc:bob', rkey: 'fbr-abc' })
  assert.deepEqual([second.existing, second.title, second.createdAt], [true, 'Fixed: one', first.createdAt])
  assert.equal(records.size, 1)
  assert.equal((await m.for('did:plc:bob')).length, 1)
})
