// Empty pages a new owner meets: one round icon, one line, one sentence, one button. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyState } from '../src/ui-kit.ts'
import { inboxPage } from '../src/inbox-page.ts'
import { STYLE_CSS } from '../src/web-assets.ts'

test('an empty state is an icon, a heading, a sentence and one button', () => {
  const html = emptyState({ icon: '<circle cx="12" cy="12" r="5"/>', title: 'No <things> yet', line: 'Things go here.', action: { href: '/new?x=1&y=2', label: 'New thing' } })
  assert.match(html, /<div class="k-zero"><span class="ic"><svg [^>]*aria-hidden="true"><circle cx="12" cy="12" r="5"\/><\/svg><\/span><h2>No &#60;things&#62; yet<\/h2><p>Things go here\.<\/p><a class="k-zero-go" href="\/new\?x=1&#38;y=2">New thing<\/a><\/div>/)
  assert.doesNotMatch(emptyState({ icon: '', title: 'x', line: 'y' }), /<a class="k-zero-go"/)
})

test('an empty Inbox is Inbox zero, with the snail on the grass and nothing to press', () => {
  const html = String(inboxPage({ items: [], now: Date.now() }).body)
  assert.match(html, /<div class="k-zero fill"><span class="art"><svg viewBox="30 66 140 90" aria-hidden="true"[^]*?<\/svg><\/span><h2>Inbox zero<\/h2><p>Time to touch some grass<\/p><\/div>/)
})

test('a full-page empty state centres in the space right of the rail, not in the left-aligned page column', () => {
  // Regressed three times (2026-12-08, 12-09, 12-12): main is capped at --page-max and left-aligned, so an empty state
  // centred inside it sat left of centre on a wide window. Main drops its cap when it holds one; its other children keep it.
  const html = String(inboxPage({ items: [], now: Date.now() }).body)
  const css = html.replace(/\s+/g, '')
  assert.ok(css.includes('body.app.app-body>main:has(.k-zero.fill){max-width:none}'), 'main loses its column cap around a full-page empty state')
  assert.ok(css.includes('body.app.app-body>main:has(.k-zero.fill)>:not(:has(.k-zero.fill)):not(.k-zero){max-width:calc(var(--page-max,72rem)-5rem)}'), 'everything else on the page keeps the column')
  assert.match(html, /\.k-zero\.fill\{[^}]*margin:0 auto/, 'the empty state centres itself in main')
  assert.match(STYLE_CSS, /body\.app\{--page-max:72rem\}body\.app \.app-body>main\{max-width:var\(--page-max\)/, 'the page column is --page-max')
})
