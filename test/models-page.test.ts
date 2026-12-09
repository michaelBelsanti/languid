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

test('Model connections opens with what powers your agents, then one row and one status per connection', () => {
  const empty = modelsPage(base)
  assert.match(empty, /<h2>What your agents run on<\/h2>/)
  assert.ok(empty.includes('<span class="k-dots"><span><span>Inkling 2 Small, on your Languid credit</span><span><span class="k-note">$3.20 of credit left</span></span><span><a class="k-note" href="/billing">Billing</a></span></span></span>'))
  assert.match(empty, /None yet\. Connect one below/)
  assert.match(empty, /Off\. Add a search key below\./)
  // Setup folds away: no open forms on a fresh page.
  assert.doesNotMatch(empty, /<details[^>]* open/)
  assert.doesNotMatch(empty, /k-tag on/)

  const full = modelsPage({
    ...base,
    chatgpt: { status: 'connected' },
    grok: { status: 'pending', code: 'ABCD-1234', url: 'https://accounts.x.ai/device' },
    claude: { status: 'connected', hint: 'WXYZ' },
    summary: { search: 'Brave Search, with your key' },
  })
  assert.match(full, /ChatGPT plan, Claude key/)
  assert.match(full, /Brave Search, with your key/)
  assert.doesNotMatch(full, /Included/)
  assert.equal(full.match(/k-tag on/g)?.length, 2)
  // The code, and one button that copies it and opens xAI's page; no sentence, no Check again.
  assert.match(full, /<code class="m-code">ABCD-1234<\/code>/)
  assert.match(full, /<a class="k-btn k-primary" href="https:\/\/accounts\.x\.ai\/device" target="_blank" rel="noopener noreferrer" data-copy-open="ABCD-1234">Copy code and open xAI<\/a>/)
  assert.doesNotMatch(full, /Check again/)
  assert.match(full, /value="grok-disconnect"><button class="k-quiet">Cancel<\/button>/)
  assert.match(full, /<input type="checkbox" name="homeIdeas">/)

  const expired = modelsPage({ ...base, chatgpt: { status: 'expired' }, claudeError: 'Anthropic didn’t accept that key.' })
  assert.match(expired, /k-tag bad/)
  assert.match(expired, /Connect again/)
  assert.match(expired, /<details class="m-fold" open><summary class="k-row"><span class="k-main"><span class="k-title">Claude/)
  assert.match(expired, /role="alert">Anthropic didn’t accept that key\./)
})

test('Model connections takes a Gemini or Vertex AI key, folded away until needed', () => {
  const empty = modelsPage(base)
  assert.match(empty, /<li id="gemini"><details class="m-fold"><summary class="k-row"><span class="k-main"><span class="k-title">Gemini<\/span><span class="k-sub">Paste a Gemini API key<\/span>/)
  assert.match(empty, /<li id="vertex"><details class="m-fold">/)
  assert.match(empty, /value="gemini-save">/)
  assert.match(empty, /href="https:\/\/aistudio\.google\.com\/apikey"/)
  const full = modelsPage({ ...base, gemini: { status: 'connected', hint: 'Q9zX' }, vertexError: 'Vertex AI didn’t accept that key. Check that it is active and try again.' })
  assert.match(full, />Gemini key</)
  assert.match(full, /Key ending <code>Q9zX<\/code>/)
  assert.match(full, /value="gemini-remove"><button class="k-quiet">Remove<\/button>/)
  assert.match(full, /<li id="vertex"><details class="m-fold" open>/)
  assert.match(full, /role="alert">Vertex AI didn’t accept that key\./)
})
