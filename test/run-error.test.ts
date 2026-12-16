// A failed reply reads in plain words wherever it shows: old stored errors included (src/run-error.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import { describeRunError } from '../src/run-error.ts'
import { runFailureText } from '../src/harness.ts'
import { APP_RAIL, CHAT_JS, STYLE_CSS, STYLE_HREF, chatPage, runEndHtml, type ChatView } from '../src/web.ts'
import { activityPage } from '../src/activity-page.ts'

test('raw codes and messages map to short plain labels', () => {
  const cases: [string | undefined, string, 'quiet' | 'action'][] = [
    ['UND_ERR_SOCKET error', 'Connection dropped', 'quiet'],
    ['model error: UND_ERR_SOCKET error', 'Connection dropped', 'quiet'],
    ['UND_ERR_CONNECT_TIMEOUT', 'Connection dropped', 'quiet'],
    ['read ECONNRESET', 'Connection dropped', 'quiet'],
    ['connect ETIMEDOUT 1.2.3.4:443', 'Connection dropped', 'quiet'],
    ['connect ECONNREFUSED 127.0.0.1:2583', 'Connection dropped', 'quiet'],
    ['write EPIPE', 'Connection dropped', 'quiet'],
    ['fetch failed', 'Connection dropped', 'quiet'],
    ['socket hang up', 'Connection dropped', 'quiet'],
    ['terminated', 'Connection dropped', 'quiet'],
    ['Request timed out after 600s', 'Timed out', 'quiet'],
    ['429 Too Many Requests', 'Rate limited', 'quiet'],
    ['Rate limit reached for requests', 'Rate limited', 'quiet'],
    ['com.atproto.space.applyWrites: 429 RateLimitExceeded Rate Limit Exceeded', 'PDS is limiting writes', 'quiet'],
    ['model error: 503 Service Unavailable', 'Model provider unavailable', 'quiet'],
    ['Codex error: Our servers are currently overloaded', 'Model provider unavailable', 'quiet'],
    ['502 Bad Gateway', 'Model provider unavailable', 'quiet'],
    ['401 Unauthorized', 'Model sign-in failed', 'action'],
    ['model error: invalid api key', 'Model sign-in failed', 'action'],
    ['Your ChatGPT sign-in has expired and couldn’t be renewed. Connect ChatGPT again under Settings, Model connections.', 'Model sign-in failed', 'action'],
    ['your credit is used up; add more on Billing', 'Out of credit', 'action'],
    ['BudgetExhausted', 'Out of credit', 'action'],
    ['stopped', 'Stopped', 'quiet'],
    ['model error: Reached the 40-step limit', 'Reached the 40-step limit', 'quiet'],
    ['model aborted: Request was aborted', 'Stopped', 'quiet'],
    ['Languid restarted mid-reply', 'Interrupted by a restart', 'quiet'],
    ['prompt is too long: 79075 tokens > 65536 maximum', 'Too long for the model', 'quiet'],
    ['ZZ_WEIRD_CODE', 'Reply failed', 'quiet'],
    ['TypeError: Cannot read properties of undefined (reading \'x\')\n    at foo (/app/src/x.ts:1:1)', 'Reply failed', 'quiet'],
    ['', 'Reply failed', 'quiet'],
    [undefined, 'Reply failed', 'quiet'],
  ]
  for (const [raw, label, tone] of cases) {
    const e = describeRunError(raw)
    assert.equal(e.label, label, String(raw))
    assert.equal(e.tone, tone, String(raw))
    assert.doesNotMatch(e.label, /[A-Z]{2,}_[A-Z_]+|\bat \//, String(raw))
  }
  assert.equal(describeRunError('UND_ERR_SOCKET error').detail, 'UND_ERR_SOCKET error')
  assert.equal(describeRunError('x'.repeat(1000)).detail?.length, 301)
  assert.deepEqual(describeRunError('BudgetExhausted').link, { href: '/settings/models', text: 'Model connections' })
  assert.equal(describeRunError('401').link?.href, '/settings/models')
  // A live run's error reads the same as the stored one shown after a reload.
  assert.equal(runFailureText('model error: UND_ERR_SOCKET error'), 'Connection dropped')
})

test('chat shows only the final failure of a turn, not an attempt it retried', () => {
  const at = '2026-12-14T20:37:01Z'
  const view = {
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 't', threads: [], hidden: 0,
    items: [
      { role: 'user', text: 'continue', at },
      { role: 'assistant', text: '', at, calls: [], error: describeRunError('WebSocket closed 1012') },
    ],
  } as ChatView
  const log = (v: ChatView) => {
    const body = String(chatPage(v).body)
    return body.slice(body.indexOf('id="log"'), body.indexOf('id="queued"'))
  }
  assert.match(log(view), /Connection dropped/)
  assert.doesNotMatch(log({ ...view, run: { id: 'retry', since: 0, approvals: [] } }), /Connection dropped/)
  const retry = { role: 'assistant' as const, text: 'Done.', at: '2026-12-14T20:37:08Z', calls: [] }
  const recovered = log({ ...view, items: [...view.items, retry] })
  assert.match(recovered, /Done\./)
  assert.doesNotMatch(recovered, /Connection dropped|WebSocket closed/)
  const failed = log({ ...view, items: [...view.items, { ...retry, text: '', error: describeRunError('stopped') }] })
  assert.match(failed, /Stopped/)
  assert.doesNotMatch(failed, /Connection dropped/)
  // A drop mid-turn (after some words and a call) that the retry got past: the turn completed, nothing failed.
  const call = { id: 'c1', tool: 'bash', arguments: '{"command":"ls"}', output: 'a', isError: false }
  const midTurn = log({ ...view, items: [
    view.items[0],
    { role: 'assistant', text: 'Looking.', at, calls: [call] },
    { role: 'assistant', text: 'Half an answ', at, calls: [], error: describeRunError('UND_ERR_SOCKET error') },
    { role: 'assistant', text: '', at, calls: [{ ...call, id: 'c2' }] },
    { ...retry, rkey: 'r1' },
  ] } as ChatView)
  assert.match(midTurn, /Done\./)
  assert.doesNotMatch(midTurn, /Connection dropped|UND_ERR_SOCKET/)
})

const credits = 'https://openrouter.ai/settings/credits'
const noFunds = 'model error: 402 {"error":{"message":"This request requires more credits. https://example.org/pay"}}'

test('credit recovery follows the rejected step, never a URL in a provider message', () => {
  const own = { provider: 'openrouter', errorOnOwnKey: true }
  for (const raw of [noFunds, '402 Payment Required', 'model error: insufficient credits']) {
    for (const source of [own, { provider: 'openrouter' }]) {
      const e = describeRunError(raw, source)
      assert.equal(e.link?.href, credits)
      assert.equal(e.switchModel, true)
    }
    assert.equal(describeRunError(raw, { ...own, errorOnOwnKey: false }).label, 'Hosted model unavailable')
    assert.equal(describeRunError(raw, { provider: 'anthropic' }).link?.href, '/settings/models')
    assert.equal(describeRunError(raw).link?.href, '/settings/models')
  }
  assert.equal(describeRunError('model error: 402 OpenRouter insufficient credits').link?.href, credits)
  assert.equal(describeRunError('model error: BudgetExhausted', own).link?.href, '/settings/models')
  assert.equal(describeRunError('401 invalid key', own).link?.href, '/settings/models')
  for (const other of ['model error: 429 quota exceeded', 'model error: Scout reached the daily credit cap.', 'prompt is too long: 402 tokens']) {
    assert.equal(describeRunError(other, own).link, undefined)
  }
  assert.equal(describeRunError('model error: usage_limit_reached', { provider: 'openai-codex' }).label, 'ChatGPT usage limit reached')
  assert.equal(describeRunError('model error: model not supported', { provider: 'openai-codex' }).switchModel, true)
})

test('only the latest resumable failure has recovery buttons after reopening', () => {
  const at = '2026-12-10T00:00:00Z'
  const pair = [{ role: 'user', text: 'go', at }, { role: 'assistant', text: '', at, calls: [], error: describeRunError(noFunds, { provider: 'openrouter' }) }]
  const view = { agent: 'scout', handle: 'scout.test', model: 'other/model', models: [], computers: [], thread: 't', threads: [], hidden: 0, items: [...pair, ...pair], retry: true } as ChatView
  const log = (v: ChatView) => String(chatPage(v).body).split('id="log"')[1].split('id="queued"')[0]
  const html = log(view)
  assert.equal(html.split(`href="${credits}" target="_blank" rel="noopener noreferrer"`).length, 3)
  assert.equal(html.match(/data-resume/g)?.length, 1)
  assert.equal(html.match(/data-switch-model/g)?.length, 1)
  assert.doesNotMatch(html, /href="\/billing|href="https:\/\/example/)
  assert.doesNotMatch(log({ ...view, retry: false }), /data-resume|data-switch-model/)
  assert.doesNotMatch(log({ ...view, interrupted: true }), /data-switch-model|>Retry</)
})

test('an old stored error shows as a quiet row, never the raw code', () => {
  const now = '2026-12-10T00:00:00Z'
  const view = {
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 't', threads: [], hidden: 0,
    items: [
      { role: 'user', text: 'continue', at: now },
      { role: 'assistant', text: '', at: now, calls: [], error: describeRunError('UND_ERR_SOCKET error') },
      { role: 'user', text: 'again', at: now },
      { role: 'assistant', text: '', at: now, calls: [], error: describeRunError('your credit is used up; add more on Billing') },
    ],
  } as ChatView
  const body = String(chatPage(view).body)
  const log = body.slice(body.indexOf('id="log"'), body.indexOf('id="queued"'))
  assert.match(log, /<div class="run-end quiet" title="UND_ERR_SOCKET error"><svg[^]*?<span class="what">Connection dropped<\/span><\/div>/)
  assert.match(log, /<div class="run-end action"[^>]*>.*<span class="what">Out of credit<\/span><a href="\/settings\/models">Model connections<\/a><\/div>/)
  // The code is only in the tooltip, and no loud error pill is drawn.
  assert.doesNotMatch(log.replace(/title="[^"]*"/g, ''), /UND_ERR_SOCKET/)
  assert.doesNotMatch(log, /<p class="error"/)
  assert.match(runEndHtml(describeRunError('fetch failed'), true), /class="run-end quiet resume".*<button type="button" data-resume>Retry<\/button>/)
})

test('the Activity page words a failed run the same way', () => {
  const at = '2026-12-10T00:00:00.000Z'
  const run = { kind: 'chat', via: 'web', thread: 't', model: 'p/m', status: 'error', error: 'UND_ERR_SOCKET error', startedAt: at, finishedAt: at, durationMs: 1, modelCalls: 1, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsdMicros: 0, chargedUsdMicros: 0, toolCalls: 0, approvals: { asked: 0, approved: 0, denied: 0, auto: 0 }, createdAt: at }
  const html = String(activityPage({ agent: 'scout', handle: 'scout.test', filter: 'all', zone: 'UTC', runs: [{ rkey: 'a', value: run }], month: { runs: 1, failed: 1, chargedUsd: 0, tokens: 0 }, threads: new Map(), machines: new Map(), modelName: () => 'Model' } as never).body)
  assert.match(html, /<p class="run-error quiet" title="UND_ERR_SOCKET error">Connection dropped<\/p>/)
})

// Run with CHROME=/path/to/chromium. A run that fails live gets the same row as a stored failure, with Retry.
test('a live failure draws the quiet row with Retry, the same size as the work row', { skip: !process.env.CHROME }, async (t) => {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const now = '2026-12-10T00:00:00Z'
  const call = { id: 'c', tool: 'bash', arguments: JSON.stringify({ command: 'true', call_intention: 'Push the fix' }), output: 'ok' }
  const view = {
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [], thread: 't', threads: [], hidden: 0,
    items: [{ role: 'user', text: 'go', at: now }, { role: 'assistant', text: '', at: now, calls: [call], error: describeRunError('UND_ERR_SOCKET error') }, { role: 'user', text: 'again', at: now }],
    run: { id: 'r1', since: 0, approvals: [] },
  } as ChatView
  view.models = [{ provider: 'faux', id: 'plain', name: 'Plain' }]
  const failure = describeRunError(noFunds, { provider: 'openrouter', errorOnOwnKey: true })
  const posts: { path: string; body: Record<string, string> }[] = []
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(5000)
  const errors: Error[] = []
  page.on('pageerror', (e) => errors.push(e))
  await page.route('http://chat.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (path === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    if (path === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: String(chatPage(view).body).replace(APP_RAIL, '') })
    if (path === '/agents/scout/runs/r1') return route.fulfill({ json: { status: 'error', error: failure.label, errorTone: failure.tone, errorLink: failure.link, switchModel: failure.switchModel, retry: true, events: [], next: 0 } })
    if (path === '/agents/scout/model' || path === '/agents/scout/resume') {
      posts.push({ path, body: route.request().postDataJSON() })
      return route.fulfill({ json: { run: 'r2' } })
    }
    if (path === '/agents/scout/runs/r2') return route.fulfill({ json: { status: 'done', events: [], next: 0 } })
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  })
  await page.goto('http://chat.test/agents/scout?thread=t')
  const live = page.locator('#log>.run-end.action')
  await live.waitFor()
  assert.equal(await live.locator('.what').textContent(), 'Not enough OpenRouter credit')
  assert.equal(await live.locator('a').getAttribute('href'), credits)
  assert.equal(await live.locator('a').getAttribute('target'), '_blank')
  assert.equal(await live.locator('a').getAttribute('rel'), 'noopener noreferrer')
  assert.equal(await live.locator('button[data-resume]').textContent(), 'Retry')
  const box = (sel: string) => page.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return { h: r.height, fs: s.fontSize } })
  const work = await box('#log details.work>summary')
  const row = await box('#log>.run-end.quiet')
  assert.equal(row.fs, work.fs)
  assert.equal(row.h, work.h)
  const icon = async (sel: string) => (await page.locator(sel).first().boundingBox())!
  const [wi, ri] = [await icon('#log details.work>summary>.dot svg.wrench'), await icon('#log>.run-end.quiet>svg')]
  assert.equal(ri.width, wi.width)
  assert.ok(Math.abs(ri.x - wi.x) <= 1, `icons line up: ${ri.x} vs ${wi.x}`)
  assert.equal(await page.locator('#log p.error').count(), 0)
  await live.locator('[data-switch-model]').click()
  await page.locator('#model-menu [role=option][data-value="faux/plain"]').click()
  await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Set for this thread')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].body.provider, 'faux')
  assert.equal(posts[0].body.model, 'plain')
  await live.locator('[data-resume]').click()
  await live.waitFor({ state: 'detached' })
  assert.deepEqual(posts.map((p) => [p.path, p.body.thread]), [['/agents/scout/model', 't'], ['/agents/scout/resume', 't']])
  assert.deepEqual(errors, [])
})
