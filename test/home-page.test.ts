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
  approvals: [],
  messages: [],
  setupHidden: false,
  now: Date.parse('2026-11-20T12:00:00Z'),
  ...over,
})
const opts = { agent: 'scout', name: 'Scout', newAgent: '<form class="new" id="new-agent"></form>' }

test('Home has no big heading and no lede: the top bar says where you are', () => {
  const html = homeMain(view(), opts)
  assert.doesNotMatch(html, /<h1>|class="lede"/)
  assert.match(html, /<section class="new-agent" aria-label="New agent"><form class="new" id="new-agent">/)
})

test('the OS comes from the browser, for the install command shown first', () => {
  assert.equal(osOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'), 'mac')
  assert.equal(osOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows')
  assert.equal(osOf('Mozilla/5.0 (X11; Linux x86_64)'), 'linux')
  assert.equal(osOf('Mozilla/5.0 (Linux; Android 14)'), 'mac')
})

test('setup is one quiet line after the composer that opens into the steps, a computer first', () => {
  const html = homeMain(view({ os: 'windows' }), opts)
  assert.match(html, /<details class="setup"><summary aria-label="Set up Languid">[^]*?Setup: <span class="of">0 of 3<\/span> · Connect this computer/)
  assert.ok(html.indexOf('class="ask"') < html.indexOf('class="setup"'))
  assert.match(html, /<details class="step" open><summary><span class="ck"><\/span><span class="t">Connect this computer/)
  assert.match(html, /id="os-windows" checked/)
  const risk = html.indexOf(esc(RISK_TITLE))
  assert.ok(risk > html.indexOf('Connect this computer') && risk < html.indexOf('Connect your tools'))
  assert.equal(html.split(`<h3>${esc(RISK_TITLE)}</h3>`).length, 2, 'once')
  assert.ok(html.includes('claude mcp add --transport http languid https://languid.ai/mcp'))
  assert.match(homeMain(view(), { ...opts, showSetup: true }), /<details class="setup" open>/)
})

test('the next open step follows what is done, and the line goes once all three are or they hide it', () => {
  const some = homeMain(view({ computers: [{ name: 'clipper', online: true }] }), opts)
  assert.match(some, /<details class="step" open><summary><span class="ck"><\/span><span class="t">Connect your tools/)
  assert.match(some, /1 of 3<\/span> · Connect your tools/)
  const job = homeMain(view({ computers: [{ name: 'clipper', online: true }], tools: { mcp: true, discord: false, models: [] } }), opts)
  assert.match(job, /2 of 3<\/span> · Give Scout a job/)
  const done = homeMain(view({ computers: [{ name: 'clipper', online: true }], tools: { mcp: true, discord: false, models: [] }, ownJob: true }), opts)
  assert.doesNotMatch(done, /class="setup"/)
  assert.doesNotMatch(done, new RegExp(esc(RISK_TITLE)))
  assert.doesNotMatch(homeMain(view({ setupHidden: true }), opts), /class="setup"/)
  assert.match(homeMain(view({ setupHidden: true }), { ...opts, showSetup: true }), /class="setup" open/)
})

test('what waits on the owner comes first, then the latest thread to continue, then a box for the same agent', () => {
  const ask = { uri: 'at://x/ai.languid.approval/1', agent: 'blip', agentName: 'blip', thread: 't1', threadTitle: 'Update Pi', tool: 'bash', arguments: '{"command":"git push"}', createdAt: '2026-11-20T11:59:00Z' }
  const html = homeMain(
    view({
      approvals: [ask],
      messages: [{ rkey: 'm1', title: 'Billing is live', body: 'Add credit from Billing.', createdAt: '2026-11-20T10:00:00Z' } as any],
      latest: { rkey: 't2', name: 'Billing page screenshot', last: 'I matched both to the control height.', updatedAt: '2026-11-20T11:51:00Z', state: 'done' },
    }),
    opts,
  )
  assert.ok(html.indexOf('Waiting on you') < html.indexOf('Continue') && html.indexOf('Continue') < html.indexOf('class="ask"'))
  assert.match(html, /Billing is live/)
  assert.match(html, /<input type="hidden" name="back" value="\/">/)
  assert.doesNotMatch(html, /See all/)
  assert.match(html, /<a class="last" href="\/agents\/scout\?thread=t2"><span class="tn">Billing page screenshot<\/span><span class="tp">I matched both to the control height\.<\/span><span class="m"><svg class="shell done"[^]*?<span>Done · 9m ago<\/span><span class="go">Continue<\/span>/)
  assert.match(html, /<input type="hidden" name="agent" value="scout"><textarea name="text" rows="1" aria-label="Message" placeholder="Ask Scout anything"/)
  assert.doesNotMatch(html, /<select/)
  // More than three: the first three, and a link to all of them in the Inbox.
  const many = homeMain(view({ approvals: [1, 2, 3, 4].map((i) => ({ ...ask, uri: `at://x/a/${i}` })) }), opts)
  assert.match(many, /<a href="\/inbox">See all 4<\/a>/)
  assert.equal((many.match(/class="approval"/g) ?? []).length, 3)
  // Nothing waiting and no threads: just the box.
  const quiet = homeMain(view(), opts)
  assert.doesNotMatch(quiet, /Waiting on you|class="last"/)
})
