// Downloads of the experimental desktop app (desktop/): `just desktop-release --publish` puts each
// platform's build and a small manifest beside it on the host's volume (LANGUID_HOME/downloads/desktop).
// The host serves them, says which version is current for each platform, and tells the app when a newer
// one is out: the app only shows what this returns (thin clients).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newerVersion } from './client-release.ts'
import { getEnv } from './config.ts'

export const DESKTOP_PLATFORMS = ['windows', 'macos', 'linux'] as const
export type DesktopPlatform = (typeof DESKTOP_PLATFORMS)[number]

/** Each platform's file name: the version, then what it runs on. */
const FILE = /^languid-desktop-(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})-(windows-x86_64\.zip|macos-arm64\.zip|linux-x86_64\.tar\.gz)$/
const SUFFIX: Record<DesktopPlatform, string> = { windows: 'windows-x86_64.zip', macos: 'macos-arm64.zip', linux: 'linux-x86_64.tar.gz' }
export const PLATFORM_NAME: Record<DesktopPlatform, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }

export interface DesktopBuild {
  platform: DesktopPlatform
  version: string
  file: string
  size: number
  sha256: string
  publishedAt: string
  /** Where to download this version: a path on this host. */
  url: string
}

export function desktopDir(home = getEnv('LANGUID_HOME') ?? path.join(os.homedir(), '.languid')): string {
  return path.join(home, 'downloads', 'desktop')
}

export const isDesktopPlatform = (p: unknown): p is DesktopPlatform => typeof p === 'string' && (DESKTOP_PLATFORMS as readonly string[]).includes(p)

/** A file name this host may serve from the desktop folder; anything else is refused. */
export const isDesktopFile = (name: string): boolean => FILE.test(name)

/** One platform's manifest (<platform>.json), checked against the file it names. Null when missing or wrong. */
export function readDesktopBuild(platform: DesktopPlatform, dir = desktopDir()): DesktopBuild | null {
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, `${platform}.json`), 'utf8'))
  } catch {
    return null
  }
  const m = raw as Partial<DesktopBuild>
  if (!m || typeof m.version !== 'string' || typeof m.file !== 'string' || typeof m.sha256 !== 'string') return null
  if (m.file !== `languid-desktop-${m.version}-${SUFFIX[platform]}` || !isDesktopFile(m.file) || !/^[a-f0-9]{64}$/.test(m.sha256)) return null
  let size: number
  try {
    size = fs.statSync(path.join(dir, m.file)).size
  } catch {
    return null
  }
  return {
    platform,
    version: m.version,
    file: m.file,
    size,
    sha256: m.sha256,
    publishedAt: typeof m.publishedAt === 'string' ? m.publishedAt : '',
    url: `/desktop/files/${m.file}`,
  }
}

export interface DesktopUpdate {
  version: string
  url: string
  /** What the app shows, in the service's words. */
  label: string
  detail: string
}

/**
 * What /desktop/release.json answers: the current build for each platform, and, when the app says
 * which platform and version it runs, whether to offer an update.
 */
export function desktopRelease(query: { platform?: string | null; version?: string | null }, dir = desktopDir()) {
  const builds: Partial<Record<DesktopPlatform, DesktopBuild>> = {}
  for (const p of DESKTOP_PLATFORMS) {
    const b = readDesktopBuild(p, dir)
    if (b) builds[p] = b
  }
  let update: DesktopUpdate | null = null
  const p = query.platform
  if (isDesktopPlatform(p) && query.version) {
    const b = builds[p]
    if (b && newerVersion(b.version, query.version)) {
      update = { version: b.version, url: b.url, label: `Update to ${b.version}`, detail: `Languid ${b.version} for ${PLATFORM_NAME[p]} is ready to download.` }
    }
  }
  return { platforms: builds, update }
}
