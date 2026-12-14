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
  /** The error as stored, cut short: for a tooltip or a log, never the label. */
  detail?: string
}

const DETAIL_CHARS = 300

/** The plain-language view of a stored run error (a code, a message, or both). Unknown errors read "Reply failed". */
export function describeRunError(raw: string | undefined | null): RunErrorView {
  const m = String(raw ?? '').trim()
  const detail = m ? (m.length > DETAIL_CHARS ? `${m.slice(0, DETAIL_CHARS)}…` : m) : undefined
  const view = (kind: RunErrorKind, label: string, extra: Partial<RunErrorView> = {}): RunErrorView => ({ kind, label, tone: 'quiet', ...extra, ...(detail ? { detail } : {}) })
  const limit = /^(?:model error: )?(Reached the \d+-step limit)$/.exec(m)
  if (limit) return view('stopped', limit[1])
  if (/^(?:stopped|aborted|model aborted\b.*)$|\bAbortError\b|aborted by (?:the )?user|request was aborted|\bcancel+ed\b/i.test(m)) return view('stopped', 'Stopped')
  if (/\brestart(?:ed|ing)?\b|redeploy|shutting down|SIGTERM|draining/i.test(m)) return view('restart', 'Interrupted by a restart')
  if (/BudgetExhausted|FamiliarPaused|\bcredit\b|insufficient (?:funds|balance|credits?)|payment required|\b402\b|billing|quota/i.test(m)) return view('credit', 'Out of credit', { tone: 'action', link: { href: '/billing', text: 'Add credit' } })
  if (/no credentials for|\b40[13]\b|unauthori[sz]ed|forbidden|invalid[ _-]?(?:api[ _-]?)?key|api[ _-]?key|authenticat|sign-?in|OAuth|(?:token|session) (?:has )?expired|expired (?:token|session)|permission denied/i.test(m)) return view('signin', 'Model sign-in failed', { tone: 'action', link: { href: '/settings/models', text: 'Model connections' } })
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
