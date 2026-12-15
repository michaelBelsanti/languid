import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { rexInstallHint } from '../src/rex-cli.ts'

const cli = path.resolve(import.meta.dirname, '../src/cli.ts')
const alice = { did: 'did:plc:alice', handle: 'alice.test', token: 'secret-session', url: 'https://a.invalid', runner: { name: 'laptop', token: 'secret-runner' } }
const other = { ...alice, url: 'https://b.invalid', runner: { name: 'laptop', token: 'secret-other' } }
const joined = { name: 'server', token: 'secret-joined', serviceUrl: alice.url }

function fixture(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-rex-cli-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true })
  fs.writeFileSync(path.join(home, '.local/bin/rex'), '#!/bin/sh\ntouch "$HOME/executed"\nexit 1\n', { mode: 0o700 })
  const run = (args: string[], status = 0) => {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 30_000,
      env: { HOME: home, LANGUID_HOME: home, LANGUID_TELEMETRY: 'off', PATH: process.env.PATH } })
    assert.equal(r.status, status, r.stderr)
    assert.doesNotMatch(r.stdout + r.stderr, /secret-/)
    assert.ok(!fs.existsSync(path.join(home, 'executed')), 'setup never runs the Rex CLI')
    return r.stdout + r.stderr
  }
  return { home, run, state: path.join(home, 'state.json') }
}

test('computer rex is local, optional and never defaults to enabling', (t) => {
  const { home, run } = fixture(t)
  assert.match(run(['help', 'computer']), /computer rex on\|off\|status/)
  assert.match(run(['computer', 'rex'], 2), /computer rex on\|off\|status/)
  assert.match(run(['computer', 'rex', 'on', '--computer', 'remote'], 2), /computer rex on\|off\|status/)
  assert.match(run(['computer', 'rex', 'on'], 1), /computer setup/)
  assert.ok(!fs.readdirSync(home).some((f) => f.startsWith('jobs')))
  assert.match(rexInstallHint('linux'), /personal server.*--user.*linux\/installation/)
  assert.match(rexInstallHint('darwin'), /Rex.*command-line/)
  assert.match(rexInstallHint('win32'), /macOS or Linux/)
})

test('computer rex shares the runner’s exact account and service scope, and keeps joined jobs separate', { skip: !['darwin', 'linux'].includes(process.platform) }, (t) => {
  const { home, run, state } = fixture(t)
  const saved = JSON.stringify({ accounts: [alice, other], computer: joined, login: { did: alice.did, handle: alice.handle }, server: { url: alice.url, token: alice.token } })
  fs.writeFileSync(state, saved)
  assert.match(run(['computer', 'rex', 'on'], 1), /--as/)
  assert.match(run(['--as', 'alice.test', 'computer', 'rex', 'on'], 1), /--url/)
  assert.match(run(['computer', 'rex', 'on', '--as', 'nobody'], 1), /No local runner/)
  assert.ok(!fs.readdirSync(home).some((f) => f.startsWith('jobs')))
  const cmd = ['--as', 'alice.test', 'computer', 'rex']
  assert.match(run([...cmd, 'on', '--url', other.url]), /ready.*laptop.*alice.test/)
  const key = createHash('sha256').update(alice.did + other.url).digest('hex').slice(0, 8)
  assert.deepEqual(fs.readdirSync(home).filter((f) => f.startsWith('jobs')), [`jobs-${key}`])
  assert.match(run([...cmd, 'status', '--url', alice.url]), /off/)
  assert.match(run([...cmd, 'status', '--url', other.url]), /ready/)
  assert.match(run(['computer', 'rex', 'on', '--joined']), /ready.*server/)
  assert.ok(fs.existsSync(path.join(home, 'jobs')))
  assert.match(run([...cmd, 'off', '--url', other.url]), /off/)
  assert.match(run([...cmd, 'status', '--url', other.url]), /off/)
  assert.match(run(['computer', 'rex', 'status', '--joined']), /ready/)
  assert.equal(fs.readFileSync(state, 'utf8'), saved)
  fs.writeFileSync(state, JSON.stringify({ accounts: [alice] }))
  assert.match(run(['computer', 'rex', 'status']), /off/)
})
