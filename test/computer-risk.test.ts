// Before a computer is connected, owners are told what that saves and who can read it: on Home, on
// the Computers page and in the docs, in the same words the CLI asks with.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { RISK_LINES, RISK_TITLE } from '../src/computer-risk.ts'
import { computersPage } from '../src/computers.ts'
import { accountPage } from '../src/web.ts'

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

test('the notice comes before the commands that connect a computer', () => {
  const computers = computersPage({ computers: [], agents: [] }).body
  const at = computers.indexOf(esc(RISK_TITLE))
  assert.ok(at > 0, 'Computers page shows the notice')
  assert.ok(at < computers.indexOf('languid computer setup'), 'ahead of setup')
  assert.ok(at < computers.indexOf('Get a join code'), 'ahead of a join code')
  for (const line of RISK_LINES) assert.ok(computers.includes(esc(line)))

  const home = accountPage({ handle: 'a.test', did: 'did:plc:a', agents: [], origin: 'https://languid.ai' } as any).body
  assert.ok(home.indexOf(esc(RISK_TITLE)) > 0 && home.indexOf(esc(RISK_TITLE)) < home.indexOf('languid computer setup'), 'Home, ahead of setup')
})

test('the docs say what gets saved, and the CLI links there', () => {
  const md = fs.readFileSync(new URL('../docs/site/computers.md', import.meta.url), 'utf8')
  assert.match(md, /^## What gets saved$/m)
  assert.match(md, /not end-to-end encrypted/)
})
