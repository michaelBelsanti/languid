// Which private and local hosts a self-hosted install may reach: its owner's tailnet, NAS, model server.
// Every SSRF check (src/net-guard.ts, src/mcp-net.ts, src/web-search.ts, src/atproto/identity.ts) asks this
// module before refusing a local name or a private address. The operator sets LANGUID_PRIVATE_HOSTS:
//
//   *.ts.net, nas.local          host names, exact or *.suffix
//   192.168.1.0/24, fd00::/8     address ranges; a bare address is one host
//   *                            every private and local address, cloud metadata included
//   none                         nothing (the default without LANGUID_SELFHOST=1)
//
// With LANGUID_SELFHOST=1 and the setting unset, the owner's tailnet is allowed: *.ts.net and Tailscale's
// address ranges. On Fly (FLY_APP_NAME set) this is the hosted service and the policy is always empty.

import net from 'node:net'
import { getEnv, processEnv } from './config.ts'
import { selfHostFlag } from './selfhost.ts'

/** Tailscale's MagicDNS names and its CGNAT (IPv4) and ULA (IPv6) ranges. */
export const TAILNET = ['*.ts.net', '100.64.0.0/10', 'fd7a:115c:a1e0::/48']

export interface PrivateHosts {
  /** Every private address and local name. */
  any: boolean
  /** Exact names, lower case, no trailing dot. */
  names: Set<string>
  /** Suffixes from *.example patterns, as ".example". */
  suffixes: string[]
  ranges: net.BlockList
  /** What the policy is, for the boot log: "none", "tailnet (default)", or the setting as written. */
  summary: string
  /** Whether a refusal should name LANGUID_PRIVATE_HOSTS (an install off Fly). */
  hint: boolean
}

const EMPTY = (hint: boolean, summary = 'none'): PrivateHosts => ({ any: false, names: new Set(), suffixes: [], ranges: new net.BlockList(), summary, hint })

/** Parses a LANGUID_PRIVATE_HOSTS value; throws naming the entry it can't read. */
export function parsePrivateHosts(value: string, summary = value): PrivateHosts {
  const p = EMPTY(true, summary)
  for (const raw of value.split(',')) {
    const entry = raw.trim().toLowerCase().replace(/\.$/, '')
    if (!entry) continue
    if (entry === '*') {
      p.any = true
      continue
    }
    const slash = entry.indexOf('/')
    const addr = slash === -1 ? entry.replace(/^\[|\]$/g, '') : entry.slice(0, slash)
    const family = net.isIP(addr)
    if (family) {
      const type = family === 4 ? 'ipv4' : 'ipv6'
      if (slash === -1) {
        p.ranges.addAddress(addr, type)
        continue
      }
      const bits = Number(entry.slice(slash + 1))
      if (!Number.isInteger(bits) || bits < 0 || bits > (family === 4 ? 32 : 128)) throw new Error(`LANGUID_PRIVATE_HOSTS: ${raw.trim()} is not an address range`)
      p.ranges.addSubnet(addr, bits, type)
      continue
    }
    if (entry.startsWith('*.') && /^[a-z0-9.-]+$/.test(entry.slice(2)) && !entry.slice(2).startsWith('.')) p.suffixes.push(entry.slice(1))
    else if (/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(entry)) p.names.add(entry)
    else throw new Error(`LANGUID_PRIVATE_HOSTS: can't read ${raw.trim()}; use a host name, *.domain, an address range or *`)
  }
  return p
}

let cached: { key: string; policy: PrivateHosts } | undefined
let warnedFly = false

/** The policy for an environment, the process's by default (read each call, cached while the variables stay the same). */
export function privateHosts(env: NodeJS.ProcessEnv = processEnv()): PrivateHosts {
  const fly = env.FLY_APP_NAME ?? ''
  const setting = env.LANGUID_PRIVATE_HOSTS?.trim() ?? ''
  const selfhost = selfHostFlag(env)
  const key = `${fly}\n${setting}\n${selfhost}`
  if (cached?.key === key) return cached.policy
  let policy: PrivateHosts
  if (fly) {
    // The hosted service: an owner must never reach the host's private network.
    if (setting && !warnedFly) {
      warnedFly = true
      console.error('LANGUID_PRIVATE_HOSTS is ignored on Fly: agents there reach public addresses only')
    }
    policy = EMPTY(false)
  } else if (/^none$/i.test(setting)) policy = EMPTY(true)
  else if (setting) {
    try {
      policy = parsePrivateHosts(setting)
    } catch (e) {
      // `languid serve` refuses a malformed value at boot (checkPrivateHosts); anywhere else, nothing is allowed.
      console.error((e as Error).message)
      policy = EMPTY(true)
    }
  } else if (selfhost) policy = parsePrivateHosts(TAILNET.join(','), 'your tailnet (*.ts.net, 100.64.0.0/10, fd7a:115c:a1e0::/48)')
  else policy = EMPTY(false)
  cached = { key, policy }
  return policy
}

/** Throws when LANGUID_PRIVATE_HOSTS is set but malformed (for boot). */
export function checkPrivateHosts() {
  const setting = getEnv('LANGUID_PRIVATE_HOSTS')?.trim()
  if (setting && !/^none$/i.test(setting)) parsePrivateHosts(setting)
}

/** IPv4-mapped IPv6 (::ffff:a.b.c.d) as its IPv4 address; anything else as it is. */
function unmap(address: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)
  return m ? m[1] : address
}

/** Whether the operator allowed this private address. */
export function allowsAddress(address: string, p: PrivateHosts = privateHosts()): boolean {
  if (p.any) return true
  const a = unmap(address.replace(/^\[|\]$/g, ''))
  const family = net.isIP(a)
  if (!family) return false
  return p.ranges.check(a, family === 4 ? 'ipv4' : 'ipv6')
}

/** Whether the operator allowed this host: a name by pattern, an address literal by range. */
export function allowsHost(hostname: string, p: PrivateHosts = privateHosts()): boolean {
  if (p.any) return true
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (net.isIP(host)) return allowsAddress(host, p)
  return p.names.has(host) || p.suffixes.some((s) => host.endsWith(s) && host.length > s.length)
}

/**
 * Whether a connection to `hostname`, which resolved to `privateAddresses` (the private ones among its
 * answers), may go ahead: the name is allowed, or every private address is.
 */
export function allowsResolved(hostname: string, privateAddresses: string[], p: PrivateHosts = privateHosts()): boolean {
  if (!privateAddresses.length) return true
  return allowsHost(hostname, p) || privateAddresses.every((a) => allowsAddress(a, p))
}

/** The end of a refusal of `host` on an install where the operator can allow it, or ''. */
export function privateHint(host: string, p: PrivateHosts = privateHosts()): string {
  return p.hint ? `. Add ${host} to LANGUID_PRIVATE_HOSTS to allow it` : ''
}
