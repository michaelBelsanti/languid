// The warning pds.languid.ai's consent page shows when an app asks to write an agent's approval answers
// (deploy/fly/pds-approval-warning.mjs, Cameron 2026-12-11). Runs in Chromium with CHROME set, like the other page tests.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { chromium } from 'playwright-core'
import { NSID, SCRIPT, TEXT } from '../deploy/fly/pds-approval-warning.mjs'

const root = path.resolve(import.meta.dirname, '..')

test('the warning script parses, names the collection, and is styled and built into the PDS image', () => {
  assert.doesNotThrow(() => new vm.Script(SCRIPT))
  assert.equal(NSID, 'ai.languid.tool.approval')
  assert.match(fs.readFileSync(path.join(root, 'deploy/fly/pds-theme.css'), 'utf8'), /\.languid-warn\s*\{/)
  const docker = fs.readFileSync(path.join(root, 'deploy/fly/pds-beta.Dockerfile'), 'utf8')
  assert.ok(docker.indexOf('pds-forgot-link.mjs') < docker.indexOf('RUN node /app/pds-approval-warning.mjs'), 'after the forgot link, whose scripts list it extends')
  assert.match(fs.readFileSync(path.join(root, '.dockerignore'), 'utf8'), /^!deploy\/fly\/pds-approval-warning\.mjs$/m)
})

test('the consent page warns once when the approvals collection is asked for, and not otherwise', { skip: !process.env.CHROME && 'CHROME not set' }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME })
  try {
    const page = await browser.newPage()
    const html = (rows: string) => `<!doctype html><body><div id="root"><form><table>${rows}</table><button type="submit">Authorize</button></form></div><script>${SCRIPT}</script></body>`
    // The app renders its list after load; each NSID is split by <wbr>.
    await page.setContent(html(''))
    assert.equal(await page.locator('#languid-approval-warning').count(), 0)
    await page.evaluate(() => {
      document.querySelector('table')!.innerHTML = '<tr><td><code>ai.<wbr>languid.<wbr>tool.<wbr>approval</code></td></tr><tr><td><code>ai.languid.file</code></td></tr>'
    })
    await page.waitForSelector('#languid-approval-warning')
    assert.equal(await page.locator('.languid-warn').count(), 1)
    assert.equal(await page.locator('#languid-approval-warning').textContent(), TEXT)
    assert.equal(await page.locator('#languid-approval-warning').getAttribute('role'), 'alert')
    assert.equal(await page.evaluate(() => document.body.firstElementChild?.id), 'languid-approval-warning', 'outside the app root')
    await page.setContent(html('<tr><td><code>ai.languid.file</code></td></tr>'))
    await page.waitForTimeout(50)
    assert.equal(await page.locator('#languid-approval-warning').count(), 0, 'other collections get no warning')
  } finally {
    await browser.close()
  }
})
