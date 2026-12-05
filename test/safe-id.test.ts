import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boundedId, isRkey, RKEY_MAX } from '../src/safe-id.ts'

test('short, clean ids come back unchanged', () => {
  assert.equal(boundedId('discord:123:456'), 'discord:123:456')
  assert.equal(boundedId('3kabc2def', { max: 128 }), '3kabc2def')
  assert.equal(boundedId('did:plc:abc:hello world', { max: 128, rkey: false }), 'did:plc:abc:hello world')
})

test('a 600-character input becomes a valid record key, the same every time', () => {
  const raw = 'at://did:plc:abcdefghijklmnopqrstuvwx/chat.colibri.message/' + 'x'.repeat(600)
  const id = boundedId(raw)
  assert.ok(id.length <= RKEY_MAX)
  assert.ok(isRkey(id), id)
  assert.equal(boundedId(raw), id)
  assert.ok(id.startsWith('at:__did:plc:'), 'keeps a readable start')
  for (const max of [24, 64, 128, 200]) {
    const short = boundedId(raw, { max })
    assert.ok(short.length <= max && isRkey(short), `${max}: ${short}`)
    const any = boundedId(raw, { max, rkey: false })
    assert.ok(any.length <= max, `${max}: ${any}`)
  }
})

test('different long inputs never share an id, even with the same start', () => {
  const a = 'm'.repeat(600) + 'a'
  const b = 'm'.repeat(600) + 'b'
  assert.notEqual(boundedId(a, { max: 128 }), boundedId(b, { max: 128 }))
  // Characters replaced for a record key don't collide either.
  assert.notEqual(boundedId('a/b'), boundedId('a?b'))
})

test('bad record keys are made valid: odd characters, ".", "..", empty', () => {
  for (const raw of ['a/b c', '.', '..', '', 'héllo', '😀'.repeat(300)]) {
    const id = boundedId(raw)
    assert.ok(isRkey(id), `${JSON.stringify(raw)} → ${id}`)
  }
})

test('a cut never splits a surrogate pair', () => {
  const id = boundedId('a' + '😀'.repeat(100), { max: 40, rkey: false })
  assert.ok(id.length <= 40)
  assert.doesNotThrow(() => encodeURIComponent(id))
})

test('a limit too small for the hash, or a record key over 512, is a programming error', () => {
  assert.throws(() => boundedId('x', { max: 10 }))
  assert.throws(() => boundedId('x', { max: 600 }))
  assert.equal(boundedId('x'.repeat(600), { max: 600, rkey: false }), 'x'.repeat(600))
})
