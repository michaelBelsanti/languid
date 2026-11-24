import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plainText } from '../src/plain-text.ts'

test('previews show markdown as plain text', () => {
  assert.equal(plainText('Run `just check`, then see [the docs](https://languid.ai/docs) and **ship** it.'), 'Run just check, then see the docs and ship it.')
  assert.equal(plainText('## Done\n\n- one *thing*\n- 2. two\n> quoted ~~old~~ text'), 'Done one thing 2. two quoted old text')
  assert.equal(plainText('```ts\nconst a = 1\n```\nsnake_case_name stays, 2 * 3 * 4 too'), 'const a = 1 snake_case_name stays, 2 * 3 * 4 too')
  assert.equal(plainText('![shot](a.png) <https://x.test>'), 'shot https://x.test')
})
