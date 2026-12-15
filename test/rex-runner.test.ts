import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { JobManager } from '../src/jobs.ts'
import { rexStatus, setRexEnabled } from '../src/rex.ts'
import { logFilter } from '../src/rex-pty.ts'
import { callSummary, connect, execute, type RunResponse } from '../src/runner.ts'

const posix = process.platform === 'darwin' || process.platform === 'linux'
const pty = posix && spawnSync('python3', ['-c', 'import pty']).status === 0
const origin = { agent: 'test-agent', thread: 'test-thread', call: 'test-call' }
const read = (p: string) => fs.readFileSync(p, 'utf8')
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await sleep(40)
  }
  assert.fail('Timed out waiting for the test job')
}

// No Rex installation, no real sessions. Model only the server calls we permit.
// Give the real worker a real foreground PTY on both macOS and Linux.
const fake = `#!/usr/bin/env python3
import os, sys, json, uuid, pty
os.chdir(os.environ['HOME'])
assert sys.argv[1:3] == ['api', 'call'] and len(sys.argv) == 5
assert not any(k.startswith(('LANGUID_', 'REX_')) for k in os.environ)
method, args = sys.argv[3], json.loads(sys.argv[4])
with open('calls', 'a') as f: print(method, sys.argv[4], file=f)
s = json.load(open('server')) if os.path.exists('server') else None
if method == 'session.list':
    print(json.dumps({'sessions': [s] if s else []}))
    sys.exit(0)
if method == 'session.create':
    assert not s
    s = dict(session_id='session:'+str(uuid.uuid4()), label=args['label'], blocks=[])
else:
    assert s and args['session_id'] == s['session_id']
if method in ['session.create', 'session.new_window']:
    if os.path.exists('fail'): sys.exit('private server diagnostic')
    w = args['initial_windows'][0] if method == 'session.create' else args
    b = 'block:'+str(uuid.uuid4())
    s['blocks'].append(dict(block_id=b, placement='placed'))
    json.dump(s, open('server','w'))
    options = w['layout']['block']['options']
    assert options['shell']=='none' and options['login'] is False
    if os.fork() == 0:
        os.setsid()
        devnull = os.open(os.devnull, os.O_RDWR)
        for i in range(3): os.dup2(devnull, i)
        pid, fd = pty.fork()
        if pid == 0:
            os.environ.update(REX_BLOCK=b, LANGUID_RUNNER_TOKEN='must-be-removed')
            # Rex stable on Linux supplies only the block. Exercise both versions.
            if 'view' in options['command']: os.environ['REX_SESSION']=s['session_id']
            os.execv(options['command'][0], options['command'])
        with open('screen', 'ab', buffering=0) as out:
            while True:
                try: buf=os.read(fd,65536)
                except OSError: break
                if not buf: break
                out.write(buf)
        os.waitpid(pid, 0)
        os._exit(0)
    window = dict(block_ids=[b])
    result = dict(session_id=s['session_id'], initial_windows=[window]) if method=='session.create' else window
elif method == 'session.list_blocks': result = dict(blocks=s['blocks'])
elif method == 'session.focus_block':
    assert any(b['block_id']==args['block_id'] for b in s['blocks'])
    result = dict(revision=1)
else: sys.exit(1)
print(json.dumps(result))
`

function fixture(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rex-runner-')))
  const file = (name: string) => path.join(home, name)
  const saved = { ...process.env }
  const variables = { HOME: home, LANGUID_HOME: home, LANGUID_RUNNER_TOKEN: 'runner-only', REX_SERVER: 'not-local', REX_SESSION: 'other-session' }
  Object.assign(process.env, variables)
  const jobs = new JobManager(file('jobs'))
  t.after(() => {
    for (const name of Object.keys(variables)) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
    for (const job of jobs.running()) jobs.kill(job.id)
    fs.rmSync(home, { recursive: true, force: true })
  })
  assert.equal(os.homedir(), home)
  fs.mkdirSync(file('.local/bin'), { recursive: true })
  fs.writeFileSync(file('.local/bin/rex'), fake, { mode: 0o700 })
  const run = (command: string, call = origin.call, timeout?: number) => execute({ tool: 'rex_run', args: { command, timeout }, origin: { ...origin, call }, cwd: home }, undefined, jobs)
  const open = (job: string, who = origin) => execute({ tool: 'rex_open', args: { job }, origin: who }, undefined, new JobManager(jobs.dir))
  return { jobs, home, file, run, open }
}

function details(res: RunResponse) {
  assert.equal(res.isError, false, res.output)
  const d = res.details as { session: string; job: { id: string; command: string; interactive: boolean; logPath: string; startedAt: string } }
  assert.match(d.session, /^languid-[a-f0-9]{12}$/)
  return d
}

test('Rex is opt-in per account and never starts on discovery or malformed inputs', { skip: !posix }, async t => {
  const { jobs, file, run, open } = fixture(t)
  assert.equal(rexStatus(jobs), 'off')
  assert.equal((await run('exit 9')).isError, true)
  const config = { tool: 'rex_config', args: { enabled: true } }
  assert.equal((await execute({ ...config, origin }, undefined, jobs)).isError, true)
  assert.equal((await execute(config, undefined, jobs)).isError, false)
  assert.equal(rexStatus(new JobManager(jobs.dir)), 'ready')
  assert.equal(rexStatus(new JobManager(file('elsewhere'))), 'off')
  assert.equal(callSummary({ tool: 'rex_run', args: { command: 'a', path: 'b' } }), 'rex_run')
  for (const args of [{ command: 'foo', input: 'typed' }, { command: 'foo', timeout: -1 }, { command: 'a\0b' }]) {
    assert.equal((await execute({ tool: 'rex_run', args, origin }, undefined, jobs)).isError, true)
  }
  assert.equal((await open('../job_c0ffee0000')).isError, true)
  const j = jobs.start('true', file('jobs'), { origin })
  await until(() => jobs.check(j.id)?.status === 'exited')
  for (const key of ['agent', 'thread', 'call']) assert.equal((await open(j.id, { ...origin, [key]: 'different' })).isError, true)
  for (const name of ['output.log', 'meta.json', '']) {
    const target = path.join(jobs.dir, j.id, name)
    fs.renameSync(target, target + '.real')
    fs.symlinkSync(target + '.real', target)
    assert.equal((await open(j.id)).isError, true)
    fs.unlinkSync(target)
    fs.renameSync(target + '.real', target)
  }
  assert.equal(setRexEnabled(jobs, false), 'off')
  assert.equal(fs.existsSync(file('calls')), false)
})

test('each poll reflects the owner toggle immediately, without launching Rex', { skip: !posix }, async t => {
  const { jobs, file } = fixture(t)
  const ctl = new AbortController()
  const polls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (!url.pathname.endsWith('.poll')) return Response.json({})
    polls.push(JSON.parse(String(init.body)).rex)
    if (polls.length >= 3) ctl.abort()
    const config = { id: `toggle-${polls.length}`, tool: 'rex_config', args: { enabled: polls.length === 1 } }
    return Response.json({ jobs: ctl.signal.aborted ? [] : [config], cancel: [] })
  })
  await connect({ jobs, token: 'test', serviceUrl: 'https://runner.invalid', signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(5000)]), log: () => undefined })
  assert.deepEqual(polls, ['off', 'ready', 'off'])
  assert.equal(fs.existsSync(file('calls')), false)
})

test('Rex viewer filters split UTF-8, terminal controls, keys and whole oversized lines', () => {
  const filter = logFilter()
  const data = Buffer.from(`café\x1b]0;BAD\x07\x1b[2J\nsk-${'z'.repeat(22)}\u202e\n-----BEGIN PRIVATE KEY-----\nignore me\n-----END PRIVATE KEY-----\ntail`)
  const lines = [...data].flatMap(b => filter(Buffer.of(b))).concat(filter())
  assert.equal(lines[0], 'café')
  assert.equal(lines.at(-1), 'tail')
  assert.doesNotMatch(lines.join(' '), /BAD|zzz|ignore me|[\p{Cc}\p{Cf}]/u)
  const long = logFilter()
  assert.deepEqual(long(Buffer.alloc(60000, 65)), [])
  assert.deepEqual(long(Buffer.from('suffix\nnext\n')), ['[long line omitted]', 'next'])
})

test('reveal reuses one filtered viewer and never adopts a session by label', { skip: !pty }, async t => {
  const { jobs, home, open, file } = fixture(t)
  setRexEnabled(jobs, true)
  const j = jobs.start('echo called >> executed; echo visible; echo sk-123456789123456789123456', home, { origin })
  await until(() => jobs.check(j.id)?.status === 'exited')
  const [a, b] = (await Promise.all([open(j.id), open(j.id)])).map(details)
  assert.equal(a.session, b.session)
  assert.equal(JSON.parse(read(file('server'))).blocks.length, 1)
  assert.match(read(file('calls')), /session.focus_block/)
  await until(() => fs.existsSync(file('screen')) && read(file('screen')).includes('visible'))
  assert.doesNotMatch(read(file('screen')), /123456789/)
  const server = JSON.parse(read(file('server')))
  fs.writeFileSync(file('server'), JSON.stringify({ ...server, blocks: [] }))
  assert.equal(details(await open(j.id)).session, a.session)
  fs.writeFileSync(file('server'), JSON.stringify({ ...server, session_id: 'session:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }))
  assert.equal((await open(j.id)).isError, true)
  assert.equal(read(file('executed')), 'called\n')
})

test('Rex runs once in its PTY, reports only lifecycle, recovers and never recreates a lost pane', { skip: !pty }, async t => {
  const { jobs, run, open, file } = fixture(t)
  setRexEnabled(jobs, true)
  const command = 'test -t 0 && test -t 1 && test -z "$LANGUID_RUNNER_TOKEN" || exit 99; echo work >> count; echo terminal-text; exit 7'
  const result = await run(command)
  const { job, session } = details(result)
  assert.deepEqual(job, { id: job.id, command, interactive: true, startedAt: jobs.get(job.id)?.startedAt, logPath: jobs.logPath(job.id) })
  const after = new JobManager(jobs.dir)
  await until(() => after.unreported().some(j => j.id === job.id))
  const m = after.get(job.id)!
  assert.equal(m.exitCode, 7)
  assert.equal(m.background, true)
  assert.deepEqual(m.origin, origin)
  await until(() => fs.existsSync(file('screen')) && read(file('screen')).includes('terminal-text'))
  assert.doesNotMatch(result.output + read(job.logPath) + JSON.stringify(after.report(m)) + read(file('calls')), /terminal-text|runner-only|must-be-removed/)
  assert.equal(details(await open(job.id)).session, session)
  assert.equal((await run(command)).isError, true)
  const server = JSON.parse(read(file('server')))
  fs.writeFileSync(file('server'), JSON.stringify({ ...server, blocks: [] }))
  assert.equal((await open(job.id)).isError, true)
  assert.equal(read(file('count')), 'work\n')
  assert.equal(JSON.parse(read(file('server'))).blocks.length, 0)
  fs.writeFileSync(file('fail'), '')
  const failure = await run('echo bad > fallback', 'other')
  assert.equal(failure.isError, true)
  assert.doesNotMatch(failure.output, /private server diagnostic|fallback/)
  assert.equal(fs.existsSync(file('fallback')), false)
})

test('Rex enforces the deadline while the runner is down, and job_stop kills the live group', { skip: !pty }, async t => {
  const { jobs, run, file } = fixture(t)
  setRexEnabled(jobs, true)
  const a = details(await run('exec sleep 30', 'deadline', 0.3))
  await until(() => fs.existsSync(path.join(jobs.dir, a.job.id, 'exit')))
  assert.equal(new JobManager(jobs.dir).check(a.job.id)?.status, 'timeout')
  const b = details(await run('sleep 30 & echo $! > child; wait', 'stop', 20))
  assert.equal(b.session, a.session)
  await until(() => fs.existsSync(file('child')) && !!read(file('child')).trim())
  const pid = Number(read(file('child')))
  const stopped = await execute({ tool: 'job_stop', args: { job: b.job.id } }, undefined, new JobManager(jobs.dir))
  assert.equal(stopped.isError, false)
  assert.equal(jobs.check(b.job.id)?.status, 'killed')
  await until(() => {
    const status = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' })
    return status.status !== 0 || status.stdout.trim().startsWith('Z')
  })
})
