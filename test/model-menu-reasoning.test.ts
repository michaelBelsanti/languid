import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { chromium } from 'playwright-core'
import { agentSettingsPage } from '../src/agent-settings.ts'
import { createModels } from '../src/models.ts'
import { APP_RAIL, CHAT_JS, FONT_FILES, STYLE_CSS, STYLE_HREF, chatPage, modelMenuRest, type ChatView } from '../src/web.ts'

const INKLING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high']
const view: ChatView = {
  agent: 'scout', handle: 'scout.test', model: 'languid/inkling-2-small', reasoning: 'medium',
  houseModels: ['languid/inkling-2-small'], favoriteModels: [], recentModels: [],
  models: [
    { provider: 'languid', id: 'inkling-2-small', name: 'Inkling 2 Small', connection: 'languid', cost: { input: 0.3, output: 1 }, levels: INKLING_LEVELS },
    { provider: 'faux', id: 'plain', name: 'Plain', connection: 'languid' },
  ],
  computers: [], thread: 't', threads: [{ rkey: 't', title: 'Thread', name: 'Thread', preview: '', updatedAt: '2026-12-03T00:00:00Z' }], items: [], hidden: 0,
}

test("Languid's picks are listed once, not again under their connection", () => {
  const html = String(chatPage(view).body)
  assert.equal((html.match(/role="option" class="opt" data-value="languid\/inkling-2-small"/g) ?? []).length, 1)
  assert.match(html, /data-value="faux\/plain"/)
  // With many models, Show all counts what it adds, not the picks above it.
  const many: ChatView = { ...view, models: [...view.models, ...Array.from({ length: 10 }, (_, i) => ({ provider: 'faux', id: `m${i}`, name: `M${i}`, connection: 'languid' as const }))] }
  assert.match(String(chatPage(many).body), /Show all 11</)
  assert.doesNotMatch(modelMenuRest(many).languid, /inkling-2-small/)
})

test('GPT-6.3 Astra never offers thinking level off in chat picker or agent settings, and clamps off/minimal to low', async () => {
  const catalog = await createModels()
  for (const provider of ['openai', 'openai-codex'] as const) {
    const m = catalog.getModel(provider, 'gpt-6.3-astra')
    assert.ok(m, `${provider}/gpt-6.3-astra in catalog`)
    const levels = getSupportedThinkingLevels(m)
    assert.ok(!levels.includes('off'), `${provider}/gpt-6.3-astra must not support off`)
    for (const incoming of ['off', 'minimal'] as const) {
      const html = String(
        chatPage({
          ...view,
          model: `${provider}/gpt-6.3-astra`,
          reasoning: incoming,
          houseModels: [],
          models: [{ provider, id: m.id, name: m.name, connection: provider === 'openai-codex' ? 'chatgpt' : 'languid', cost: m.cost, levels }],
        }).body,
      )
      assert.match(html, /id="model" [^>]*data-reasoning="low"/)
      assert.match(html, /<span class="pill-note">Low<\/span>/)
      assert.match(html, /data-level="off" aria-pressed="false" hidden>Off<\/button>/)
      assert.match(html, /data-level="low" aria-pressed="true">Low<\/button>/)
      assert.match(html, /data-level="xhigh" aria-pressed="false">X-high<\/button>/)
      assert.match(html, /data-level="max" aria-pressed="false">Max<\/button>/)

      const settingsHtml = String(
        agentSettingsPage({
          agent: 'scout',
          handle: 'scout.test',
          handleDomain: '.test',
          did: 'did:plc:test',
          sub: 'model',
          model: { provider, id: m.id },
          models: [{ provider, id: m.id, name: m.name, contextWindow: m.contextWindow, levels }],
          reasoning: incoming,
          systemPrompt: 'hi',
          compaction: {},
          wakeOnJobEnd: false,
          computers: [],
          rules: [],
          blocks: [],
          defaultPolicy: '{}',
          writeRules: [],
        }).body,
      )
      const select = settingsHtml.match(/<select name="reasoning"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? ''
      assert.doesNotMatch(select, /value="off"/)
      assert.match(select, /<option value="low" selected>Low reasoning<\/option>/)
      assert.match(select, /<option value="xhigh">X-high reasoning<\/option>/)
      assert.match(select, /<option value="max">Max reasoning<\/option>/)
    }
  }
})

// Run with CHROME=/path/to/chromium node --test test/model-menu-reasoning.test.ts.
test('the model menu shows reasoning levels and saves the one picked', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const saved: Record<string, unknown>[] = []
  for (const size of [{ width: 1280, height: 900 }, { width: 393, height: 852 }]) {
    const page = await browser.newPage({ viewport: size })
    await page.route('http://chat.test/**', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/agents/scout') {
        return route.fulfill({ contentType: 'text/html', body: String(chatPage(view).body).replace(APP_RAIL, '') })
      }
      if (url.pathname === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
      if (url.pathname === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
      if (url.pathname === '/agents/scout/model') {
        saved.push(route.request().postDataJSON())
        return route.fulfill({ json: {} })
      }
      const font = FONT_FILES[url.pathname]
      if (font) return route.fulfill({ contentType: font.type, body: font.data })
      return route.fulfill({ json: {} })
    })
    await page.goto('http://chat.test/agents/scout?thread=t')
    // The model is in the composer's + menu (5d58554d).
    await page.locator('#plus').click()
    await page.locator('#model').click()
    const levels = page.locator('#model-menu .menu-reasoning .level:visible')
    assert.deepEqual(await levels.allTextContents(), ['Off', 'Low', 'Medium', 'High'])
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll at ${size.width}px`)
    await page.locator('#model-menu .level[data-level="high"]').click()
    await page.waitForFunction(() => document.querySelector('#model .pill-note')?.textContent === 'High')
    assert.equal(await page.locator('#model-menu .level[data-level="high"]').getAttribute('aria-pressed'), 'true')
    // A model that doesn't reason has no row.
    await page.locator('#model-menu [role=option][data-value="faux/plain"]').click()
    // The model is in the composer's + menu (5d58554d).
    await page.locator('#plus').click()
    await page.locator('#model').click()
    assert.equal(await page.locator('#model-menu .menu-reasoning').isVisible(), false)
    await page.close()
  }
  assert.deepEqual(saved[0], { provider: 'languid', model: 'inkling-2-small', thread: 't', reasoning: 'high', speed: 'fast' })
})
