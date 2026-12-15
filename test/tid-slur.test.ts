import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasExplicitSlur } from '../src/atproto/explicit-slurs.ts'
import { tid } from '../src/atproto/tid.ts'

test("tid never makes a record key the PDS refuses as a slur", () => {
  // Real TIDs from 2026-12-15 around 21:30 UTC the PDS refused ("Unacceptable slur in record key"): about one in
  // 5,500 TIDs of that hour, so CI writes failed now and then, and production's would have too.
  for (const k of ['3n4qger6jx5tk', '3n4qg3rwelc3c']) assert.ok(hasExplicitSlur(k), k)
  const seen = new Set<string>()
  for (let i = 0; i < 20_000; i++) {
    const k = tid()
    assert.ok(!hasExplicitSlur(k), k)
    assert.ok(!seen.has(k), 'unique')
    seen.add(k)
  }
})

test('every TID Languid writes comes from src/atproto/tid.ts (social-sft only makes synthetic training rows)', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const src = path.join(import.meta.dirname, '..', 'src')
  const encoders = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && fs.readFileSync(path.join(src, f), 'utf8').includes('234567abcdefghijklmnopqrstuvwxyz')).sort()
  assert.deepEqual(encoders, [path.join('atproto', 'tid.ts'), 'social-sft.ts'])
})
