import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

test('languid server: env files parse, secrets are made once and kept private', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-server-'))
  process.env.LANGUID_HOME = dir
  const ls = await import('../src/local-server.ts')
  assert.deepEqual(ls.parseEnv('# c\nA=1\n  B = "two words" \n#C=3\nbad line\nD=\n'), { A: '1', B: 'two words', D: '' })
  const first = ls.secrets()
  assert.equal(first.PDS_ADMIN_PASSWORD.length, 64)
  assert.deepEqual(ls.secrets(), first)
  const file = path.join(dir, 'server', 'secrets.env')
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(ls.running(), undefined)
  assert.equal(await ls.stop(), false)
})

test('languid server finds Ollama: chat models only, a loaded one first, else the smallest', async () => {
  const ls = await import('../src/local-server.ts')
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/tags') {
      return res.end(JSON.stringify({ models: [
        { name: 'big:27b', size: 17e9 },
        { name: 'nomic-embed-text:latest', size: 2e8, details: { family: 'nomic-bert' } },
        { name: 'small:3b', size: 2e9 },
        { name: 'mid:8b', size: 5e9 },
      ] }))
    }
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: loaded.map((name) => ({ name })) }))
    res.statusCode = 404
    res.end()
  })
  let loaded: string[] = []
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    assert.deepEqual(await ls.findOllama(base), { LANGUID_OPENAI_BASE_URL: `${base}/v1`, LANGUID_OPENAI_MODELS: 'small:3b,mid:8b,big:27b', LANGUID_OPENAI_PROVIDER: 'ollama' })
    loaded = ['big:27b']
    assert.equal((await ls.findOllama(base))!.LANGUID_OPENAI_MODELS, 'big:27b,small:3b,mid:8b')
  } finally {
    server.close()
  }
  assert.equal(await ls.findOllama('http://127.0.0.1:9'), undefined)
})

test('the PDS and PLC are pinned: every @atproto spaces-alpha package to one build', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../selfhost/pds/package.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(fs.readFileSync(new URL('../selfhost/pds/package-lock.json', import.meta.url), 'utf8'))
  const build = pkg.dependencies['@atproto/pds']
  assert.match(build, /^0\.0\.0-spaces-alpha-\d+$/)
  const off = Object.entries(lock.packages as Record<string, { version?: string }>)
    .filter(([, v]) => v.version?.includes('spaces-alpha') && v.version !== build)
    .map(([p, v]) => `${p}@${v.version}`)
  assert.deepEqual(off, [])
  // The Docker image and the npm build must be the same release (docs/hosting.md, Upgrading the PDS image).
  const compose = fs.readFileSync(new URL('../dev/compose.yaml', import.meta.url), 'utf8')
  assert.match(compose, /atproto@sha256:1b3113b40eac2581b8f928bcec8840c8a0912c3a3d90bf3b965a775f8a97067a/, 'the PDS image moved: pin selfhost/pds to its npm build (0.0.0-spaces-alpha-<the image creation time>) and update this digest')
})
