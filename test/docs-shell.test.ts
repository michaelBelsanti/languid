// The docs shell (design "Classic", 2026-12-05): the mark once, Previous and Next in the sidebar's order (no tabs since the same day),
// the sections at the right, and a search index that covers every page.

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

test('the foot links the previous and next pages in the one sidebar order', () => {
  const computers = page('computers')
  assert.match(computers, /<a class="prev" href="\/docs\/import-letta" rel="prev">Bring an agent from Letta<\/a>/)
  assert.match(computers, /<a class="next" href="\/docs\/claude-code" rel="next">Next: Claude Code<\/a>/)
  const first = page('')
  assert.doesNotMatch(first, /rel="prev"/)
  assert.match(first, /rel="next">Next: Quick start</)
  // Languid Analytics follows the Languid pages; its Overview goes by the section's name in the foot.
  assert.match(page('server-commands'), /<a class="next" href="\/docs\/analytics" rel="next">Next: Languid Analytics<\/a>/)
  assert.match(page('analytics'), /<a class="prev" href="\/docs\/server-commands" rel="prev">Server commands<\/a>/)
  assert.doesNotMatch(page(DOC_PAGES[DOC_PAGES.length - 1].slug), /rel="next"/)
})

test('the sidebar lists every page in one tree, with no tabs', () => {
  for (const slug of ['', 'analytics-api']) {
    const body = page(slug)
    assert.doesNotMatch(body, /docs-tabs/)
    for (const p of DOC_PAGES) assert.ok(body.includes(`<a href="${p.slug ? `/docs/${p.slug}` : '/docs'}" title=`), `${slug} lists ${p.slug}`)
    assert.ok(body.indexOf('>Languid Analytics</p>') > body.indexOf('>Developers</p>'))
  }
})

test('a page lists its sections at the right, and a one-section page has none', () => {
  const computers = page('computers')
  assert.match(computers, /<aside class="docs-rail" aria-label="On this page">.*<a href="#connect-this-computer" data-toc>Connect this computer<\/a>/)
  assert.match(computers, /<details class="docs-otp">/)
  const one = DOC_PAGES.find((p) => (String(docsPage(p, ORIGIN).body).match(/<h2 /g) ?? []).length < 2)
  if (one) assert.doesNotMatch(String(docsPage(one, ORIGIN).body), /docs-rail|docs-otp/)
})

test('the bar names where you are, links the Markdown, and leads into the app', () => {
  const body = page('computers')
  assert.match(body, /<p class="docs-crumb"><span>Computers and tools<\/span><span class="sl" aria-hidden="true">\/<\/span><b>Computers<\/b><\/p>/)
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
