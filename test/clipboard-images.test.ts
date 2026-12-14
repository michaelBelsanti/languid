import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { ATTACHMENTS_JS } from '../src/attachments.ts'
import { HOME_JS, homeMain, type HomeView } from '../src/home-page.ts'
import { chromium } from 'playwright-core'
import { accountPage, CHAT_JS, STYLE_CSS } from '../src/web.ts'

class Element {
  children: Element[] = []
  hidden = false
  required = true
  textContent = ''
  value = ''
  src = ''
  type = ''
  className = ''
  listeners: Record<string, (ev?: any) => void> = {}
  classList = { add() {}, remove() {} }
  appendChild(child: Element) { this.children.push(child); return child }
  replaceChildren(...children: Element[]) { this.children = children }
  setAttribute() {}
  addEventListener(name: string, fn: (ev?: any) => void) { this.listeners[name] = fn }
  focus() {}
}

// Run the actual composer attachment code, not a separate copy of the paste handler.
function harness() {
  const input = new Element()
  const form = new Element()
  const tray = new Element()
  const status = new Element()
  const attach = new Element()
  const attachFile = new Element()
  const revoked: string[] = []
  let nextUrl = 0
  const source = ATTACHMENTS_JS
  const api = vm.runInNewContext(source + '\n;({ pending: () => pending })', {
    input, form, status, canSend() {}, upper: (s: string) => s,
    el: (_tag: string, cls = '', text = '') => Object.assign(new Element(), { className: cls, textContent: text }),
    document: {
      getElementById: (id: string) => ({ tray, attach, 'attach-file': attachFile })[id] ?? null,
      createElementNS: () => new Element(),
    },
    URL: { createObjectURL: () => `blob:${++nextUrl}`, revokeObjectURL: (url: string) => revoked.push(url) },
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    FileReader: class {
      result = ''
      onload?: () => void
      readAsDataURL(blob: any) { this.result = `data:${blob.type};base64,aW1hZ2U=`; this.onload!() }
    },
  })
  return {
    input, form, tray, status, attach, attachFile, revoked, ...api,
    paste(clipboardData?: any) {
      let prevented = false
      input.listeners.paste({ clipboardData, preventDefault() { prevented = true } })
      return prevented
    },
    async ready() { await Promise.all(api.pending().map((p: any) => p.ready)) },
  }
}
const image = (type = 'image/png', size = 100) => ({ type, size })
const item = (file: ReturnType<typeof image> | null) => ({ kind: 'file', type: file?.type ?? 'image/png', getAsFile: () => file })

test('pasted image files become removable previews and model-ready base64 parts', async () => {
  const h = harness()
  assert.equal(h.paste({ files: [image()], types: ['Files'] }), true)
  await h.ready()
  const p = h.pending()[0]
  assert.equal(p.data, 'aW1hZ2U=')
  assert.equal(p.mimeType, 'image/png')
  assert.equal(h.tray.hidden, false)
  assert.equal(h.input.required, false, 'image-only messages are allowed')
  assert.equal(h.tray.children[0].children[0].src, 'blob:1')
  h.tray.children[0].children[1].listeners.click()
  assert.equal(h.pending().length, 0)
  assert.equal(h.tray.hidden, true)
  assert.equal(h.input.required, true)
  assert.deepEqual(h.revoked, ['blob:1'])
})

test('image clipboard items work without a file list and null items are ignored', async () => {
  const h = harness()
  assert.equal(h.paste({ items: [item(null), item(image('image/jpeg'))] }), true)
  await h.ready()
  assert.equal(h.pending().length, 1)
  assert.equal(h.pending()[0].mimeType, 'image/jpeg')
})

test('the same image exposed as both a file and an item is attached once', async () => {
  const h = harness()
  const file = image()
  h.paste({ files: [file], items: [item(file)], types: ['Files'] })
  await h.ready()
  assert.equal(h.pending().length, 1)
})

test('mixed text and images preserve native text paste; text-only and missing clipboards are untouched', async () => {
  const h = harness()
  assert.equal(h.paste(), false)
  assert.equal(h.paste({ files: [], items: [], types: ['text/plain'] }), false)
  assert.equal(h.paste({ files: [image()], types: ['Files', 'text/plain'] }), false)
  await h.ready()
  assert.equal(h.pending().length, 1)
})

test('clipboard images use the same MIME, count and size limits as selected files', async () => {
  const h = harness()
  h.paste({ files: [image('image/svg+xml')], types: ['Files'] })
  assert.match(h.status.textContent, /PNG, JPEG, GIF or WebP/)
  assert.equal(h.pending().length, 0)
  h.paste({ files: Array.from({ length: 5 }, () => image()), types: ['Files'] })
  await h.ready()
  assert.equal(h.pending().length, 4)
  assert.match(h.status.textContent, /at most 4/)
  const huge = harness()
  huge.paste({ files: [image('image/gif', 5 * 1024 * 1024 + 1)], types: ['Files'] })
  await huge.ready()
  assert.equal(huge.pending().length, 0)
  assert.match(huge.status.textContent, /over 5 MB/)
  assert.deepEqual(huge.revoked, ['blob:1'])
})

test('the chat and Home run the same image code', () => {
  assert.ok(CHAT_JS.includes(ATTACHMENTS_JS))
  assert.ok(HOME_JS.includes(ATTACHMENTS_JS))
})

test("Home's box has the elements the image code binds to", () => {
  const v = { approval: 'ask', waiting: 0, suggestions: [], computers: [], tools: { mcp: false, discord: false, telegram: false, models: [] }, setupHidden: true, greeting: 'Morning', install: {}, mcpUrl: '', os: 'mac' } as unknown as HomeView
  const html = homeMain(v, { agent: 'scout.test', name: 'Scout' })
  const form = html.slice(html.indexOf('<form class="ask"'), html.indexOf('</form>'))
  for (const id of ['tray', 'attach', 'attach-file']) assert.match(form, new RegExp(`id="${id}"`))
  assert.match(form, /role="status"/)
})

// In a real browser: an image pasted into Home's box shows as a thumbnail, and Send carries it to the agent's send
// endpoint, then opens the new thread. Run with CHROME=/path/to/chromium.
test('Home: a pasted image previews, sends with the message and opens its thread', { skip: !process.env.CHROME }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  t.after(() => browser.close())
  const v = {
    os: 'mac', install: {}, mcpUrl: '', computers: [], tools: { mcp: false, discord: false, telegram: false, models: [] }, waiting: 0,
    greeting: 'Evening, Cameron', suggestions: [], setupHidden: true, now: 0,
    picker: { model: 'languid/inkling', models: [{ provider: 'languid', id: 'inkling', name: 'Inkling 2 Small', image: true }] },
  } as unknown as HomeView
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } })
  const pageErrors: Error[] = []
  page.on('pageerror', (err) => pageErrors.push(err))
  let sent: { text: string; images: { data: string; mimeType: string }[] } = { text: '', images: [] }
  await page.route('http://home.test/**', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><link rel="stylesheet" href="/app.css"><body class="app"><main>${homeMain(v, { agent: 'scout', name: 'Scout' })}<script src="/home.js"></script></main>` })
    if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: STYLE_CSS })
    if (url.pathname === '/home.js') return route.fulfill({ contentType: 'text/javascript', body: HOME_JS })
    if (url.pathname === '/agents/scout/send') {
      sent = route.request().postDataJSON()
      return route.fulfill({ json: { thread: 't1', run: 'r1' } })
    }
    if (url.pathname === '/agents/scout') return route.fulfill({ contentType: 'text/html', body: 'thread page' })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://home.test/')
  // With a model to pick, + opens a menu: Add image, then the model.
  await page.locator('#plus').click()
  assert.equal(await page.locator('#attach').isVisible(), true, '+ opens Add image')
  assert.equal(await page.locator('#plus-menu #model').isVisible(), true, 'and the model')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.go').isVisible(), false, 'Send waits for something to send')
  await page.locator('textarea').fill('What is in this picture?')
  // A 1×1 PNG, pasted as a browser does: a ClipboardEvent whose DataTransfer holds the file.
  await page.locator('textarea').evaluate((box) => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.locator('#tray .thumb:not(.loading) img').waitFor()
  assert.equal(await page.locator('#tray').isVisible(), true)
  assert.equal(await page.locator('.go').textContent(), 'Send')
  assert.equal(await page.locator('.go').isVisible(), true)
  await page.locator('textarea').press('Enter')
  await page.waitForURL('http://home.test/agents/scout?thread=t1')
  assert.equal(sent.text, 'What is in this picture?')
  assert.equal(sent.images.length, 1)
  assert.equal(sent.images[0].mimeType, 'image/png')
  assert.ok(sent.images[0].data.length > 20)
  assert.deepEqual(pageErrors, [])
})

test("Home's page lets the box preview pasted images (blob: in img-src), as the chat does", () => {
  const home = { os: 'mac', install: {}, mcpUrl: '', computers: [], tools: { mcp: false, discord: false, telegram: false, models: [] }, waiting: 0, greeting: 'Hi', suggestions: [], setupHidden: true, now: 0 } as unknown as HomeView
  const p = accountPage({ handle: 'a.test', did: 'did:plc:a', agents: ['scout'], home } as Parameters<typeof accountPage>[0])
  assert.match(String(p.headers['content-security-policy']), /img-src [^;]*blob:/)
})
