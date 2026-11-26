import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { CHAT_JS } from '../src/web.ts'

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
  const source = CHAT_JS.slice(CHAT_JS.indexOf('  // Images pasted or dropped'), CHAT_JS.indexOf('  // Mic and Send sit side by side'))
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
