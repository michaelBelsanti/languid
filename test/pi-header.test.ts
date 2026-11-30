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
