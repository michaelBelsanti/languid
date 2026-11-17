import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse } from '../csv.mjs'

test('header and rows', () => {
  assert.deepEqual(parse('a,b\n1,2\n3,4\n'), [{ a: '1', b: '2' }, { a: '3', b: '4' }])
  assert.deepEqual(parse('a,b\r\n1,2\r\n3,4'), [{ a: '1', b: '2' }, { a: '3', b: '4' }])
})

test('quotes, escaped quotes and line breaks in fields', () => {
  assert.deepEqual(parse('name,quote\n"Smith, J","She said ""hi"""\n"two\nlines",x\n'), [
    { name: 'Smith, J', quote: 'She said "hi"' },
    { name: 'two\nlines', quote: 'x' },
  ])
})

test('empty fields and short rows', () => {
  assert.deepEqual(parse('a,b,c\n,,\n1\n'), [{ a: '', b: '', c: '' }, { a: '1', b: '', c: '' }])
})

test('a long row throws, naming its line', () => {
  assert.throws(() => parse('a,b\n1,2\n1,2,3\n'), (e) => e instanceof Error && /\b3\b/.test(e.message))
})

test('empty text, and an unterminated quote', () => {
  assert.deepEqual(parse(''), [])
  assert.deepEqual(parse('a,b\n'), [])
  assert.throws(() => parse('a\n"oops\n'), Error)
})
