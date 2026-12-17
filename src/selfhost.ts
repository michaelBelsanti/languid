// Whether this is someone's own Languid rather than languid.ai. The one place that decides it, so a
// self-hosted install never falls back to the hosted service's people, accounts or servers (the ops
// account, languid.ai's group host, its email sender) because one check read the flag differently.

import { processEnv } from './config.ts'

const YES = /^(1|true|yes|on)$/i
const NO = /^(0|false|no|off)$/i

/**
 * True on a self-hosted install: LANGUID_SELFHOST set to 1 (or true, yes, on), as selfhost/ and its image do; or,
 * with it unset, a LANGUID_URL on a public address other than languid.ai's, such as a checkout run by hand behind
 * a proxy. LANGUID_SELFHOST=0 says it's the hosted service whatever the address. A loopback LANGUID_URL with the
 * flag unset is a dev checkout, which behaves like the hosted service.
 */
export function selfHosted(env: NodeJS.ProcessEnv = processEnv()): boolean {
  const flag = env.LANGUID_SELFHOST?.trim() ?? ''
  if (YES.test(flag)) return true
  if (NO.test(flag)) return false
  const raw = env.LANGUID_URL?.trim()
  if (!raw || !URL.canParse(raw)) return false
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return host !== 'languid.ai' && host !== 'localhost' && host !== '127.0.0.1' && host !== '::1'
}

/**
 * Only the explicit LANGUID_SELFHOST flag, for what loosens security: the tailnet by default (src/private-hosts.ts)
 * and sign-in links. Those never turn on from the address alone.
 */
export function selfHostFlag(env: NodeJS.ProcessEnv = processEnv()): boolean {
  return YES.test(env.LANGUID_SELFHOST?.trim() ?? '')
}
