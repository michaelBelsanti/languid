// Owner-scoped Anthropic API keys: the Claude connection on the Model connections page.
//
// Anthropic does not allow third-party apps to sign people in with a Claude Free, Pro or Max plan
// (its consumer terms; see docs/decisions.md), so there is no subscription login here like the
// ChatGPT one. An owner brings an API key from the Claude Console instead, billed to their own
// Anthropic account. The key is sealed with LANGUID_SECRET_KEY (secrets.ts) before it touches disk,
// and Languid refuses to store one at all without that key. Opened, it lives only in memory, as a
// runtime key on that owner's own model runtime; it is never written into pi's auth.json, never shown
// back (only its last four characters), and never logged.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { canSeal, isSealed, seal, unseal } from './secrets.ts'
import { home } from './state.ts'

export const ANTHROPIC = 'anthropic'

export type ClaudeConnection = { status: 'disconnected' } | { status: 'connected'; hint: string; addedAt: string }
type Stored = { key: string; hint: string; addedAt: string }

/** What Anthropic said about a key: good, refused, or no answer we can trust. */
export type KeyCheck = 'ok' | 'invalid' | 'unreachable'

/** Ask Anthropic whether a key works, with the cheapest authenticated call there is (list one model). */
export async function checkAnthropicKey(key: string, fetcher: typeof fetch = fetch): Promise<KeyCheck> {
  try {
    const res = await fetcher('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(10_000),
    })
    await res.body?.cancel().catch(() => {})
    if (res.ok) return 'ok'
    return res.status === 401 || res.status === 403 ? 'invalid' : 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/** A user-facing reason a key can't be saved; never contains the key. */
export class ClaudeKeyError extends Error {}

const KEY = /^sk-ant-[A-Za-z0-9_-]{20,250}$/

export class ClaudeConnections {
  private cache = new Map<string, Stored | undefined>()
  /** Runtimes that have been given their owner's stored key (or told it's gone) since this process started. */
  private applied = new WeakSet<object>()
  private dir: (did: string) => string
  private check: (key: string) => Promise<KeyCheck>
  constructor(opts: { dir?: (did: string) => string; check?: (key: string) => Promise<KeyCheck> } = {}) {
    this.dir = opts.dir ?? ((did) => path.join(home(), 'model-auth', crypto.createHash('sha256').update(did).digest('hex')))
    this.check = opts.check ?? ((key) => checkAnthropicKey(key))
  }

  private file(did: string) {
    return path.join(this.dir(did), 'anthropic.json')
  }

  private read(did: string): Stored | undefined {
    if (this.cache.has(did)) return this.cache.get(did)
    let stored: Stored | undefined
    try {
      stored = JSON.parse(fs.readFileSync(this.file(did), 'utf8'))
    } catch (e: any) {
      if (e.code !== 'ENOENT') throw e
    }
    this.cache.set(did, stored)
    return stored
  }

  /** Whether this owner's Claude calls go on their own key (and so don't spend their Languid budget). */
  has(did: string) {
    return !!this.read(did)
  }

  status(did: string): ClaudeConnection {
    const s = this.read(did)
    return s ? { status: 'connected', hint: s.hint, addedAt: s.addedAt } : { status: 'disconnected' }
  }

  /** Give an owner's runtime their key, if they have one. Call before routing their Claude calls to it. */
  async apply(did: string, runtime: ModelRuntime) {
    if (this.applied.has(runtime)) return
    const s = this.read(did)
    if (s) await runtime.setRuntimeApiKey(ANTHROPIC, unseal(s.key))
    this.applied.add(runtime)
  }

  /** Check a pasted key with Anthropic, then store it sealed and hand it to the owner's runtime. */
  async save(did: string, pasted: string, runtime: ModelRuntime) {
    const key = pasted.trim()
    if (!KEY.test(key)) throw new ClaudeKeyError('That doesn’t look like an Anthropic API key. Keys start with sk-ant-.')
    if (!canSeal()) throw new ClaudeKeyError('This Languid server has no encryption key set, so it won’t store API keys.')
    const check = await this.check(key)
    if (check === 'invalid') throw new ClaudeKeyError('Anthropic didn’t accept that key. Check that it is active and try again.')
    if (check === 'unreachable') throw new ClaudeKeyError('Couldn’t reach Anthropic to check that key. Try again in a minute.')
    const stored: Stored = { key: seal(key), hint: key.slice(-4), addedAt: new Date().toISOString() }
    if (!isSealed(stored.key)) throw new ClaudeKeyError('This Languid server has no encryption key set, so it won’t store API keys.')
    fs.mkdirSync(this.dir(did), { recursive: true, mode: 0o700 })
    const tmp = this.file(did) + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(stored), { mode: 0o600 })
    fs.renameSync(tmp, this.file(did))
    this.cache.set(did, stored)
    await runtime.setRuntimeApiKey(ANTHROPIC, key)
    this.applied.add(runtime)
  }

  /** Forget an owner's key: off disk, and out of their runtime. */
  async remove(did: string, runtime: ModelRuntime) {
    fs.rmSync(this.file(did), { force: true })
    this.cache.set(did, undefined)
    await runtime.removeRuntimeApiKey(ANTHROPIC)
    this.applied.add(runtime)
  }
}
