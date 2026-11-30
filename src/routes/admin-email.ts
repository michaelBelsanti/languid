// /admin/email: account email's warm-up counts, and the one-time alpha notice (preview, a test to the admin, the send). Installation owner only.
import type http from 'node:http'
import { accountEmail, ALPHA_PERIOD, alphaNoticeEmail, alphaRecipients, alphaSentCount, type MailDeps, markSent, sendAccountEmail, unmarkSent, wasSent } from '../account-email.ts'
import { adminEmailPage } from '../admin.ts'
import { isAdmin } from '../admins.ts'
import { comailConfig, mailGuard } from '../notify.ts'
import { saveState, type State } from '../state.ts'
import { notFoundPage, sentence } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'
import { formPage } from './form-page.ts'

export interface AdminEmailDeps {
  accountMail: MailDeps
  serviceOrigin: () => string
}

export function adminEmailRoutes(ctx: PageCtx, deps: AdminEmailDeps): Route[] {
  const { readState, reads, log, webSession, pageLimit, tooMany, writePage } = ctx

  const edit = (f: (s: State) => void) => {
    const s = readState()
    f(s)
    saveState(s)
  }

  async function adminEmailRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who || !isAdmin(who.did, reads.installOwner())) return writePage(req, res, notFoundPage(url.pathname))
    const email = () => alphaNoticeEmail(deps.serviceOrigin())
    const view = (notice?: { text: string; error?: boolean }) => {
      const state = reads.view()
      const cfg = comailConfig()
      const owners = Object.entries(state.owners ?? {}).filter(([, o]) => !o.test)
      return writePage(
        req,
        res,
        adminEmailPage({
          configured: !!cfg,
          from: cfg?.from,
          counts: mailGuard.counts(),
          limits: { hourly: mailGuard.hourly, daily: mailGuard.daily },
          withEmail: owners.filter(([did]) => accountEmail(state, did)).length,
          owners: owners.length,
          alpha: { ...email(), recipients: alphaRecipients(state).length, sent: alphaSentCount(state) },
          self: accountEmail(state, who.did),
          ...(notice ? { notice } : {}),
        }),
      )
    }
    return formPage(ctx, req, res, {
      actions: {
        // Only ever to the admin's own address; records nothing.
        'alpha-test': async () => {
          const to = accountEmail(reads.view(), who.did)
          if (!to) return view({ text: 'Add your own account email first.', error: true })
          const r = await sendAccountEmail(deps.accountMail, 'alpha-notice', to, email())
          return view(r.error ? { text: r.error, error: true } : { text: `Test sent to ${to}.` })
        },
        'alpha-send': async (form) => {
          const due = alphaRecipients(reads.view())
          if (form.get('sure') !== '1') return view({ text: 'Tick the box to send.', error: true })
          if (form.get('count') !== String(due.length)) return view({ text: 'The number of recipients changed. Check it and send again.', error: true })
          let sent = 0
          let held = ''
          for (const o of due) {
            const to = accountEmail(reads.view(), o.did)
            // Another press of Send may have reached them while this one waited on the last send.
            if (!to || wasSent(reads.view(), o.did, 'alpha-notice', ALPHA_PERIOD)) continue
            edit((s) => markSent(s, o.did, 'alpha-notice', ALPHA_PERIOD))
            const r = await sendAccountEmail(deps.accountMail, 'alpha-notice', to, email())
            if (r.outcome === 'sent') {
              sent++
              continue
            }
            edit((s) => unmarkSent(s, o.did, 'alpha-notice', ALPHA_PERIOD))
            held = r.error ?? r.outcome
            if (r.outcome === 'limited' || r.outcome === 'off') break
          }
          log(`${who.handle} sent the alpha notice to ${sent} of ${due.length}`)
          const left = due.length - sent
          return view(left ? { text: `Sent ${sent}. ${left} not sent: ${held} Press Send again to retry them.`, error: true } : { text: `Sent to ${sent} ${sent === 1 ? 'person' : 'people'}.` })
        },
      },
      onError: (e, action) => {
        log(`admin email: ${action} failed: ${e instanceof Error ? e.stack : String(e)}`)
        return view({ text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
      },
      otherwise: () => view({ text: 'Pick a button.', error: true }),
      otherMethods: 'Use the form on the page.',
      render: () => view(),
    })
  }

  return [{ match: (url) => url.pathname === '/admin/email', handle: adminEmailRequest }]
}
