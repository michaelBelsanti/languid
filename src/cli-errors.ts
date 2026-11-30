// What the languid CLI prints when a command fails: what happened, in plain words, and what to do
// next. Network failures, sign-ins that ran out and service errors each get a line someone can act on.

import { XrpcError } from './atproto/xrpc.ts'

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/

/** What undici puts on a failed fetch's cause. */
type Cause = { code?: unknown; hostname?: string; address?: string; port?: number; errors?: { code?: unknown }[]; cause?: { code?: unknown } }

const causeOf = (e: unknown): Cause | undefined => (e instanceof Error && e.cause && typeof e.cause === 'object' ? (e.cause as Cause) : undefined)

/** The OS's error code from a failed fetch (undici puts it on the cause, sometimes one level down). */
function networkCode(e: unknown): string | undefined {
  const cause = causeOf(e)
  const code = cause?.code ?? cause?.errors?.[0]?.code ?? cause?.cause?.code
  return typeof code === 'string' ? code : undefined
}

/** Where a failed fetch was going: the address the OS reports, else the service's host. */
function target(e: unknown, service?: string): string {
  const cause = causeOf(e)
  if (cause?.hostname) return cause.hostname
  if (cause?.address) return cause.port ? `${cause.address}:${cause.port}` : cause.address
  try {
    return service ? new URL(service).host : 'the service'
  } catch {
    return 'the service'
  }
}

export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError && e.message === 'fetch failed'
}

export function isTimeout(e: unknown): boolean {
  return e instanceof Error && e.name === 'TimeoutError'
}

/** True for an error whose message already says what happened: not a bug worth a stack trace or a crash report. */
export function isExpected(e: unknown): boolean {
  return (e instanceof Error && e.constructor === Error) || e instanceof XrpcError || isNetworkError(e) || isTimeout(e)
}

/** One plain line (sometimes two) for a failed command. `service` is the Languid address it talked to. */
export function describeError(e: unknown, ctx: { service?: string } = {}): string {
  if (isNetworkError(e)) {
    const code = networkCode(e)
    const host = target(e, ctx.service)
    const hostname = host.replace(/:\d+$/, '')
    switch (code) {
      case 'ECONNREFUSED':
        if (LOCAL.test(hostname)) {
          const port = Number(/:(\d+)$/.exec(host)?.[1])
          return port === 2583 || port === 2582
            ? `nothing is answering at ${host}. Set LANGUID_PDS to your PDS's address, or in a checkout start the dev stack: ./dev/stack up`
            : `nothing is answering at ${host}. Start the service with languid serve, or sign in to another one with languid login --url <address>`
        }
        return `${host} isn't accepting connections right now. Try again in a minute`
      case 'ENOTFOUND':
      case 'EAI_AGAIN':
        return `can't find ${hostname}. Check your internet connection and the address, then try again`
      case 'ENETDOWN':
      case 'ENETUNREACH':
      case 'EHOSTUNREACH':
        return `this computer has no network route to ${hostname}. Check your network connection and try again`
      case 'ETIMEDOUT':
      case 'UND_ERR_CONNECT_TIMEOUT':
        return `${hostname} didn't answer in time. Check your internet connection and try again`
      case 'ECONNRESET':
      case 'UND_ERR_SOCKET':
        return `the connection to ${hostname} dropped. Try again`
    }
    if (code && /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return `${hostname}'s HTTPS certificate isn't valid (${code}). Check the address`
    return `couldn't reach ${hostname}${code ? ` (${code})` : ''}. Check your internet connection and try again`
  }
  if (isTimeout(e)) return 'the request took too long. Check your internet connection and try again'
  if (e instanceof XrpcError) {
    const taken = e.message.match(/Handle already taken: (\S+)/)
    if (taken) {
      return `the handle ${taken[1]} is already registered on this PDS, but not by this installation.\n` +
        `  Choose another name, or see leftover accounts with: languid admin prune`
    }
    const languid = e.nsid?.startsWith('ai.languid.')
    // A proxy's error page is HTML, which says nothing on a terminal.
    const detail = e.detail && !/^\s*</.test(e.detail) && e.detail.length <= 300 ? e.detail : undefined
    if (languid && (e.status === 401 || e.error === 'AuthRequired')) return 'your sign-in has run out or was ended. Sign in again: languid login'
    if (e.status === 429) return `too many requests right now. Wait a minute and try again${detail ? ` (${detail})` : ''}`
    if (e.status >= 500) {
      const who = languid ? 'Languid' : 'the server'
      return `${who} had a problem with that request (HTTP ${e.status}${detail ? `: ${detail}` : ''}). Try again in a minute; if it keeps happening, run: languid report`
    }
    return detail || e.message
  }
  return e instanceof Error ? e.message : String(e)
}
