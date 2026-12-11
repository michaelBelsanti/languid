import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { XrpcError } from '../src/atproto/xrpc.ts'
import { describeError, isExpected } from '../src/cli-errors.ts'
import { closest, colorOn, COMMAND_NAMES, COMMANDS, formatUsage, fullUsage, helpTopic, unknownCommand, unknownOption } from '../src/cli-usage.ts'
import { updateCheckFailure } from '../src/client-update.ts'

const cli = path.resolve(import.meta.dirname, '../src/cli.ts')
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

function run(args: string[], env: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-usage-'))
  try {
    const started = Date.now()
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, LANGUID_HOME: home, LANGUID_SERVER: '', LANGUID_SERVER_TOKEN: '', ...env } })
    return { status: r.status, stdout: strip(r.stdout), stderr: strip(r.stderr), ms: Date.now() - started }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

test('usage puts each command on its line and what it does under it, wrapped to the terminal', () => {
  const out = formatUsage(['languid a  first', 'languid bbbb [x]  second', '    more about it', `languid ${'c'.repeat(60)}  a long description that has to wrap onto another line here`, 'languid bare'], 40)
  const lines = out.split('\n')
  assert.deepEqual(lines.slice(0, 5), ['  languid a', '    first', '  languid bbbb [x]', '    second', '    more about it'])
  // A word longer than the line goes on its own, further in.
  assert.deepEqual([lines[5], lines[6]], ['  languid', `      ${'c'.repeat(60)}`])
  assert.ok(lines.every((l) => l.length <= 40 || !l.trim().includes(' ')), out)
  assert.ok(lines.slice(7, -1).every((l) => l.startsWith('    ') && l.length <= 40), out)
  assert.equal(lines.at(-1), '  languid bare')
})

test('full usage lists every client command by section; admin only under admin --help', () => {
  const usage = strip(fullUsage())
  for (const [name, lines] of Object.entries(COMMANDS)) {
    const first = lines[0].split(/\s{2,}/)[0]
    if (name === 'admin') assert.doesNotMatch(usage, /languid admin/)
    else assert.ok(usage.replace(/\s+/g, ' ').includes(first.replace(/\s+/g, ' ')), `${name} missing from the usage`)
  }
  for (const section of ['Start', 'Agents', 'Computers and tools', 'Problems and feedback', 'Run your own Languid']) assert.match(usage, new RegExp(`^${section}$`, 'm'))
  assert.doesNotMatch(usage, /atproto-native/)
})

test('every command in the usage is one the CLI runs', () => {
  const main = fs.readFileSync(path.resolve(import.meta.dirname, '../src/main.ts'), 'utf8')
  for (const name of COMMAND_NAMES) {
    if (name === 'update' || name === 'machine' || name === 'wakeups' || name === 'examiner') continue // update: src/cli.ts; machine: renamed computer; wakeups: renamed routines; examiner: eval sleep
    assert.ok(main.includes(`case '${name}':`), `src/main.ts has no case for ${name}`)
  }
  assert.equal(helpTopic('logout'), 'login')
  assert.equal(helpTopic('disconnect'), 'connect')
  assert.equal(helpTopic('machine'), 'computer')
  assert.equal(helpTopic('wakeups'), 'routines')
  assert.equal(helpTopic('examiner'), 'eval')
  assert.ok(main.includes("rawCommand0 === 'examiner' ? 'eval'"), 'examiner runs as eval sleep')
  assert.equal(helpTopic('nope'), undefined)

  // Reverse parity: every top-level command dispatched in src/main.ts must be accepted by src/cli.ts (COMMAND_NAMES).
  const switchBody = main.slice(main.indexOf('switch (cmd) {'), main.indexOf('throw new UnknownCommand(cmd)'))
  const dispatched = [...switchBody.matchAll(/^\s{4}case '([^']+)':/gm)].map((m) => m[1])
  for (const pre of ['examiner', 'machine', 'wakeups', 'training', 'chat']) dispatched.push(pre)
  assert.ok(dispatched.length > 25, 'expected main() switch cases to be parsed')
  for (const name of dispatched) {
    assert.ok(COMMAND_NAMES.has(name), `src/main.ts dispatches "${name}", which is missing from COMMAND_NAMES in src/cli-usage.ts`)
  }
})

test('a mistyped command or option names the one meant', () => {
  const names = [...COMMAND_NAMES, 'help']
  assert.equal(closest('logn', names), 'login')
  assert.equal(closest('agnet', names), 'agent')
  assert.equal(closest('chta', names), 'chat')
  assert.equal(closest('computers', names), 'computer')
  assert.equal(closest('perm', names), 'permissions')
  assert.equal(closest('frobnicate', names), undefined)
  assert.equal(closest('sam', names), undefined)
  assert.match(strip(unknownCommand('logn')), /no command "logn"\. Did you mean languid login\?/)
  assert.match(strip(unknownCommand('sam')), /To talk to an agent: languid chat <handle>/)
  assert.match(strip(unknownCommand('sam.bsky.social')), /To talk to the agent sam\.bsky\.social: languid chat sam\.bsky\.social/)
  assert.equal(unknownOption('--urll', ['url', 'name']), 'unknown option --urll; did you mean --url?')
  assert.equal(unknownOption('-x', ['x']), 'unknown option -x')
})

test('failures read as what happened and what to do next', () => {
  const net = (code: string, extra: Record<string, unknown> = {}) => new TypeError('fetch failed', { cause: { code, ...extra } })
  const service = 'https://languid.example'
  assert.match(describeError(net('ENOTFOUND', { hostname: 'languid.example' }), { service }), /^can't find languid\.example\. Check your internet connection/)
  assert.match(describeError(net('ECONNREFUSED', { address: '127.0.0.1', port: 2590 })), /nothing is answering at 127\.0\.0\.1:2590\. Start the service with languid serve/)
  assert.match(describeError(net('ECONNREFUSED', { address: '127.0.0.1', port: 2583 })), /LANGUID_PDS/)
  assert.match(describeError(net('ECONNREFUSED', { address: '203.0.113.9', port: 443 })), /isn't accepting connections right now/)
  assert.match(describeError(net('ETIMEDOUT'), { service }), /^languid\.example didn't answer in time/)
  assert.match(describeError(net('ECONNRESET'), { service }), /connection to languid\.example dropped/)
  assert.match(describeError(net('DEPTH_ZERO_SELF_SIGNED_CERT'), { service }), /HTTPS certificate isn't valid/)
  assert.match(describeError(new TypeError('fetch failed'), { service }), /^couldn't reach languid\.example\./)
  assert.match(describeError(new DOMException('timed out', 'TimeoutError')), /took too long/)

  assert.equal(describeError(new XrpcError('ai.languid.agent.list', 401, 'AuthRequired', 'Sign in first.')), 'your sign-in has run out or was ended. Sign in again: languid login')
  assert.equal(describeError(new XrpcError('com.atproto.server.createSession', 401, 'AuthenticationRequired', 'Invalid identifier or password')), 'Invalid identifier or password', 'a PDS sign-in is not a languid login')
  assert.match(describeError(new XrpcError('ai.languid.agent.list', 503, undefined, '<html>Service Unavailable</html>')), /^Languid had a problem with that request \(HTTP 503\)\. Try again in a minute; if it keeps happening, run: languid report$/)
  assert.match(describeError(new XrpcError('ai.languid.agent.list', 500, 'InternalServerError', 'database locked')), /\(HTTP 500: database locked\)/)
  assert.match(describeError(new XrpcError('ai.languid.agent.list', 429, 'RateLimited')), /too many requests right now/)
  assert.equal(describeError(new XrpcError('ai.languid.agent.describe', 400, 'InvalidRequest', 'no agent named scout')), 'no agent named scout')
  assert.match(describeError(new XrpcError('com.atproto.server.createAccount', 400, 'InvalidRequest', 'Handle already taken: a.test')), /already registered on this PDS/)

  assert.equal(isExpected(new Error('ours')), true)
  assert.equal(isExpected(net('ENOTFOUND')), true)
  assert.equal(isExpected(new TypeError('x is not a function')), false)
})

test('a failed update check says why in plain words', () => {
  assert.match(updateCheckFailure(new TypeError('fetch failed'), 'https://languid.ai'), /^couldn't reach languid\.ai to check for updates/)
  assert.match(updateCheckFailure(new Error('could not check client releases (HTTP 502)'), 'https://languid.ai'), /^languid\.ai couldn't answer the update check \(HTTP 502\)/)
  assert.match(updateCheckFailure(new DOMException('t', 'TimeoutError'), 'https://languid.ai'), /didn't answer the update check in time/)
})

test('help and typos answer quickly, with no Node warnings', () => {
  const help = run(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /languid login/)
  assert.equal(help.stderr, '', 'no ExperimentalWarning or anything else on stderr')
  // Without loading src/main.ts (well over a second on its own); generous for a busy test machine.
  assert.ok(help.ms < 1500, `languid --help took ${help.ms} ms`)

  const topic = run(['help', 'logout'])
  assert.equal(topic.status, 0)
  assert.match(topic.stdout, /languid logout \[handle\]/)

  const typo = run(['logn'])
  assert.equal(typo.status, 2)
  assert.match(typo.stderr, /Did you mean languid login\?/)
  assert.doesNotMatch(typo.stderr, /languid computer setup/, 'no usage dump for a typo')

  const flag = run(['login', '--urll', 'x'])
  assert.equal(flag.status, 2)
  assert.match(flag.stderr, /unknown option --urll; did you mean --url\?/)
  assert.match(flag.stderr, /languid login \[handle\]/)
})

test('signed out, commands say to sign in, without a crash or a usage dump', () => {
  for (const args of [['disconnect'], ['connect'], ['agent', 'list'], ['whoami'], ['chat']]) {
    const r = run(args)
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stderr}`)
    assert.equal(r.stderr.trim(), 'error: not signed in; run: languid login', args.join(' '))
  }
})

test('a sign-in the service no longer accepts says to sign in again', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/xrpc/_health')) return res.end('{}')
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'AuthRequired', message: 'Sign in first.' }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const env = { LANGUID_SERVER: url, LANGUID_SERVER_TOKEN: 'expired' }
  // spawnSync would block this process's server; run the CLI asynchronously.
  const { spawn } = await import('node:child_process')
  for (const args of [['agent', 'list'], ['connect']]) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-usage-'))
    t.after(() => fs.rmSync(home, { recursive: true, force: true }))
    const stderr = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, LANGUID_HOME: home, ...env } })
      let err = ''
      child.stderr.on('data', (d) => { err += d })
      child.on('close', () => resolve(strip(err)))
    })
    assert.equal(stderr.trim(), 'error: your sign-in has run out or was ended. Sign in again: languid login', args.join(' '))
  }
})

test('colour only on a terminal, off with NO_COLOR, on again with FORCE_COLOR', () => {
  assert.equal(colorOn({}, true), true)
  assert.equal(colorOn({}, false), false)
  assert.equal(colorOn({ NO_COLOR: '1' }, true), false)
  assert.equal(colorOn({ FORCE_COLOR: '1' }, false), true)
  assert.equal(colorOn({ FORCE_COLOR: '0' }, true), true)
  assert.equal(colorOn({ FORCE_COLOR: '0', NO_COLOR: '1' }, true), false)
  // Piped, an unknown command's message has no escape codes.
  const { NO_COLOR: _n, FORCE_COLOR: _f, ...inherited } = process.env
  const env = { ...inherited, LANGUID_HOME: os.tmpdir() }
  const r = spawnSync(process.execPath, [cli, 'nosuchcommand'], { encoding: 'utf8', env })
  assert.match(r.stderr, /languid has no command "nosuchcommand"/)
  assert.doesNotMatch(r.stderr, /\x1b\[/)
})
