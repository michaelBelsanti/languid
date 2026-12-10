// Settings → API keys: the page, and its calls at /api/keys (list with GET, create with POST
// { name }, revoke with DELETE { id }), for the browser's signed-in owner only.
import type http from 'node:http'
import { API_KEY_NAME_MAX, apiKeyName, apiKeysPage, createApiKey, listApiKeys, revokeApiKey } from '../api-keys.ts'
import { saveState } from '../state.ts'
import type { PageCtx, Route } from './ctx.ts'

export function apiKeysRoutes(ctx: PageCtx): Route[] {
  const { opts, signIn, reads, readState, log, signedInPage, webSession, pageLimit, tooMany, writePage, readJson, sendJson } = ctx
  const send = (res: http.ServerResponse, status: number, body: unknown) => sendJson(res, status, body, { 'x-content-type-options': 'nosniff' })

  async function apiKeysRequest(_url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins && 'origin' in signIn ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who) return send(res, 401, { error: 'AuthRequired', message: 'Sign in first.' })
    if (req.method === 'GET') return send(res, 200, { keys: listApiKeys(reads.view(), who.did) })
    if (req.method !== 'POST' && req.method !== 'DELETE') return send(res, 405, { error: 'MethodNotAllowed' })
    if (!ctx.logins?.sameOrigin(req.headers.origin)) return send(res, 403, { error: 'Forbidden', message: 'Send this request from Languid.' })
    if (!/^application\/json(;|$)/i.test(req.headers['content-type'] ?? '')) return send(res, 400, { error: 'InvalidRequest', message: 'Send JSON.' })
    let input: { name?: unknown; id?: unknown } | undefined
    try {
      input = await readJson(req, 2048)
    } catch {
      return send(res, 400, { error: 'InvalidRequest', message: 'Send JSON.' })
    }
    const state = readState()
    if (req.method === 'DELETE') {
      if (!revokeApiKey(state, who.did, input?.id)) return send(res, 404, { error: 'KeyNotFound', message: 'No such key. Reload the page.' })
      saveState(state)
      log(`api key revoked: ${who.handle}`)
      return send(res, 200, { ok: true })
    }
    const name = apiKeyName(input?.name)
    if (!name) return send(res, 400, { error: 'InvalidRequest', message: `Enter a name of up to ${API_KEY_NAME_MAX} characters.` })
    const made = createApiKey(state, { did: who.did, handle: who.handle }, name)
    if ('error' in made) return send(res, 400, { error: 'TooManyKeys', message: made.error })
    saveState(state)
    log(`api key created: ${who.handle}`)
    return send(res, 200, { key: made.key, view: made.view })
  }

  return [
    {
      match: (url, req) => url.pathname === '/settings/api-keys' && (req.method === 'GET' || req.method === 'HEAD'),
      handle: (_url, req, res, ip) => {
        const who = signedInPage(req, res, ip)
        if (!who) return
        return writePage(req, res, apiKeysPage('origin' in signIn ? signIn.origin : (opts.url ?? '')))
      },
    },
    { match: (url) => url.pathname === '/api/keys', handle: apiKeysRequest },
  ]
}
