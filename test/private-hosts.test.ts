// LANGUID_PRIVATE_HOSTS (src/private-hosts.ts): which private and tailnet hosts a self-hosted install may reach,
// and that every SSRF check reads it while the hosted service (no setting, or FLY_APP_NAME) refuses as before.

import assert from 'node:assert/strict'
import dns from 'node:dns'
import { afterEach, mock, test } from 'node:test'
import { checkMcpUrl, UnsafeUrl } from '../src/mcp-net.ts'
import { checkUrl, guardedLookup, UnsafeAddress } from '../src/net-guard.ts'
import { allowsAddress, allowsHost, allowsResolved, parsePrivateHosts, privateHosts } from '../src/private-hosts.ts'
import { servicesSummary } from '../src/services-summary.ts'
import { fetchableUrl, FetchError } from '../src/web-search.ts'
import { normalizeBaseUrl, EndpointError } from '../src/custom-endpoints.ts'

const VARS = ['FLY_APP_NAME', 'LANGUID_PRIVATE_HOSTS', 'LANGUID_SELFHOST'] as const
const saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]))
function env(vars: Partial<Record<(typeof VARS)[number], string>>) {
  for (const v of VARS) {
    if (vars[v] === undefined) delete process.env[v]
    else process.env[v] = vars[v]
  }
}
afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v]
    else process.env[v] = saved[v]
  }
})

/** Resolve a name through guardedLookup with DNS answering `addresses`. */
function lookup(hostname: string, addresses: string[]): Promise<string> {
  const m = mock.method(dns, 'lookup', (_h: string, _o: unknown, cb: (e: Error | null, l: { address: string; family: number }[]) => void) =>
    process.nextTick(() => cb(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))),
  )
  return new Promise<string>((resolve, reject) => {
    guardedLookup()(hostname, { all: false }, (err, address) => (err ? reject(err) : resolve(address as string)))
  }).finally(() => m.mock.restore())
}

test('patterns: exact names, *.suffix, CIDRs (v4 and v6), single addresses', () => {
  const p = parsePrivateHosts('nas.local, *.home.arpa, 192.168.1.0/24, fd00::/8, 10.0.0.7, [fe80::1]')
  assert.ok(allowsHost('nas.local', p))
  assert.ok(allowsHost('NAS.local.', p))
  assert.ok(!allowsHost('other.local', p))
  assert.ok(allowsHost('printer.home.arpa', p))
  assert.ok(allowsHost('a.b.home.arpa', p))
  assert.ok(!allowsHost('home.arpa', p), '*.x does not match x itself')
  assert.ok(allowsAddress('192.168.1.40', p))
  assert.ok(!allowsAddress('192.168.2.40', p))
  assert.ok(allowsAddress('::ffff:192.168.1.40', p), 'IPv4-mapped IPv6 counts as its IPv4 address')
  assert.ok(allowsAddress('fd12::5', p))
  assert.ok(allowsHost('[fd12::5]', p))
  assert.ok(allowsAddress('10.0.0.7', p))
  assert.ok(!allowsAddress('10.0.0.8', p))
  assert.ok(allowsAddress('fe80::1', p))
  assert.ok(!allowsAddress('169.254.169.254', p))
  assert.throws(() => parsePrivateHosts('10.0.0.0/40'), /not an address range/)
  assert.throws(() => parsePrivateHosts('http://nas'), /can't read/)
})

test('* allows every private address and local name, metadata included', () => {
  const p = parsePrivateHosts('*')
  assert.ok(allowsHost('anything.internal', p))
  assert.ok(allowsAddress('169.254.169.254', p))
})

test('resolved addresses: allowed by name, or every private one by range', () => {
  const p = parsePrivateHosts('*.ts.net,100.64.0.0/10')
  assert.ok(allowsResolved('desk.tail1.ts.net', ['10.1.1.1'], p), 'an allowed name may resolve anywhere')
  assert.ok(allowsResolved('nas.example.com', ['100.100.1.2'], p))
  assert.ok(!allowsResolved('nas.example.com', ['100.100.1.2', '10.0.0.1'], p), 'one private address outside the ranges refuses')
  assert.ok(allowsResolved('example.com', [], p))
})

test('hosted: no setting refuses *.ts.net and 100.x everywhere', () => {
  env({})
  assert.equal(privateHosts().summary, 'none')
  assert.throws(() => checkMcpUrl('https://nas.tail1.ts.net/mcp'), (e: Error) => e instanceof UnsafeUrl && /local name; run a local server through a computer instead/.test(e.message))
  assert.throws(() => checkMcpUrl('https://100.100.1.2/mcp'), (e: Error) => e instanceof UnsafeUrl && e.message === '100.100.1.2 is a private address')
  assert.throws(() => checkMcpUrl('http://nas.tail1.ts.net/mcp'), /only https/)
  assert.throws(() => fetchableUrl('http://100.100.1.2/'), FetchError)
  assert.throws(() => checkUrl(new URL('https://100.100.1.2/')), (e: Error) => e instanceof UnsafeAddress && !/LANGUID_PRIVATE_HOSTS/.test(e.message))
  assert.throws(() => normalizeBaseUrl('https://gpu.tail1.ts.net'), (e: Error) => e instanceof EndpointError && /can’t reach that address/.test(e.message))
  assert.ok(!servicesSummary({}).includes('private hosts'))
})

test('hosted: FLY_APP_NAME ignores LANGUID_PRIVATE_HOSTS=* and LANGUID_SELFHOST', async () => {
  env({ FLY_APP_NAME: 'languid-nimbus', LANGUID_PRIVATE_HOSTS: '*', LANGUID_SELFHOST: '1' })
  const errors = mock.method(console, 'error', () => undefined)
  try {
    assert.ok(!allowsHost('nas.tail1.ts.net'))
    assert.ok(!allowsAddress('100.100.1.2'))
    assert.throws(() => checkMcpUrl('https://nas.tail1.ts.net/mcp'), /run a local server through a computer instead/)
    assert.throws(() => checkMcpUrl('https://100.100.1.2/mcp'), UnsafeUrl)
    assert.throws(() => fetchableUrl('http://169.254.169.254/'), FetchError)
    assert.throws(() => checkUrl(new URL('https://10.0.0.1/')), UnsafeAddress)
    await assert.rejects(lookup('nas.tail1.ts.net', ['100.100.1.2']), UnsafeAddress)
    assert.ok(!servicesSummary({ FLY_APP_NAME: 'x', LANGUID_PRIVATE_HOSTS: '*' }).includes('private hosts'))
  } finally {
    errors.mock.restore()
  }
})

test('self-host default: the tailnet, nothing else', async () => {
  env({ LANGUID_SELFHOST: '1' })
  assert.equal(checkMcpUrl('https://nas.tail1.ts.net/mcp').hostname, 'nas.tail1.ts.net')
  assert.equal(checkMcpUrl('http://nas.tail1.ts.net:8080/mcp').protocol, 'http:', 'an allowed host may use http')
  assert.equal(checkMcpUrl('http://100.100.1.2/mcp').hostname, '100.100.1.2')
  assert.equal(normalizeBaseUrl('http://gpu.tail1.ts.net:8000/v1'), 'http://gpu.tail1.ts.net:8000')
  assert.equal(fetchableUrl('http://100.100.1.2/status').hostname, '100.100.1.2')
  assert.doesNotThrow(() => checkUrl(new URL('https://[fd7a:115c:a1e0::1]/')))
  assert.equal(await lookup('nas.tail1.ts.net', ['100.100.1.2']), '100.100.1.2')
  assert.equal(await lookup('nas.example.com', ['100.100.1.2']), '100.100.1.2', 'a public name pointing into the tailnet')
  // Outside the tailnet: refused, naming the setting.
  assert.throws(() => checkMcpUrl('https://nas.local/mcp'), /nas\.local is a local name; add nas\.local to LANGUID_PRIVATE_HOSTS to allow it/)
  assert.throws(() => normalizeBaseUrl('http://192.168.1.5:11434'), /Languid can’t reach that address: only https:\/\/ servers can be added here; add 192\.168\.1\.5 to LANGUID_PRIVATE_HOSTS/)
  assert.throws(() => fetchableUrl('http://169.254.169.254/'), /Add 169\.254\.169\.254 to LANGUID_PRIVATE_HOSTS to allow it/)
  await assert.rejects(lookup('evil.example.com', ['10.0.0.1']), /resolves to a private address\. Add evil\.example\.com to LANGUID_PRIVATE_HOSTS/)
  assert.match(servicesSummary({ LANGUID_SELFHOST: '1' }), /private hosts: your tailnet/)
})

test('self-host: an explicit setting replaces the tailnet default; none turns it off', async () => {
  env({ LANGUID_SELFHOST: '1', LANGUID_PRIVATE_HOSTS: 'nas.local,192.168.1.0/24' })
  assert.equal(checkMcpUrl('http://nas.local/mcp').hostname, 'nas.local')
  assert.equal(await lookup('nas.local', ['192.168.1.9']), '192.168.1.9')
  assert.throws(() => checkMcpUrl('https://nas.tail1.ts.net/mcp'), UnsafeUrl)
  assert.match(servicesSummary({ LANGUID_SELFHOST: '1', LANGUID_PRIVATE_HOSTS: 'nas.local,192.168.1.0/24' }), /private hosts: nas\.local,192\.168\.1\.0\/24/)
  env({ LANGUID_SELFHOST: '1', LANGUID_PRIVATE_HOSTS: 'none' })
  assert.throws(() => checkMcpUrl('https://nas.tail1.ts.net/mcp'), /add nas\.tail1\.ts\.net to LANGUID_PRIVATE_HOSTS/)
  await assert.rejects(lookup('nas.tail1.ts.net', ['100.100.1.2']), UnsafeAddress)
  assert.match(servicesSummary({ LANGUID_SELFHOST: '1', LANGUID_PRIVATE_HOSTS: 'none' }), /private hosts: none/)
})

test('self-host *: everything private, but never Languid itself or credentials in the URL', () => {
  env({ LANGUID_SELFHOST: '1', LANGUID_PRIVATE_HOSTS: '*' })
  assert.equal(checkMcpUrl('http://localhost:3000/mcp').hostname, 'localhost')
  assert.equal(fetchableUrl('http://metadata.google.internal/').hostname, 'metadata.google.internal')
  assert.throws(() => checkMcpUrl('http://localhost:2590/mcp', { selfOrigins: ['http://localhost:2590'] }), /Languid itself/)
  assert.throws(() => checkMcpUrl('http://u:p@nas.local/mcp'), /user name and password/)
})
