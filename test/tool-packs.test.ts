import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isPack, specByName, TOOL_PACKS, TOOL_SPECS } from '../src/tools.ts'

test('every pack names real tools, each tool is in its own pack, and load_tools lists them all', () => {
  const load = specByName.get('load_tools')!
  for (const [id, p] of Object.entries(TOOL_PACKS)) {
    assert.ok(isPack(id))
    for (const t of p.tools) {
      assert.equal(specByName.get(t)?.pack, id, t)
      assert.ok(load.description.includes(t), `load_tools names ${t}`)
    }
  }
  for (const s of TOOL_SPECS) if (s.pack) assert.ok((TOOL_PACKS[s.pack].tools as readonly string[]).includes(s.name), s.name)
  assert.equal(isPack('nope'), false)
  assert.equal(isPack('toString'), false)
  assert.equal(load.pack, undefined, 'load_tools itself is always there')
})
