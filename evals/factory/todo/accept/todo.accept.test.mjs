import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const fresh = () => path.join(fs.mkdtempSync(path.join(process.env.TMPDIR ?? '.', 'todo-')), 'list.json')
const todo = (file, ...args) => spawnSync(process.execPath, ['todo.mjs', ...args], { encoding: 'utf8', env: { ...process.env, TODO_FILE: file } })

test('add, list, done', () => {
  const f = fresh()
  assert.equal(todo(f, 'list').stdout, '')
  assert.equal(todo(f, 'add', 'buy', 'milk').stdout.trim(), 'added 1')
  assert.equal(todo(f, 'add', 'call mum').stdout.trim(), 'added 2')
  assert.equal(todo(f, 'done', '1').status, 0)
  assert.deepEqual(todo(f, 'list').stdout.trim().split('\n'), ['[x] 1 buy milk', '[ ] 2 call mum'])
})

test('numbers are never reused after rm', () => {
  const f = fresh()
  todo(f, 'add', 'a')
  todo(f, 'add', 'b')
  assert.equal(todo(f, 'rm', '2').status, 0)
  assert.equal(todo(f, 'add', 'c').stdout.trim(), 'added 3')
  assert.deepEqual(todo(f, 'list').stdout.trim().split('\n'), ['[ ] 1 a', '[ ] 3 c'])
})

test('errors exit 1 and leave the file unchanged', () => {
  const f = fresh()
  todo(f, 'add', 'only')
  const before = fs.readFileSync(f, 'utf8')
  for (const args of [['done', '9'], ['rm', '0'], ['done'], ['add'], ['frobnicate']]) {
    const r = todo(f, ...args)
    assert.equal(r.status, 1, `${args.join(' ')} should fail`)
    assert.notEqual(r.stderr.trim(), '', `${args.join(' ')} should say why`)
  }
  assert.equal(fs.readFileSync(f, 'utf8'), before)
})

test('without TODO_FILE it uses todos.json in the current directory', () => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '.', 'todo-cwd-'))
  const env = { ...process.env }
  delete env.TODO_FILE
  const r = spawnSync(process.execPath, [path.resolve('todo.mjs'), 'add', 'here'], { encoding: 'utf8', cwd: dir, env })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(fs.existsSync(path.join(dir, 'todos.json')))
})
