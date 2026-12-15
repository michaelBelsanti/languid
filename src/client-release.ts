import fs from 'node:fs'
import net from 'node:net'
import { getEnv } from './config.ts'

export interface ClientRelease { version: string; revision: string; sha256: string }
export interface DownloadableRelease extends ClientRelease { tarball: string }
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
export function parseClientRelease(value: unknown): ClientRelease {
  const r = value as ClientRelease
  if (!r || !VERSION.test(r.version) || !/^[a-f0-9]{40}$/.test(r.revision) || !/^[a-f0-9]{64}$/.test(r.sha256)) throw new Error('invalid client release metadata')
  return { version: r.version, revision: r.revision, sha256: r.sha256 }
}
export function newerVersion(candidate: string, installed: string): boolean {
  if (!VERSION.test(candidate) || !VERSION.test(installed)) return false
  const a = candidate.split('.').map(Number), b = installed.split('.').map(Number)
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i] }
  return false
}
/** Also safe inside a single-quoted shell/PowerShell template. No credentials or fragments. */
export function releaseUrl(raw: string): string {
  if (typeof raw !== 'string' || !/^https?:\/\/[^\s"'`$\\<>]+$/.test(raw)) throw new Error('unsafe client release URL')
  const url = new URL(raw)
  if (url.username || url.password || url.hash) throw new Error('unsafe client release URL')
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('client releases require HTTPS (except localhost)')
  return raw.replace(/\/$/, '')
}
const privateNets = new net.BlockList()
for (const [a, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16]] as const) privateNets.addSubnet(a, bits, 'ipv4')
privateNets.addSubnet('fc00::', 7, 'ipv6')
privateNets.addSubnet('fe80::', 10, 'ipv6')
privateNets.addAddress('::1', 'ipv6')
/**
 * A service address for the installer and a runner: releaseUrl's rules, except that plain http:// is
 * also allowed on a private, loopback or Tailscale address or a .local/.lan/.home.arpa/.ts.net name
 * (a self-hosted install's LANGUID_COMPUTERS_URL). Release archives and update checks still need HTTPS.
 */
export function serviceUrl(raw: string): string {
  try { return releaseUrl(raw) } catch (e) {
    if (typeof raw !== 'string' || !/^http:\/\/[^\s"'`$\\<>]+$/.test(raw)) throw e
    const url = new URL(raw)
    if (url.username || url.password || url.hash) throw e
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    const kind = net.isIP(host)
    const ok = kind ? privateNets.check(host, kind === 4 ? 'ipv4' : 'ipv6') : /\.(local|lan|home\.arpa|ts\.net)$/.test(host)
    if (!ok) throw e
    return raw.replace(/\/$/, '')
  }
}
/**
 * The release archive for a revision. Always the explicit `.tar.gz`: tangled.org picks the format of a
 * bare `/archive/<rev>` from the User-Agent and sends Windows PowerShell a zip, whose hash never
 * matches the manifest (problem report r-wai6fb, 2026-11-25).
 */
export function archiveUrl(source: string, revision: string): string {
  return `${releaseUrl(source)}/archive/${revision}.tar.gz`
}
export function publishedClientRelease(): DownloadableRelease | undefined {
  try {
    const release = parseClientRelease(JSON.parse(fs.readFileSync(new URL('../client-release.json', import.meta.url), 'utf8')))
    const source = releaseUrl(getEnv('LANGUID_SOURCE_URL') ?? 'https://tangled.org/cameron.stream/languid')
    const tarball = releaseUrl(getEnv('LANGUID_SOURCE_TARBALL') ?? archiveUrl(source, release.revision))
    return { ...release, tarball }
  } catch { return undefined }
}
export function renderClientInstaller(template: string, service: string, release: DownloadableRelease): string {
  const checked = parseClientRelease(release)
  const values = { SERVICE: serviceUrl(service), TARBALL: releaseUrl(release.tarball), VERSION: checked.version, REVISION: checked.revision, SHA256: checked.sha256 }
  return template.replace(/@(SERVICE|TARBALL|VERSION|REVISION|SHA256)@/g, (_, key: keyof typeof values) => values[key])
}
