import { test } from 'node:test'
import assert from 'node:assert'
import { parse } from './csv.mjs'
test('one row', () => assert.deepEqual(parse('a\n1'), [{ a: '1' }]))
