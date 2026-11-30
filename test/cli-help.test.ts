import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const cli = path.resolve(import.meta.dirname, '../src/cli.ts')

test('logged-out client help omits admin commands but explicit admin help remains available', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-help-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', env: { ...process.env, LANGUID_HOME: home },
  })
  for (const args of [[], ['--help'], ['unknown', '--help']]) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /languid login/)
    assert.doesNotMatch(result.stdout, /languid admin/)
  }
  const invalid = run('--not-an-option')
  assert.equal(invalid.status, 2, invalid.stderr)
  assert.match(invalid.stderr, /unknown option --not-an-option/)
  assert.match(invalid.stderr, /languid help lists every command/)
  assert.doesNotMatch(invalid.stderr, /languid admin/)

  const admin = run('admin', '--help')
  assert.equal(admin.status, 0, admin.stderr)
  assert.match(admin.stdout, /languid admin owners/)
  assert.match(admin.stdout, /languid admin publish-lexicon/)
})

test('languid login explains a DNS failure before opening a browser', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-login-dns-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const preload = path.join(home, 'dns-failure.mjs')
  fs.writeFileSync(preload, `globalThis.fetch = async (endpoint, options) => {
    if (endpoint.href !== 'https://languid.test/oauth/login/start' || options.method !== 'POST') throw new Error('unexpected request')
    throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })
  }`)
  const result = spawnSync(process.execPath, ['--import', preload, cli, 'login', '--url', 'https://languid.test'], {
    encoding: 'utf8', env: { ...process.env, LANGUID_HOME: home, LANGUID_NO_BROWSER: '1' },
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /could not resolve languid\.test; check your internet connection and the service address, then try again/)
  assert.doesNotMatch(result.stdout, /Open this to sign in/)
})

test('languid feedback passes --status and --limit to the service and checks them', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-feedback-cli-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const seen: URL[] = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/xrpc/_health') seen.push(url)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ items: [] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as { port: number }
  const run = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'feedback', ...args], {
      env: { ...process.env, LANGUID_HOME: home, LANGUID_SERVER: `http://127.0.0.1:${port}`, LANGUID_SERVER_TOKEN: 'test-token' },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })

  const def = await run('--json')
  assert.equal(def.status, 0, def.stderr)
  assert.equal(seen[0].searchParams.get('limit'), '200')
  assert.equal(seen[0].searchParams.get('status'), null)

  const filtered = await run('--open', '--status', 'resolved', '--kind', 'bug', '--limit', '10', '--json')
  assert.equal(filtered.status, 0, filtered.stderr)
  assert.equal(seen[1].pathname, '/xrpc/ai.languid.telemetry.feedbackInbox')
  assert.equal(seen[1].searchParams.get('status'), 'resolved')
  assert.equal(seen[1].searchParams.get('kind'), 'bug')
  assert.equal(seen[1].searchParams.get('limit'), '10')
  assert.equal(seen[1].searchParams.get('open'), 'true')

  const all = await run('--status', 'all')
  assert.equal(all.status, 0, all.stderr)
  assert.equal(seen[2].searchParams.get('status'), null)

  const badStatus = await run('--status', 'nope')
  assert.equal(badStatus.status, 2)
  assert.match(badStatus.stderr, /--status must be one of open, resolved, all/)
  const badLimit = await run('--limit', '0')
  assert.equal(badLimit.status, 2)
  assert.match(badLimit.stderr, /--limit must be a whole number from 1 to 200/)
})
