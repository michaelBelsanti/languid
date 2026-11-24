import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readProblem, secretPath, secretSearch } from '../src/sensitive-paths.ts'
import { execute } from '../src/runner.ts'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-secret-home-'))
for (const d of ['.ssh', '.languid/jobs', 'code/app', '.config/languid', '.pi/agent']) fs.mkdirSync(path.join(home, d), { recursive: true })
fs.writeFileSync(path.join(home, '.ssh/id_ed25519'), 'KEY')
fs.writeFileSync(path.join(home, '.languid/state.json'), '{"server":{"token":"lgs_x"}}')
fs.writeFileSync(path.join(home, '.languid/jobs/abc.log'), 'job output')
fs.writeFileSync(path.join(home, 'code/app/main.ts'), 'code')
fs.writeFileSync(path.join(home, 'code/app/.env'), 'SECRET=1')

test('credential files and folders are refused', () => {
  assert.ok(secretPath(path.join(home, '.ssh/id_ed25519'), home))
  assert.ok(secretPath(path.join(home, '.ssh/config'), home))
  assert.ok(secretPath(path.join(home, '.languid/state.json'), home))
  assert.ok(secretPath(path.join(home, '.languid-work/state.json'), home))
  assert.ok(secretPath(path.join(home, '.config/languid/hosted.env'), home))
  assert.ok(secretPath(path.join(home, '.pi/agent/auth.json'), home))
  assert.ok(secretPath(path.join(home, 'code/app/.env'), home))
  assert.ok(secretPath('/srv/tls/server.key', home))
})

test('ordinary files and job logs stay readable', () => {
  assert.equal(secretPath(path.join(home, 'code/app/main.ts'), home), undefined)
  assert.equal(secretPath(path.join(home, '.languid/jobs/abc.log'), home), undefined)
  assert.equal(secretPath('/etc/hosts', home), undefined)
})

test('a symlink into a credential folder is refused', () => {
  const link = path.join(home, 'code/app/innocent.txt')
  fs.symlinkSync(path.join(home, '.ssh/id_ed25519'), link)
  assert.ok(secretPath(link, home))
})

test('grep refuses the home folder and folders holding credentials, not projects', () => {
  assert.ok(secretSearch(home, home))
  assert.ok(secretSearch('/', home))
  assert.ok(secretSearch(path.join(home, '.config'), home))
  assert.equal(secretSearch(path.join(home, 'code/app'), home), undefined)
})

test('relative paths and ~ resolve against the working directory and home', () => {
  assert.ok(readProblem('read', { path: '~/.ssh/id_ed25519' }, '/tmp', home))
  assert.ok(readProblem('read', { path: '../../.ssh/id_ed25519' }, path.join(home, 'code/app'), home))
  assert.ok(readProblem('grep', { pattern: 'lgs_' }, home, home))
  assert.equal(readProblem('grep', { pattern: 'x' }, path.join(home, 'code/app'), home), undefined)
  assert.equal(readProblem('ls', { path: '~/.ssh' }, home, home), undefined)
})

test('the runner refuses a silent read of a credential', async () => {
  const r = await execute({ tool: 'read', args: { path: path.join(os.homedir(), '.ssh/id_rsa') } })
  assert.equal(r.isError, true)
  assert.match(r.output, /credentials/)
})
