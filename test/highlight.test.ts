// The docs' code highlighting: spans for each language, and the text itself unchanged.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { highlight } from '../src/highlight.ts'

const strip = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

test('highlighting marks keywords, strings, comments and keys, and keeps the text', () => {
  const samples: [string, string][] = [
    ['js', "const res = await fetch(url, { method: 'POST' }) // send\nif (x < 2) throw new Error(`HTTP ${res.status}`)"],
    ['python', 'import os\ndef call(method, body=None):\n    # comment\n    return {"a": True, "n": 3}'],
    ['json', '{ "run": "a04b", "since": 0, "ok": true, "x": null }'],
    ['sh', "export LANGUID_API_KEY='k'\ncurl --get \"$BASE/xrpc\" \\\n  -H \"Authorization: Bearer $LANGUID_API_KEY\" # note"],
    ['http', 'POST /xrpc/ai.languid.agent.run\nContent-Type: application/json\n{ "agent": "scout" }'],
    ['text', '<b>&"plain"</b>'],
  ]
  for (const [lang, text] of samples) assert.equal(strip(highlight(text, lang)), text, lang)
  assert.match(highlight("const a = 'b' // c", 'js'), /<span class="tk-k">const<\/span> a = <span class="tk-s">'b'<\/span> <span class="tk-c">\/\/ c<\/span>/)
  assert.match(highlight('def f():\n  return None', 'py'), /<span class="tk-k">def<\/span> f\(\):\n  <span class="tk-k">return<\/span> <span class="tk-n">None<\/span>/)
  assert.match(highlight('{ "run": "x", "n": 1 }', 'json'), /<span class="tk-p">"run"<\/span>: <span class="tk-s">"x"<\/span>, <span class="tk-p">"n"<\/span>: <span class="tk-n">1<\/span>/)
  assert.match(highlight('curl -H "A: $KEY" --get', 'sh'), /<span class="tk-x">curl<\/span> <span class="tk-f">-H<\/span> <span class="tk-s">"A: \$KEY"<\/span> <span class="tk-f">--get<\/span>/)
  // The command a line or a pipe starts with is marked; an assignment or an indented line isn't.
  assert.equal(highlight('curl -fsSL u | sh', 'sh'), '<span class="tk-x">curl</span> <span class="tk-f">-fsSL</span> u | <span class="tk-x">sh</span>')
  assert.equal(highlight('A=b\n  c', 'sh'), 'A=b\n  c')
  // No spans inside words, and unknown languages are only escaped.
  assert.equal(highlight('constant x1', 'js'), 'constant x1')
  assert.equal(highlight('<x>', 'brainfuck'), '&lt;x&gt;')
})

test('every docs code block gets a Copy button, and one-line commands keep theirs', async () => {
  const { renderDoc } = await import('../src/docs.ts')
  const { html } = renderDoc('# T\n\n```js\nconst a = 1\nconst b = 2\n```\n\n```sh\nlanguid login\n```\n\n```\nplain\n```\n')
  assert.equal((html.match(/class="copy"/g) ?? []).length, 3)
  assert.match(html, /<div class="code-block"><pre><code><span class="tk-k">const<\/span>/)
  assert.match(html, /<div class="cmd sh"><pre><code><span class="tk-x">languid<\/span> login<\/code>/)
})

test('a word after a dot is not a keyword', () => {
  assert.equal(highlight('res.catch', 'js'), 'res.catch')
})
