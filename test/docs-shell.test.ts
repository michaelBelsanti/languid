// The docs shell (design "Classic", 2026-12-05): the mark once, Languid and Analytics tabs across
// the top bar, Previous and Next in the active tab's order, the sections at the right, and a search
// index that covers every page.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DOC_PAGES, docsPage, docsSearchJson, type DocsSearchIndex } from '../src/docs.ts'

const ORIGIN = 'https://languid.test'
const page = (slug: string) => String(docsPage(DOC_PAGES.find((p) => p.slug === slug)!, ORIGIN).body)

test('the snail appears exactly once on a docs page', () => {
  for (const p of DOC_PAGES) {
    const body = String(docsPage(p, ORIGIN, { signedIn: true }).body)
    assert.equal(body.match(/<svg class="logo"/g)?.length, 1, p.slug || 'index')
  }
})

test('the foot links the previous and next pages within the active tab', () => {
  const computers = page('computers')
  assert.match(computers, /<a class="prev" href="\/docs\/import-letta" rel="prev">Bring an agent from Letta<\/a>/)
  assert.match(computers, /<a class="next" href="\/docs\/claude-code" rel="next">Next: Claude Code<\/a>/)
  const first = page('')
  assert.doesNotMatch(first, /rel="prev"/)
  assert.match(first, /rel="next">Next: Quick start</)
  // Languid and Analytics are separate sequences: Server commands has nothing after it, and Analytics Overview nothing before.
  assert.doesNotMatch(page('server-commands'), /rel="next"/)
  assert.doesNotMatch(page('analytics'), /rel="prev"/)
  assert.match(page('analytics'), /<a class="next" href="\/docs\/analytics-quickstart" rel="next">Next: Quick start<\/a>/)
  assert.doesNotMatch(page(DOC_PAGES[DOC_PAGES.length - 1].slug), /rel="next"/)
})

test('the sidebar switches between Languid and Analytics, and lists only the current product\'s pages', () => {
  const main = page('')
  assert.match(main, /<aside class="docs-panel" id="docs-panel" aria-label="Docs"><nav class="docs-prods" aria-label="Products"><a href="\/docs" aria-current="page">Languid<\/a><a href="\/docs\/analytics">Analytics<\/a><\/nav>/)
  for (const p of DOC_PAGES) {
    const link = `<a href="${p.slug ? `/docs/${p.slug}` : '/docs'}" title=`
    assert.equal(main.includes(link), p.tab === undefined, `main tab ${p.tab ? 'omits' : 'lists'} ${p.slug}`)
  }
  const analytics = page('analytics-api')
  assert.match(analytics, /<aside class="docs-panel" id="docs-panel" aria-label="Docs"><nav class="docs-prods" aria-label="Products"><a href="\/docs">Languid<\/a><a href="\/docs\/analytics" aria-current="page">Analytics<\/a><\/nav>/)
  for (const p of DOC_PAGES) {
    const link = `<a href="${p.slug ? `/docs/${p.slug}` : '/docs'}" title=`
    assert.equal(analytics.includes(link), p.tab === 'analytics', `analytics tab ${p.tab === 'analytics' ? 'lists' : 'omits'} ${p.slug}`)
  }
})

test('a page lists its sections at the right, and a one-section page has none', () => {
  const computers = page('computers')
  assert.match(computers, /<aside class="docs-rail" aria-label="On this page">.*<a href="#connect-this-computer" data-toc>Connect this computer<\/a>/)
  assert.match(computers, /<details class="docs-otp">/)
  const one = DOC_PAGES.find((p) => (String(docsPage(p, ORIGIN).body).match(/<h2 /g) ?? []).length < 2)
  if (one) {
    const body = String(docsPage(one, ORIGIN).body)
    assert.doesNotMatch(body, /docs-otp|On this page/)
    assert.match(body, /<div class="docs-rail" aria-hidden="true"><\/div>/)
  }
})

test('the bar links the Markdown and leads into the app; the kicker names the section', () => {
  const body = page('computers')
  assert.doesNotMatch(body, /docs-tabs|docs-crumb/)
  assert.match(body, /<p class="docs-kicker">Computers and tools<\/p>/)
  assert.match(body, /<a class="docs-md" href="\/docs\/computers\.md">Markdown<\/a>/)
  assert.match(body, /<nav class="docs-nav" aria-label="Account"><a href="\/#sign-in">Sign in<\/a><\/nav>/)
  assert.match(String(docsPage(DOC_PAGES[0], ORIGIN, { signedIn: true }).body), /<nav class="docs-nav" aria-label="Account"><a href="\/">Open app<\/a><\/nav>/)
})

test('search.json lists every docs page, their headings and the languid commands', () => {
  const index = JSON.parse(docsSearchJson(ORIGIN)) as DocsSearchIndex
  assert.deepEqual(index.pages.map((p) => p.href), DOC_PAGES.map((p) => (p.slug ? `/docs/${p.slug}` : '/docs')))
  assert.ok(index.sections.some((s) => s.href === '/docs/computers#connect-this-computer' && s.title === 'Connect this computer' && s.page === 'Computers'))
  assert.ok(index.commands.some((c) => c.command === 'languid computer setup'))
  assert.ok(index.commands.every((c) => c.command.startsWith('languid ')))
  assert.equal(new Set(index.commands.map((c) => c.command)).size, index.commands.length)
  // Headings come out as text, not HTML.
  assert.ok(index.sections.every((s) => !/&amp;|&lt;|&#39;/.test(s.title)))
})
