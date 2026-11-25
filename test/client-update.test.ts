import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { parseClientRelease, newerVersion, releaseUrl, renderClientInstaller, publishedClientRelease } from '../src/client-release.ts'
import { installedClient, clientUpdateNotice, clientUpdateCommand } from '../src/client-update.ts'

const release = { version: '1.2.3', revision: 'a'.repeat(40), sha256: 'b'.repeat(64), tarball: 'https://example.test/archive/' + 'a'.repeat(40) }
test('stable releases validate strict versions, full revisions/checksums and safe URLs', () => {
  assert.equal(parseClientRelease(release).version, '1.2.3')
  for (const patch of [{ version: 'main' }, { version: '1.0.0-beta' }, { revision: 'main' }, { revision: 'a'.repeat(12) }, { sha256: '' }]) assert.throws(() => parseClientRelease({ ...release, ...patch }))
  assert.ok(newerVersion('1.10.0', '1.9.9')); assert.ok(!newerVersion('1.2.3', '1.2.3')); assert.ok(!newerVersion('0.9.0', '1.0.0'))
  for (const url of ['http://public.example', 'https://user:password@example.test', 'https://example.test/$(id)', "https://example.test/'x", 'https://example.test/#fragment']) assert.throws(() => releaseUrl(url))
  assert.equal(releaseUrl('http://127.0.0.1:1234/'), 'http://127.0.0.1:1234')
  const rendered = renderClientInstaller('@VERSION@ @REVISION@ @SHA256@ @TARBALL@ @SERVICE@', 'https://example.test', release)
  assert.ok(rendered.includes(release.revision)); assert.doesNotMatch(rendered, /@[A-Z]+@/)
  assert.ok(publishedClientRelease()?.tarball.endsWith(`/archive/${publishedClientRelease()!.revision}.tar.gz`), 'explicit .tar.gz: a bare /archive/<rev> is a zip for Windows'); assert.ok(!publishedClientRelease()?.tarball.endsWith('/main'))
})
test('the service image includes its published client release manifest', () => {
  const allowlist = fs.readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8')
  const dockerfile = fs.readFileSync(new URL('../deploy/fly/Dockerfile', import.meta.url), 'utf8')
  assert.match(allowlist, /^!client-release\.json$/m)
  assert.match(dockerfile, /^COPY client-release\.json \.\/$/m)
  assert.ok(publishedClientRelease(), 'the committed manifest is valid')
})
test('notices only check once a day and never install; checks/refusals leave files untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-update-')), root = path.join(dir, 'app'), cache = path.join(dir, 'cache')
  let calls = 0
  const server = createServer((req, res) => { calls++; assert.equal(req.url, '/client-release.json'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(release)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const service = `http://127.0.0.1:${(server.address() as any).port}`
  try {
    fs.mkdirSync(root)
    const metadata = { ...release, version: '1.0.0', service, binDir: path.join(dir, 'bin') }
    fs.writeFileSync(path.join(root, 'client-install.json'), '\uFEFF' + JSON.stringify(metadata))
    assert.equal(installedClient(root)?.version, '1.0.0')
    assert.match((await clientUpdateNotice(cache, root))!, /1\.2\.3.*languid update/)
    assert.match((await clientUpdateNotice(cache, root))!, /available/); assert.equal(calls, 1)
    assert.equal(await clientUpdateCommand(['--check'], root), 0); assert.equal(calls, 2)
    assert.equal(installedClient(root)?.version, '1.0.0', 'checks do not install')
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: ../developer')
    assert.equal(installedClient(root), undefined)
    assert.equal(await clientUpdateCommand([], root), 1); assert.equal(calls, 2, 'developer updates are refused before network access')
    assert.equal(await clientUpdateCommand(['--force'], root), 1)
    fs.rmSync(path.join(root, '.git')); fs.rmSync(path.join(root, 'client-install.json'))
    assert.equal(await clientUpdateNotice(cache, root), undefined, 'legacy installs never auto-check')
    assert.equal(await clientUpdateCommand([], root), 1, 'unmanaged installs cannot be overwritten')
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); fs.rmSync(dir, { recursive: true, force: true }) }
})
