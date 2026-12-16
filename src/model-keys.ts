// Owner-scoped model provider API keys: the key connections on the Model connections page (Claude,
// OpenRouter). Each owner's key is sealed with LANGUID_SECRET_KEY (secrets.ts) before it touches disk,
// and Languid refuses to store one at all without that key. Opened, it lives only in memory, as a
// runtime key on that owner's own model runtime; it is never written into pi's auth.json, never shown
// back (only its last four characters), and never logged. Calls on an owner's own key don't spend
// their Languid budget.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { writeFileAtomic } from './durable.ts'
import { canSeal, isSealed, seal, unseal } from './secrets.ts'
import { home } from './state.ts'
import { dropped } from './dropped.ts'

export type KeyConnection = { status: 'disconnected' } | { status: 'connected'; hint: string; addedAt: string }
type Stored = { key: string; hint: string; addedAt: string }

/** What a provider said about a key: good, refused, or no answer we can trust. */
export type KeyCheck = 'ok' | 'invalid' | 'unreachable'

/** Ask a provider whether a key works with one cheap authenticated GET. */
export async function checkKey(url: string, headers: Record<string, string>, fetcher: typeof fetch = fetch): Promise<KeyCheck> {
  try {
    const res = await fetcher(url, { headers, signal: AbortSignal.timeout(10_000) })
    await res.body?.cancel().catch((e) => dropped("cancelling a key check's response body", e))
    if (res.ok) return 'ok'
    return res.status === 401 || res.status === 403 ? 'invalid' : 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/** A user-facing reason a key can't be saved; never contains the key. */
export class KeyError extends Error {}

export interface KeyProvider {
  /** pi's provider id, whose models the key serves. */
  provider: string
  /** Who issues the keys, for messages: "Anthropic". */
  vendor: string
  /** How keys start, for messages: "sk-ant-". None when they have no fixed start. */
  prefix?: string
  pattern: RegExp
  check: (key: string) => Promise<KeyCheck>
}

export class KeyConnections {
  private cache = new Map<string, Stored | undefined>()
  /** Runtimes that have been given their owner's stored key (or told it's gone) since this process started. */
  private applied = new WeakSet<object>()
  private dir: (did: string) => string
  private check: (key: string) => Promise<KeyCheck>
  readonly spec: KeyProvider
  constructor(spec: KeyProvider, opts: { dir?: (did: string) => string; check?: (key: string) => Promise<KeyCheck> } = {}) {
    this.spec = spec
    this.dir = opts.dir ?? ((did) => path.join(home(), 'model-auth', crypto.createHash('sha256').update(did).digest('hex')))
    this.check = opts.check ?? spec.check
  }

  get provider() {
    return this.spec.provider
  }

  private file(did: string) {
    return path.join(this.dir(did), `${this.spec.provider}.json`)
  }

  private read(did: string): Stored | undefined {
    if (this.cache.has(did)) return this.cache.get(did)
    let stored: Stored | undefined
    try {
      stored = JSON.parse(fs.readFileSync(this.file(did), 'utf8'))
      if (typeof stored?.key !== 'string') throw new SyntaxError('no key')
    } catch (e: any) {
      if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
      // An empty or damaged key file (see SealedCredentialStore.load) reads as no key, so the owner can add it again.
      if (e instanceof SyntaxError) console.error(`model keys: a ${this.spec.provider} key file was empty or damaged; treating it as removed`)
      stored = undefined
    }
    this.cache.set(did, stored)
    return stored
  }

  /** Whether this owner's calls to the provider go on their own key (and so don't spend their Languid budget). */
  has(did: string) {
    return !!this.read(did)
  }

  status(did: string): KeyConnection {
    const s = this.read(did)
    return s ? { status: 'connected', hint: s.hint, addedAt: s.addedAt } : { status: 'disconnected' }
  }

  /** The owner's key itself, opened, for a call the service makes outside their runtime (src/flex-lane.ts). Never shown or logged. */
  openKey(did: string): string | undefined {
    const s = this.read(did)
    return s ? unseal(s.key) : undefined
  }

  /** Give an owner's runtime their key, if they have one. Call before routing their calls to it. */
  async apply(did: string, runtime: ModelRuntime) {
    if (this.applied.has(runtime)) return
    const s = this.read(did)
    if (s) await runtime.setRuntimeApiKey(this.spec.provider, unseal(s.key))
    this.applied.add(runtime)
  }

  /**
   * Check a pasted key with the provider, then store it sealed and hand it to the owner's runtime. Without a runtime
   * (a key that isn't for a model, such as a Compute token) it is only stored.
   */
  async save(did: string, pasted: string, runtime?: ModelRuntime) {
    const { vendor, prefix } = this.spec
    const key = pasted.trim()
    const a = /^[AEIOU]/.test(vendor) ? 'an' : 'a'
    if (!this.spec.pattern.test(key)) throw new KeyError(`That doesn’t look like ${a} ${vendor} API key.${prefix ? ` Keys start with ${prefix}.` : ''}`)
    if (!canSeal()) throw new KeyError('This Languid server has no encryption key set, so it won’t store API keys.')
    const check = await this.check(key)
    if (check === 'invalid') throw new KeyError(`${vendor} didn’t accept that key. Check that it is active and try again.`)
    if (check === 'unreachable') throw new KeyError(`Couldn’t reach ${vendor} to check that key. Try again in a minute.`)
    const stored: Stored = { key: seal(key), hint: key.slice(-4), addedAt: new Date().toISOString() }
    if (!isSealed(stored.key)) throw new KeyError('This Languid server has no encryption key set, so it won’t store API keys.')
    fs.mkdirSync(this.dir(did), { recursive: true, mode: 0o700 })
    const target = this.file(did)
    writeFileAtomic(target, JSON.stringify(stored))
    this.cache.set(did, stored)
    if (!runtime) return
    await runtime.setRuntimeApiKey(this.spec.provider, key)
    this.applied.add(runtime)
  }

  /** Forget an owner's key: off disk, and out of their runtime when there is one. */
  async remove(did: string, runtime?: ModelRuntime) {
    fs.rmSync(this.file(did), { force: true })
    this.cache.set(did, undefined)
    if (!runtime) return
    await runtime.removeRuntimeApiKey(this.spec.provider)
    this.applied.add(runtime)
  }
}

export const OPENROUTER = 'openrouter'

/** Ask OpenRouter whether a key works: its own key endpoint, which costs nothing. */
export const checkOpenRouterKey = (key: string, fetcher: typeof fetch = fetch) =>
  checkKey('https://openrouter.ai/api/v1/key', { authorization: `Bearer ${key}` }, fetcher)


/**
 * OpenRouter's own sign-in (OAuth with PKCE): the owner approves Languid on openrouter.ai, which sends
 * them back with a code; the code and our verifier buy a key OpenRouter made for them. The key is then
 * checked and sealed like a pasted one. Pending sign-ins live in memory only, ten minutes each.
 */
export const OPENROUTER_AUTH = 'https://openrouter.ai/auth'
export const OPENROUTER_KEYS = 'https://openrouter.ai/api/v1/auth/keys'
const SIGN_IN_TTL_MS = 10 * 60_000

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url')
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }
}

/** Trade a sign-in code for the key OpenRouter made. */
export async function exchangeOpenRouterCode(code: string, verifier: string, fetcher: typeof fetch = fetch): Promise<string> {
  let res: Response
  try {
    res = await fetcher(OPENROUTER_KEYS, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new KeyError('Couldn’t reach OpenRouter to finish connecting. Try again in a minute.')
  }
  const body = res.ok
    ? await res.json().catch((e) => {
        console.warn(`model-keys: OpenRouter exchange JSON invalid: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
    : (await res.body?.cancel().catch((e) => console.warn(`model-keys: body cancel failed: ${e instanceof Error ? e.message : e}`)), undefined)
  if (!body || typeof body.key !== 'string') throw new KeyError('OpenRouter didn’t finish connecting. Try again.')
  return body.key
}

function sameSecret(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb)
}

/** OpenRouter keys: an owner's key serves every `openrouter` model for them, billed to their OpenRouter account. */
export class OpenRouterConnections extends KeyConnections {
  private pending = new Map<string, { verifier: string; state: string; expires: number }>()
  private fetcher: typeof fetch
  constructor(opts: { dir?: (did: string) => string; check?: (key: string) => Promise<KeyCheck>; fetcher?: typeof fetch } = {}) {
    super({ provider: OPENROUTER, vendor: 'OpenRouter', prefix: 'sk-or-', pattern: /^sk-or-[A-Za-z0-9_-]{20,250}$/, check: (k) => checkOpenRouterKey(k, opts.fetcher) }, opts)
    this.fetcher = opts.fetcher ?? fetch
  }

  /** Where to send the owner to approve Languid; OpenRouter returns them to `callback` with a code and our state. */
  begin(did: string, callback: string): { url: string; state: string } {
    const { verifier, challenge } = pkcePair()
    const state = crypto.randomBytes(24).toString('base64url')
    this.pending.set(did, { verifier, state, expires: Date.now() + SIGN_IN_TTL_MS })
    const cb = new URL(callback)
    cb.searchParams.set('state', state)
    const url = new URL(OPENROUTER_AUTH)
    url.searchParams.set('callback_url', cb.toString())
    url.searchParams.set('code_challenge', challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    return { url: url.toString(), state }
  }

  /** The owner is back with a code: verify state against pending and cookie before consuming, then exchange and store the key. */
  async finish(did: string, code: string, runtime: ModelRuntime, state: string | null | undefined, cookieState: string | null | undefined) {
    const p = this.pending.get(did)
    if (!p || p.expires < Date.now()) {
      this.pending.delete(did)
      throw new KeyError('That OpenRouter sign-in expired. Connect again.')
    }
    if (!state || !cookieState || !sameSecret(state, p.state) || !sameSecret(cookieState, p.state)) {
      throw new KeyError('OpenRouter sign-in check failed. Connect again from Languid.')
    }
    this.pending.delete(did)
    await this.save(did, await exchangeOpenRouterCode(code, p.verifier, this.fetcher), runtime)
  }
}
