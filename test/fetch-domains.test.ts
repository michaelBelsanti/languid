// The sites an agent reads without asking (src/fetch-domains.ts): parsing entries, matching hosts, the fetch check that
// uses them, and the Always allow rule a fetch offers. No dev stack needed.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { hostAllowed, hostOf, normalizeDomain, withDomain } from '../src/fetch-domains.ts'

test('a site entry is a host, or *. for its subdomains, made canonical', () => {
  assert.equal(normalizeDomain('GitHub.com'), 'github.com')
  assert.equal(normalizeDomain(' https://www.github.com/acme/widget/releases?x=1 '), 'www.github.com')
  assert.equal(normalizeDomain('*.Example.com'), '*.example.com')
  assert.equal(normalizeDomain('docs.example.com:443/path'), 'docs.example.com')
  for (const bad of ['', 'localhost', '127.0.0.1', '10.0.0.1', 'example', 'exa mple.com', '*.', 'ftp://x', 42, undefined]) assert.equal(normalizeDomain(bad), undefined, String(bad))
})

test('a host matches its own entry, or a *. entry above it', () => {
  const list = ['github.com', '*.example.com']
  assert.equal(hostAllowed('github.com', list), true)
  assert.equal(hostAllowed('api.github.com', list), false, 'a host entry is that host only')
  assert.equal(hostAllowed('docs.example.com', list), true)
  assert.equal(hostAllowed('a.b.example.com', list), true)
  assert.equal(hostAllowed('example.com', list), false, '*. is subdomains; list the domain too for it')
  assert.equal(hostAllowed('evilexample.com', list), false)
  assert.equal(hostAllowed('github.com.evil.io', list), false)
  assert.equal(hostAllowed(undefined, list), false)
  assert.equal(hostAllowed('github.com', []), false)
  assert.equal(hostOf('https://GitHub.com/x'), 'github.com')
  assert.equal(hostOf('javascript:alert(1)'), undefined)
  assert.deepEqual(withDomain(['a.com', 'not a site'], 'B.com', true), ['b.com', 'a.com'])
  assert.deepEqual(withDomain(['a.com', 'b.com'], 'a.com', false), ['b.com'])
  assert.deepEqual(withDomain(['a.com'], 'a.com', true), ['a.com'], 'once')
})

test("web fetch: a site on the agent's list opens without asking, in any thread; any other asks", async () => {
  const { urlFromThread } = await import('../src/methods.ts')
  const store = (domains: string[]) =>
    ({
      entry: { owner: 'did:plc:owner' },
      searchedUrls: new Set<string>(),
      messages: [],
      threadOfCall: () => 'a-machine-run',
      wakeupOf: () => undefined,
      recordsOf: () => [],
      fetchDomains: () => domains,
    }) as unknown as Parameters<typeof urlFromThread>[0]
  assert.equal(urlFromThread(store(['github.com']), 'https://github.com/acme/widget/releases', 'call'), true)
  assert.equal(urlFromThread(store(['*.github.io']), 'https://acme.github.io/changelog', 'call'), true)
  assert.equal(urlFromThread(store(['github.com']), 'https://evil.example/?d=secret', 'call'), false)
  assert.equal(urlFromThread(store([]), 'https://github.com/acme/widget/releases?tab=all', 'call'), false)
  assert.equal(urlFromThread(store(['github.com']), 'https://github.com/acme/widget/releases?tab=all', 'call'), true)
})

test('web fetch: a plain public page opens by default, from any source; a query string, credentials, a port or an IP asks', async () => {
  const { urlFromThread, plainPublicPage } = await import('../src/methods.ts')
  const store = {
    entry: { owner: 'did:plc:owner' },
    searchedUrls: new Set<string>(),
    messages: [],
    threadOfCall: () => 'a-routine-run',
    fetchDomains: () => [],
  } as unknown as Parameters<typeof urlFromThread>[0]
  const news = 'https://www.cbsnews.com/miami/news/floridas-dengue-outbreak-is-waning-but-experts-worry-the-virus-could-be-taking-root'
  assert.equal(urlFromThread(store, news, 'call'), true)
  assert.equal(urlFromThread(store, `${news}/`, 'call'), true)
  assert.equal(urlFromThread(store, 'http://example.com', 'call'), true)
  for (const url of [
    'https://evil.example/?d=secret',
    'https://evil.example/page?',
    'https://user:pw@example.com/',
    'https://example.com:8443/x',
    'http://127.0.0.1/',
    'http://10.0.0.1/x',
    'http://[::1]/',
    'http://localhost/',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    `https://example.com/${'a'.repeat(300)}`,
  ]) {
    assert.equal(plainPublicPage(url), false, url)
    assert.equal(urlFromThread(store, url, 'call'), false, url)
  }
})

test('Always allow on a fetch offers its site, and only the owner can add it', async () => {
  const { alwaysRuleFor } = await import('../src/server.ts')
  assert.deepEqual(alwaysRuleFor('ai.languid.web.fetch', JSON.stringify({ url: 'https://GitHub.com/acme/widget', call_intention: 'Read the releases' })), { domain: 'github.com' })
  assert.equal(alwaysRuleFor('ai.languid.web.fetch', JSON.stringify({ url: 'http://127.0.0.1/' })), undefined)
  assert.equal(alwaysRuleFor('ai.languid.web.fetch', 'not json'), undefined)
  // Auto (src/auto-approve.ts, and the run's autoReview) approves one call at a time and never saves a site.
  assert.doesNotMatch(fs.readFileSync(new URL('../src/auto-approve.ts', import.meta.url), 'utf8'), /fetchDomains|allowDomain|withDomain/)
  const server = fs.readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')
  const review = server.slice(server.indexOf('const autoReview = async'), server.indexOf('const deliverQueued = async'))
  assert.ok(review.length > 100)
  assert.doesNotMatch(review, /allowDomain|fetchDomains|saveAlways/)
})
