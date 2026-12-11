import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { hashToken } from '../src/hub.ts'
import { MODEL_PICKER_JS } from '../src/model-picker.ts'
import { chatPage, modelMenuRest, type ChatView } from '../src/web.ts'
import { loadState, saveState, type State } from '../src/state.ts'

const view: ChatView = {
  agent: 'test', handle: 'test.example', model: 'faux/one',
  models: [{ provider: 'faux', id: 'one', name: 'One' }, { provider: 'faux', id: 'two', name: '<Two>' }],
  favoriteModels: ['faux/two'], computers: [], threads: [], items: [], hidden: 0,
}

const groupOf = (html: string, label: string) => {
  const start = html.indexOf(`role="group" aria-label="${label}"`)
  return start < 0 ? '' : html.slice(start, html.indexOf('role="group"', start + 1) < 0 ? undefined : html.indexOf('role="group"', start + 1))
}

test('Recent and Favorites lead; every model sits under the connection that pays for it', () => {
  const html = String(chatPage(view).body)
  const favorites = groupOf(html, 'Favorites')
  assert.match(favorites, /data-value="faux\/two"/)
  assert.match(favorites, /aria-pressed="true" aria-label="Remove &#60;Two&#62; from favorites"/)
  // The current model counts as recent even before anything was picked here.
  assert.match(groupOf(html, 'Recent'), /data-value="faux\/one"/)
  // Each model once: one is in Recent, so not again under Languid.
  const languid = groupOf(html, 'Languid')
  assert.doesNotMatch(languid, /data-value="faux\/one"/)
  assert.match(languid, /data-value="faux\/two"/)
  assert.ok(html.indexOf('role="group" aria-label="Recent"') < html.indexOf('role="group" aria-label="Favorites"'))
  assert.ok(html.indexOf('role="group" aria-label="Favorites"') < html.indexOf('role="group" aria-label="Languid"'))
  // Listed once, selected.
  assert.equal((html.match(/data-value="faux\/one" data-label="One" aria-selected="true"/g) ?? []).length, 1)
  assert.match(html, /aria-pressed="false" aria-label="Add One to favorites"/)
  assert.match(String(chatPage({ ...view, favoriteModels: [] }).body), /aria-label="Favorites" data-top data-favorites hidden/)
  // Connections nobody has are left out; there are no maker chips.
  assert.match(html, /aria-label="ChatGPT plan" data-connection="chatgpt" hidden/)
  assert.doesNotMatch(html, /class="menu-chips"|class="chip"/)
})

test('the menu opens short: Languid\'s picks, recent, a few of each connected account, the rest behind Show all', () => {
  const claude = Array.from({ length: 7 }, (_, i) => ({ provider: 'anthropic', id: `claude-${i}`, name: `Claude ${i}`, connection: 'anthropic-key' as const }))
  const catalog = Array.from({ length: 40 }, (_, i) => ({ provider: 'openrouter', id: `${i % 2 ? '~' : ''}anthropic/m-${i}`, name: `M ${i}`, connection: 'languid' as const }))
  const v: ChatView = {
    ...view, model: 'openrouter/deepseek/deepseek-v4-flash', favoriteModels: [],
    houseModels: ['openrouter/deepseek/deepseek-v4-flash', 'gone/model'],
    recentModels: ['openai-codex/gpt-5.5', 'openrouter/deepseek/deepseek-v4-flash', 'gone/model'],
    models: [
      { provider: 'openai-codex', id: 'gpt-5.5', name: 'GPT-5.5', connection: 'chatgpt' },
      ...claude,
      { provider: 'openrouter', id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', connection: 'languid' },
      ...catalog,
    ],
  }
  const html = String(chatPage(v).body)
  const rest = modelMenuRest(v)
  // Picks lead; Recent leaves out what's already listed above it, and anything gone.
  assert.match(groupOf(html, 'Picked by Languid'), /data-value="openrouter\/deepseek\/deepseek-v4-flash"/)
  assert.doesNotMatch(groupOf(html, 'Picked by Languid'), /gone\/model/)
  assert.ok(html.indexOf('data-house') < html.indexOf('role="group" aria-label="Recent"'))
  const recent = groupOf(html, 'Recent')
  assert.match(recent, /gpt-5\.5/)
  assert.doesNotMatch(recent, /deepseek-v4-flash|gone\/model/)
  // A connected account lists its first five; the rest, behind Show all, come later from modelMenuRest.
  const key = groupOf(html, 'Your Claude key')
  assert.equal((key.match(/class="model-row"/g) ?? []).length, 5)
  assert.doesNotMatch(key, /data-extra/)
  assert.equal((rest['anthropic-key'].match(/class="model-row" [^>]*data-extra/g) ?? []).length, 2)
  assert.match(key, /<button type="button" class="menu-more" aria-expanded="false">Show all 7<\/button>/)
  assert.doesNotMatch(groupOf(html, 'ChatGPT plan'), /menu-more/)
  assert.equal(rest.chatgpt, undefined)
  assert.match(html, /id="model-menu" role="listbox" aria-label="Model" data-rest="\/agents\/test\.example\/model-rows"|id="model-menu" role="listbox" aria-label="Model" data-rest="[^"]*\/model-rows"/)
  // With picks above it, Languid's own catalog lists none until asked.
  const languid = groupOf(html, 'Languid')
  assert.doesNotMatch(languid, /class="model-row"/)
  assert.equal((rest.languid.match(/class="model-row"[^>]*data-extra/g) ?? []).length, 40)
  assert.match(languid, /Show all 40/)
  // "~anthropic" is Anthropic, and search counts every model.
  assert.doesNotMatch(rest.languid, /data-maker="~/)
  assert.match(html, /placeholder="Search 49 models…"/)
  assert.match(html, /aria-label="Your OpenRouter key" data-connection="openrouter-key" hidden/)
})

test('starring a model adds it to Favorites without choosing it, and failed saves leave it unchanged', async () => {
  const attributes = new Map([['aria-pressed', 'false']])
  const favoritesGroup: { rows: unknown[] } = { rows: [] }
  let refiltered = 0
  let focused = 0
  const star: any = {
    dataset: { value: 'faux/two' },
    previousElementSibling: { dataset: { label: '<Two>' } },
    getAttribute: (name: string) => attributes.get(name),
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    focus: () => focused++, title: '', textContent: '☆',
  }
  // The copy that lands in Favorites: its own star, which follows the original.
  const copyAttrs = new Map<string, string>()
  const copyStar: any = { dataset: { value: 'faux/two' }, setAttribute: (n: string, v: string) => copyAttrs.set(n, v), title: '', textContent: '' }
  const copyRow = { remove: () => { favoritesGroup.rows = [] }, removeAttribute: (n: string) => { copyRemoved.push(n) } }
  const copyRemoved: string[] = []
  copyStar.parentElement = copyRow
  star.parentElement = { cloneNode: () => copyRow }
  let handler: (event: unknown) => Promise<void>
  const modelMenu = {
    hidden: false,
    addEventListener: (_: string, fn: typeof handler) => { handler = fn },
    querySelector: (s: string) => s === '[data-favorites]'
      ? { appendChild: (r: unknown) => favoritesGroup.rows.push(r), contains: (x: unknown) => x === copyStar && favoritesGroup.rows.length > 0 }
      : { dispatchEvent: () => refiltered++, addEventListener: () => {} },
    querySelectorAll: () => (favoritesGroup.rows.length ? [star, copyStar] : [star]),
  }
  const status = { textContent: '' }
  let fail = false
  const calls: unknown[] = []
  const api = async (route: string, body: unknown) => {
    calls.push([route, body])
    if (fail) throw new Error('Could not save')
  }
  // The star's handler in the picker's script, shared by the chat and Home.
  const source = MODEL_PICKER_JS.slice(MODEL_PICKER_JS.indexOf("    modelMenu.addEventListener('click'"), MODEL_PICKER_JS.indexOf('    // How hard the model reasons'))
  vm.runInNewContext(source, { modelMenu, o: { api, say: (text: string) => { status.textContent = text } }, Event })
  const event = { target: { closest: () => star } }
  await handler!(event)
  assert.deepEqual(calls.map((c) => JSON.parse(JSON.stringify(c))), [['/model-favorite', { value: 'faux/two', favorite: true }]])
  assert.equal(attributes.get('aria-pressed'), 'true')
  assert.equal(star.textContent, '★')
  assert.deepEqual(favoritesGroup.rows, [copyRow])
  assert.deepEqual(copyRemoved, ['data-extra'])
  assert.equal(refiltered, 1)
  fail = true
  await handler!(event)
  assert.equal(attributes.get('aria-pressed'), 'true')
  assert.deepEqual(favoritesGroup.rows, [copyRow])
  assert.equal(status.textContent, 'Could not save')
  assert.equal(attributes.has('aria-disabled'), false)
  fail = false
  await handler!(event)
  assert.equal(attributes.get('aria-pressed'), 'false')
  assert.equal(copyAttrs.get('aria-pressed'), 'false')
  assert.equal(star.textContent, '☆')
  assert.deepEqual(favoritesGroup.rows, [])
  assert.equal(focused, 3)
})

test('model favorites persist per account, without changing agent configuration', async (t) => {
  const oldHome = process.env.LANGUID_HOME
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-favorites-'))
  process.env.LANGUID_HOME = dir
  t.after(() => {
    if (oldHome === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = oldHome
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const alice = 'did:plc:alice'
  const bob = 'did:plc:bob'
  const token = () => `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const aliceToken = token(), otherBrowser = token(), bobToken = token()
  const session = (did: string) => ({ did, handle: `${did.slice(8)}.test`, kind: 'web' as const, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() })
  const agent = (name: string, owner: string) => ({ name, owner, space: 'unused', agent: { did: `did:plc:${name}`, handle: `${name}.test`, password: 'unused' } })
  const state: State = {
    pds: 'http://127.0.0.1:9', agents: { first: agent('first', alice), second: agent('second', alice), bobs: agent('bobs', bob) }, runners: {},
    sessions: { [hashToken(aliceToken)]: session(alice), [hashToken(otherBrowser)]: session(alice), [hashToken(bobToken)]: session(bob) },
  }
  saveState(state)
  const port = await new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port
      server.close(() => resolve(port))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const models = createModels()
  models.setProvider(fauxProvider({ models: [{ id: 'one' }, { id: 'two' }] }).provider)
  const { createService } = await import('../src/server.ts')
  const service = createService({ host: '127.0.0.1', port, url, token: 'service', models: async () => models })
  await service.listen()
  t.after(() => service.close())
  const post = (body: unknown, auth = aliceToken, agent = 'first', origin = url, contentType = 'application/json') => fetch(`${url}/agents/${agent}/model-favorite`, {
    method: 'POST', headers: { cookie: `languid_session=${auth}`, origin, 'content-type': contentType }, body: JSON.stringify(body),
  })
  const favorite = { value: 'faux/two', favorite: true }
  assert.equal((await post(favorite, '')).status, 401)
  assert.equal((await post(favorite, aliceToken, 'first', 'https://evil.example')).status, 403)
  assert.equal((await post(favorite, aliceToken, 'first', url, 'text/plain')).status, 400)
  assert.equal((await post(favorite, bobToken)).status, 404)
  assert.equal((await post({ value: 'faux/missing', favorite: true })).status, 400)
  assert.equal((await post({ value: 'faux/two', favorite: 'true' })).status, 400)
  assert.equal((await post(favorite)).status, 200)
  assert.deepEqual(loadState().preferences?.[alice].favoriteModels, ['faux/two'])
  // Another browser and another agent share this account's preferences. Adding is idempotent.
  const again = await post(favorite, otherBrowser, 'second')
  assert.deepEqual(await again.json(), { favoriteModels: ['faux/two'] })
  assert.equal((await post({ value: 'faux/one', favorite: true }, bobToken, 'bobs')).status, 200)
  assert.deepEqual(loadState().preferences?.[bob].favoriteModels, ['faux/one'])
  assert.equal((await post({ ...favorite, favorite: false }, otherBrowser, 'second')).status, 200)
  assert.deepEqual(loadState().preferences?.[alice].favoriteModels, [])
  assert.deepEqual(loadState().preferences?.[bob].favoriteModels, ['faux/one'])
  assert.deepEqual(loadState().agents, state.agents)
})
