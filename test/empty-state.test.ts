// Empty pages a new owner meets: one round icon, one line, one sentence, one wide button. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyState } from '../src/ui-kit.ts'
import { inboxPage } from '../src/inbox-page.ts'

test('an empty state is an icon, a heading, a sentence and one wide button', () => {
  const html = emptyState({ icon: '<circle cx="12" cy="12" r="5"/>', title: 'No <things> yet', line: 'Things go here.', action: { href: '/new?x=1&y=2', label: 'New thing' } })
  assert.match(html, /<div class="k-zero"><span class="ic"><svg [^>]*aria-hidden="true"><circle cx="12" cy="12" r="5"\/><\/svg><\/span><h2>No &#60;things&#62; yet<\/h2><p>Things go here\.<\/p><a class="k-zero-go" href="\/new\?x=1&#38;y=2">New thing<\/a><\/div>/)
  assert.doesNotMatch(emptyState({ icon: '', title: 'x', line: 'y' }), /<a class="k-zero-go"/)
})

test('an empty Inbox is Inbox zero, with the snail on the grass, and goes Home', () => {
  const html = String(inboxPage({ items: [], now: Date.now() }).body)
  assert.match(html, /<div class="k-zero"><span class="art"><svg viewBox="30 48 140 108" aria-hidden="true"[^]*?<\/svg><\/span><h2>Inbox zero<\/h2><p>Time to touch some grass<\/p><a class="k-zero-go" href="\/">Go to Home<\/a>/)
})
