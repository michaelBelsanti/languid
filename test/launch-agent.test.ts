import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { runnerCommand, runnerPlist, runnerService } from '../src/launch-agent.ts'
import { infoPlist, snailPaths } from '../src/mac-app.ts'
import path from 'node:path'

test('launch agent escapes XML and preserves the tool PATH and home', () => {
  const plist = runnerPlist({ execPath: '/node', cli: '/a & b/cli.ts', home: '/home/<runner>', cwd: '/home/runner', path: '/custom/bin:/usr/bin', log: '/logs/runner.log', revoked: 3 })
  assert.match(plist, /<key>Label<\/key><string>ai.languid.runner<\/string>/)
  assert.match(plist, /a &amp; b/)
  assert.match(plist, /<string>\/home\/&lt;runner&gt;<\/string>/)
  assert.match(plist, /<string>\/custom\/bin:\/usr\/bin<\/string>/)
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/)
  assert.match(plist, /<key>SuccessfulExit<\/key><false\/>/)
})

test('runner wrapper preserves failures but stops on revocation', () => {
  for (const status of [0, 1, 3, 7]) {
    // Use node as the runner; its -e argument ignores the trailing computer/run arguments.
    const command = runnerCommand(process.execPath, '-e', 3).replace("'computer' 'run'", `'process.exit(${status})'`)
    assert.equal(spawnSync('/bin/sh', ['-c', command]).status, status === 3 ? 0 : status)
  }
})

test('runner command quotes executable and CLI paths for the shell', () => {
  const command = runnerCommand("/a'b/node", '/cli with spaces & stuff.ts', 3)
  const result = spawnSync('/bin/sh', ['-c', `set -- ${command.split(';')[0]}; printf '%s\\n' "$@"`], { encoding: 'utf8' })
  assert.equal(result.status, 0)
  assert.deepEqual(result.stdout.trim().split('\n'), ["/a'b/node", '/cli with spaces & stuff.ts', 'computer', 'run'])
})

test('each languid home gets its own runner service; the default home keeps the plain names', () => {
  const plain = runnerService('/Users/me/.languid/', '/Users/me/.languid')
  assert.deepEqual(plain, { label: 'ai.languid.runner', unit: 'languid-runner.service', log: 'runner.log' })
  const other = runnerService('/Users/me/.languid-larry', '/Users/me/.languid')
  assert.match(other.label, /^ai\.languid\.runner\.[0-9a-f]{8}$/)
  assert.equal(other.unit, `languid-runner-${other.label.split('.').pop()}.service`)
  assert.notEqual(runnerService('/tmp/a', '/Users/me/.languid').label, runnerService('/tmp/b', '/Users/me/.languid').label)
  assert.match(runnerPlist({ label: other.label, execPath: '/node', cli: '/cli.ts', home: '/h', cwd: '/', path: '/bin', log: '/l', revoked: 3 }), new RegExp(`<string>${other.label.replaceAll('.', '\\.')}</string>`))
})

test('with Languid.app, launchd starts the app, which runs the runner', () => {
  const plist = runnerPlist({ execPath: '/node', cli: '/cli.ts', home: '/h', cwd: '/', path: '/bin', log: '/l.log', revoked: 3, app: '/A/Languid.app/Contents/MacOS/Languid' })
  assert.match(plist, /<array><string>\/A\/Languid\.app\/Contents\/MacOS\/Languid<\/string><string>--node<\/string><string>\/node<\/string><string>--cli<\/string><string>\/cli\.ts<\/string><string>--log<\/string><string>\/l\.log<\/string><string>--label<\/string><string>ai\.languid\.runner<\/string><\/array>/)
  assert.match(plist, /<key>AssociatedBundleIdentifiers<\/key><string>ai\.languid\.app<\/string>/)
  assert.doesNotMatch(plist, /\/bin\/sh/)
})

test('the app draws the snail from SNAIL in web.ts', () => {
  const paths = snailPaths(path.resolve(import.meta.dirname, '..'))
  assert.equal(paths.length, 3)
  assert.ok(paths.every((d) => /^M[\d. LHQC]+$/.test(d)))
  assert.match(infoPlist('1.0.0', paths, 'abc'), /<key>CFBundleName<\/key><string>Languid<\/string>/)
})
