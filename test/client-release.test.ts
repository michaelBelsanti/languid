import { test } from 'node:test'
import assert from 'node:assert/strict'
import { releaseUrl, renderClientInstaller, serviceUrl } from '../src/client-release.ts'

const release = { version: '1.0.0', revision: 'a'.repeat(40), sha256: 'b'.repeat(64), tarball: 'https://tangled.org/x/archive/a.tar.gz' }

test('a service on plain http is allowed only on private, loopback and Tailscale addresses', () => {
  for (const ok of ['http://192.168.1.5:2590', 'http://10.0.0.2', 'http://172.17.0.1:2599', 'http://100.101.1.2', 'http://[fd00::5]:2590', 'http://box.local:2590', 'http://nas.lan', 'http://box.tail1234.ts.net', 'https://agents.example.com'])
    assert.equal(serviceUrl(ok), ok, ok)
  for (const bad of ['http://agents.example.com', 'http://8.8.8.8', 'http://172.32.0.1', 'http://user:pw@192.168.1.5', 'http://192.168.1.5/#x', "http://192.168.1.5/'x"])
    assert.throws(() => serviceUrl(bad), bad)
  assert.throws(() => releaseUrl('http://192.168.1.5'), 'release archives and update checks still need HTTPS')
})

test('the installer names a LAN service, and its archive stays HTTPS', () => {
  const script = renderClientInstaller('SERVICE=@SERVICE@ TARBALL=@TARBALL@', 'http://192.168.1.5:2590', release)
  assert.equal(script, `SERVICE=http://192.168.1.5:2590 TARBALL=${release.tarball}`)
  assert.throws(() => renderClientInstaller('@TARBALL@', 'http://192.168.1.5:2590', { ...release, tarball: 'http://192.168.1.5/a.tgz' }))
})
