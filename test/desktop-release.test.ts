import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { desktopRelease, isDesktopFile, readDesktopBuild } from '../src/desktop-release.ts'

function folder(t: { after: (f: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-desktop-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const publish = (dir: string, platform: string, version: string, suffix: string, extra: Record<string, unknown> = {}) => {
  const file = `languid-desktop-${version}-${suffix}`
  fs.writeFileSync(path.join(dir, file), 'build')
  fs.writeFileSync(path.join(dir, `${platform}.json`), JSON.stringify({ version, file, sha256: 'a'.repeat(64), publishedAt: '2026-12-13T00:00:00Z', ...extra }))
}

test('each platform reports its own current build, and only a newer one is offered as an update', (t) => {
  const dir = folder(t)
  publish(dir, 'windows', '0.0.3', 'windows-x86_64.zip')
  publish(dir, 'linux', '0.0.2', 'linux-x86_64.tar.gz')
  const all = desktopRelease({}, dir)
  assert.deepEqual(Object.keys(all.platforms).sort(), ['linux', 'windows'])
  assert.equal(all.platforms.windows?.url, '/desktop/files/languid-desktop-0.0.3-windows-x86_64.zip')
  assert.equal(all.platforms.windows?.size, 5)
  assert.equal(all.update, null)

  const old = desktopRelease({ platform: 'windows', version: '0.0.2' }, dir)
  assert.equal(old.update?.version, '0.0.3')
  assert.equal(old.update?.label, 'Update to 0.0.3')
  assert.equal(desktopRelease({ platform: 'windows', version: '0.0.3' }, dir).update, null)
  assert.equal(desktopRelease({ platform: 'windows', version: '0.1.0' }, dir).update, null)
  assert.equal(desktopRelease({ platform: 'macos', version: '0.0.1' }, dir).update, null)
  assert.equal(desktopRelease({ platform: 'beos', version: '0.0.1' }, dir).update, null)
})

test('a manifest that names another file, or a file that is missing, is not a build', (t) => {
  const dir = folder(t)
  publish(dir, 'windows', '0.0.2', 'linux-x86_64.tar.gz')
  assert.equal(readDesktopBuild('windows', dir), null)
  fs.writeFileSync(path.join(dir, 'linux.json'), JSON.stringify({ version: '0.0.9', file: 'languid-desktop-0.0.9-linux-x86_64.tar.gz', sha256: 'a'.repeat(64) }))
  assert.equal(readDesktopBuild('linux', dir), null)
  publish(dir, 'macos', '0.0.2', 'macos-arm64.zip', { file: '../../secrets' })
  assert.equal(readDesktopBuild('macos', dir), null)
})

test('only desktop build names are served', () => {
  assert.ok(isDesktopFile('languid-desktop-0.0.2-windows-x86_64.zip'))
  assert.ok(isDesktopFile('languid-desktop-1.20.3-linux-x86_64.tar.gz'))
  for (const bad of ['windows.json', '../languid.apk', 'languid-desktop-0.0.2-windows-x86_64.zip/..', 'languid-desktop-01.0.2-macos-arm64.zip']) assert.equal(isDesktopFile(bad), false, bad)
})
