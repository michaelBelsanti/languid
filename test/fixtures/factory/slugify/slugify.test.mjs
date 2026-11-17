import { test } from 'node:test'
import assert from 'node:assert'
import slugify from './slugify.mjs'
test('basic', () => assert.equal(slugify('A b'), 'a-b'))
