// Build pi's `-e` and `--theme` arguments for `languid chat`, skipping bundled themes when the
// owner's pi setup already loads a theme with the same name so pi prints no [Theme conflicts].

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dropped } from './dropped.ts'
import { processEnv } from './config.ts'

export interface PiThemeOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  homeDir?: string
}

interface BundledTheme {
  name: string
  file: string
}

const REMOTE_PACKAGE_PREFIXES = ['npm:', 'git:', 'http://', 'https://', 'ssh://', 'github:']
const SKIP_DIRS = new Set(['node_modules', '.git'])

function expandTilde(rawPath: string, homeDir: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === '~') return homeDir
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(homeDir, trimmed.slice(2))
  return trimmed
}

function readJson(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

function readThemeName(filePath: string): string | undefined {
  const parsed = readJson(filePath)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const name = (parsed as { name?: unknown }).name
  return typeof name === 'string' && name ? name : undefined
}

function bundledThemes(pkg: string): BundledTheme[] {
  const dir = path.join(pkg, 'themes')
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out: BundledTheme[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.name.endsWith('.json')) continue
    const file = path.join(dir, entry.name)
    try {
      if (!fs.statSync(file).isFile()) continue
    } catch {
      continue
    }
    const name = readThemeName(file)
    if (name) out.push({ name, file })
  }
  return out
}

function collectThemeFiles(targetPath: string, recursive: boolean, out: Set<string>): void {
  let stats: fs.Stats
  try {
    stats = fs.statSync(targetPath)
  } catch {
    return
  }
  if (stats.isFile()) {
    if (targetPath.endsWith('.json')) out.add(targetPath)
    return
  }
  if (!stats.isDirectory()) return
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(targetPath, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (recursive && (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name))) continue
    const fullPath = path.join(targetPath, entry.name)
    let entryStats: fs.Stats
    try {
      entryStats = entry.isSymbolicLink() ? fs.statSync(fullPath) : fs.lstatSync(fullPath)
    } catch {
      continue
    }
    if (entryStats.isFile()) {
      if (entry.name.endsWith('.json')) out.add(fullPath)
    } else if (recursive && entryStats.isDirectory()) {
      collectThemeFiles(fullPath, true, out)
    }
  }
}

function matchesPattern(filePath: string, pattern: string, baseDir: string): boolean {
  const normFile = filePath.split(path.sep).join('/')
  const rel = path.relative(baseDir, filePath).split(path.sep).join('/')
  const normPattern = pattern.split(path.sep).join('/')
  const base = path.basename(filePath)
  const globMatch = typeof path.matchesGlob === 'function'
    ? (target: string, pat: string) => path.matchesGlob(target, pat)
    : (target: string, pat: string) => target === pat
  if (normPattern === base || globMatch(base, normPattern)) return true
  if (normPattern === rel || globMatch(rel, normPattern)) return true
  const resolved = path.resolve(baseDir, pattern).split(path.sep).join('/')
  return normFile === resolved || globMatch(normFile, resolved)
}

function filterByPatterns(files: Set<string>, patterns: string[], baseDir: string): string[] {
  const excludes: string[] = []
  const includes: string[] = []
  for (const p of patterns) {
    if (p.startsWith('!') || p.startsWith('-')) excludes.push(p.slice(1))
    else if (p.startsWith('+')) includes.push(p.slice(1))
  }
  const kept: string[] = []
  for (const file of files) {
    const forced = includes.some((pat) => matchesPattern(file, pat, baseDir))
    const excluded = excludes.some((pat) => matchesPattern(file, pat, baseDir))
    if (forced || !excluded) kept.push(file)
  }
  return kept
}

function collectPackageThemes(pkgDir: string, existing: Set<string>, filterPatterns?: string[]): void {
  const manifest = readJson(path.join(pkgDir, 'package.json'))
  const files = new Set<string>()
  const piConfig = manifest && typeof manifest === 'object' && !Array.isArray(manifest)
    ? (manifest as { pi?: unknown }).pi
    : undefined
  const manifestThemes = piConfig && typeof piConfig === 'object' && !Array.isArray(piConfig)
    ? (piConfig as { themes?: unknown }).themes
    : undefined
  if (Array.isArray(manifestThemes)) {
    const patterns: string[] = []
    for (const raw of manifestThemes) {
      if (typeof raw !== 'string') continue
      if (raw.startsWith('!') || raw.startsWith('-') || raw.startsWith('+')) {
        patterns.push(raw)
        continue
      }
      if (raw.includes('*')) {
        const star = raw.indexOf('*')
        const prefix = raw.slice(0, star)
        const dir = prefix.endsWith('/') || prefix.endsWith('\\') ? prefix : path.dirname(prefix)
        collectThemeFiles(path.resolve(pkgDir, dir || '.'), true, files)
      } else {
        collectThemeFiles(path.resolve(pkgDir, raw), true, files)
      }
    }
    const kept = filterByPatterns(files, [...patterns, ...(filterPatterns ?? [])], pkgDir)
    for (const f of kept) {
      const name = readThemeName(f)
      if (name) existing.add(name)
    }
    return
  }
  collectThemeFiles(path.join(pkgDir, 'themes'), true, files)
  const kept = filterByPatterns(files, filterPatterns ?? [], pkgDir)
  for (const f of kept) {
    const name = readThemeName(f)
    if (name) existing.add(name)
  }
}

function collectSettingsThemes(baseDir: string, homeDir: string, existing: Set<string>): void {
  const raw = readJson(path.join(baseDir, 'settings.json'))
  const settings = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as { themes?: unknown; packages?: unknown })
    : undefined

  const themeFiles = new Set<string>()
  collectThemeFiles(path.join(baseDir, 'themes'), true, themeFiles)
  const themePatterns: string[] = []
  if (Array.isArray(settings?.themes)) {
    for (const entry of settings.themes) {
      if (typeof entry !== 'string') continue
      if (entry.startsWith('!') || entry.startsWith('-') || entry.startsWith('+')) {
        themePatterns.push(entry)
      } else {
        collectThemeFiles(path.resolve(baseDir, expandTilde(entry, homeDir)), true, themeFiles)
      }
    }
  }
  for (const f of filterByPatterns(themeFiles, themePatterns, baseDir)) {
    const name = readThemeName(f)
    if (name) existing.add(name)
  }

  if (Array.isArray(settings?.packages)) {
    for (const entry of settings.packages) {
      let source: string | undefined
      let themesFilter: string[] | undefined
      if (typeof entry === 'string') {
        source = entry
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const obj = entry as { source?: unknown; themes?: unknown }
        if (typeof obj.source === 'string') source = obj.source
        if (Array.isArray(obj.themes)) {
          if (obj.themes.length === 0) continue
          themesFilter = obj.themes.filter((t): t is string => typeof t === 'string')
        }
      }
      if (!source || REMOTE_PACKAGE_PREFIXES.some((p) => source.startsWith(p))) continue
      const resolved = path.resolve(baseDir, expandTilde(source, homeDir))
      try {
        const stats = fs.statSync(resolved)
        if (stats.isDirectory()) collectPackageThemes(resolved, existing, themesFilter)
      } catch {
        continue
      }
    }
  }
}

function isProjectTrusted(agentDir: string, cwd: string): boolean {
  const raw = readJson(path.join(agentDir, 'trust.json'))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const entries = raw as Record<string, unknown>
  const candidates = [cwd]
  try {
    const real = fs.realpathSync(cwd)
    if (real !== cwd) candidates.push(real)
  } catch (e) {
    dropped('Unresolvable cwd: check literal path only', e)
  }
  for (const candidate of candidates) {
    const value = entries[candidate]
    if (value === true) return true
    if (value && typeof value === 'object' && !Array.isArray(value) && (value as { trusted?: unknown }).trusted === true) return true
  }
  return false
}

/**
 * CLI arguments to pass `pi-languid` and its bundled themes to `pi`.
 *
 * Points `-e` at `<pkg>/index.ts` instead of `<pkg>` so `pi` does not auto-load `package.json`'s
 * `pi.themes` when the owner's pi setup already loads `languid-dark` or `languid-light`, and passes
 * `--theme <file>` only for bundled themes not already configured.
 */
export function piExtensionArgs(pkg: string, piArgs: readonly string[], options?: PiThemeOptions): string[] {
  const entry = path.join(pkg, 'index.ts')
  const bundled = bundledThemes(pkg)
  if (bundled.length === 0) return ['-e', entry]

  const homeDir = options?.homeDir ?? os.homedir()
  const cwd = options?.cwd ?? process.cwd()
  const env = options?.env ?? processEnv()

  let noThemes = false
  let agentDirArg: string | undefined
  const cliThemePaths: string[] = []
  let approve = false
  let noApprove = false

  for (let i = 0; i < piArgs.length; i++) {
    const arg = piArgs[i]
    if (arg === '--') break
    if (arg === '--no-themes') noThemes = true
    else if (arg === '--approve' || arg === '-a') approve = true
    else if (arg === '--no-approve' || arg === '-na') noApprove = true
    else if (arg === '--agent-dir' && i + 1 < piArgs.length) agentDirArg = piArgs[++i]
    else if (arg.startsWith('--agent-dir=')) agentDirArg = arg.slice('--agent-dir='.length)
    else if (arg === '--theme' && i + 1 < piArgs.length) cliThemePaths.push(piArgs[++i])
    else if (arg.startsWith('--theme=')) cliThemePaths.push(arg.slice('--theme='.length))
  }

  const agentDir = agentDirArg
    ? path.resolve(cwd, expandTilde(agentDirArg, homeDir))
    : env.PI_CODING_AGENT_DIR
      ? path.resolve(cwd, expandTilde(env.PI_CODING_AGENT_DIR, homeDir))
      : path.join(homeDir, '.pi', 'agent')

  const existing = new Set<string>()
  const cliFiles = new Set<string>()
  for (const raw of cliThemePaths) {
    collectThemeFiles(path.resolve(cwd, expandTilde(raw, homeDir)), false, cliFiles)
  }
  for (const f of cliFiles) {
    const name = readThemeName(f)
    if (name) existing.add(name)
  }

  if (!noThemes) {
    collectSettingsThemes(agentDir, homeDir, existing)
    if (!noApprove && (approve || isProjectTrusted(agentDir, cwd))) {
      collectSettingsThemes(path.join(cwd, '.pi'), homeDir, existing)
    }
  }

  const missing = bundled.filter((t) => !existing.has(t.name))
  return ['-e', entry, ...missing.flatMap((t) => ['--theme', t.file])]
}

/**
 * How to start pi from `<pkg>`: node on pi's own entry script (its package.json `bin`), so it starts the same on
 * Windows, where `node_modules/.bin/pi` is a shell script spawn() can't run (spawn pi ENOENT, client 1.30.0), as
 * elsewhere. Elsewhere it falls back to the `.bin` shim when the entry can't be found.
 */
export function piCommand(pkg: string, platform: NodeJS.Platform = process.platform, node = process.execPath): { command: string; args: string[] } | undefined {
  const dir = path.join(pkg, 'node_modules', '@earendil-works', 'pi-coding-agent')
  const meta = readJson(path.join(dir, 'package.json')) as { bin?: string | Record<string, string> } | undefined
  const rel = typeof meta?.bin === 'string' ? meta.bin : meta?.bin?.pi
  if (rel && fs.existsSync(path.join(dir, rel))) return { command: node, args: [path.join(dir, rel)] }
  const shim = path.join(pkg, 'node_modules', '.bin', 'pi')
  return platform !== 'win32' && fs.existsSync(shim) ? { command: shim, args: [] } : undefined
}
