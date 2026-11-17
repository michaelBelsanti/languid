import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { CHAT_JS } from '../src/web.ts'

test('model search filters names, IDs, makers and providers and navigates visible results', () => {
  const element = <T extends object>(extra: T) => ({ hidden: false, ...extra })
  const listeners: Record<string, (ev?: any) => void> = {}
  const search = element({ value: '', addEventListener: (_: string, fn: any) => { listeners.input = fn }, focus: () => { document.activeElement = search } })
  const option = (label: string, value: string, maker: string) => element({
    dataset: { label, value },
    parentElement: element({ dataset: { maker }, classList: { contains: (name: string) => name === 'model-row' } }),
    closest: () => null,
    focus() { document.activeElement = this },
    click() { listeners.click({ target: { closest: () => this } }) },
  })
  const a = option('Claude Sonnet', 'anthropic/claude-sonnet-4', 'Anthropic')
  const b = option('GPT', 'openai/gpt-5', 'OpenAI')
  const chip = (maker: string, pressed: boolean) => {
    const attrs = new Map([['aria-pressed', String(pressed)]])
    return { dataset: { maker }, closest: () => null as any, setAttribute: (n: string, v: string) => attrs.set(n, v), pressed: () => attrs.get('aria-pressed') === 'true' }
  }
  const chips = [chip('', true), chip('OpenAI', false)]
  for (const c of chips) c.closest = () => c
  const options = [a, b]
  const groups = options.map((o) => element({ querySelectorAll: () => [o] }))
  const empty = element({})
  const list = element({
    hidden: true,
    querySelector: (s: string) => s === '.menu-empty' ? empty : s === '.menu-chips' ? { addEventListener: (_: string, fn: any) => { listeners.chip = fn } }
      : s === '.chip[aria-pressed=true]' ? chips.find((c) => c.pressed()) : search,
    querySelectorAll: (s: string) => s === '[role=group]' ? groups : s === '.chip' ? chips : options,
    addEventListener: (name: string, fn: any) => { listeners[name] = fn },
  })
  const pill = { addEventListener: (_: string, fn: any) => { listeners.open = fn }, setAttribute() {}, focus() { document.activeElement = pill } }
  const document = { activeElement: null as any, addEventListener() {} }
  let chosen: unknown
  const source = CHAT_JS.slice(CHAT_JS.indexOf('  const menus = []'), CHAT_JS.indexOf('  /** Show value'))
  vm.runInNewContext(source + '\nmenu(pill, list, choose)', { document, pill, list, choose: (o: unknown) => { chosen = o } })
  listeners.open()
  assert.equal(document.activeElement, search)
  for (const query of ['SONNET', 'claude-sonnet-4', 'anthropic sonnet']) {
    search.value = query
    listeners.input()
    assert.equal(a.hidden, false)
    assert.equal(b.hidden, true)
    assert.equal(b.parentElement.hidden, true, 'search also hides the favorite button in the row')
    assert.equal(groups[1].hidden, true)
    assert.equal(empty.hidden, true)
  }
  // A maker chip narrows the list on its own, and the search text matches makers too.
  search.value = ''
  listeners.chip({ target: chips[1] })
  assert.equal(a.hidden, true)
  assert.equal(b.hidden, false)
  listeners.chip({ target: chips[0] })
  search.value = 'openai'
  listeners.input()
  assert.equal(a.hidden, true)
  assert.equal(b.hidden, false)
  search.value = 'missing'
  listeners.input()
  assert.equal(empty.hidden, false)
  const key = (key: string) => listeners.keydown({ key, preventDefault() {} })
  key('ArrowDown') // No results must not throw.
  key('Enter')
  assert.equal(chosen, undefined)
  search.value = 'gpt'
  listeners.input()
  key('ArrowDown')
  assert.equal(document.activeElement, b)
  search.focus()
  key('Enter')
  assert.equal(chosen, b)
  assert.equal(list.hidden, true)
  listeners.open()
  assert.equal(search.value, '')
  assert.ok(chips[0].pressed())
  assert.ok(options.every((o) => !o.hidden))
  key('Escape')
  assert.equal(document.activeElement, pill)
})
