import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type ModelsView, modelsPage } from '../src/models-page.ts'

const base: ModelsView = {
  chatgpt: { status: 'disconnected' },
  grok: { status: 'disconnected' },
  claude: { status: 'disconnected' },
  openrouter: { status: 'disconnected' },
  servers: [],
  allowLocal: false,
  search: { providers: [], all: [], own: {} },
  background: { autoTitle: true, idleSummaries: true, homeIdeas: false },
  summary: { house: 'Inkling 2 Small', creditLeft: 3.2 },
}

test('Model connections is one list: Languid first, then one row per connection, each with one state and one action', () => {
  const empty = modelsPage(base)
  assert.doesNotMatch(empty, /What your agents run on|Billed by the provider|Paste a key instead|Your plan’s limits apply/)
  assert.equal(empty.match(/<h2>Connections<\/h2>/g)?.length, 1)
  assert.match(empty, /<span class="k-title">Languid<\/span><span class="k-sub">Inkling 2 Small<\/span><\/span><span class="k-meta">\$3\.20 left<\/span><a class="k-btn" href="\/billing">Billing<\/a>/)
  // Every connection that isn't set up has a Connect pill (or Add, for a server).
  assert.equal(empty.match(/<button>Connect<\/button><\/form><\/div><\/li>/g)?.length, 2)
  assert.equal(empty.match(/<span class="m-btn">Connect<\/span>/g)?.length, 4)
  assert.match(empty, /<span class="m-btn">Add<\/span>/)
  // Setup folds away: no open forms on a fresh page.
  assert.doesNotMatch(empty, /<details[^>]* open/)
  assert.doesNotMatch(empty, /k-tag on/)

  const full = modelsPage({
    ...base,
    chatgpt: { status: 'connected' },
    grok: { status: 'pending', code: 'ABCD-1234', url: 'https://accounts.x.ai/device' },
    claude: { status: 'connected', hint: 'WXYZ' },
    summary: {},
  })
  assert.doesNotMatch(full, /k-title">Languid</)
  assert.equal(full.match(/k-tag on/g)?.length, 2)
  assert.match(full, /value="disconnect"><button class="k-quiet">Disconnect<\/button><\/form><span class="k-tag on">/)
  assert.match(full, /Key ending <code>WXYZ<\/code>/)
  // The code, and one button that copies it and opens xAI's page; no sentence, no Check again.
  assert.match(full, /<code class="m-code">ABCD-1234<\/code>/)
  assert.match(full, /<a class="k-btn k-primary" href="https:\/\/accounts\.x\.ai\/device" target="_blank" rel="noopener noreferrer" data-copy-open="ABCD-1234">Copy code and open xAI<\/a>/)
  assert.doesNotMatch(full, /Check again/)
  assert.match(full, /value="grok-disconnect"><button class="k-quiet">Cancel<\/button>/)
  assert.match(full, /<input type="checkbox" name="homeIdeas">/)

  const expired = modelsPage({ ...base, chatgpt: { status: 'expired' }, claudeError: 'Anthropic didn’t accept that key.' })
  assert.match(expired, /k-tag bad/)
  assert.match(expired, /Connect again/)
  assert.match(expired, /<li id="claude"><details class="m-fold" open><summary class="k-row"><span class="k-main"><span class="k-title">Claude/)
  assert.match(expired, /role="alert">Anthropic didn’t accept that key\./)
})

test('OpenRouter folds a sign-in button and a key form under one Connect', () => {
  const html = modelsPage(base)
  assert.match(html, /<li id="openrouter"><details class="m-fold"><summary class="k-row">/)
  assert.match(html, /value="openrouter-connect"><button>Sign in with OpenRouter<\/button>/)
  assert.match(html, /value="openrouter-save">/)
  assert.match(modelsPage({ ...base, pasted: true }), /<li id="openrouter"><details class="m-fold" open>/)
  assert.match(modelsPage({ ...base, openrouterError: 'OpenRouter said no.' }), /<li id="openrouter"><details class="m-fold" open>[^]*role="alert">OpenRouter said no\./)
})

test('Model connections takes a Gemini or Vertex AI key, folded away until needed', () => {
  const empty = modelsPage(base)
  assert.match(empty, /<li id="gemini"><details class="m-fold"><summary class="k-row"><span class="k-main"><span class="k-title">Gemini<\/span><span class="k-sub">API key<\/span>/)
  assert.match(empty, /<li id="vertex"><details class="m-fold">/)
  assert.match(empty, /value="gemini-save">/)
  assert.match(empty, /href="https:\/\/aistudio\.google\.com\/apikey"/)
  const full = modelsPage({ ...base, gemini: { status: 'connected', hint: 'Q9zX' }, vertexError: 'Vertex AI didn’t accept that key. Check that it is active and try again.' })
  assert.match(full, /Key ending <code>Q9zX<\/code>/)
  assert.match(full, /value="gemini-remove"><button class="k-quiet">Remove<\/button>/)
  assert.match(full, /<li id="vertex"><details class="m-fold" open>/)
  assert.match(full, /role="alert">Vertex AI didn’t accept that key\./)
})
