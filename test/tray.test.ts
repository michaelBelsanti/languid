import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Bus, decodeMessage, encodeMessage, MAX_MESSAGE, messageLength, MessageType, Reader, splitSignature, variant, Variant } from '../src/dbus.ts'
import { computerEvent } from '../src/ops.ts'
import { computerReport, scriptError } from '../src/computer-report.ts'
import { snailPaths } from '../src/mac-app.ts'
import { autostartEntry, buildMenu, menuLayout, parseUnit, readLog, runnerAccount, runnerStatus, snailPixmap, snailSegments, statusLine, trayRunners, webUrl } from '../src/tray.ts'

const ROOT = path.resolve(import.meta.dirname, '..')

test('D-Bus signatures split into complete types', () => {
  assert.deepEqual(splitSignature('sa{sv}as(ia{sv}av)u'), ['s', 'a{sv}', 'as', '(ia{sv}av)', 'u'])
  assert.throws(() => splitSignature('a{sv'))
})

test('D-Bus messages survive a round trip', () => {
  const body = [7, [3, { label: variant('s', 'Pause'), enabled: variant('b', false) }, [variant('(ia{sv}av)', [4, {}, []])]], [[22, 22, Buffer.from([1, 2, 3, 4])]], 'ünï']
  const m = { type: MessageType.call, serial: 9, path: '/MenuBar', interface: 'com.canonical.dbusmenu', member: 'X', destination: ':1.2', signature: 'u(ia{sv}av)a(iiay)s', body }
  const out = decodeMessage(encodeMessage(m))
  assert.equal(out.member, 'X')
  assert.equal(out.serial, 9)
  assert.equal(out.body![0], 7)
  const [id, props, kids] = out.body![1] as any
  assert.equal(id, 3)
  assert.equal((props.label as Variant).value, 'Pause')
  assert.equal((props.enabled as Variant).value, false)
  assert.deepEqual((kids[0] as Variant).value, [4, {}, []])
  assert.deepEqual(out.body![2], [[22, 22, Buffer.from([1, 2, 3, 4])]])
  assert.equal(out.body![3], 'ünï')
})

test('a D-Bus object answers calls and property reads over a real bus', { skip: spawnSync('which', ['dbus-daemon']).status !== 0 && 'no dbus-daemon' }, async (t) => {
  const daemon = spawn('dbus-daemon', ['--session', '--nofork', '--print-address=1'], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => daemon.kill())
  const address = await new Promise<string>((resolve) => daemon.stdout.once('data', (d) => resolve(String(d).trim())))
  const socket = /unix:path=([^,]+)/.exec(address)?.[1] ?? `\0${/unix:abstract=([^,]+)/.exec(address)![1]}`
  const a = await Bus.connect(socket)
  const b = await Bus.connect(socket)
  t.after(() => (a.close(), b.close()))
  assert.equal(await a.requestName('ai.languid.Test'), true)
  assert.equal(await b.requestName('ai.languid.Test'), false)
  a.export('/Obj', 'ai.languid.T', {
    methods: { Add: { in: 'ii', out: 'i', fn: (x: number, y: number) => x + y } },
    properties: { Name: { sig: 's', get: () => 'snail' } },
  })
  assert.deepEqual(await b.call({ destination: 'ai.languid.Test', path: '/Obj', interface: 'ai.languid.T', member: 'Add', signature: 'ii', body: [2, 3] }), [5])
  const [all] = (await b.call({ destination: 'ai.languid.Test', path: '/Obj', interface: 'org.freedesktop.DBus.Properties', member: 'GetAll', signature: 's', body: ['ai.languid.T'] })) as any
  assert.equal(all.Name.value, 'snail')
  await assert.rejects(b.call({ destination: 'ai.languid.Test', path: '/Obj', interface: 'ai.languid.T', member: 'Nope' }), /no method/)
  assert.equal(await b.nameHasOwner('ai.languid.Test'), true)
})

test('the tray finds runner units and their accounts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-'))
  const home = path.join(dir, 'home')
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ accounts: [{ handle: 'a.languid.ai', url: 'https://languid.ai', runner: { name: 'x', token: 't' } }, { handle: 'b.languid.ai', url: 'https://languid.ai' }] }))
  fs.writeFileSync(path.join(dir, 'languid-runner.service'), `[Service]\nEnvironment=LANGUID_HOME=${home}\nStandardOutput=append:/logs/runner.log\n`)
  fs.writeFileSync(path.join(dir, 'other.service'), '[Service]\n')
  assert.deepEqual(parseUnit('Environment=LANGUID_HOME=/h\nStandardOutput=append:/l.log'), { home: '/h', log: '/l.log' })
  assert.deepEqual(runnerAccount(home), { handle: 'a.languid.ai', service: 'https://languid.ai' })
  assert.equal(parseUnit('StandardOutput=append:https://x.test/').log, undefined)
  assert.equal(webUrl('file:///etc/passwd'), undefined)
  assert.equal(webUrl('javascript:alert(1)'), undefined)
  assert.equal(webUrl('http://localhost:2583'), 'http://localhost:2583')
  assert.deepEqual(trayRunners(dir), [{ unit: 'languid-runner.service', home, log: '/logs/runner.log', handle: 'a.languid.ai', service: 'https://languid.ai' }])
  fs.rmSync(dir, { recursive: true })
})

test('the tray reads status from systemd and the runner log', () => {
  assert.deepEqual(readLog('\x1b[2m21:00\x1b[0m runner "x" polling https://l for tool calls\n21:00 connected to https://l\n21:01 → bash ls\n'), { status: 'connected', calls: ['bash'] })
  assert.equal(readLog('connected to x\nlost the service (ECONNRESET); retrying').status, 'reconnecting')
  assert.equal(runnerStatus({ ActiveState: 'active' }, undefined), 'starting')
  assert.equal(runnerStatus({ ActiveState: 'active' }, 'connected'), 'connected')
  assert.equal(runnerStatus({ ActiveState: 'activating' }, 'connected'), 'reconnecting')
  assert.equal(runnerStatus({ ActiveState: 'failed', ExecMainStatus: '3' }, undefined), 'signedOut')
  assert.deepEqual(runnerStatus({ ActiveState: 'failed', ExecMainStatus: '1' }, undefined), { failed: 'exit status 1' })
  assert.equal(runnerStatus({ ActiveState: 'inactive', ExecMainStatus: '0' }, 'connected'), 'paused')
  assert.equal(statusLine('connected', 'languid.ai'), 'Connected to languid.ai')
})

test('the tray menu matches Languid.app', () => {
  const calls: string[] = []
  const act = { togglePause: (_: unknown, running: boolean) => calls.push(running ? 'pause' : 'resume'), open: (u: string) => calls.push(`open ${u}`), toggleLogin: () => calls.push('login'), quit: () => calls.push('quit') }
  const runner = { unit: 'languid-runner.service', home: '/h', log: '/l.log', handle: 'a.languid.ai', service: 'https://languid.ai' }
  const items = buildMenu([{ runner, status: 'connected', lastCall: { tool: 'bash', at: 0 } }], true, act, 5 * 60_000)
  assert.deepEqual(items.map((i) => i.label ?? '-'), ['a.languid.ai', 'Connected to languid.ai', 'Last tool call: bash, 5 min ago', '-', 'Start at Login', 'Quit Languid'])
  assert.deepEqual(items[0].children!.map((i) => i.label), ['Pause', 'Open Languid', 'Show Log'])
  const { root, actions } = menuLayout(items)
  assert.equal(root[0], 0)
  assert.equal(root[2].length, 6)
  const [pauseId] = (root[2][0].value as any)[2].map((v: Variant) => (v.value as any)[0])
  actions.get(pauseId)!()
  assert.deepEqual(calls, ['pause'])
  const signedOut = buildMenu([{ runner, status: 'signedOut' }], false, act)
  assert.deepEqual(signedOut[0].children!.map((i) => i.label), ['Open Languid', 'Show Log'])
  assert.deepEqual(buildMenu([], false, act).map((i) => i.label), ['No runners. Run: languid computer setup', 'Start at Login', 'Quit Languid'])
})

test('Languid.app offers the server like the Linux tray', () => {
  const swift = fs.readFileSync(path.join(ROOT, 'mac/Languid.swift'), 'utf8')
  const tray = fs.readFileSync(path.join(ROOT, 'src/tray.ts'), 'utf8')
  for (const label of ['Run Languid on This Computer', 'Languid on This Computer', 'Open Languid', 'Show Log', "Didn't start: ", 'Running at ']) {
    assert.ok(swift.includes(label) && tray.includes(label), label)
  }
  // The app reads server.json and the owner the way src/local-server.ts writes them.
  for (const key of ['"/secrets.env"', '"/server.json"', '"/home/state.json"', '"/logs/server.log"']) assert.ok(swift.includes(key), key)
})

test('the tray icon is the site snail', () => {
  const segs = snailSegments(snailPaths(ROOT))
  assert.ok(segs.length > 50)
  const [w, h, px] = snailPixmap(segs, 22)
  assert.equal(w, 22)
  assert.equal(h, 22)
  assert.equal(px.length, 22 * 22 * 4)
  const opaque = [...Array(22 * 22).keys()].filter((i) => px[i * 4] > 200).length
  assert.ok(opaque > 30 && opaque < 300, `${opaque} opaque pixels`)
  const dim = snailPixmap(segs, 22, true)[2]
  assert.ok(Math.max(...[...Array(22 * 22).keys()].map((i) => dim[i * 4])) < 128)
})

test('the autostart entry quotes paths with spaces', () => {
  const entry = autostartEntry(['/opt/my node/node', '/home/a/.languid/app/src/cli.ts', 'computer', 'tray'])
  assert.match(entry, /^Exec="\/opt\/my node\/node" \/home\/a\/.languid\/app\/src\/cli.ts computer tray$/m)
  assert.match(autostartEntry(['n'], false), /^Hidden=true$/m)
})

test('computer reports become ops events without content', () => {
  const err = new TypeError(`bad thing in ${os.homedir()}/x`)
  const report = computerReport('tray', err)
  assert.equal(report.name, 'TypeError')
  assert.ok(!report.message.includes(os.homedir()))
  assert.match(report.platform, /\//)
  const ev = computerEvent({ ...report, version: 'abc', extra: 'dropped' }, 'did:plc:owner', 'clipper')!
  assert.equal(ev.kind, 'computer')
  assert.equal(ev.method, 'computer tray')
  assert.equal(ev.subject, 'did:plc:owner')
  assert.match(ev.message, /^clipper \(\w+\/\w+ abc\): bad thing/)
  assert.ok(!('extra' in ev))
  assert.equal(computerEvent({ source: 'shell', message: 'x' }, undefined, undefined), undefined)
  assert.equal(computerEvent({ source: 'runner' }, undefined, undefined), undefined)
})

test('a Windows tray error keeps its script frames, without the home directory', () => {
  const trace = 'at Start-Runner, C:\\Users\\Jo Smith\\AppData\\Local\\Languid\\Languid.ps1: line 140\r\nat <ScriptBlock>, c:\\users\\jo\\x.ps1: line 290'
  const report = computerReport('tray', scriptError('Exception calling "Start"', 'System.ComponentModel.Win32Exception', trace))
  assert.equal(report.name, 'System.ComponentModel.Win32Exception')
  assert.equal(report.stack, '    at Start-Runner, ~\\AppData\\Local\\Languid\\Languid.ps1: line 140\n    at <ScriptBlock>, ~\\x.ps1: line 290')
  assert.equal(computerReport('tray', scriptError('')).message, 'unknown error')
})

test('the Windows install script is served filled in', async () => {
  const { installScript, installCommandWindows } = await import('../src/web.ts')
  const ps1 = installScript('https://languid.example', 'ps1')!
  assert.match(ps1, /\$Service = if \(\$env:LANGUID_SERVER\) \{ \$env:LANGUID_SERVER \} else \{ 'https:\/\/languid.example' \}/)
  assert.ok(!ps1.includes('@TARBALL@'))
  assert.match(installScript('https://languid.example')!, /^#!\/bin\/sh/)
  assert.equal(installCommandWindows('https://languid.example'), 'irm https://languid.example/install.ps1 | iex')
})

test('D-Bus input stays within bounds', () => {
  // A header claiming more than the spec's 128 MiB is refused before anything is buffered.
  const huge = Buffer.alloc(16)
  huge.write('l', 0)
  huge.writeUInt32LE(MAX_MESSAGE, 4)
  assert.throws(() => messageLength(huge), /too large/)
  // An array longer than its message, or of elements that take no bytes, is an error, not a hang.
  const long = Buffer.alloc(8)
  long.writeUInt32LE(1000, 0)
  assert.throws(() => new Reader(long).read('ay'), /truncated/)
  const empty = Buffer.alloc(8)
  empty.writeUInt32LE(8, 0)
  assert.throws(() => new Reader(empty).read('a()'))
  const str = Buffer.alloc(8)
  str.writeUInt32LE(0xffffffff, 0)
  assert.throws(() => new Reader(str).read('s'), /truncated/)
})

test('the tray offers languid server: Run once, then its state, Start or Stop, Open when ready', async () => {
  const { buildMenu, serverLine } = await import('../src/tray.ts')
  const calls: string[] = []
  const act = { togglePause: () => undefined, open: (u: string) => calls.push(`open ${u}`), toggleLogin: () => undefined, quit: () => undefined, server: (on: boolean) => calls.push(on ? 'start' : 'stop') }
  const fresh = buildMenu([], false, act, 0, undefined)
  assert.equal(fresh[0].label, 'Run Languid on This Computer')
  fresh[0].action!()
  const ready = buildMenu([], false, act, 0, { phase: 'ready', url: 'http://127.0.0.1:2590', log: '/tmp/server.log' })
  assert.deepEqual(ready[0].children!.map((i) => i.label), ['Running at 127.0.0.1:2590', 'Open Languid', 'Stop', 'Show Log'])
  ready[0].children![1].action!()
  ready[0].children![2].action!()
  const stopped = buildMenu([], false, act, 0, { phase: 'stopped', url: 'http://127.0.0.1:2590', log: '/tmp/server.log' })
  assert.deepEqual(stopped[0].children!.map((i) => i.label), ['Stopped', 'Start', 'Show Log'])
  assert.equal(serverLine({ phase: 'installing', url: 'http://127.0.0.1:2590', log: '' }), 'Installing…')
  assert.match(serverLine({ phase: 'failed', error: 'port 2590 on 127.0.0.1 is in use', url: 'http://127.0.0.1:2590', log: '' }), /^Didn't start: port 2590/)
  assert.deepEqual(calls, ['start', 'open http://127.0.0.1:2590', 'stop'])
  // Without a server action (an older caller), the menu is as before.
  const plain = { togglePause: () => undefined, open: () => undefined, toggleLogin: () => undefined, quit: () => undefined }
  assert.deepEqual(buildMenu([], false, plain).map((i) => i.label), ['No runners. Run: languid computer setup', 'Start at Login', 'Quit Languid'])
})
