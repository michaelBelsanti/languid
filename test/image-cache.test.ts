// Agents' images are kept in one cache for the whole process, under one cap (src/store.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cacheImageData, cachedImageData, imageCacheSize } from '../src/store.ts'

test('the image cache is shared by every agent and drops the oldest past its cap, never the newest', () => {
  const before = imageCacheSize()
  const limit = before.chars + 30
  cacheImageData('space-a|1', 'a'.repeat(10), limit)
  cacheImageData('space-b|1', 'b'.repeat(10), limit)
  cacheImageData('space-a|2', 'c'.repeat(10), limit)
  assert.equal(imageCacheSize().chars, before.chars + 30)
  // Used again: now the newest, so space-b's goes first.
  cacheImageData('space-a|1', 'a'.repeat(10), limit)
  cacheImageData('space-b|2', 'd'.repeat(10), limit)
  assert.equal(cachedImageData('space-b|1'), undefined)
  assert.equal(cachedImageData('space-a|1'), 'a'.repeat(10))
  assert.equal(imageCacheSize().chars <= limit, true)
  // One image bigger than the cap is still kept (it's the one a turn is about to send).
  cacheImageData('space-c|big', 'e'.repeat(100), 50)
  assert.equal(cachedImageData('space-c|big')?.length, 100)
  assert.equal(imageCacheSize().images, 1)
  assert.equal(imageCacheSize().chars, 100)
})
