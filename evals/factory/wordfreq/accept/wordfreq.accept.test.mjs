import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const run = (...args) => spawnSync(process.execPath, ['wordfreq.js', ...args], { encoding: 'utf8' })
const file = (text) => {
  const p = path.join(process.env.TMPDIR ?? '.', `wf-${Math.random().toString(36).slice(2)}.txt`)
  fs.writeFileSync(p, text)
  return p
}
const lines = (out) => out.trim().split('\n').filter(Boolean)

test('counts words case-insensitively, highest first, ties alphabetically', () => {
  const r = run(file('The cat and the hat. THE end; and cat!'))
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(lines(r.stdout), ['3 the', '2 and', '2 cat', '1 end', '1 hat'])
})

test('apostrophes stay inside words', () => {
  const r = run(file("Don't stop. don't STOP, it's fine"))
  assert.deepEqual(lines(r.stdout).slice(0, 2), ["2 don't", '2 stop'])
})

test('--top limits the lines, and the default is 10', () => {
  const words = Array.from({ length: 15 }, (_, i) => String.fromCharCode(97 + i).repeat(2)).join(' ')
  assert.equal(lines(run(file(words)).stdout).length, 10)
  assert.deepEqual(lines(run('--top', '2', file('b b a c c c')).stdout), ['3 c', '2 b'])
})

test('a missing file is an error on stderr, status 1', () => {
  const r = run('no-such-file.txt')
  assert.equal(r.status, 1)
  assert.equal(r.stdout.trim(), '')
  assert.notEqual(r.stderr.trim(), '')
})

test('digits are not words', () => {
  assert.deepEqual(lines(run(file('42 apples 42 apples')).stdout), ['2 apples'])
})
