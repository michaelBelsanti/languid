// Before a computer is connected, owners are told what that saves and who can read it: on Home, on
// the Computers page and in the docs, in the same words the CLI asks with.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { RISK_LINES, RISK_TITLE } from '../src/computer-risk.ts'
import { computersPage } from '../src/computers.ts'
import { homeMain } from '../src/home-page.ts'

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

test('the notice comes before the commands that connect a computer', () => {
  const computers = computersPage({ computers: [], agents: [] }).body
  const at = computers.indexOf(esc(RISK_TITLE))
  assert.ok(at > 0, 'Computers page shows the notice')
  assert.ok(at < computers.indexOf('languid computer setup'), 'ahead of setup')
  assert.ok(at < computers.indexOf('Get a join code'), 'ahead of a join code')
  for (const line of RISK_LINES) assert.ok(computers.includes(esc(line)))

  const home = homeMain(
    { os: 'mac', install: {}, mcpUrl: 'https://languid.ai/mcp', computers: [], tools: { mcp: false, discord: false, telegram: false, models: [] }, ownJob: false, waiting: 0, greeting: 'Morning, A', suggestions: [], setupHidden: false, now: Date.now() },
    { agent: 'a', name: 'a' },
  )
  assert.ok(home.indexOf(esc(RISK_TITLE)) > home.indexOf('Connect this computer'), "Home, in the Connect this computer step")
})

test('the docs say what gets saved and who can read it, and the CLI links there', () => {
  const md = fs.readFileSync(new URL('../docs/site/computers.md', import.meta.url), 'utf8')
  assert.match(md, /^## Who can read what your agents do on a computer$/m)
  assert.match(md, /end-to-end encrypted/)
  // The terminal links the page itself (RISK_DOCS_SHORT): this section has to be the first thing on it.
  assert.equal(md.match(/^## .*$/m)?.[0], '## Who can read what your agents do on a computer')
})
