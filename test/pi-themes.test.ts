import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { DefaultResourceLoader } from '@earendil-works/pi-coding-agent'
import { piCommand, piExtensionArgs } from '../src/pi-themes.ts'

const root = path.resolve(import.meta.dirname, '..')
const pkg = path.join(root, 'packages/pi-languid')
const darkFile = path.join(pkg, 'themes/languid-dark.json')
const lightFile = path.join(pkg, 'themes/languid-light.json')

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2))
}

function parsePiThemeArgs(args: string[]): { extensions: string[]; themes: string[] } {
  const extensions: string[] = []
  const themes: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-e') extensions.push(args[++i])
    else if (args[i] === '--theme') themes.push(args[++i])
  }
  return { extensions, themes }
}

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

test('piExtensionArgs passes both bundled themes when pi has no configured languid themes', () => {
  const tmp = makeTempDir('languid-pi-themes-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  fs.mkdirSync(agentDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })

  const args = piExtensionArgs(pkg, [], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(args, ['-e', path.join(pkg, 'index.ts'), '--theme', darkFile, '--theme', lightFile])
})

test('piExtensionArgs skips bundled themes when settings.json points to another themes folder', () => {
  const tmp = makeTempDir('languid-pi-themes-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  fs.mkdirSync(cwd, { recursive: true })
  writeJson(path.join(agentDir, 'settings.json'), {
    themes: [path.join(pkg, 'themes')],
  })

  const args = piExtensionArgs(pkg, [], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(args, ['-e', path.join(pkg, 'index.ts')])
})

test('piExtensionArgs passes only the missing bundled theme on a partial override', () => {
  const tmp = makeTempDir('languid-pi-themes-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  fs.mkdirSync(cwd, { recursive: true })
  writeJson(path.join(agentDir, 'themes', 'custom-dark.json'), { name: 'languid-dark' })

  const args = piExtensionArgs(pkg, [], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(args, ['-e', path.join(pkg, 'index.ts'), '--theme', lightFile])
})

test('piExtensionArgs keeps bundled themes under --no-themes unless passed via CLI --theme', () => {
  const tmp = makeTempDir('languid-pi-themes-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  fs.mkdirSync(cwd, { recursive: true })
  writeJson(path.join(agentDir, 'settings.json'), {
    themes: [path.join(pkg, 'themes')],
  })

  const withNoThemes = piExtensionArgs(pkg, ['--no-themes'], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(withNoThemes, ['-e', path.join(pkg, 'index.ts'), '--theme', darkFile, '--theme', lightFile])

  const withCliDark = piExtensionArgs(pkg, ['--no-themes', '--theme', darkFile], {
    cwd,
    env: { PI_CODING_AGENT_DIR: agentDir },
    homeDir: tmp,
  })
  assert.deepEqual(withCliDark, ['-e', path.join(pkg, 'index.ts'), '--theme', lightFile])
})

test('piExtensionArgs checks CLI --theme flags and stops option scanning at --', () => {
  const tmp = makeTempDir('languid-pi-themes-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  fs.mkdirSync(agentDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })

  const beforeDash = piExtensionArgs(pkg, ['--theme', lightFile], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(beforeDash, ['-e', path.join(pkg, 'index.ts'), '--theme', darkFile])

  const afterDash = piExtensionArgs(pkg, ['--', '--theme', lightFile], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(afterDash, ['-e', path.join(pkg, 'index.ts'), '--theme', darkFile, '--theme', lightFile])
})

test('piExtensionArgs respects project trust for project-local .pi/themes', () => {
  const tmp = makeTempDir('languid-pi-themes-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  fs.mkdirSync(agentDir, { recursive: true })
  writeJson(path.join(cwd, '.pi', 'themes', 'languid-dark.json'), { name: 'languid-dark' })
  writeJson(path.join(cwd, '.pi', 'themes', 'languid-light.json'), { name: 'languid-light' })

  const untrusted = piExtensionArgs(pkg, [], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(untrusted, ['-e', path.join(pkg, 'index.ts'), '--theme', darkFile, '--theme', lightFile])

  const approved = piExtensionArgs(pkg, ['--approve'], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(approved, ['-e', path.join(pkg, 'index.ts')])

  writeJson(path.join(agentDir, 'trust.json'), { [cwd]: true })
  const trusted = piExtensionArgs(pkg, [], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(trusted, ['-e', path.join(pkg, 'index.ts')])

  const noApprove = piExtensionArgs(pkg, ['--no-approve'], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp })
  assert.deepEqual(noApprove, ['-e', path.join(pkg, 'index.ts'), '--theme', darkFile, '--theme', lightFile])
})

test('DefaultResourceLoader reports zero theme conflicts when settings.json configures languid themes', async () => {
  const tmp = makeTempDir('languid-pi-loader-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  const otherThemesDir = path.join(tmp, 'other-checkout', 'themes')
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(otherThemesDir, { recursive: true })
  fs.copyFileSync(darkFile, path.join(otherThemesDir, 'languid-dark.json'))
  fs.copyFileSync(lightFile, path.join(otherThemesDir, 'languid-light.json'))
  writeJson(path.join(agentDir, 'settings.json'), {
    themes: [otherThemesDir],
  })

  const parsed = parsePiThemeArgs(piExtensionArgs(pkg, [], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp }))
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    additionalExtensionPaths: parsed.extensions,
    additionalThemePaths: parsed.themes,
  })
  await loader.reload()

  const { themes, diagnostics } = loader.getThemes()
  assert.deepEqual(diagnostics, [])
  assert.ok(themes.some((t) => t.name === 'languid-dark'))
  assert.ok(themes.some((t) => t.name === 'languid-light'))
})

test('DefaultResourceLoader loads both bundled themes without conflicts when pi config has none', async () => {
  const tmp = makeTempDir('languid-pi-loader-empty-')
  const agentDir = path.join(tmp, 'agent')
  const cwd = path.join(tmp, 'work')
  fs.mkdirSync(agentDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })

  const parsed = parsePiThemeArgs(piExtensionArgs(pkg, [], { cwd, env: { PI_CODING_AGENT_DIR: agentDir }, homeDir: tmp }))
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    additionalExtensionPaths: parsed.extensions,
    additionalThemePaths: parsed.themes,
  })
  await loader.reload()

  const { themes, diagnostics } = loader.getThemes()
  assert.deepEqual(diagnostics, [])
  assert.ok(themes.some((t) => t.name === 'languid-dark'))
  assert.ok(themes.some((t) => t.name === 'languid-light'))
})

test('piCommand runs pi through node on its entry script, the same on Windows (spawn pi ENOENT)', () => {
  for (const platform of ['linux', 'win32'] as const) {
    const cmd = piCommand(pkg, platform, '/usr/bin/node')
    assert.ok(cmd)
    assert.equal(cmd.command, '/usr/bin/node')
    assert.match(cmd.args[0], /pi-coding-agent[\\/].+\.js$/)
    assert.ok(fs.existsSync(cmd.args[0]))
  }
  const empty = makeTempDir('pi-cmd-')
  assert.equal(piCommand(empty, 'win32'), undefined)
})
