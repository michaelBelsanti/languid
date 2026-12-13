// Commands on a computer signed in to a Languid service (no agents in its own state): blocks, thread
// list, agent list --json, and the agent hint, all from the service.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const cli = path.resolve(import.meta.dirname, '../src/cli.ts')

const block = { label: 'persona', description: 'who scout is', value: 'a careful scout', limit: 5000, readOnly: false, pinned: true }
const thread = (rkey: string, name: string, updatedAt: string) => ({ rkey, title: name, name, named: true, createdAt: updatedAt, updatedAt, messages: 4, preview: name })
const info = { name: 'scout', did: 'did:plc:scout', handle: 'scout.test', space: 'at://x', model: { provider: 'languid', id: 'inkling-2-small' }, blocks: [block], computers: ['laptop'], threads: [] }

test('a signed-in computer reads blocks, threads and agents from the service', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-remote-'))
  let marked = false
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x')
    const json = (body: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url.pathname === '/xrpc/_health') return json({ version: 'test' })
    if (req.headers.authorization !== 'Bearer tok') return res.writeHead(401).end()
    if (url.pathname === '/xrpc/ai.languid.session.get') return json({ agents: ['scout', 'blip'] })
    if (url.pathname === '/xrpc/ai.languid.agent.describe') return json(info)
    if (url.pathname === '/xrpc/ai.languid.thread.mark') {
      let body = ''
      for await (const chunk of req) body += chunk
      const input = JSON.parse(body)
      assert.equal(input.agent, 'scout')
      assert.equal(input.thread, '3mid')
      if (input.good === true) {
        assert.equal(input.message, 'reply')
        assert.equal(input.note, 'clear')
        marked = true
      } else if (input.good === false) {
        assert.equal(input.through, 'reply')
        marked = false
      }
      return json({ thread: input.thread, marked, message: 'reply', ...(marked ? { through: 'reply' } : {}) })
    }
    if (url.pathname === '/xrpc/ai.languid.thread.list') {
      return json({ threads: [thread('3new', 'Fix the tests', '2026-12-01T10:00:00Z'), thread('3mid', 'Plan', '2026-11-30T10:00:00Z'), thread('3old', 'Hello', '2026-11-29T10:00:00Z')] })
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => {
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const env = { ...process.env, LANGUID_HOME: home, LANGUID_SERVER: `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`, LANGUID_SERVER_TOKEN: 'tok', NO_COLOR: '1' }
  const run = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })

  const blocks = await run('blocks', 'scout')
  assert.equal(blocks.status, 0, blocks.stderr)
  assert.match(blocks.stdout, /persona/)
  assert.match(blocks.stdout, /a careful scout/)
  assert.deepEqual(JSON.parse((await run('blocks', 'scout', '--json')).stdout), [block])

  const threads = await run('thread', 'list', 'scout', '--limit', '2')
  assert.equal(threads.status, 0, threads.stderr)
  assert.match(threads.stdout, /3new .*Fix the tests/)
  assert.match(threads.stdout, /3mid .*Plan/)
  assert.doesNotMatch(threads.stdout, /3old/)
  assert.match(threads.stdout, /1 older; --limit 3 shows all/)
  assert.equal(JSON.parse((await run('thread', 'list', 'scout', '--json')).stdout).length, 3)

  const mark = await run('thread', 'mark-good', 'scout.test', '3mid', '--note', 'clear', '--json')
  assert.equal(mark.status, 0, mark.stderr)
  assert.equal(JSON.parse(mark.stdout).through, 'reply')
  assert.equal(marked, true)
  const undo = await run('thread', 'unmark', 'scout.test', '3mid')
  assert.equal(undo.status, 0, undo.stderr)
  assert.equal(marked, false)

  const agents = JSON.parse((await run('agent', 'list', '--json')).stdout)
  assert.deepEqual(agents[0], { name: 'scout', handle: 'scout.test', did: 'did:plc:scout', model: 'languid/inkling-2-small', computers: ['laptop'] })
  assert.equal(agents.length, 2)

  // No agent named: the hint lists the service's agents by handle, not "no agents yet".
  const missing = await run('thread', 'list')
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /yours: scout\.test/)
  assert.doesNotMatch(missing.stderr, /no agents yet/)
  // Commands that read the PDS directly say where they run.
  const records = await run('records', 'scout')
  assert.equal(records.status, 2)
  assert.match(records.stderr, /runs only on the computer that hosts your Languid service/)
})
