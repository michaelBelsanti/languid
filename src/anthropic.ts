// Owner-scoped Anthropic API keys: the Claude connection on the Model connections page.
//
// Anthropic does not allow third-party apps to sign people in with a Claude Free, Pro or Max plan
// (its consumer terms; see docs/decisions.md), so there is no subscription login here like the
// ChatGPT one. An owner brings an API key from the Claude Console instead, billed to their own
// Anthropic account. The key is sealed with LANGUID_SECRET_KEY (secrets.ts) before it touches disk,
// and Languid refuses to store one at all without that key. Opened, it lives only in memory, as a
// runtime key on that owner's own model runtime; it is never written into pi's auth.json, never shown
// back (only its last four characters), and never logged.

import { checkKey, type KeyCheck, KeyConnections, KeyError } from './model-keys.ts'

export const ANTHROPIC = 'anthropic'

export type { KeyCheck }
export type ClaudeConnection = { status: 'disconnected' } | { status: 'connected'; hint: string; addedAt: string }

/** Ask Anthropic whether a key works, with the cheapest authenticated call there is (list one model). */
export const checkAnthropicKey = (key: string, fetcher: typeof fetch = fetch) =>
  checkKey('https://api.anthropic.com/v1/models?limit=1', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, fetcher)

/** A user-facing reason a key can't be saved; never contains the key. */
export const ClaudeKeyError = KeyError

export class ClaudeConnections extends KeyConnections {
  constructor(opts: { dir?: (did: string) => string; check?: (key: string) => Promise<KeyCheck> } = {}) {
    super({ provider: ANTHROPIC, vendor: 'Anthropic', prefix: 'sk-ant-', pattern: /^sk-ant-[A-Za-z0-9_-]{20,250}$/, check: (k) => checkAnthropicKey(k) }, opts)
  }
}
