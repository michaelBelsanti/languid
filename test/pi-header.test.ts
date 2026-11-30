import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HEADER_COMMANDS, commandColumns } from '../packages/pi-languid/index.ts'

test('chat header commands keep at least two spaces before their description, however long the command', () => {
  for (const rows of [HEADER_COMMANDS, [...HEADER_COMMANDS, ['/a-much-longer-command', 'x']] as [string, string][]]) {
    const out = commandColumns(rows)
    const widths = new Set(out.map(([command]) => command.length))
    assert.equal(widths.size, 1, 'one column width')
    for (const [i, [command]] of out.entries()) assert.match(command, new RegExp(`^${rows[i][0]} {2,}$`))
  }
})

test('the header pi-languid draws puts every description two or more columns past the longest command', async () => {
  const { default: languid } = await import('../packages/pi-languid/index.ts')
  // The key hints read pi's global theme.
  const { initTheme } = await import('@earendil-works/pi-coding-agent')
  initTheme('dark', false)
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<void>> = {}
  const pi = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'on') return (event: string, fn: (event: unknown, ctx: unknown) => Promise<void>) => { handlers[event] = fn }
      if (prop === 'getFlag') return (flag: string) => (flag === 'languid' ? 'blip' : undefined)
      if (prop === 'getActiveTools') return () => []
      return () => undefined
    },
  })
  languid(pi as Parameters<typeof languid>[0])
  let header: ((tui: unknown, theme: unknown) => { render(width: number): string[] }) | undefined
  // Colours as real ANSI codes, so a width counted in string length (codes included) would show.
  const theme = { fg: (_c: string, s: string) => `\x1b[38;5;2m${s}\x1b[39m`, bold: (s: string) => `\x1b[1m${s}\x1b[22m` }
  const noop = () => undefined
  const ui = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'setHeader') return (factory: typeof header) => { header = factory }
      if (prop === 'theme') return { ...theme, appearance: 'dark' }
      return noop
    },
  })
  const ctx = { mode: 'tui', hasUI: false, cwd: process.cwd(), ui }
  await handlers.session_start({}, ctx).catch(() => undefined) // attaching needs a service; the header is set before that
  assert.ok(header, 'the languid session set a header')
  const lines = header!(undefined, theme).render(120).map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').trim())
  const rows = HEADER_COMMANDS.map(([command, description]) => {
    const line = lines.find((l) => l.startsWith(command) && l.endsWith(description))
    assert.ok(line, `a row for ${command}`)
    return { command, at: line!.length - description.length }
  })
  const longest = Math.max(...HEADER_COMMANDS.map(([c]) => c.length))
  for (const { command, at } of rows) assert.ok(at >= longest + 2, `${command}: description at column ${at}`)
  assert.equal(new Set(rows.map((r) => r.at)).size, 1, 'descriptions line up')
})
