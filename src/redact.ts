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
import { processEnv } from './config.ts'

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
  // Fly.io: access tokens (fo1_) and macaroons (FlyV1 fm2_…, several joined by commas).
  [/\b(?:FlyV1\s+)?(?:fo1_|fm1[ar]_|fm2_)[A-Za-z0-9_+/=,-]{16,}/g, '[token]'],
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
  if (known && known.env === processEnv()) return known.values
  const values = new Set<string>()
  for (const [name, v] of Object.entries(processEnv())) {
    if (!v || v.length < 12 || !SECRET_NAME.test(name) || NOT_SECRET_VALUE.test(v)) continue
    values.add(v)
    // JSON-escaped and URL-encoded forms land in logs too.
    const json = JSON.stringify(v).slice(1, -1)
    if (json !== v) values.add(json)
    const enc = encodeURIComponent(v)
    if (enc !== v) values.add(enc)
  }
  known = { values: [...values].sort((a, b) => b.length - a.length), env: processEnv() }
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

// ---- the ingress gate -------------------------------------------------------------------------
// Keys never reach an agent (Cameron, 2026-12-12: "gate them before they ever make it to any
// Languid stuff unless it's a blessed path"). Everything an agent can read is gated as it comes in:
// owner and guest messages, tool results (built-in, MCP, bash, web pages), imported transcripts,
// memory writes. Each key becomes `[secret removed: <kind>]`, so neither the model, the thread's
// records nor anything built from them (traces, ATIF, eval cases) ever holds it. Keys reach
// Languid only by the blessed paths, none of which put the value in a thread: Settings → Models
// (BYOK), custom model servers, Connections and MCP sign-in, app passwords, sealed credentials and
// a computer's own environment.
//
// Only shapes that are almost never anything but a key: provider prefixes with a digit somewhere
// in the body, JWTs, PEM blocks, bot tokens, app passwords with a digit. Bare hex or alphanumeric
// keys with no prefix (Together, Mistral) can't be told from hashes and ids, so they pass.

/** A key's body: long enough, and with a digit (real keys have one; words and CSS classes don't). */
const body = (min: number, chars = 'A-Za-z0-9_-') => `(?=[${chars}]*\\d)[${chars}]{${min},}`

const GATE: [RegExp, string][] = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, 'private key'],
  [new RegExp(`\\bsk-ant-${body(20)}`, 'g'), 'Anthropic key'],
  [new RegExp(`\\bsk-or-${body(20)}`, 'g'), 'OpenRouter key'],
  [new RegExp(`\\b(?:sk|rk)_(?:live|test)_${body(16, 'A-Za-z0-9')}`, 'g'), 'Stripe key'],
  [new RegExp(`\\bwhsec_${body(16, 'A-Za-z0-9')}`, 'g'), 'Stripe webhook secret'],
  [new RegExp(`\\bsk-${body(20)}`, 'g'), 'API key'],
  [new RegExp(`\\bgsk_${body(20)}`, 'g'), 'Groq key'],
  [new RegExp(`\\bxai-${body(20)}`, 'g'), 'xAI key'],
  [new RegExp(`\\bhf_${body(20)}`, 'g'), 'Hugging Face token'],
  [new RegExp(`\\br8_${body(20)}`, 'g'), 'Replicate token'],
  [new RegExp(`\\bfw_${body(16)}`, 'g'), 'Fireworks key'],
  [new RegExp(`\\bpplx-${body(20)}`, 'g'), 'Perplexity key'],
  [new RegExp(`\\bnvapi-${body(20)}`, 'g'), 'NVIDIA key'],
  [new RegExp(`\\bcsk-${body(20, 'A-Za-z0-9')}`, 'g'), 'Cerebras key'],
  [new RegExp(`\\b(?:ak|as)-${body(16, 'A-Za-z0-9')}`, 'g'), 'Modal token'],
  [new RegExp(`\\b(?:FlyV1\\s+)?(?:fo1|fm1[ar]|fm2)_${body(20, 'A-Za-z0-9_+/=,-')}`, 'g'), 'Fly.io token'],
  [new RegExp(`\\btml-${body(16, 'A-Za-z0-9')}`, 'g'), 'Tinker key'],
  [new RegExp(`\\b(?:ghp|gho|ghs|ghu|ghr)_${body(20, 'A-Za-z0-9')}`, 'g'), 'GitHub token'],
  [new RegExp(`\\bgithub_pat_${body(20)}`, 'g'), 'GitHub token'],
  [new RegExp(`\\bglpat-${body(16)}`, 'g'), 'GitLab token'],
  [/\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/g, 'AWS key'],
  [/\bAIza[A-Za-z0-9_-]{35}\b/g, 'Google key'],
  [/\bya29\.[A-Za-z0-9_.-]{20,}/g, 'Google token'],
  [/\b1\/\/0[A-Za-z0-9_-]{30,}/g, 'Google token'],
  [new RegExp(`\\blgs_${body(20)}`, 'g'), 'Languid API key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{20,}/g, 'Slack token'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, 'access token'],
  [/(\bbot|\b)\d{6,}:[A-Za-z0-9_-]{35}\b/g, 'Telegram bot token'],
  [/\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40}\b/g, 'Discord bot token'],
  [/\b(?=[a-z2-7-]*\d)[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}\b/g, 'app password'],
]

export interface Gated {
  text: string
  /** What was removed, one entry per key, in order. Empty when nothing was. */
  removed: string[]
}

/** `text` with every key replaced by `[secret removed: <kind>]` (see GATE). */
export function gateSecrets(text: string): Gated {
  const removed: string[] = []
  let s = String(text)
  for (const v of secretValues()) {
    if (!s.includes(v)) continue
    const parts = s.split(v)
    for (let i = 1; i < parts.length; i++) removed.push('Languid secret')
    s = parts.join('[secret removed: Languid secret]')
  }
  for (const [re, kind] of GATE) {
    s = s.replace(re, (_m, pre?: string) => {
      removed.push(kind)
      return `${typeof pre === 'string' ? pre : ''}[secret removed: ${kind}]`
    })
  }
  return { text: s, removed }
}

/** gateSecrets for text alone. */
export const gateText = (text: string): string => gateSecrets(text).text

/** The note added under an owner's message a key was removed from: where keys go instead. */
export function removedNote(removed: string[]): string {
  const kinds = [...new Set(removed)]
  const what = removed.length === 1 ? `${/^[AEIOU]/i.test(kinds[0]) ? 'an' : 'a'} ${kinds[0]}` : `${removed.length} secrets (${kinds.join(', ')})`
  return `[Languid removed ${what} from this message before your agent saw it: agents never see keys. To let Languid use a key, add it in Settings → Models (/settings/models) or, for an MCP server, in the agent’s Settings → Tools.]`
}

type Part = { type?: string; text?: unknown; thinking?: unknown }
type ModelMessage = { content?: unknown }

/**
 * Model messages with every text and thinking part gated: the last stop before a model call, for
 * what was stored before the gate existed (old memory, old threads) and anything that never passed
 * one. Deterministic, so the prompt stays steady for provider caching. Tool call arguments are left
 * as the model wrote them.
 */
export function gateMessages<M extends ModelMessage>(messages: M[]): M[] {
  return messages.map((m) => {
    if (typeof m.content === 'string') {
      const text = gateText(m.content)
      return text === m.content ? m : { ...m, content: text }
    }
    if (!Array.isArray(m.content)) return m
    let changed = false
    const content = (m.content as Part[]).map((p) => {
      if (p?.type === 'text' && typeof p.text === 'string') {
        const text = gateText(p.text)
        if (text !== p.text) {
          changed = true
          return { ...p, text }
        }
      } else if (p?.type === 'thinking' && typeof p.thinking === 'string') {
        const thinking = gateText(p.thinking)
        if (thinking !== p.thinking) {
          changed = true
          return { ...p, thinking }
        }
      }
      return p
    })
    return changed ? { ...m, content } : m
  })
}
