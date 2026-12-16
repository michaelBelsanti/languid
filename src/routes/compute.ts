// Settings → Compute (/settings/compute): the Languid sandbox, and the owner's own Modal and Fly.io tokens
// (src/compute-page.ts, src/compute-keys.ts). Each provider has its own page, /settings/compute/<id>; a token page
// posts Save or Remove to itself. Tokens are never logged or shown, only their last four characters.
import type http from 'node:http'
import { isActive, PLANS, plansOpen, stripeConfig } from '../billing.ts'
import type { ComputeKeys } from '../compute-keys.ts'
import { MODAL_TOKEN, FLY_TOKEN } from '../compute-keys.ts'
import { COMPUTE_PATH, computePage, sandboxPage, TOKEN_PROVIDERS, tokenPage, type SandboxView, type TokenProvider } from '../compute-page.ts'
import { KeyError } from '../model-keys.ts'
import { INCLUDED_HOURS, SANDBOX_COMPUTER, type SandboxProvider } from '../sandboxes.ts'
import type { BillingEntry } from '../billing.ts'
import type { StateView } from '../state-access.ts'
import { page, simplePage } from '../web.ts'
import { errMsg, type PageCtx, type Route } from './ctx.ts'

export interface ComputeDeps {
  keys: ComputeKeys
  sandboxes: SandboxProvider | undefined
  /** Owners whose sandbox is starting right now. */
  sandboxStarting: Map<string, Promise<void>>
  /** Sandbox hours used this month. */
  sandboxHours: (b?: BillingEntry) => number
  runnerKey: (state: StateView, owner: string, name: string) => string | undefined
  hub: { online: (key: string) => boolean }
}

const isTokenProvider = (id: string): id is TokenProvider => Object.hasOwn(TOKEN_PROVIDERS, id)

/** KeyError's words are about model keys; here they're tokens. */
const asToken = (message: string) => message.replace(/API keys/g, 'tokens').replace(/\bthat key\b/g, 'that token')

export function computeRoutes(ctx: PageCtx, deps: ComputeDeps): Route[] {
  const { reads, log, signedInPage, seeOtherWithNotice, takeNotice, writePage, readText, limit, tooMany } = ctx
  const { keys, sandboxes, sandboxStarting, sandboxHours, runnerKey, hub } = deps

  const status = (id: TokenProvider, did: string) => {
    const s = keys[id].status(did)
    return s.status === 'connected' ? { status: 'connected' as const, hint: s.hint } : { status: 'disconnected' as const }
  }

  function sandboxView(did: string): SandboxView {
    const state = reads.view()
    const b = state.billing?.[did]
    const key = runnerKey(state, did, SANDBOX_COMPUTER)
    const live = b?.sandbox && isActive(b.sandbox) ? b.sandbox : undefined
    return {
      offered: !!sandboxes,
      forSale: !!stripeConfig() && plansOpen(),
      usd: PLANS.sandbox.usd,
      hours: INCLUDED_HOURS,
      ...(b?.sandbox ? { live: b.sandbox } : {}),
      ...(live ? { used: sandboxHours(b), state: sandboxStarting.has(did) ? 'starting' : key && hub.online(key) ? 'running' : 'asleep' } : {}),
      ...(live && b?.volumeUsage ? { volumeBytes: b.volumeUsage.bytes } : {}),
    }
  }

  async function computeRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    const id = url.pathname === COMPUTE_PATH ? '' : url.pathname.slice(COMPUTE_PATH.length + 1)
    const known = id === '' || id === 'languid' || isTokenProvider(id)
    const notFound = () => writePage(req, res, simplePage(404, 'Not found', `<p><a href="${COMPUTE_PATH}">Back to Compute</a></p>`))
    const subpage = (code: number, title: string, main: string) => writePage(req, res, page(code, `${title} · Languid`, main, { app: true, settings: true }))
    if (!known) return notFound()

    if (req.method === 'POST') {
      if (!isTokenProvider(id)) return writePage(req, res, simplePage(405, 'Method not allowed', `<p><a href="${COMPUTE_PATH}">Back to Compute</a></p>`))
      if (!ctx.logins?.sameOrigin(req.headers.origin)) {
        return writePage(req, res, simplePage(403, 'Reload and try again', `<p>That form came from an older or different page, so nothing was changed.</p><p><a href="${COMPUTE_PATH}">Open Compute</a></p>`))
      }
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Send a form', `<p><a href="${COMPUTE_PATH}">Back to Compute</a></p>`))
      const form = new URLSearchParams(await readText(req, ctx.maxBody.register))
      const name = TOKEN_PROVIDERS[id].name
      const again = (error: string) => subpage(400, name, tokenPage(id, status(id, who.did), error))
      try {
        if (form.get('action') === 'remove') {
          await keys[id].remove(who.did)
          log(`${who.handle} removed their own ${id} compute token`)
          return seeOtherWithNotice(res, who.did, COMPUTE_PATH, { text: `Removed your ${name} token.` })
        }
        if (form.get('action') !== 'save') return again('Choose Save or Remove.')
        const retry = limit('signIn', who.did)
        if (retry) return tooMany(res, retry)
        let token: string
        if (id === 'modal') {
          token = `${(form.get('tokenId') ?? '').trim()}:${(form.get('tokenSecret') ?? '').trim()}`
          if (!MODAL_TOKEN.test(token)) return again('Paste the token ID (ak-…) and the token secret (as-…) from Modal.')
        } else {
          token = (form.get('token') ?? '').trim()
          if (!FLY_TOKEN.test(token)) return again('That doesn’t look like a Fly.io token. Tokens start with FlyV1 or fo1_.')
        }
        await keys[id].save(who.did, token)
        log(`${who.handle} connected their own ${id} compute token`)
        return seeOtherWithNotice(res, who.did, COMPUTE_PATH, { text: `Saved your ${name} token.` })
      } catch (e) {
        if (e instanceof KeyError) return again(asToken(e.message))
        // Never the error itself on the page: it could carry what was pasted. The log line is scrubbed of keys (redact.ts).
        log(`${who.handle} ${COMPUTE_PATH}/${id} failed: ${errMsg(e)}`)
        return writePage(req, res, simplePage(500, 'Couldn’t save that', `<p>Nothing was changed.</p><p><a href="${COMPUTE_PATH}">Back to Compute</a></p>`))
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', `<p><a href="${COMPUTE_PATH}">Back to Compute</a></p>`))

    if (id === 'languid') return subpage(200, 'Languid sandbox', sandboxPage(sandboxView(who.did)))
    if (isTokenProvider(id)) return subpage(200, TOKEN_PROVIDERS[id].name, tokenPage(id, status(id, who.did)))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, COMPUTE_PATH, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, COMPUTE_PATH, 'error', url.searchParams.get('error'), consume)
    const notice = error ? { text: error, error: true } : done ? { text: done } : undefined
    return subpage(200, 'Compute', computePage({ ...(notice ? { notice } : {}), sandbox: sandboxView(who.did), modal: status('modal', who.did), fly: status('fly', who.did) }))
  }

  return [
    {
      match: (url) => url.pathname === COMPUTE_PATH || url.pathname.startsWith(`${COMPUTE_PATH}/`),
      handle: computeRequest,
    },
  ]
}
