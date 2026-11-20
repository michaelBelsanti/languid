import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { renderClientInstaller } from '../src/client-release.ts'

const template = fs.readFileSync(new URL('../scripts/install.sh', import.meta.url), 'utf8')
test('Unix installer verifies archives, records version, locks, and restores failed updates', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-install-'))
  try {
    const home = path.join(dir, "owner's home"), bin = path.join(home, 'bin'), app = path.join(home, 'app'), mocks = path.join(dir, 'mocks'), source = path.join(dir, 'source', 'package'), archive = path.join(dir, 'release.tgz')
    fs.mkdirSync(path.join(source, 'src'), { recursive: true }); fs.mkdirSync(mocks); fs.mkdirSync(home)
    fs.writeFileSync(path.join(source, 'src/cli.ts'), "console.log('fixture client')\n")
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.20.0' }))
    assert.equal(spawnSync('tar', ['-czf', archive, '-C', path.dirname(source), 'package']).status, 0)
    for (const [name, script] of Object.entries({
      curl: '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then cp "$FIXTURE_ARCHIVE" "$2"; exit; fi; shift; done\nexit 1\n',
      npx: '#!/bin/sh\nexit "${TEST_DEPS_EXIT:-0}"\n',
      systemctl: '#!/bin/sh\nexit 0\n', pkill: '#!/bin/sh\nexit 1\n', uname: '#!/bin/sh\necho Linux\n',
    })) fs.writeFileSync(path.join(mocks, name), script, { mode: 0o755 })
    const release = { version: '1.2.3', revision: 'a'.repeat(40), sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), tarball: 'https://example.test/archive/' + 'a'.repeat(40) }
    const script = path.join(dir, 'install.sh')
    fs.writeFileSync(script, renderClientInstaller(template, 'https://example.test', release))
    const env = { ...process.env, PATH: `${mocks}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: home, LANGUID_APP_DIR: app, LANGUID_BIN_DIR: bin, LANGUID_NO_LOGIN: '1', FIXTURE_ARCHIVE: archive }
    const run = (extra = {}) => spawnSync('/bin/sh', [script], { env: { ...env, ...extra }, encoding: 'utf8' })
    const first = run(); assert.equal(first.status, 0, first.stderr)
    const metadata = JSON.parse(fs.readFileSync(path.join(app, 'client-install.json'), 'utf8'))
    assert.equal(metadata.version, release.version); assert.equal(metadata.sha256, release.sha256); assert.equal(metadata.binDir, bin)
    assert.equal(spawnSync('/bin/sh', [path.join(bin, 'languid')], { encoding: 'utf8' }).stdout.trim(), 'fixture client')
    fs.writeFileSync(path.join(app, 'keep'), 'old install')
    const badHash = run({ LANGUID_RELEASE_SHA256: '0'.repeat(64) }); assert.notEqual(badHash.status, 0); assert.match(badHash.stderr, /checksum mismatch/); assert.ok(fs.existsSync(path.join(app, 'keep')))
    const failedDeps = run({ TEST_DEPS_EXIT: '1' }); assert.notEqual(failedDeps.status, 0); assert.match(failedDeps.stderr, /restoring/); assert.equal(fs.readFileSync(path.join(app, 'keep'), 'utf8'), 'old install')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app, 'client-install.json'), 'utf8')), metadata)
    fs.mkdirSync(app + '.install.lock'); const locked = run(); assert.notEqual(locked.status, 0); assert.match(locked.stderr, /another installer/); fs.rmdirSync(app + '.install.lock')
    const update = run(); assert.equal(update.status, 0, update.stderr); assert.ok(!fs.existsSync(path.join(app, 'keep')))
    assert.ok(!fs.existsSync(app + '.install.lock'))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
test('Windows installer verifies before extraction and records the same installation fields', () => {
  const ps1 = renderClientInstaller(fs.readFileSync(new URL('../scripts/install.ps1', import.meta.url), 'utf8'), 'https://example.test', { version: '1.2.3', revision: 'a'.repeat(40), sha256: 'b'.repeat(64), tarball: 'https://example.test/archive/' + 'a'.repeat(40) })
  assert.ok(ps1.indexOf('Get-FileHash') < ps1.indexOf('& tar -xzf'))
  assert.match(ps1, /client-install\.json/); assert.match(ps1, /\$Swapped -and -not \$Committed/)
  assert.doesNotMatch(ps1, /@(VERSION|SHA256|REVISION|SERVICE|TARBALL)@/)
})
