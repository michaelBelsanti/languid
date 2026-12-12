// Secrets out of everything someone other than their owner can read: console output (Fly's
// logs), the ops log and error stream, admin pages, run errors, trajectories (ATIF exports,
// training datasets, eval cases) and reports shared with the maintainer. The repo is public, so
// assume whoever gets one of those sinks knows exactly what to search it for (PostHog,
// 2026-12: an attacker searched internal logs and took 329 customers' AI keys).
//
// Two layers, both applied at the sink, never trusted to the caller:
//   1. shapes: every known API-key, token and credential format, plus `key=…`-style fields;
//   2. values: the exact values of this process's own secrets (env vars named like a secret).
// Each is replaced whole. A false positive costs a log line's readability; a miss costs a key.

import util from 'node:util'

const SHAPES: [RegExp, string][] = [
  // PEM private keys, whole block.
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[private key]'],
  // Authorization schemes, in headers or anywhere else.
  [/\b(Bearer|Basic|DPoP|Atproto-Space-Credential)\s+(?=[A-Za-z._~:-]*[0-9+/=])[A-Za-z0-9._~+/=:-]{8,}/gi, '$1 [redacted]'],
  // JWTs (atproto access and refresh tokens, OAuth, service auth).
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[jwt]'],
  // OpenAI, Anthropic (sk-ant-), OpenRouter (sk-or-), DeepSeek, Moonshot…: sk-…; also pk-/rk-.
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[key]'],
  // Stripe secret, restricted and webhook keys; ElevenLabs sk_….
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g, '[key]'],
  [/\bwhsec_[A-Za-z0-9]{10,}/g, '[key]'],
  [/\bsk_[a-f0-9]{32,}/g, '[key]'],
  // Prefixed provider tokens: Groq, xAI, Hugging Face, Replicate, Fireworks, Cerebras,
  // Perplexity, Modal token id and secret, Tinker, GitHub, Slack, AWS, Google, Languid's own.
  [/\b(?:gsk_|xai-|hf_|r8_|fw_|pplx-|ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|glpat-|AKIA|ASIA|AIza|lgs_|lgr_|lgi_|nvapi-)[A-Za-z0-9_-]{16,}/g, '[token]'],
  [/\b(?:ak-|as-|csk-|tml-)[A-Za-z0-9]{16,}/g, '[token]'],
  [/\b(?:xox[abprs]-|ya29\.)[A-Za-z0-9_.-]{12,}/g, '[token]'],
  // Google OAuth refresh tokens.
  [/\b1\/\/0[A-Za-z0-9_-]{20,}/g, '[token]'],
  // A Telegram bot token: <bot id>:<35 characters>, also inside api.telegram.org/bot<token>/ paths.
  [/(\bbot|\b)\d{6,}:[A-Za-z0-9_-]{30,}/g, '$1[token]'],
  // A Discord bot token: three base64url parts.
  [/\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40}\b/g, '[token]'],
  // atproto app passwords: xxxx-xxxx-xxxx-xxxx.
  [/\b[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}\b/g, '[app password]'],
  // Credentials in URLs: user:pass@host, and ?key= style query parameters.
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@'],
  [/([?&](?:key|api[_-]?key|apikey|token|access_token|refresh_token|id_token|code|state|sig|signature|secret|client_secret|password|auth)=)[^&\s#"']+/gi, '$1[redacted]'],
  // Named fields, in JSON, headers, env lines or prose: api_key: …, "x-api-key":"…", ACCESS_TOKEN=…
  [/((?:^|[^A-Za-z0-9])[A-Za-z0-9_-]*?(?:api[_-]?key|apikey|token|secret|password|passwd|credential|authorization|cookie|private[_-]?key|app[_-]?password)["']?\s*[:=]\s*["']?)(?!\[)[^\s"'&,;)}\]]{4,}/gi, '$1[redacted]'],
]

/** Env var names whose values are secrets. */
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|DSN|AUTH|COOKIE|PRIVATE|WEBHOOK)/i
/** Env values that are never secrets however their var is named (on/off flags, paths, URLs without credentials). */
const NOT_SECRET_VALUE = /^(?:true|false|on|off|yes|no|\d{1,8}|\/[\w./-]*|https?:\/\/[^@\s]*)$/i

let known: { values: string[]; env: NodeJS.ProcessEnv } | undefined

/** This process's own secret values, longest first, read from the environment (refreshed when it changes). */
function secretValues(): string[] {
  if (known && known.env === process.env) return known.values
  const values = new Set<string>()
  for (const [name, v] of Object.entries(process.env)) {
    if (!v || v.length < 12 || !SECRET_NAME.test(name) || NOT_SECRET_VALUE.test(v)) continue
    values.add(v)
    // JSON-escaped and URL-encoded forms land in logs too.
    const json = JSON.stringify(v).slice(1, -1)
    if (json !== v) values.add(json)
    const enc = encodeURIComponent(v)
    if (enc !== v) values.add(enc)
  }
  known = { values: [...values].sort((a, b) => b.length - a.length), env: process.env }
  return known.values
}

/** Forget the cached secret values (tests that change process.env in place). */
export function resetSecretValues() {
  known = undefined
}

/** `text` with every secret shape and every loaded secret value replaced. */
export function redactSecrets(text: string): string {
  let s = String(text)
  for (const v of secretValues()) if (s.includes(v)) s = s.split(v).join('[secret]')
  for (const [re, to] of SHAPES) s = s.replace(re, to)
  return s
}

/** Object keys whose values are dropped whole, whatever they look like. */
const SECRET_FIELD = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|accessJwt|refreshJwt|password|passwd|app[_-]?password|client[_-]?secret|secret|private[_-]?key|token|bearer|credential|credentials|dpop)$/i

/** A deep copy of `value` with secret-named fields dropped and every string redacted. */
export function redactDeep<T>(value: T, depth = 0): T {
  if (typeof value === 'string') return redactSecrets(value) as T
  if (value === null || typeof value !== 'object' || depth > 64) return value
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as T
  if (value instanceof Uint8Array || value instanceof Date) return value
  // Only plain records: leave class instances (CIDs, blob refs) as they are.
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_FIELD.test(k) && typeof v === 'string' && v ? '[redacted]' : redactDeep(v, depth + 1)
  }
  return out as T
}

let installed = false
/**
 * Route console.log/info/warn/error/debug through redactSecrets, so nothing the service prints
 * (Fly's logs, `fly logs`, log shipping) carries a key. Once per process; the service and its
 * workers call it first thing.
 */
export function installConsoleRedaction() {
  if (installed) return
  installed = true
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    const orig = console[level].bind(console)
    console[level] = (...args: unknown[]) => orig(redactSecrets(util.formatWithOptions({ colors: false }, ...args)))
  }
}
