// Every docs page the service serves has to be in its image, or the page is a 502 in production.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { DOC_PAGES, docsPage, renderDoc } from '../src/docs.ts'
import { TURN_MAP_HTML } from '../src/docs-turn.ts'

const root = path.resolve(import.meta.dirname, '..')

test('the service image copies every docs page file', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'deploy/fly/Dockerfile'), 'utf8')
  const ignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')
  const copied = [...dockerfile.matchAll(/^COPY\s+(\S+)\s+/gm)].map((m) => m[1].replace(/\/$/, ''))
  const kept = [...ignore.matchAll(/^!(\S+)$/gm)].map((m) => m[1].replace(/\/\*\*$/, ''))
  const covers = (list: string[], file: string) => list.some((p) => file === p || file.startsWith(`${p}/`))
  for (const page of DOC_PAGES) {
    assert.ok(covers(copied, page.file), `deploy/fly/Dockerfile doesn't COPY ${page.file}`)
    assert.ok(covers(kept, page.file), `.dockerignore doesn't keep ${page.file}`)
  }
})

test('docs renderer escapes raw HTML, preserves turn-map placeholder, and allows only safe link schemes', () => {
  const { html } = renderDoc(
    [
      '# Title',
      '',
      '<script>alert(1)</script>',
      'Inline <img src=x onerror=alert(1)> tag',
      '<!-- other comment -->',
      '',
      '<!-- turn-map -->',
      '',
      '[ok-https](https://example.com/a)',
      '[ok-http](http://example.com/b)',
      '[ok-mail](mailto:hi@example.com)',
      '[ok-path](/docs/computers)',
      '[ok-hash](#section)',
      '[bad-js](javascript:alert(1))',
      '[bad-js-upper](JAVASCRIPT:alert(1))',
      '[bad-data](data:text/html,<script>alert(1)</script>)',
      '[bad-proto](//evil.example/phish)',
    ].join('\n'),
  )
  assert.ok(!html.includes('<script>'), 'raw script tag must be escaped')
  assert.ok(html.includes('&#60;script&#62;alert(1)&#60;/script&#62;'))
  assert.ok(!html.includes('<img src=x'), 'raw img tag must be escaped')
  assert.ok(html.includes('&#60;img src=x onerror=alert(1)&#62;'))
  assert.ok(!html.includes('<!-- other comment -->'))
  assert.ok(html.includes(TURN_MAP_HTML), 'intentional turn-map placeholder renders')
  assert.ok(html.includes('<a href="https://example.com/a">ok-https</a>'))
  assert.ok(html.includes('<a href="http://example.com/b">ok-http</a>'))
  assert.ok(html.includes('<a href="mailto:hi@example.com">ok-mail</a>'))
  assert.ok(html.includes('<a href="/docs/computers">ok-path</a>'))
  assert.ok(html.includes('<a href="#section">ok-hash</a>'))
  assert.ok(!html.includes('href="javascript:'), 'javascript: link blocked')
  assert.ok(!html.includes('href="JAVASCRIPT:'), 'JAVASCRIPT: link blocked')
  assert.ok(!html.includes('href="data:'), 'data: link blocked')
  assert.ok(!html.includes('href="//evil.example'), 'protocol-relative link blocked')
  assert.ok(html.includes('bad-js'), 'link label is preserved as plain text')
})

test('every docs page renders cleanly', () => {
  for (const p of DOC_PAGES) {
    const rendered = docsPage(p, 'https://languid.ai')
    assert.equal(rendered.status, 200, p.file)
    assert.ok(rendered.body.includes('<article class="docs">'), p.file)
    if (p.slug === 'turn') assert.ok(rendered.body.includes(TURN_MAP_HTML), 'turn page includes rendered turn map')
  }
})
