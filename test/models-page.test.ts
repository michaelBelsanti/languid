import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyPage, type ModelsView, modelsPage } from '../src/models-page.ts'
import { addServerPage, editServerPage } from '../src/own-server-section.ts'

const base: ModelsView = {
  chatgpt: { status: 'disconnected' },
  grok: { status: 'disconnected' },
  claude: { status: 'disconnected' },
  openrouter: { status: 'disconnected' },
  servers: [],
  search: { providers: [], all: [], own: {} },
  background: { autoTitle: true, idleSummaries: true, homeIdeas: false },
  summary: { house: 'Inkling 2 Small', creditLeft: 3.2 },
}

test('Model connections lists personal connections before the hosted balance, each with one state and one action', () => {
  const empty = modelsPage(base)
  assert.ok(empty.indexOf('/settings/models/own-server') < empty.indexOf('k-title">Languid<'))
  assert.doesNotMatch(empty, /What your agents run on|Billed by the provider|Paste a key instead|Your plan’s limits apply/)
  assert.equal(empty.match(/<h2>Connections<\/h2>/g)?.length, 1)
  assert.match(empty, /<span class="k-title">Languid<\/span><span class="k-sub">Inkling 2 Small<\/span><\/span><span class="k-meta">\$3\.20 left<\/span><a class="k-btn" href="\/billing">Billing<\/a>/)
  // Every connection that isn't set up has a Connect pill (or Add, for a server).
  assert.equal(empty.match(/<button>Connect<\/button><\/form><\/div><\/li>/g)?.length, 2)
  // Key connections and servers open their own page: no folded forms on the list.
  for (const id of ['claude', 'openrouter', 'gemini', 'vertex']) assert.match(empty, new RegExp(`<a class="k-btn" href="/settings/models/${id}">Connect</a>`))
  assert.match(empty, /<a class="k-btn" href="\/settings\/models\/own-server">Add<\/a>/)
  assert.doesNotMatch(empty, /<details|<summary|name="key"/)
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

  const expired = modelsPage({ ...base, chatgpt: { status: 'expired' } })
  assert.match(expired, /k-tag bad/)
  assert.match(expired, /Connect again/)
})

test('A key connection has its own page: back to the list, the key, Connect and Cancel, and an error above them', () => {
  const html = keyPage('claude', 'Anthropic didn’t accept that key.')
  assert.match(html, /<p class="k-crumb"><a href="\/settings\/models">Model connections<\/a><\/p><div class="k-head"><div><h1[^>]*>Claude<\/h1>/)
  assert.match(html, /href="https:\/\/console\.anthropic\.com\/settings\/keys"[^>]*>Get a key/)
  assert.match(html, /<form method="post" action="\/settings\/models\/claude" class="k-form"><input type="hidden" name="action" value="claude-save">/)
  assert.match(html, /<button class="k-primary">Connect<\/button><a href="\/settings\/models">Cancel<\/a>/)
  assert.match(html, /role="alert">Anthropic didn’t accept that key\./)
  assert.doesNotMatch(keyPage('gemini'), /role="alert"/)
  assert.match(keyPage('vertex'), /<h1>Vertex AI<\/h1>/)
  // OpenRouter: sign in there (the page's one filled button), or paste a key.
  const or = keyPage('openrouter')
  assert.match(or, /action="\/settings\/models\/openrouter"><input type="hidden" name="action" value="openrouter-connect"><button class="k-primary">Sign in with OpenRouter<\/button>/)
  assert.match(or, /value="openrouter-save">/)
  assert.equal(or.match(/class="k-primary"/g)?.length, 1)
})

test('Your own server has an add page and an edit page per server, with no helper sentences', () => {
  const add = addServerPage()
  assert.match(add, /<h1[^>]*>Your own server<\/h1>/)
  assert.match(add, /action="\/settings\/models\/own-server" class="k-form"><input type="hidden" name="action" value="custom-save">/)
  assert.doesNotMatch(add, /Before \/v1\/messages|Public https|class="help"/)
  const failed = addServerPage({ error: 'The address must start with https://.', input: new URLSearchParams({ name: 'Box', baseUrl: 'ftp://x' }) })
  assert.match(failed, /role="alert">The address must start with https/)
  assert.match(failed, /value="Box"/)
  const server = { id: 's1', provider: 'own-s1', name: 'Home GPU', baseUrl: 'https://gpu.example.com', auth: 'x-api-key', hint: 'z9z9', models: [{ id: 'm1' }], contextWindow: 200000, maxTokens: 8192, reasoning: false, images: false } as unknown as Parameters<typeof editServerPage>[0]
  const edit = editServerPage(server)
  assert.match(edit, /<h1[^>]*>Home GPU<\/h1>/)
  assert.match(edit, /action="\/settings\/models\/own-server\/s1" class="k-form"><input type="hidden" name="action" value="custom-edit">/)
  assert.match(edit, /placeholder="Ends z9z9"/)
  assert.match(edit, /value="custom-remove">[^]*Remove Home GPU/)
  const listed = modelsPage({ ...base, servers: [server] })
  assert.match(listed, /<a class="k-quiet" href="\/settings\/models\/own-server\/s1">Edit<\/a><span class="k-tag on">/)
})
