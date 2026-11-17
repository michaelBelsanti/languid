import assert from 'node:assert/strict'
import { test } from 'node:test'
import slugify from '../slugify.mjs'

test('accents, case and separators', () => {
  assert.equal(slugify('Crème Brûlée'), 'creme-brulee')
  assert.equal(slugify('Hello, World!'), 'hello-world')
  assert.equal(slugify('  --Já   é_ 2024 -- '), 'ja-e-2024')
  assert.equal(slugify('Ünïcödé façade'), 'unicode-facade')
})

test('nothing usable gives an empty string', () => {
  assert.equal(slugify(''), '')
  assert.equal(slugify('!!! ---'), '')
  assert.equal(slugify('日本語'), '')
})

test('maxLength cuts at a hyphen, never mid-word', () => {
  assert.equal(slugify('the quick brown fox', { maxLength: 12 }), 'the-quick')
  assert.equal(slugify('the quick brown fox', { maxLength: 15 }), 'the-quick-brown')
  assert.equal(slugify('the quick brown fox', { maxLength: 100 }), 'the-quick-brown-fox')
})

test('a first word longer than maxLength is cut', () => {
  assert.equal(slugify('supercalifragilistic word', { maxLength: 5 }), 'super')
})
