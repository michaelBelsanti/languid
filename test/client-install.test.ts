import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { renderClientInstaller } from '../src/client-release.ts'
import { ensureAcpCommand } from '../src/client-update.ts'

const template = fs.readFileSync(new URL('../scripts/install.sh', import.meta.url), 'utf8')
test('Unix installer verifies archives, records version, locks, and restores failed updates', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-install-'))
  try {
    const home = path.join(dir, "owner's home"), bin = path.join(home, 'bin'), app = path.join(home, 'app'), mocks = path.join(dir, 'mocks'), source = path.join(dir, 'source', 'package'), archive = path.join(dir, 'release.tgz')
    fs.mkdirSync(path.join(source, 'src'), { recursive: true }); fs.mkdirSync(mocks); fs.mkdirSync(home)
    fs.writeFileSync(path.join(source, 'src/cli.ts'), "console.log('fixture client')\n")
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.20.0' }))
    assert.equal(spawnSync('tar', ['-czf', archive, '-C', path.dirname(source), 'package']).status, 0)
    for (const [name, script] of Object.entries({
      curl: '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then cp "$FIXTURE_ARCHIVE" "$2"; exit; fi; shift; done\nexit 1\n',
      npx: '#!/bin/sh\nexit "${TEST_DEPS_EXIT:-0}"\n',
      systemctl: '#!/bin/sh\nexit 0\n', pkill: '#!/bin/sh\nexit 1\n', uname: '#!/bin/sh\necho Linux\n',
    })) fs.writeFileSync(path.join(mocks, name), script, { mode: 0o755 })
    const release = { version: '1.2.3', revision: 'a'.repeat(40), sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), tarball: 'https://example.test/archive/' + 'a'.repeat(40) }
    const script = path.join(dir, 'install.sh')
    fs.writeFileSync(script, renderClientInstaller(template, 'https://example.test', release))
    const env = { ...process.env, PATH: `${mocks}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: home, LANGUID_APP_DIR: app, LANGUID_BIN_DIR: bin, LANGUID_NO_LOGIN: '1', FIXTURE_ARCHIVE: archive }
    const run = (extra = {}) => spawnSync('/bin/sh', [script], { env: { ...env, ...extra }, encoding: 'utf8' })
    const first = run(); assert.equal(first.status, 0, first.stderr)
    // A custom LANGUID_BIN_DIR off PATH is printed, never written into the shell profile.
    assert.match(first.stdout, /is not on PATH; .*export PATH=/); assert.ok(!['.zshrc', '.bashrc', '.bash_profile', '.profile'].some((f) => fs.existsSync(path.join(home, f))))
    const metadata = JSON.parse(fs.readFileSync(path.join(app, 'client-install.json'), 'utf8'))
    assert.equal(metadata.version, release.version); assert.equal(metadata.sha256, release.sha256); assert.equal(metadata.binDir, bin)
    assert.equal(spawnSync('/bin/sh', [path.join(bin, 'languid')], { encoding: 'utf8' }).stdout.trim(), 'fixture client')
    // languid-acp runs `languid acp` with this Node, even for an app without the shell's PATH (Sesh).
    assert.match(fs.readFileSync(path.join(bin, 'languid-acp'), 'utf8'), / acp "\$@"\n$/)
    assert.equal(spawnSync(path.join(bin, 'languid-acp'), { encoding: 'utf8', env: { PATH: '/nonexistent' } }).stdout.trim(), 'fixture client')
    fs.writeFileSync(path.join(app, 'keep'), 'old install')
    const badHash = run({ LANGUID_RELEASE_SHA256: '0'.repeat(64) }); assert.notEqual(badHash.status, 0); assert.match(badHash.stderr, /checksum mismatch/); assert.ok(fs.existsSync(path.join(app, 'keep')))
    const failedDeps = run({ TEST_DEPS_EXIT: '1' }); assert.notEqual(failedDeps.status, 0); assert.match(failedDeps.stderr, /restoring/); assert.equal(fs.readFileSync(path.join(app, 'keep'), 'utf8'), 'old install')
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app, 'client-install.json'), 'utf8')), metadata)
    fs.mkdirSync(app + '.install.lock'); const locked = run(); assert.notEqual(locked.status, 0); assert.match(locked.stderr, /another installer/); fs.rmdirSync(app + '.install.lock')
    const update = run(); assert.equal(update.status, 0, update.stderr); assert.ok(!fs.existsSync(path.join(app, 'keep')))
    assert.ok(!fs.existsSync(app + '.install.lock'))
    // The default bin directory does go on PATH in the shell's rc file, once. Not as root (Tangled CI runs
    // as root): there the default is /usr/local/bin, already on PATH, and the run would install into it.
    if (process.getuid?.() !== 0) {
      for (let i = 0; i < 2; i++) { const plain = run({ LANGUID_BIN_DIR: '', SHELL: '/bin/zsh' }); assert.equal(plain.status, 0, plain.stderr) }
      assert.equal(fs.readFileSync(path.join(home, '.zshrc'), 'utf8').match(/# languid$/gm)?.length, 1)
      assert.match(fs.readFileSync(path.join(home, '.zshrc'), 'utf8'), /\.local\/bin/)
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
test('Windows installer verifies before extraction and records the same installation fields', () => {
  const ps1 = renderClientInstaller(fs.readFileSync(new URL('../scripts/install.ps1', import.meta.url), 'utf8'), 'https://example.test', { version: '1.2.3', revision: 'a'.repeat(40), sha256: 'b'.repeat(64), tarball: 'https://example.test/archive/' + 'a'.repeat(40) })
  assert.ok(ps1.indexOf('(Get-Sha256 $Tgz) -cne $ReleaseSha256') < ps1.indexOf('& tar -xzf'))
  // Windows PowerShell 5.1 under Git Bash may not load Get-FileHash (client 1.34.0): .NET, then certutil, else it fails.
  assert.doesNotMatch(ps1.replace(/# The file's SHA-256[\s\S]*?\n}\n/, ''), /Get-FileHash/)
  assert.match(ps1, /\[System\.Security\.Cryptography\.SHA256\]::Create\(\)/); assert.match(ps1, /-hashfile \$path SHA256/)
  assert.match(ps1, /Fail "could not compute a SHA-256 checksum/)
  assert.match(ps1, /client-install\.json/); assert.match(ps1, /\$Swapped -and -not \$Committed/)
  assert.doesNotMatch(ps1, /@(VERSION|SHA256|REVISION|SERVICE|TARBALL)@/)
  // A bare `npx` resolves to npx.ps1, which the default execution policy refuses (r-jt6iaa).
  assert.doesNotMatch(ps1, /&\s+(npx|npm|pnpm|node)\b/)
})
test('Unix installer takes --join, --name and LANGUID_JOIN_CODE, and joins with the code in the environment', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-install-join-'))
  try {
    const home = path.join(dir, 'home'), bin = path.join(home, 'bin'), app = path.join(home, 'app'), mocks = path.join(dir, 'mocks'), source = path.join(dir, 'source', 'package'), archive = path.join(dir, 'release.tgz'), out = path.join(dir, 'joined.json')
    fs.mkdirSync(path.join(source, 'src'), { recursive: true }); fs.mkdirSync(mocks); fs.mkdirSync(home)
    // The fixture CLI writes down how it was run.
    fs.writeFileSync(path.join(source, 'src/cli.ts'), `require('node:fs').writeFileSync(process.env.JOIN_OUT, JSON.stringify({ argv: process.argv.slice(2), code: process.env.LANGUID_JOIN_CODE ?? null }))\n`)
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.20.0' }))
    assert.equal(spawnSync('tar', ['-czf', archive, '-C', path.dirname(source), 'package']).status, 0)
    for (const [name, script] of Object.entries({
      curl: '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then cp "$FIXTURE_ARCHIVE" "$2"; exit; fi; shift; done\nexit 1\n',
      npx: '#!/bin/sh\nexit 0\n', systemctl: '#!/bin/sh\nexit 0\n', pkill: '#!/bin/sh\nexit 1\n', uname: '#!/bin/sh\necho Linux\n',
    })) fs.writeFileSync(path.join(mocks, name), script, { mode: 0o755 })
    const release = { version: '1.2.3', revision: 'a'.repeat(40), sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), tarball: 'https://example.test/archive/' + 'a'.repeat(40) }
    const script = path.join(dir, 'install.sh')
    fs.writeFileSync(script, renderClientInstaller(template, 'https://example.test', release))
    const env = { ...process.env, PATH: `${mocks}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: home, LANGUID_APP_DIR: app, LANGUID_BIN_DIR: bin, FIXTURE_ARCHIVE: archive, JOIN_OUT: out, LANGUID_JOIN_CODE: '', LANGUID_COMPUTER_NAME: '' }
    const run = (args: string[], extra = {}) => {
      fs.rmSync(out, { force: true })
      return spawnSync('/bin/sh', ['-s', '--', ...args], { input: fs.readFileSync(script), env: { ...env, ...extra }, encoding: 'utf8' })
    }
    const joined = () => JSON.parse(fs.readFileSync(out, 'utf8'))

    const a = run(['--join', 'Code_1-x', '--name', 'web'])
    assert.equal(a.status, 0, a.stderr)
    assert.deepEqual(joined(), { argv: ['computer', 'join', 'https://example.test', '--yes', '--name', 'web'], code: 'Code_1-x' })
    const b = run(['--join=Code2'])
    assert.equal(b.status, 0, b.stderr)
    assert.deepEqual(joined(), { argv: ['computer', 'join', 'https://example.test', '--yes'], code: 'Code2' })
    const c = run([], { LANGUID_JOIN_CODE: 'FromEnv' })
    assert.equal(c.status, 0, c.stderr)
    assert.equal(joined().code, 'FromEnv')
    // Without a code: no join (and no sign-in without a terminal).
    const d = run([])
    assert.equal(d.status, 0, d.stderr)
    assert.ok(!fs.existsSync(out))
    // Refused before anything is downloaded.
    for (const [args, why] of [[['--join'], /needs a code/], [['--bogus'], /unknown option/], [['--join', 'a;rm -rf'], /characters/], [['--join', 'x', '--name', 'Bad Name'], /--name/]] as const) {
      const r = run([...args])
      assert.notEqual(r.status, 0, args.join(' '))
      assert.match(r.stderr, why)
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('the Windows scripts are ASCII: Windows PowerShell 5.1 reads a .ps1 without a BOM as ANSI', () => {
  for (const f of ['../scripts/install.ps1', '../windows/Languid.ps1', '../windows/Languid.vbs']) {
    const text = fs.readFileSync(new URL(f, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /[^\x00-\x7f]/, f)
  }
})

test('the Windows tray starts with no console window: the Run key, setup and the installer go through Languid.vbs', async () => {
  const { windowsTrayCommand } = await import('../src/main.ts')
  assert.equal(windowsTrayCommand('C:\\Users\\Jo Smith\\AppData\\Local\\Languid\\app'), 'wscript.exe "C:\\Users\\Jo Smith\\AppData\\Local\\Languid\\app\\windows\\Languid.vbs"')
  const read = (f: string) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
  // Window style 0 (hidden), and don't wait: wscript exits and the tray runs on.
  assert.match(read('../windows/Languid.vbs'), /\.Run "powershell\.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & script & """", 0, False/)
  assert.match(read('../windows/Languid.vbs'), /"Languid\.ps1"/)
  const tray = read('../windows/Languid.ps1')
  assert.match(tray, /\$LoginCommand = "wscript\.exe `"\$\(Join-Path \$PSScriptRoot 'Languid\.vbs'\)`""/)
  assert.match(tray, /Set-ItemProperty -Path \$RunKey -Name 'Languid' -Value \$LoginCommand/)
  assert.doesNotMatch(tray, /Value \$cmd|-Value "powershell/)
  const install = read('../scripts/install.ps1')
  assert.match(install, /Start-Process -FilePath wscript\.exe/)
  assert.equal(install.match(/Start-Process[^\n]*Languid\.ps1/g)?.length, 1, 'only the fallback for an older copy starts powershell directly')
})

test('an install from an older installer gets languid-acp on its next run, and an existing one is left alone', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-acp-shim-'))
  try {
    const app = path.join(dir, 'app'), bin = path.join(dir, 'bin')
    fs.mkdirSync(path.join(app, 'src'), { recursive: true }); fs.mkdirSync(bin)
    fs.writeFileSync(path.join(app, 'src/cli.ts'), "console.log(process.argv.slice(2).join(' '))\n")
    fs.writeFileSync(path.join(app, 'client-install.json'), JSON.stringify({ version: '1.0.0', revision: 'a'.repeat(40), sha256: 'b'.repeat(64), service: 'https://example.test', binDir: bin }))
    ensureAcpCommand(app)
    const shim = path.join(bin, 'languid-acp')
    assert.equal(spawnSync(shim, ['x'], { encoding: 'utf8', env: { PATH: '/nonexistent' } }).stdout.trim(), 'acp x')
    fs.writeFileSync(shim, '#!/bin/sh\necho mine\n')
    ensureAcpCommand(app)
    assert.equal(fs.readFileSync(shim, 'utf8'), '#!/bin/sh\necho mine\n')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
