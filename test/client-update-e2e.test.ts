import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { clientUpdateCommand, installedClient } from '../src/client-update.ts'

test('explicit updater installs a verified version and preserves managed install paths', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-update-e2e-')), app = path.join(dir, "owner's app"), bin = path.join(dir, 'bin'), source = path.join(dir, 'source', 'client'), mocks = path.join(dir, 'mocks'), archive = path.join(dir, 'client.tgz')
  const originalEnv = { ...process.env }
  let announced: any
  const server = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(announced)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const service = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    for (const d of [path.join(app, 'scripts'), path.join(source, 'src'), path.join(source, 'scripts'), mocks, bin]) fs.mkdirSync(d, { recursive: true })
    for (const name of ['cli.ts', 'client-update.ts', 'client-release.ts', 'dropped.ts', 'config.ts']) fs.copyFileSync(new URL('../src/' + name, import.meta.url), path.join(source, 'src', name))
    const installer = fs.readFileSync(new URL('../scripts/install.sh', import.meta.url), 'utf8')
    fs.writeFileSync(path.join(app, 'scripts/install.sh'), installer); fs.writeFileSync(path.join(source, 'scripts/install.sh'), installer)
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ type: 'module', packageManager: 'pnpm@10.20.0' }))
    assert.equal(spawnSync('tar', ['-czf', archive, '-C', path.dirname(source), 'client']).status, 0)
    announced = { version: '1.1.0', revision: 'b'.repeat(40), sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), tarball: service + '/archive/' + 'b'.repeat(40) }
    fs.writeFileSync(path.join(app, 'client-install.json'), JSON.stringify({ ...announced, version: '1.0.0', revision: 'a'.repeat(40), service, binDir: bin }))
    fs.writeFileSync(path.join(app, 'old-file'), 'old version')
    for (const [name, body] of Object.entries({ curl: 'while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then cp "$FIXTURE_ARCHIVE" "$2"; exit; fi; shift; done; exit 1', npx: 'exit 0', systemctl: 'exit 0', pkill: 'exit 1', uname: 'echo Linux' })) fs.writeFileSync(path.join(mocks, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 })
    process.env.PATH = `${mocks}:${path.dirname(process.execPath)}:${process.env.PATH}`
    process.env.FIXTURE_ARCHIVE = archive; process.env.HOME = dir
    assert.equal(await clientUpdateCommand([], app), 0)
    assert.equal(installedClient(app)?.version, '1.1.0'); assert.equal(installedClient(app)?.binDir, bin)
    assert.ok(!fs.existsSync(path.join(app, 'old-file')))
    const version = spawnSync('/bin/sh', [path.join(bin, 'languid'), '--version'], { encoding: 'utf8' })
    assert.equal(version.status, 0, version.stderr); assert.match(version.stdout, /languid 1\.1\.0/)
    assert.equal(await clientUpdateCommand([], app), 0, 'same release is a no-op')
    announced = { ...announced, revision: 'c'.repeat(40) }
    assert.equal(await clientUpdateCommand([], app), 1, 'same version cannot silently change revision')
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key]
    Object.assign(process.env, originalEnv)
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
