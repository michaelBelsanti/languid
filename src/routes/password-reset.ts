// /forgot-password and /reset-password: password reset by email for owners whose account is on this
// service's PDS (src/password-reset.ts has the rules: no account enumeration, hashed single-use tokens).
import type http from 'node:http'
import { accountEmail, type MailDeps, sendAccountEmail } from '../account-email.ts'
import { checkNewPassword, clearResetTokens, consumeResetToken, HourlyLimiter, PASSWORD_MAX, PASSWORD_MIN, PER_ACCOUNT_HOURLY, PER_IP_HOURLY, passwordChangedEmail, type PasswordResetEntry, type ResetDeps, requestReset, resetTokenOwner, revokeWebSessions } from '../password-reset.ts'
import { saveState, type State } from '../state.ts'
import { esc, flowPage, type Page, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

export interface PasswordResetRouteDeps {
  accountMail: MailDeps
  serviceOrigin: () => string
  handleDomain: () => Promise<string>
  onPds: (did: string) => Promise<boolean>
  resolveHandle: (handle: string) => Promise<string | null>
  setPassword: (did: string, password: string) => Promise<void>
}

/** The token stays out of anything cached; the page loads nothing from elsewhere, so the same-origin referrer keeps it here. */
const PRIVATE = { 'cache-control': 'no-store' }

export function forgotPasswordPage(o: { status?: number } = {}): Page {
  return flowPage({
    title: 'Reset your password',
    steps: [],
    current: 0,
    status: o.status,
    action: '/forgot-password',
    submit: 'Send link',
    body:
      `<h1>Reset your password</h1>` +
      `<label class="field" for="account">Handle or email<span class="affix"><input name="account" id="account" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="254" required autofocus></span></label>` +
      `<p>For accounts made on Languid. Reset a Bluesky account's password on Bluesky.</p>`,
  })
}

export function resetSentPage(): Page {
  return flowPage({
    title: 'Check your email',
    steps: [],
    current: 0,
    action: '/',
    method: 'get',
    submit: 'Back to sign in',
    back: '/forgot-password',
    body: `<h1>Check your email</h1><p>If that account has a confirmed email, Languid sent it a link to reset your password. The link works for 30 minutes.</p>`,
  })
}

export function resetPasswordPage(token: string, o: { error?: string; status?: number } = {}): Page {
  return flowPage({
    title: 'Choose a new password',
    steps: [],
    current: 0,
    status: o.status,
    action: '/reset-password',
    submit: 'Change password',
    back: '/',
    headers: PRIVATE,
    body:
      `<h1>Choose a new password</h1>` +
      (o.error ? `<p class="error" role="alert">${esc(o.error)}</p>` : '') +
      `<input type="hidden" name="t" value="${esc(token)}">` +
      `<label class="field" for="password">New password<span class="affix"><input type="password" name="password" id="password" autocomplete="new-password" minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}" required autofocus></span></label>` +
      `<label class="field" for="confirm">New password again<span class="affix"><input type="password" name="confirm" id="confirm" autocomplete="new-password" minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}" required></span></label>`,
  })
}

export function resetGonePage(): Page {
  return flowPage({
    title: 'Link expired',
    steps: [],
    current: 0,
    status: 400,
    action: '/forgot-password',
    method: 'get',
    submit: 'Send a new link',
    headers: PRIVATE,
    body: `<h1>Link expired</h1><p>This link has expired or was already used. Each link works for 30 minutes, once.</p>`,
  })
}

export function passwordResetRoutes(ctx: PageCtx, deps: PasswordResetRouteDeps): Route[] {
  const { readState, reads, log, pageLimit, tooMany, readText, writePage, seeOther } = ctx
  /** Change a fresh copy of the state and save it, with no await between. */
  const write = (change: (s: State) => void) => {
    const s = readState()
    change(s)
    saveState(s)
  }
  const resetDeps: ResetDeps = {
    view: () => reads.view(),
    update: write,
    handleDomain: deps.handleDomain,
    onPds: deps.onPds,
    resolveHandle: deps.resolveHandle,
    origin: deps.serviceOrigin,
    mail: deps.accountMail,
    perAccount: new HourlyLimiter(PER_ACCOUNT_HOURLY),
    perIp: new HourlyLimiter(PER_IP_HOURLY),
    telemetry: (outcome) => log(`password reset request: ${outcome}`),
  }

  /** A form POST from this service's own page, or the page that says why not (already sent). */
  async function formOf(req: http.IncomingMessage, res: http.ServerResponse): Promise<URLSearchParams | undefined> {
    if (!ctx.logins?.sameOrigin(req.headers.origin)) return void writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return void writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
    return new URLSearchParams(await readText(req, 4096))
  }

  async function forgot(_url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const retry = pageLimit(ip, undefined)
    if (retry) return tooMany(res, retry)
    if (req.method === 'GET' || req.method === 'HEAD') return writePage(req, res, forgotPasswordPage())
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form.</p>'))
    const form = await formOf(req, res)
    if (!form) return
    const account = (form.get('account') ?? '').trim()
    if (!account) return writePage(req, res, forgotPasswordPage({ status: 400 }))
    // The same page, at once, whatever the account: the lookup and the email happen after it's sent.
    writePage(req, res, resetSentPage())
    void requestReset(resetDeps, account, ip)
  }

  async function reset(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const retry = pageLimit(ip, undefined)
    if (retry) return tooMany(res, retry)
    if (req.method === 'GET' || req.method === 'HEAD') {
      // Opening the link only shows the form, so a mail scanner that opens it uses nothing up.
      const token = url.searchParams.get('t') ?? ''
      if (!resetTokenOwner(reads.view(), token)) return writePage(req, res, resetGonePage())
      return writePage(req, res, resetPasswordPage(token))
    }
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form.</p>'))
    const form = await formOf(req, res)
    if (!form) return
    const token = form.get('t') ?? ''
    if (!resetTokenOwner(reads.view(), token)) return writePage(req, res, resetGonePage())
    const problem = checkNewPassword(form.get('password') ?? '', form.get('confirm') ?? '')
    if (problem) return writePage(req, res, resetPasswordPage(token, { error: problem, status: 400 }))
    // Use the link up before the change, so two submits can't both use it; put it back if the change fails.
    let did: string | undefined
    let entry: PasswordResetEntry | undefined
    write((s) => {
      entry = s.passwordResets?.[resetTokenOwner(s, token) ?? '']
      did = consumeResetToken(s, token)
    })
    if (!did || !entry) return writePage(req, res, resetGonePage())
    try {
      await deps.setPassword(did, form.get('password')!)
    } catch (e) {
      log(`password reset failed at the PDS: ${e instanceof Error ? e.message : e}`)
      write((s) => {
        if (!s.passwordResets?.[did!]) s.passwordResets = { ...s.passwordResets, [did!]: entry! }
      })
      return writePage(req, res, resetPasswordPage(token, { error: "Your password didn't change. Try again in a minute.", status: 502 }))
    }
    let signedOut = 0
    write((s) => {
      clearResetTokens(s, did!)
      signedOut = revokeWebSessions(s, did!)
    })
    const view = reads.view()
    const handle = view.owners?.[did]?.handle ?? did
    log(`${handle} reset their password; ${signedOut} session(s) and key(s) signed out`)
    const to = accountEmail(view, did)
    if (to) void sendAccountEmail(deps.accountMail, 'password-changed', to, passwordChangedEmail(handle, deps.serviceOrigin()))
    return seeOther(res, '/?reset=done')
  }

  return [
    { match: (u) => u.pathname === '/forgot-password', handle: forgot },
    { match: (u) => u.pathname === '/reset-password', handle: reset },
  ]
}
