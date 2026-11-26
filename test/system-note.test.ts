// The languid-system block's text edited live (src/system-note.ts) and its admin page. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adminSystemPage } from '../src/admin.ts'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { SYSTEM_NOTE_COLLECTION, SYSTEM_NOTE_LIMIT, SystemNote } from '../src/system-note.ts'

type Rec = Record<string, unknown>
function fakeSpace() {
  const recs = new Map<string, Rec>()
  const repo = {
    list: async (c: string) => [...recs.entries()].filter(([k]) => k.startsWith(`${c}/`)).map(([k, value]) => ({ rkey: k.split('/')[1], value, collection: c, uri: `at://x/${k}`, cid: 'c' })),
    put: async (c: string, rkey: string, value: Rec) => {
      recs.set(`${c}/${rkey}`, value)
      return { uri: `at://x/${c}/${rkey}`, cid: 'c' }
    },
  }
  return { recs, open: async () => repo as unknown as SpaceRepo }
}

test('edits are versions in the ops space; the newest wins and the built-in text is the fallback', async () => {
  const space = fakeSpace()
  const note = new SystemNote(space.open, () => 'BUILT-IN')
  await note.load()
  assert.equal(note.current(), 'BUILT-IN')
  assert.equal(note.isBuiltIn(), true)

  assert.equal(await note.save('  First edit\r\nline two  ', 'did:plc:me'), 'First edit\nline two')
  assert.equal(note.isBuiltIn(), false)
  await note.save('Second edit')
  assert.equal(space.recs.size, 2, 'each save is its own record')
  for (const v of space.recs.values()) assert.equal(v.$type, SYSTEM_NOTE_COLLECTION)

  // A fresh service reads the same answer back from the PDS.
  const again = new SystemNote(space.open, () => 'BUILT-IN')
  await again.load()
  assert.equal(again.current(), 'Second edit')
  assert.deepEqual(again.history().map((v) => v.text), ['Second edit', 'First edit\nline two'])
  assert.equal(again.history()[1].by, 'did:plc:me')

  // Going back to the built-in text is a version too.
  await again.save(undefined)
  assert.equal(again.current(), 'BUILT-IN')
  assert.equal(again.history()[0].builtIn, true)

  await assert.rejects(again.save('   '), /Write the text/)
  await assert.rejects(again.save('x'.repeat(SYSTEM_NOTE_LIMIT + 1)), /the most is/)
})

test('an unreachable ops space leaves the built-in text', async () => {
  const lines: string[] = []
  const note = new SystemNote(async () => { throw new Error('down') }, () => 'BUILT-IN', (l) => lines.push(l))
  await note.load()
  assert.equal(note.current(), 'BUILT-IN')
  assert.match(lines[0], /couldn't read: down/)
})

test('the admin page shows the text, its versions and restore buttons', () => {
  const html = adminSystemPage({
    text: 'Notes <b>here</b>',
    builtIn: false,
    history: [
      { rkey: 'b', text: 'Notes <b>here</b>', createdAt: '2026-11-26T23:00:00Z' },
      { rkey: 'a', builtIn: true, createdAt: '2026-11-26T22:00:00Z' },
    ],
    notice: { text: 'Saved.' },
  }).body
  assert.match(html, /<textarea[^>]*name="text"[^>]*>Notes &#60;b&#62;here&#60;\/b&#62;<\/textarea>/)
  assert.match(html, /in force/)
  assert.match(html, /name="version" value="a"/, 'older versions can be restored')
  assert.doesNotMatch(html, /name="version" value="b"/, 'not the one in force')
  assert.match(html, /Go back to the built-in text/)
  assert.match(html, /Saved\./)
})
