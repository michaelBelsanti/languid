import assert from 'node:assert/strict'
import test from 'node:test'
import { homeMain, osOf, type HomeView } from '../src/home-page.ts'
import { RISK_TITLE } from '../src/computer-risk.ts'
import { esc } from '../src/web.ts'

const view = (over: Partial<HomeView> = {}): HomeView => ({
  os: 'mac',
  install: { sh: 'curl -fsSL https://languid.ai/install | sh', ps1: 'irm https://languid.ai/install.ps1 | iex' },
  mcpUrl: 'https://languid.ai/mcp',
  computers: [],
  tools: { mcp: false, discord: false, models: [] },
  ownJob: false,
  jobs: [],
  approvals: [],
  threads: [],
  today: [],
  setupHidden: false,
  now: Date.parse('2026-11-20T12:00:00Z'),
  ...over,
})
const opts = { agents: ['scout', 'blip'], names: { scout: 'Scout' }, lede: '', money: '', newAgent: 'New agent' }

test('idle Home has no status paragraph', () => {
  assert.doesNotMatch(homeMain(view(), opts), /<p class="lede">/)
  assert.match(homeMain(view(), { ...opts, lede: 'Scout is working.' }), /<p class="lede">Scout is working\.<\/p>/)
})

test('the OS comes from the browser, for the install command shown first', () => {
  assert.equal(osOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'), 'mac')
  assert.equal(osOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows')
  assert.equal(osOf('Mozilla/5.0 (X11; Linux x86_64)'), 'linux')
  assert.equal(osOf('Mozilla/5.0 (Linux; Android 14)'), 'mac')
})

test('setup leads with connecting a computer, with the saved-data notice in that step only', () => {
  const html = homeMain(view({ os: 'windows' }), opts)
  assert.match(html, /<span class="of">0 of 3<\/span>/)
  assert.match(html, /<details class="step" open><summary><span class="ck"><\/span><span class="t">Connect this computer/)
  assert.match(html, /id="os-windows" checked/)
  const risk = html.indexOf(esc(RISK_TITLE))
  assert.ok(risk > html.indexOf('Connect this computer') && risk < html.indexOf('Connect your tools'))
  assert.equal(html.split(`<h3>${esc(RISK_TITLE)}</h3>`).length, 2, 'once')
  assert.ok(html.includes('claude mcp add --transport http languid https://languid.ai/mcp'))
})

test('the next open step follows what is done, and the card goes once all three are', () => {
  const some = homeMain(view({ computers: [{ name: 'clipper', online: true }] }), opts)
  assert.match(some, /<details class="step" open><summary><span class="ck"><\/span><span class="t">Connect your tools/)
  assert.match(some, /<span class="of">1 of 3<\/span>/)
  const done = homeMain(view({ computers: [{ name: 'clipper', online: true }], tools: { mcp: true, discord: false, models: [] }, ownJob: true }), opts)
  assert.doesNotMatch(done, /Set up Languid/)
  assert.doesNotMatch(done, new RegExp(esc(RISK_TITLE)))
  assert.match(done, /<span class="dot"><\/span>clipper/)
  const hidden = homeMain(view({ setupHidden: true }), opts)
  assert.doesNotMatch(hidden, /Set up Languid/)
  assert.match(hidden, /href="\/\?setup=show">Finish setup/)
})

test('what needs the owner comes first, and the composer picks among their agents', () => {
  const html = homeMain(
    view({
      approvals: [{ uri: 'at://x/ai.languid.approval/1', agent: 'blip', agentName: 'blip', thread: 't1', threadTitle: 'Update Pi', tool: 'bash', arguments: '{"command":"git push"}', createdAt: '2026-11-20T11:59:00Z' }],
      threads: [{ agent: 'scout', rkey: 't2', name: 'Research', preview: 'Reading', updatedAt: '2026-11-20T11:00:00Z', state: 'running' }],
    }),
    opts,
  )
  assert.match(html, /One thing needs you\./)
  assert.ok(html.indexOf('Needs you') < html.indexOf('class="ask"'))
  assert.match(html, /<select name="agent" aria-label="Agent"><option value="scout">Scout<\/option><option value="blip">blip<\/option><\/select>/)
  assert.match(html, /href="\/agents\/scout\?thread=t2"><span class="tn">Research<\/span>/)
  assert.match(html, /Working<\/span><span class="when">1h<\/span>/)
})
