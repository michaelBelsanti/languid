import { setTimeout as sleep } from 'node:timers/promises'
import { cliLedger } from './client-retry.ts'
import { dropped } from './dropped.ts'

const TIMEOUT_MS = 3000
const RETRY_DELAY_MS = 250

type HealthResult = { ok: true } | { ok: false; detail: string; retryable: boolean; guidance?: string }

function connectionCode(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : undefined
}

/** Explain what the OS reported without assuming a DNS failure proves we're offline. */
export function connectivityGuidance(error: unknown, endpoint: URL): string | undefined {
  switch (connectionCode(error)) {
    case 'ENETDOWN':
    case 'ENETUNREACH':
    case 'EHOSTUNREACH':
      return `this computer has no network route to ${endpoint.origin}; check your network connection and try again`
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `could not resolve ${endpoint.hostname}; check your internet connection and the service address, then try again`
  }
}

async function probe(endpoint: URL): Promise<HealthResult> {
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    void response.body?.cancel().catch((e) => dropped("cancelling a health probe's response body", e))
    if (response.ok) return { ok: true }
    const { status } = response
    return { ok: false, detail: `HTTP ${status}`, retryable: status === 408 || status === 429 || (status >= 500 && status <= 599) }
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return { ok: false, detail: `health check timed out after ${TIMEOUT_MS / 1000}s`, retryable: true }
    }
    const code = connectionCode(error)
    const detail = code ? `connection failed: ${code}` : 'connection failed'
    return { ok: false, detail, retryable: true, guidance: connectivityGuidance(error, endpoint) }
  }
}

/** Probe before opening chat. Retry only the unauthenticated GET, not chat or login. */
export async function requireChatService(url: string): Promise<void> {
  let endpoint: URL
  try {
    endpoint = new URL('/xrpc/_health', url)
  } catch {
    throw new Error('invalid languid service URL')
  }
  if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('languid service URL must use HTTP or HTTPS')
  if (endpoint.username || endpoint.password) throw new Error('languid service URL must not contain credentials')

  // A probe the service didn't answer is reported with chat's first request (src/client-retry.ts).
  const ledger = cliLedger()
  let result = await probe(endpoint)
  if (result.ok) return
  if (result.retryable) ledger?.failed('_health')
  let attempts = 1
  if (result.retryable) {
    await sleep(RETRY_DELAY_MS)
    attempts++
    result = await probe(endpoint)
    if (result.ok) return
    if (result.retryable) ledger?.failed('_health')
  }
  if (result.guidance) throw new Error(result.guidance)
  const retried = attempts > 1 ? ` after ${attempts} attempts` : ''
  throw new Error(`the languid service at ${endpoint.origin} is not answering${retried} (${result.detail})`)
}
