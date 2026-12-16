/**
 * How a failed reply reads to a person. A run's error is stored as thrown (an assistant message's
 * errorMessage, a run's rawError): "UND_ERR_SOCKET error", "model error: 503 …", "stopped". Every place
 * that shows one (the chat page, its live stream, getRun, MCP, the CLI) maps it here at the time it's
 * shown, so old messages read the same as new ones and nothing stored needs rewriting.
 */

/**
 * A dropped or refused connection: undici's socket errors (UND_ERR_SOCKET, "terminated", "other side
 * closed"), a WebSocket that closed or errored mid-reply, a reset, a DNS blip, or a deploy restarting
 * the other end. Always worth trying again.
 */
export function isConnectionError(message: string | undefined): boolean {
  return /UND_ERR|\bterminated\b|other side closed|socket|websocket (?:error|closed)|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ECONNABORTED|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|network|fetch failed|connection (?:error|reset|closed|lost|refused)/i.test(message ?? '')
}

/** Whether a model error is one that usually passes on its own, so the call is worth trying again. */
export function isTransientModelError(message: string | undefined): boolean {
  return isConnectionError(message) || /overload|rate.?limit|too many requests|\b429\b|\b5\d\d\b|server error|internal error|bad gateway|service unavailable|temporarily|try again|timed? ?out/i.test(message ?? '')
}

export type RunErrorKind = 'stopped' | 'restart' | 'credit' | 'signin' | 'connection' | 'rate' | 'timeout' | 'provider' | 'too-long' | 'failed'

export interface RunErrorView {
  kind: RunErrorKind
  /** A short label: never a raw code or a stack. */
  label: string
  /** 'action' when the owner has to do something before it can work (sign in again, add credit); 'quiet' otherwise. */
  tone: 'quiet' | 'action'
  /** Where the owner fixes it, for 'action'. */
  link?: { href: string; text: string }
  /** Offer the thread's model picker beside Retry. */
  switchModel?: boolean
  /** The error as stored, cut short: for a tooltip or a log, never the label. */
  detail?: string
}

const DETAIL_CHARS = 300
export const OPENROUTER_CREDITS = 'https://openrouter.ai/settings/credits'
const connections = { href: '/settings/models', text: 'Model connections' }

/** The failed step, never today's thread setting or an earlier call that happened to use a key. */
export type ErrorSource = { provider?: string; errorOnOwnKey?: boolean }

/** The plain-language view of a stored run error (a code, a message, or both). Unknown errors read "Reply failed". */
export function describeRunError(raw: string | undefined | null, source: ErrorSource = {}): RunErrorView {
  const m = String(raw ?? '').trim()
  const detail = m ? (m.length > DETAIL_CHARS ? `${m.slice(0, DETAIL_CHARS)}…` : m) : undefined
  const view = (kind: RunErrorKind, label: string, extra: Partial<RunErrorView> = {}): RunErrorView => ({ kind, label, tone: 'quiet', ...extra, ...(detail ? { detail } : {}) })
  const limit = /^(?:model error: )?(Reached the \d+-step limit)$/.exec(m)
  if (limit) return view('stopped', limit[1])
  if (/^(?:stopped|aborted|model aborted\b.*)$|\bAbortError\b|aborted by (?:the )?user|request was aborted|\bcancel+ed\b/i.test(m)) return view('stopped', 'Stopped')
  if (/\brestart(?:ed|ing)?\b|redeploy|shutting down|SIGTERM|draining/i.test(m)) return view('restart', 'Interrupted by a restart')
  const action = { tone: 'action', link: connections, switchModel: true } as const
  const reason = m.replace(/^model error:\s*/i, '')
  if (/^(?:SpendCapReached\b|paused until 00:00 UTC)|reached the daily credit cap/i.test(reason)) return view('credit', 'Daily cap reached until 00:00 UTC')
  if (/^Languid's credit covers/i.test(reason)) return view('credit', 'Connect your own model account', action)
  if (/^(?:BudgetExhausted\b|you've used your \$[\d.]+ of Languid credit|you've used your credit on this service|your credit is used up)/i.test(reason)) return view('credit', 'Out of credit', action)
  if (/FamiliarPaused/.test(m)) return view('credit', 'Agent account paused', { tone: 'action', link: { href: '/billing', text: 'Billing' } })
  if (source.provider === 'openai-codex' || (!source.provider && /\bCodex\b/i.test(m))) {
    if (/usage[ _-]limit|usage cap/i.test(m)) return view('rate', 'ChatGPT usage limit reached', action)
    if (/not supported|unsupported model/i.test(m)) return view('provider', 'Model unavailable on this ChatGPT plan', action)
  }
  if (/^(?:HTTP\s+)?429\b/i.test(reason)) return view('rate', 'Rate limited')
  if (/^(?:HTTP\s+)?402\b|\bcredits?\b|insufficient (?:funds|balance)|payment required|billing|quota/i.test(reason)) {
    // A hosted key's provider balance is the host's problem. Old messages have a provider but no payer.
    if (source.errorOnOwnKey === false) return view('provider', 'Hosted model unavailable', action)
    if (source.provider === 'openrouter' || (!source.provider && /\bopenrouter\b/i.test(reason))) {
      return view('credit', 'Not enough OpenRouter credit', { ...action, link: { href: OPENROUTER_CREDITS, text: 'OpenRouter credits' } })
    }
    return view('credit', 'Check model credit', action)
  }
  if (/no credentials for|\b40[13]\b|unauthori[sz]ed|forbidden|invalid[ _-]?(?:api[ _-]?)?key|api[ _-]?key|authenticat|sign-?in|OAuth|(?:token|session) (?:has )?expired|expired (?:token|session)|permission denied/i.test(m)) return view('signin', 'Model sign-in failed', action)
  // A PDS refusing the run's writes (com.atproto.*: 429), not the model: the owner's PDS write allowance ran out.
  if (/\bcom\.atproto\.[\w.]+: 429\b/.test(m)) return view('rate', 'PDS is limiting writes')
  if (/rate.?limit|too many requests|\b429\b/i.test(m)) return view('rate', 'Rate limited')
  if (isConnectionError(m)) return view('connection', 'Connection dropped')
  if (/timed? ?out|timeout|deadline exceeded/i.test(m)) return view('timeout', 'Timed out')
  if (/overload|\b5\d\d\b|server error|internal error|bad gateway|service unavailable|temporarily unavailable|try again later/i.test(m)) return view('provider', 'Model provider unavailable')
  if (/prompt is too long|input is too long|context_length_exceeded|maximum context length|context.?(?:length|window) exceeded|too many (?:input |prompt )?tokens/i.test(m)) return view('too-long', 'Too long for the model')
  return view('failed', 'Reply failed')
}

/**
 * Whether a run failed because its model's sign-in is gone: no credentials for the provider (the owner disconnected it),
 * or the model refused them (a revoked or expired login, a bad key). Errors from anything else a run calls (the PDS, a
 * tool) don't count: only the model's.
 */
export function isModelSignInError(message: string | undefined | null): boolean {
  const m = String(message ?? '').trim()
  if (/no credentials for|no api key for provider/i.test(m)) return true
  // A provider's 403 for spent credit is about money, not the sign-in.
  return describeRunError(m).kind === 'signin' && /^model error:|sign-in has expired/i.test(m) && !/credits?\b|quota|billing|balance|payment/i.test(m)
}

/**
 * Whether a run failed because the model's provider refused it for want of credit: the provider's HTTP status, 402
 * Payment Required, leads its error ("model error: 402 {…}", as the SDKs put status then body). By status only, never
 * the wording: a 403 that mentions credit, or Languid's own BudgetExhausted, is not this.
 */
export function isModelNoCreditError(message: string | undefined | null): boolean {
  return /^model error:\s*402\b/.test(String(message ?? '').trim())
}
