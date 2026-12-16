// forms.js: a plain form's button shows it's working at once and can't send twice; script-run forms are left alone.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { FORMS_JS, FORMS_JS_HREF, page } from '../src/web.ts'

class FakeButton {
  innerHTML = 'Add bot'
  offsetWidth = 90
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  classes = new Set<string>()
  classList = { contains: (c: string) => this.classes.has(c) }
  get textContent() { return this.innerHTML.replace(/<[^>]+>/g, '') }
  setAttribute(k: string, v: string) { this.attrs.set(k, v) }
  getAttribute(k: string) { return this.attrs.get(k) ?? null }
  removeAttribute(k: string) { this.attrs.delete(k) }
}
class FakeForm {
  target = ''
  dataset: Record<string, string> = {}
  button = new FakeButton()
  hasAttribute(name: string) { return name === 'data-no-busy' ? this.noBusy : false }
  noBusy = false
  querySelector() { return this.button }
  querySelectorAll() { return this.button.attrs.get('aria-busy') ? [this.button] : [] }
}

test('a submitted form says what it is doing, once, and the back button restores it', () => {
  const listeners: Record<string, (e: any) => void> = {}
  const submits: ((e: unknown) => void)[] = []
  const timers: (() => void)[] = []
  const forms: FakeForm[] = []
  vm.runInNewContext(FORMS_JS, {
    document: { addEventListener: (t: string, f: any) => (t === 'submit' ? submits.push(f) : (listeners[t] = f)), querySelectorAll: () => forms.filter((f) => f.dataset.busy) },
    addEventListener: (t: string, f: any) => (listeners[`window:${t}`] = f),
    HTMLFormElement: FakeForm,
    HTMLButtonElement: FakeButton,
    setTimeout: (f: () => void) => timers.push(f),
    URL,
    location: { href: 'https://languid.test/settings' },
    history: { replaceState: () => undefined },
  })
  const form = new FakeForm()
  forms.push(form)
  let prevented = 0
  const submit = (f: FakeForm, defaultPrevented = false) => {
    for (const l of submits) l({ target: f, submitter: f.button, defaultPrevented, preventDefault: () => prevented++ })
  }

  submit(form)
  assert.equal(form.button.attrs.get('aria-busy'), 'true')
  assert.match(form.button.innerHTML, /^<svg class="shell running"[^>]*aria-hidden="true">.*<\/svg>Adding…$/)
  assert.equal(form.button.style.minWidth, '90px')
  submit(form)
  assert.equal(prevented, 1, 'a second press is not sent')

  listeners['window:pageshow']({ persisted: true })
  assert.equal(form.button.innerHTML, 'Add bot')
  assert.equal(form.button.attrs.has('aria-busy'), false)
  assert.equal(form.dataset.busy, undefined)

  // A switch says it's busy but keeps its look.
  const sw = new FakeForm()
  sw.button.innerHTML = '<span class="lbl">On</span><span class="track"></span>'
  sw.button.setAttribute('role', 'switch')
  submit(sw)
  assert.equal(sw.button.attrs.get('aria-busy'), 'true')
  assert.equal(sw.button.innerHTML, '<span class="lbl">On</span><span class="track"></span>')

  // An account row keeps its avatar and handle: CSS turns the avatar into the arc, so the row doesn't move.
  const acct = new FakeForm()
  acct.button.innerHTML = '<span class="avatar">C</span><span class="handle">c.test</span>'
  acct.button.classes.add('acct')
  submit(acct)
  assert.equal(acct.button.attrs.get('aria-busy'), 'true')
  assert.equal(acct.button.innerHTML, '<span class="avatar">C</span><span class="handle">c.test</span>')

  // A form a script handles, and one that opts out, are left alone.
  const scripted = new FakeForm()
  submit(scripted, true)
  assert.equal(scripted.button.innerHTML, 'Add bot')
  const optOut = new FakeForm()
  optOut.noBusy = true
  submit(optOut)
  assert.equal(optOut.button.innerHTML, 'Add bot')
})

test('every app page loads forms.js', () => {
  assert.ok(String(page(200, 'X · Languid', '<p>x</p>', { app: true }).body).includes(`<script src="${FORMS_JS_HREF}" defer></script>`))
})
