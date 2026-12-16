// Computers join a service and run its tool calls: invite -> `languid computer join` in a separate
// process (its own LANGUID_HOME) -> a tool call dispatched to it -> remove. The runner only makes
// outbound requests to the service. Needs the dev stack.

import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { scaled, waitFor as waitUntil } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const root = path.resolve(import.meta.dirname, '..')
// This is a standalone CLI, even when the test was started by Languid.app. An app runner
// takes EOF on stdin as its parent quitting, and this test deliberately gives it no stdin.
const cli = (home: string, args: string[]) =>
  spawn(process.execPath, [path.join(root, 'src/cli.ts'), ...args], { env: { ...process.env, LANGUID_HOME: home, LANGUID_APP: undefined }, stdio: ['ignore', 'pipe', 'pipe'] })

const output = (child: ChildProcess) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    let out = ''
    child.stdout!.on('data', (d) => (out += d))
    child.stderr!.on('data', (d) => (out += d))
    child.on('close', (code) => resolve({ code, out }))
  })

const waitFor = async (child: ChildProcess, re: RegExp) =>
  new Promise<string>((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${re}: ${out}`)), scaled(20_000))
    const on = (d: Buffer) => {
      out += d
      if (re.test(out)) {
        clearTimeout(timer)
        resolve(out)
      }
    }
    child.stdout!.on('data', on)
    child.stderr!.on('data', on)
    child.on('close', () => reject(new Error(`exited before ${re}: ${out}`)))
  })

test('a computer joins with an invite and runs tools for the service', { skip: skipWithoutStack(up) }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-computers-'))
  // Runners leave bash commands in the background after 1s instead of 10s.
  process.env.LANGUID_JOB_YIELD_MS = '1000'
  const serviceHome = path.join(tmp, 'service')
  const computerHome = path.join(tmp, 'computer')
  process.env.LANGUID_HOME = serviceHome
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `mjowner${sfx}.test`)
  const entry = await createAgent(state, `mj${sfx}`)

  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port: 0, token })
  const serviceUrl = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  state.server = { url: serviceUrl, token }
  saveState(state)

  const children: ChildProcess[] = []
  const extraAgents: string[] = []
  t.after(async () => {
    for (const c of children) c.kill()
    await svc.close()
    for (const did of [entry.agent.did, ...extraAgents, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  // Invite (owner, through the service), then join (the "other" computer).
  const invite = await output(cli(serviceHome, ['computer', 'invite', '--agent', entry.name, '--ttl', '5']))
  assert.equal(invite.code, 0, invite.out)
  const code = invite.out.match(/computer join \S+ (\S+)/)![1]
  // Without --yes and no terminal to ask in, joining refuses and leaves the code unused.
  const declined = await output(cli(path.join(tmp, 'declined'), ['computer', 'join', serviceUrl, code, '--name', 'declined']))
  assert.match(declined.out, /saves commands, output, files read and screenshots/)
  assert.match(declined.out, /not connected: run again with --yes/)
  assert.ok(!fs.existsSync(path.join(tmp, 'declined', 'state.json')) || !JSON.parse(fs.readFileSync(path.join(tmp, 'declined', 'state.json'), 'utf8')).computer)
  const joiner = cli(computerHome, ['computer', 'join', serviceUrl, code, '--name', 'joined', '--yes', '--foreground'])
  children.push(joiner)
  const joined = await waitFor(joiner, /connected to/)
  assert.match(joined, new RegExp(`registered "joined" for ${entry.name}`))
  const computerState = JSON.parse(fs.readFileSync(path.join(computerHome, 'state.json'), 'utf8'))
  assert.equal(computerState.computer.serviceUrl, serviceUrl)

  // The invite works once.
  const reuse = await output(cli(path.join(tmp, 'third'), ['computer', 'join', serviceUrl, code, '--name', 'again', '--yes']))
  assert.notEqual(reuse.code, 0)
  assert.match(reuse.out, /unknown, used, or expired/)

  const list = await output(cli(serviceHome, ['computer', 'list']))
  assert.match(list.out, /joined\s+.*up/)

  // The service places a tool call on the computer and gets the result back.
  const client = new LanguidClient(serviceUrl, token, entry.name)
  assert.deepEqual((await client.describe()).computers, ['joined'])

  // Agents created after registration start with no computers; attach without replacing the token.
  const later = await client.createAgent({ name: `later${sfx}` })
  extraAgents.push(later.did)
  const laterClient = new LanguidClient(serviceUrl, token, later.name)
  assert.deepEqual((await laterClient.describe()).computers, [])
  await assert.rejects(client.attachComputer('joined', [later.name, 'missing']), /no agent named/)
  assert.deepEqual((await laterClient.describe()).computers, [])
  await assert.rejects(client.attachComputer('missing', [later.name]), /no computer named/)
  const attached = await output(cli(serviceHome, ['computer', 'attach', 'joined', '--agent', later.name]))
  assert.equal(attached.code, 0, attached.out)
  assert.match(attached.out, new RegExp(`attached "joined" to ${later.name}`))
  assert.deepEqual((await laterClient.describe()).computers, ['joined'])
  assert.equal((await client.attachComputer('joined', [later.name, later.name])).attachedTo, 0)
  assert.equal(loadState().runners.joined.tokenHash, (await import('../src/hub.ts')).hashToken(computerState.computer.token))

  // Calls below still use the already-running runner with its original token.
  const dir = fs.mkdtempSync(path.join(tmp, 'ls-'))
  fs.writeFileSync(path.join(dir, 'on-the-computer.txt'), 'x')
  const thread = await client.createThread('computers')
  client.via = 'pi'
  await client.recordMessage(thread, { role: 'user', content: 'ls', timestamp: Date.now() })
  // The service records the caller as the sender; the model sees it in the envelope.
  const ctx = await client.getContext(thread)
  assert.match(String(ctx[1].content), new RegExp(`^<message from="[^"]+" did="${entry.owner}" relation="owner" via="pi" at="[^"]+" uri="at:space/[^"]+" cid="[^"]+">\\nls\\n</message>$`))
  // via is an open label: a client can name itself, but only with a short lowercase token.
  const elsewhere = await client.createThread('via')
  client.via = 'discord'
  await client.recordMessage(elsewhere, { role: 'user', content: 'hi', timestamp: Date.now() })
  assert.match(String((await client.getContext(elsewhere))[1].content), / via="discord" /)
  client.via = 'Not A Label'
  await assert.rejects(client.recordMessage(elsewhere, { role: 'user', content: 'hi', timestamp: Date.now() }), /via must be/)
  client.via = 'pi'
  const msg: AssistantMessage = {
    role: 'assistant',
    content: [
      { type: 'toolCall', id: 't1', name: 'ls', arguments: { call_intention: 'Test the tool', path: dir } },
      { type: 'toolCall', id: 't2', name: 'bash', arguments: { call_intention: 'Test the tool', command: 'sleep 0.3; echo slept' } },
    ],
    api: 'faux', provider: 'faux', model: 'faux',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'toolUse', timestamp: Date.now(),
  }
  const rec = await client.recordMessage(thread, msg)
  assert.equal(rec.calls![0].computer, 'joined')
  // Both at once: the runner runs jobs concurrently.
  const [ls, sh] = await Promise.all([client.executeTool('t1', 'ls', { call_intention: 'Test the tool', path: dir }), client.executeTool('t2', 'bash', { call_intention: 'Test the tool', command: 'sleep 0.3; echo slept' }, true)])
  assert.equal(ls.isError, false, ls.output)
  assert.match(ls.output, /on-the-computer\.txt/)
  assert.equal(sh.isError, false, sh.output)
  assert.match(sh.output, /slept/)

  // A restarted runner (same token, new process) picks up where the old one left off.
  joiner.kill()
  let rerun = cli(computerHome, ['computer', 'run'])
  children.push(rerun)
  await waitFor(rerun, /connected to/)
  // A recorded call runs once, so the restarted runner gets a fresh one.
  const lsAgain = { call_intention: 'Test the tool', path: dir }
  await client.recordMessage(thread, { ...msg, content: [{ type: 'toolCall', id: 't1-again', name: 'ls', arguments: lsAgain }], timestamp: Date.now() })
  const again = await client.executeTool('t1-again', 'ls', lsAgain)
  assert.match(again.output, /on-the-computer\.txt/)

  // A long bash command becomes a background job: the call returns its id, <jobs> lists it, and
  // its end is recorded, even when it ends while the runner is down.
  const call = async (id: string, name: string, bare: Record<string, string>, approved = false) => {
    const args = { call_intention: 'Test the tool', ...bare }
    await client.recordMessage(thread, { ...msg, content: [{ type: 'toolCall', id, name, arguments: args }], timestamp: Date.now() })
    return client.executeTool(id, name, args, approved)
  }
  const jobsBlock = async () => {
    const sys: any = (await client.getContext(thread))[0]
    const text = typeof sys.content === 'string' ? sys.content : sys.content.map((c: any) => c.text ?? '').join('')
    return (text.match(/<jobs>[\s\S]*<\/jobs>/) ?? [''])[0]
  }
  // The job runs until the test lets it end (a gate file), not for a fixed time a slow machine can outlast.
  const gate = path.join(tmp, 'gate')
  const long = await call('t3', 'bash', { command: `echo begin; while [ ! -e '${gate}' ]; do sleep 0.1; done; echo end` }, true)
  assert.equal(long.isError, false, long.output)
  const job = (long.details as any).job.id as string
  assert.match(long.output, /begin[\s\S]*Still running as background job job_/)
  assert.match(await jobsBlock(), new RegExp(`${job} on joined \\[running`))
  rerun.kill()
  await new Promise((r) => rerun.exitCode !== null || rerun.signalCode !== null ? r(undefined) : rerun.once('close', r))
  fs.writeFileSync(gate, '')
  const jobLog = path.join(computerHome, 'jobs', job, 'output.log')
  await waitUntil(() => fs.existsSync(jobLog) && /end/.test(fs.readFileSync(jobLog, 'utf8')), { label: `job ${job} to end while the runner is down` })
  rerun = cli(computerHome, ['computer', 'run'])
  children.push(rerun)
  await waitFor(rerun, new RegExp(`job ${job} exited with code 0`))
  assert.match(await jobsBlock(), new RegExp(`${job} on joined \\[exited 0 `))

  const forever = await call('t4', 'bash', { command: 'sleep 600' }, true)
  const job2 = (forever.details as any).job.id as string
  const stopped = await call('t5', 'job_stop', { job: job2 })
  assert.equal(stopped.isError, false, stopped.output)
  assert.match(stopped.output, new RegExp(`stopped job ${job2}`))
  assert.match(await jobsBlock(), new RegExp(`${job2} on joined \\[killed `))

  // Removing the computer revokes its token: the runner exits.
  const exitP = output(rerun)
  const removed = await output(cli(serviceHome, ['computer', 'remove', 'joined']))
  assert.match(removed.out, /removed "joined" from 2 agent\(s\) and revoked its runner token/)
  const exit = await exitP
  assert.notEqual(exit.code, 0)
  assert.match(exit.out, /no longer accepts this runner/)
})
