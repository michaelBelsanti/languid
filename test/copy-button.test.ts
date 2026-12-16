// Copy buttons are the copy icon alone (Cameron, 2026-12-16): named by aria-label and title, never by a visible word.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyButton } from '../src/ui-kit.ts'

const visibleText = (html: string) => html.replace(/<[^>]*>/g, '').trim()

test('copyButton is an icon with a label, and copies its text or reveals for docs.js', () => {
  const withText = copyButton({ text: 'languid acp "x"', label: 'Copy command' })
  assert.match(withText, /^<button type="button" class="copy" aria-label="Copy command" title="Copy" data-copy-text="languid acp &#34;x&#34;">/)
  assert.equal(visibleText(withText), '')
  assert.match(withText, /<span class="c-idle"><svg [^>]*>.*<\/svg><\/span><span class="c-done"><svg /)
  const bare = copyButton()
  assert.match(bare, /aria-label="Copy" title="Copy" hidden>/)
  assert.doesNotMatch(bare, /data-copy-text/)
})

test('docs code blocks and commands have icon-only copy buttons', async () => {
  const { renderDoc } = await import('../src/docs.ts')
  const { html } = renderDoc('# T\n\n```js\nconst a = 1\n```\n\n```sh\nlanguid login\n```\n')
  const buttons = html.match(/<button type="button" class="copy"[^]*?<\/button>/g) ?? []
  assert.equal(buttons.length, 2)
  for (const b of buttons) {
    assert.match(b, /aria-label="Copy (code|command)"/)
    assert.equal(visibleText(b), '')
  }
})
