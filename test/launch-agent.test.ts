import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { runnerCommand, runnerPlist, runnerService } from '../src/launch-agent.ts'
import { appPlist, infoPlist, snailPaths } from '../src/mac-app.ts'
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

test('one LaunchAgent starts Languid.app, which runs every home\'s runner', () => {
  const plist = appPlist('/A/Languid.app/Contents/MacOS/Languid', '/l.log')
  assert.match(plist, /<key>Label<\/key><string>ai\.languid\.app<\/string>/)
  assert.match(plist, /<array><string>\/A\/Languid\.app\/Contents\/MacOS\/Languid<\/string><string>--run<\/string><\/array>/)
  assert.match(plist, /<key>AssociatedBundleIdentifiers<\/key><string>ai\.languid\.app<\/string>/)
})

test('the app draws the snail from SNAIL in web.ts', () => {
  const paths = snailPaths(path.resolve(import.meta.dirname, '..'))
  assert.equal(paths.length, 3)
  assert.ok(paths.every((d) => /^M[\d. LHQC]+$/.test(d)))
  assert.match(infoPlist('1.0.0', paths, 'abc'), /<key>CFBundleName<\/key><string>Languid<\/string>/)
})

test('systemdUnit validates computer name, rejects newlines/control chars, and quotes paths and env (M13)', async () => {
  const { systemdUnit } = await import('../src/main.ts')

  const basic = systemdUnit({
    name: 'clipper-01',
    serviceUrl: 'https://languid.ai',
    home: '/home/me/.languid',
    execPath: '/usr/bin/node',
    cli: '/home/me/.languid/app/src/cli.ts',
    revoked: 3,
  })
  assert.match(basic, /^Description=languid runner "clipper-01" \(runs agent tools for https:\/\/languid\.ai, from \/home\/me\/\.languid\)$/m)
  assert.match(basic, /^ExecStart="\/usr\/bin\/node" "\/home\/me\/\.languid\/app\/src\/cli\.ts" computer run$/m)
  assert.match(basic, /^Environment="LANGUID_HOME=\/home\/me\/\.languid"$/m)
  assert.match(basic, /^RestartPreventExitStatus=3$/m)
  assert.doesNotMatch(basic, /^User=/m)
  assert.match(basic, /^WantedBy=default\.target$/m)

  // A system unit for a server without a login session: runs as its own user, starts at boot after the network.
  const system = systemdUnit({ name: 'db-2', serviceUrl: 'https://languid.ai', home: '/var/lib/languid/.languid', execPath: '/usr/bin/node', cli: '/opt/languid/app/src/cli.ts', revoked: 3, user: 'languid' })
  assert.match(system, /^User=languid$/m)
  assert.match(system, /^WorkingDirectory=~$/m)
  assert.match(system, /^After=network-online\.target$/m)
  assert.match(system, /^WantedBy=multi-user\.target$/m)
  assert.throws(() => systemdUnit({ name: 'x', serviceUrl: 'https://languid.ai', home: '/h', execPath: '/n', cli: '/c', user: 'root\nExecStartPre=/bin/evil' }), /invalid user/)

  // Paths with spaces, quotes, backslashes, % specifiers, and $ env expansion are safely escaped.
  const quoted = systemdUnit({
    name: 'box',
    serviceUrl: 'https://languid.ai/a%20b',
    home: '/home/me/a "b" \\ %h $HOME',
    execPath: '/opt/my "node"/$bin/node',
    cli: '/opt/a\\b/100%/$dir/src/cli.ts',
  })
  assert.match(quoted, /^Description=languid runner "box" \(runs agent tools for https:\/\/languid\.ai\/a%%20b, from \/home\/me\/a "b" \\ %%h \$HOME\)$/m)
  assert.match(quoted, /^ExecStart="\/opt\/my \\"node\\"\/\$\$bin\/node" "\/opt\/a\\\\b\/100%%\/\$\$dir\/src\/cli\.ts" computer run$/m)
  assert.match(quoted, /^Environment="LANGUID_HOME=\/home\/me\/a \\"b\\" \\\\ %%h \$HOME"$/m)

  // Invalid computer names (including directive injection attempts) are rejected.
  for (const badName of ['', '-bad', 'BadUpper', 'a_b', 'a b', 'a'.repeat(41), 'box\nExecStartPre=/bin/sh -c id', 'box\r\nExecStartPre=/bin/id']) {
    assert.throws(
      () => systemdUnit({ name: badName, serviceUrl: 'https://languid.ai', home: '/h', execPath: '/node', cli: '/cli.ts' }),
      /invalid computer name/,
      `expected rejection for name ${JSON.stringify(badName)}`,
    )
  }

  // Newlines and control characters are rejected in every interpolated field.
  for (const [field, overrides] of [
    ['serviceUrl', { serviceUrl: 'https://languid.ai\nExecStartPre=/bin/evil' }],
    ['serviceUrl CR', { serviceUrl: 'https://languid.ai\rfoo' }],
    ['home', { home: '/home/me\nExecStartPre=/bin/evil' }],
    ['home NUL', { home: '/home/me\0bad' }],
    ['execPath', { execPath: '/usr/bin/node\nExecStartPre=/bin/evil' }],
    ['cli', { cli: '/app/src/cli.ts\nExecStartPre=/bin/evil' }],
  ] as const) {
    assert.throws(
      () => systemdUnit({ name: 'box', serviceUrl: 'https://languid.ai', home: '/h', execPath: '/node', cli: '/cli.ts', ...overrides }),
      /newlines or control characters/,
      `expected rejection for ${field}`,
    )
  }
})
