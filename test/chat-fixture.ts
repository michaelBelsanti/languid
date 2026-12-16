// A chat page in Chromium with the service faked: /send starts a run and each poll of it hands out the next
// batch of events from `polls`. For the Chrome layout tests (they run with CHROME set).
import type { Browser, Page } from 'playwright-core'
import { TILES_JS, TILES_JS_HREF } from '../src/tiles-js.ts'
import { APP_RAIL, CHAT_JS, FONT_FILES, STYLE_CSS, STYLE_HREF, chatPage, type ChatItem } from '../src/web.ts'

export type RunEvent = Record<string, unknown> & { type: string }

const LONG_REPLY = [
  'Here is what I found, in order.',
  '',
  '## The short version',
  '',
  'The build fails because `pnpm` resolves two copies of the parser. Pinning it fixes both packages:',
  '',
  '- Pin `@atproto/lex` to one version in the workspace root.',
  '- Remove the stale lockfile entry.',
  '  - Then run the install again.',
  '- Rebuild.',
  '',
  '```ts',
  "import { parse } from '@atproto/lex'",
  '// One copy only.',
  "export const schema = parse({ id: 'ai.languid.thread', version: 2 })",
  '```',
  '',
  '> The second copy came from an old preview build.',
  '',
  '| Package | Before | After |',
  '| --- | --- | --- |',
  '| lex | 0.3.1, 0.4.0 | 0.4.0 |',
  '| api | 0.12.2 | 0.12.2 |',
  '',
  'The log is at https://example.com/a/really/long/path/that/keeps/going/without/any/spaces/at/all/so/it/has/to/wrap/somewhere/sensible/build.log for reference.',
].join('\n')

/** A thread long enough to scroll: `turns` exchanges, every third reply in full markdown. */
export function historyItems(turns: number): ChatItem[] {
  const at = '2026-12-01T00:00:00Z'
  const items: ChatItem[] = []
  for (let i = 0; i < turns; i++) {
    items.push({ role: 'user', text: `Question ${i + 1}: can you look at the build again?`, at })
    items.push({ role: 'assistant', text: i % 3 === 2 ? LONG_REPLY : `Answer ${i + 1}. It passes now; nothing else changed.`, at, calls: [] })
  }
  return items
}

export interface ChatFixture {
  page: Page
  /** Batches handed out by the run's polls, in order; once empty, the run is done. */
  polls: RunEvent[][]
  /** Every body POSTed to /send. */
  sends: unknown[]
  /** Every body POSTed to the run's /approve. */
  answers: unknown[]
}

export async function openChat(browser: Browser, opts: { width: number; height: number; items: ChatItem[]; firstChat?: boolean; firstDraft?: string; dark?: boolean; reducedMotion?: boolean; mobile?: boolean; run?: boolean; polls?: RunEvent[][]; tiles?: Record<string, unknown>; csp?: boolean }): Promise<ChatFixture> {
  const view = chatPage({
    agent: 'scout', handle: 'scout.test', model: 'test/model', models: [], computers: [],
    ...(opts.firstChat ? { firstChat: true, firstDraft: opts.firstDraft, threads: [] } : {
      thread: 't', threads: [{ rkey: 't', title: 'Build', name: 'Build', preview: 'Build', updatedAt: '2026-12-01T00:00:00Z' }],
    }),
    items: opts.items, hidden: 0,
    ...(opts.run ? { run: { id: 'r1', since: 0, approvals: [] } } : {}),
  })
  // The server fills in the rail; the fixture leaves it empty.
  const html = String(view.body).replace(APP_RAIL, '')
  const page = await browser.newPage({
    viewport: { width: opts.width, height: opts.height },
    colorScheme: opts.dark ? 'dark' : 'light',
    reducedMotion: opts.reducedMotion ? 'reduce' : 'no-preference',
    ...(opts.mobile ? { isMobile: true, hasTouch: true } : {}),
  })
  const fx: ChatFixture = { page, polls: opts.polls ?? [], sends: [], answers: [] }
  // Every node added to the thread after load, with its classes as it went in (window.added).
  await page.addInitScript(() => {
    const added: string[] = []
    Object.assign(window, { added })
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement) added.push(n.className)
      }).observe(document.getElementById('log')!, { childList: true, subtree: true })
    })
  })
  let next = 0
  await page.route('http://chat.test/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === STYLE_HREF) return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (path === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: html, ...(opts.csp ? { headers: { 'content-security-policy': String(view.headers?.['content-security-policy']) } } : {}) })
    if (path === new URL(TILES_JS_HREF, 'http://x').pathname) return route.fulfill({ contentType: 'text/javascript', body: TILES_JS })
    if (path === '/agents/scout/tile') {
      const tile = opts.tiles?.[new URL(req.url()).searchParams.get('uri') ?? '']
      return route.fulfill({ status: tile ? 200 : 404, contentType: 'application/json', body: JSON.stringify(tile ?? { error: 'NotFound' }) })
    }
    if (path === '/chat.js') return route.fulfill({ contentType: 'text/javascript', body: CHAT_JS })
    if (path === '/agents/scout/send') {
      fx.sends.push(req.postDataJSON())
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ run: 'r1', thread: 't', since: 0 }) })
    }
    if (path === '/agents/scout/runs/r1/approve') {
      fx.answers.push(req.postDataJSON())
      return route.fulfill({ contentType: 'application/json', body: '{}' })
    }
    if (path === '/agents/scout/runs/r1') {
      const events = fx.polls.shift()
      next++
      const done = !events
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: done ? 'done' : 'running', events: events ?? [], next }) })
    }
    const font = FONT_FILES[path]
    if (font) return route.fulfill({ contentType: font.type, body: font.data })
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  })
  await page.goto('http://chat.test/agents/scout' + (opts.firstChat ? '' : '?thread=t'))
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  return fx
}

/** Where things are: the window's scroll, how far from the bottom, and a node's top in the viewport. */
export function scrollState(page: Page, selector?: string): Promise<{ y: number; fromBottom: number; top: number | null; composerTop: number }> {
  return page.evaluate((sel) => {
    const n = sel ? [...document.querySelectorAll(sel)].pop() : null
    return {
      y: window.scrollY,
      fromBottom: document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
      top: n ? n.getBoundingClientRect().top : null,
      composerTop: document.querySelector('form.composer')!.getBoundingClientRect().top,
    }
  }, selector)
}
