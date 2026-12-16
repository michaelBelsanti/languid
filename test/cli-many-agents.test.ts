// Bulk commands on many agents (Cameron, 2026-12-16): agent set-model, pause, resume, delete and groups join, each
// naming agents by a comma list, --agents, --all or --match, against a fake service. One line per agent.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const cli = path.resolve(import.meta.dirname, '../src/cli.ts')

test('bulk agent commands act on each named agent and print one line each', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-many-'))
  const calls: { method: string; body: Record<string, unknown> }[] = []
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x')
    const json = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url.pathname === '/xrpc/_health') return json({ version: 'test' })
    if (req.headers.authorization !== 'Bearer tok') return res.writeHead(401).end()
    if (url.pathname === '/xrpc/ai.languid.session.get') return json({ agents: ['bot-1', 'bot-2', 'scout'], agentHandles: { 'bot-1': 'bot-1.test', 'bot-2': 'bot-2.test', scout: 'scout.test' } })
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    const method = url.pathname.slice('/xrpc/'.length)
    calls.push({ method, body })
    if (method === 'ai.languid.agent.setModel') return body.agent === 'bot-2' ? json({ error: 'InvalidRequest', message: 'that model is off' }, 400) : json({})
    if (method === 'ai.languid.agent.pause') return json({ results: body.agents.map((agent: string) => ({ agent, ok: true, already: agent === 'scout', routines: 2 })) })
    if (method === 'ai.languid.agent.resume') return json({ results: body.agents.map((agent: string) => ({ agent, ok: true, wasPaused: agent !== 'scout', routines: 1 })) })
    if (method === 'ai.languid.agent.delete') {
      assert.equal(body.confirm, 'delete')
      return json({ results: body.agents.map((agent: string) => ({ agent, ok: true, purgeAfter: '2027-01-15T00:00:00.000Z' })) })
    }
    if (method === 'ai.languid.group.join') return json({ status: body.agent === 'scout' ? 'pending' : 'admitted', group: { did: 'did:plc:g', handle: 'meetup.test' } })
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
  const sent = (method: string) => calls.filter((c) => c.method === method)

  // set-model: --match by name; one agent fails, the rest are done, and the exit says so.
  const model = await run('agent', 'set-model', 'anthropic/claude-fable-5', '--match', 'bot-*')
  assert.equal(model.status, 1, model.stderr)
  assert.match(model.stdout, /bot-1\s+switched\s+anthropic\/claude-fable-5/)
  assert.match(model.stdout, /bot-2\s+failed\s+that model is off/)
  assert.doesNotMatch(model.stdout, /scout/)
  assert.match(model.stderr, /1 of 2 agents failed/)
  assert.deepEqual(sent('ai.languid.agent.setModel').map((c) => c.body.agent).sort(), ['bot-1', 'bot-2'])

  // pause: a comma list, handles or names; resume: --all, in one call.
  const pause = await run('agent', 'pause', 'bot-1.test,scout')
  assert.equal(pause.status, 0, pause.stderr)
  assert.deepEqual(sent('ai.languid.agent.pause')[0]!.body.agents, ['bot-1', 'scout'])
  assert.match(pause.stdout, /bot-1\s+paused\s+2 routines turned off/)
  assert.match(pause.stdout, /scout\s+paused\s+already paused; 2 routines turned off/)
  const resume = await run('agent', 'resume', '--all')
  assert.equal(resume.status, 0, resume.stderr)
  assert.deepEqual(sent('ai.languid.agent.resume')[0]!.body.agents, ['bot-1', 'bot-2', 'scout'])
  assert.match(resume.stdout, /bot-2\s+resumed\s+1 routine turned back on/)
  assert.match(resume.stdout, /scout\s+not paused/)

  // delete: without --yes it lists and deletes nothing; with it, each agent says until when it can be restored.
  const dry = await run('agent', 'delete', '--agents', 'bot-1,bot-2')
  assert.equal(dry.status, 2)
  assert.match(dry.stdout, /bot-1\nbot-2/)
  assert.match(dry.stderr, /nothing deleted: add --yes/)
  assert.equal(sent('ai.languid.agent.delete').length, 0)
  const del = await run('agent', 'delete', '--agents', 'bot-1,bot-2', '--yes')
  assert.equal(del.status, 0, del.stderr)
  assert.match(del.stdout, /bot-1\s+deleted\s+restorable until 2027-01-15/)

  // groups join for many agents.
  const join = await run('groups', 'join', 'meetup.test', '--agents', 'bot-1,scout')
  assert.equal(join.status, 0, join.stderr)
  assert.match(join.stdout, /bot-1\s+joined\s+meetup\.test/)
  assert.match(join.stdout, /scout\s+asked\s+meetup\.test: an admin needs to approve/)

  // Unknown agents, or two ways of naming them, change nothing.
  const before = calls.length
  const unknown = await run('agent', 'pause', 'ghost,scout')
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /not your agent: ghost/)
  const both = await run('agent', 'resume', 'scout', '--all')
  assert.equal(both.status, 2)
  assert.match(both.stderr, /one way/)
  const none = await run('agent', 'set-model', 'anthropic/claude-fable-5', '--match', 'nobody*')
  assert.equal(none.status, 2)
  assert.equal(calls.length, before)
})
