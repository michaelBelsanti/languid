import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { newerVersion, parseClientRelease, releaseUrl, renderClientInstaller, serviceUrl, type ClientRelease, type DownloadableRelease } from './client-release.ts'
import { dropped } from './dropped.ts'
import { getEnv, processEnv } from './config.ts'

export const CLIENT_ROOT = path.resolve(import.meta.dirname, '..')
export interface ClientInstall extends ClientRelease { service: string; binDir: string }
export function installedClient(root = CLIENT_ROOT): ClientInstall | undefined {
  try {
    if (fs.existsSync(path.join(root, '.git'))) return undefined
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'client-install.json'), 'utf8').replace(/^\uFEFF/, ''))
    const release = parseClientRelease(raw)
    if (typeof raw.binDir !== 'string' || !path.isAbsolute(raw.binDir) || /[\x00-\x1f]/.test(raw.binDir)) return undefined
    return { ...release, service: serviceUrl(raw.service), binDir: raw.binDir }
  } catch { return undefined }
}
export async function latestClient(service: string, timeout = 5000): Promise<DownloadableRelease> {
  const response = await fetch(`${releaseUrl(service)}/client-release.json`, { signal: AbortSignal.timeout(timeout), redirect: 'error' })
  if (!response.ok) throw new Error(`could not check client releases (HTTP ${response.status})`)
  const text = await response.text()
  if (text.length > 16384) throw new Error('client release response is too large')
  const raw = JSON.parse(text)
  return { ...parseClientRelease(raw), tarball: releaseUrl(raw.tarball) }
}
export function clientVersion(root = CLIENT_ROOT): string {
  const installed = installedClient(root)
  return installed ? `${installed.version} (${installed.revision.slice(0, 12)})` : 'development / unmanaged installation'
}
/** Best-effort, bounded, at most once daily. Never downloads or executes an update. */
export async function clientUpdateNotice(cacheDir: string, root = CLIENT_ROOT): Promise<string | undefined> {
  if (getEnv('LANGUID_NO_UPDATE_CHECK') === '1') return undefined
  const installed = installedClient(root)
  if (!installed) return undefined
  const cacheFile = path.join(cacheDir, 'client-update.json')
  let release: ClientRelease | undefined
  try {
    let cached: any
    try { cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) } catch (e) { dropped("a client update cache that won't read: ask the service again", e) }
    const age = Date.now() - cached?.checkedAt
    if (cached?.service === installed.service && age >= 0 && age < 86400_000) {
      if (cached.release) release = parseClientRelease(cached.release)
    } else {
      try { release = await latestClient(installed.service, 800) } catch (e) { dropped("the service's client release didn't answer in time: no update notice", e) }
      fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
      // Only a day's cache, so a plain write and rename will do: the updater must run with just cli.ts, client-release.ts and this file (test/client-update-e2e.test.ts).
      const temporary = `${cacheFile}.${process.pid}.tmp`
      fs.writeFileSync(temporary, JSON.stringify({ service: installed.service, checkedAt: Date.now(), release }), { mode: 0o600 })
      fs.renameSync(temporary, cacheFile)
    }
  } catch { return undefined }
  if (release && newerVersion(release.version, installed.version)) return `Languid ${release.version} is available (installed: ${installed.version}). Run languid update when ready.`
  return undefined
}

export async function clientUpdateCommand(args: string[], root = CLIENT_ROOT): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('languid update [--check]\n  Install the newest stable release of languid, and restart this computer\'s runners. Reopen terminal chats afterward.\n  --check only checks. Copies of languid run from a git checkout are left alone.'); return 0
  }
  const unknown = args.find((a) => a !== '--check')
  if (unknown || args.length > 1) { console.error(`languid update: ${unknown ? `unknown option ${unknown}` : 'too many options'}\nusage: languid update [--check]`); return 2 }
  const check = args.includes('--check')
  const installed = installedClient(root)
  if (!installed && !check) {
    const service = releaseService()
    console.error(`languid update only updates copies of languid that the installer set up, and this one runs from a git checkout or an older install.\n` +
      `  A git checkout: run git pull, then pnpm install.\n` +
      `  An older install: run the install command once, and languid update works from then on:\n` +
      `    ${process.platform === 'win32' ? `irm ${service}/install.ps1 | iex` : `curl -fsSL ${service}/install | sh`}`)
    return 1
  }
  const service = installed?.service ?? releaseService()
  try {
    let release: DownloadableRelease
    try {
      release = await latestClient(service)
    } catch (e) {
      throw new Error(updateCheckFailure(e, service), { cause: e })
    }
    const newer = !installed || newerVersion(release.version, installed.version)
    if (check) {
      if (!installed) console.log(`The newest stable release is ${release.version}. This copy runs from a git checkout or an older install.`)
      else if (newer) console.log(`Languid ${release.version} is available (you have ${installed.version}). Install it with: languid update`)
      else console.log(`Languid ${installed.version} is the newest release.`)
      return 0
    }
    if (!newer) {
      if (release.version === installed!.version && (release.revision !== installed!.revision || release.sha256 !== installed!.sha256)) throw new Error(`the service lists a different build under the same version (${release.version}), so nothing was installed. Run languid report so it can be fixed`)
      console.log(`Languid ${installed!.version} is the newest release; nothing to update.`); return 0
    }
    const kind = process.platform === 'win32' ? 'ps1' : 'sh'
    const template = fs.readFileSync(path.join(root, 'scripts', `install.${kind}`), 'utf8')
    const script = renderClientInstaller(template, installed!.service, release)
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-update-'))
    try {
      const file = path.join(temporary, `install.${kind}`)
      fs.writeFileSync(file, script, { mode: 0o600 })
      console.log(`Updating languid from ${installed!.version} to ${release.version}. This computer's runners restart; terminal chats keep the old version until you reopen them.`)
      const env = { ...processEnv(), LANGUID_NO_LOGIN: '1', LANGUID_SERVER: installed!.service, LANGUID_APP_DIR: root, LANGUID_BIN_DIR: installed!.binDir, LANGUID_TARBALL: release.tarball, LANGUID_RELEASE_VERSION: release.version, LANGUID_RELEASE_REVISION: release.revision, LANGUID_RELEASE_SHA256: release.sha256 }
      const child = process.platform === 'win32'
        ? spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { stdio: 'inherit', env })
        : spawnSync('/bin/sh', [file], { stdio: 'inherit', env })
      if (child.error) throw child.error
      if (child.status !== 0) throw new Error(`the installer stopped with an error (${child.signal ?? `exit ${child.status}`}); its output is above. ${installed!.version} is still installed. Try again, or run languid report`)
      console.log(`Updated to ${release.version}. Reopen terminal chats to use it.`)
      return 0
    } finally { fs.rmSync(temporary, { recursive: true, force: true }) }
  } catch (e: any) { console.error(`languid update: ${e.message}`); return 1 }
}

/** Where releases come from when this copy has no install record. */
function releaseService(): string {
  try { return releaseUrl(getEnv('LANGUID_SERVER') ?? 'https://languid.ai') } catch { return 'https://languid.ai' }
}

/** Why checking for a release failed, and what to do. */
export function updateCheckFailure(e: unknown, service: string): string {
  const host = URL.canParse(service) ? new URL(service).host : service
  const message = e instanceof Error ? e.message : String(e)
  if (e instanceof Error && e.name === 'TimeoutError') return `${host} didn't answer the update check in time. Check your internet connection and try again`
  if (e instanceof TypeError && message === 'fetch failed') return `couldn't reach ${host} to check for updates. Check your internet connection and try again`
  const status = /HTTP \d+/.exec(message)?.[0]
  if (status) return `${host} couldn't answer the update check (${status}). Try again in a minute`
  return `couldn't check for updates: ${message}`
}

/**
 * `languid-acp` next to `languid`, for installs whose installer predates it (`languid update` runs the old
 * installer). The installer writes it from then on; this only fills the gap, and never replaces a file.
 */
export function ensureAcpCommand(root = CLIENT_ROOT): void {
  const installed = installedClient(root)
  if (!installed) return
  const win = process.platform === 'win32'
  const file = path.join(installed.binDir, win ? 'languid-acp.cmd' : 'languid-acp')
  if (fs.existsSync(file) || !fs.existsSync(installed.binDir)) return
  const cli = path.join(root, 'src', 'cli.ts')
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  const body = win
    ? `@echo off\r\n"${process.execPath.replace(/%/g, '%%')}" "${cli.replace(/%/g, '%%')}" acp %*\r\n`
    : `#!/bin/sh\nNODE=${q(process.execPath)}\n[ -x "$NODE" ] || NODE=node\nexec "$NODE" ${q(cli)} acp "$@"\n`
  try {
    fs.writeFileSync(file, body, { mode: 0o755, flag: 'wx' })
  } catch (e) {
    // Another process wrote it first, or the folder isn't writable: `languid acp <handle>` still works.
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') console.error(`languid: couldn't add ${file}: ${e instanceof Error ? e.message : e}`)
  }
}
