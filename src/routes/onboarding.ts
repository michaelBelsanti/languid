// Onboarding, profile, telemetry opt-in, model connections, and invite signup web handlers.

import { pdsAccountsOpen } from '../agent-tier.ts'
import crypto from 'node:crypto'
import http from 'node:http'
import { checkHandle, createAccount, } from '../manager.ts'
import type { Actor } from '../atproto/space.ts'
import { INKLING, } from '../models.ts'
import { ClaudeConnections } from '../anthropic.ts'
import { GeminiConnections, VertexConnections } from '../google.ts'
import type { SailConnections } from '../sail.ts'
import { KeyError, OpenRouterConnections } from '../model-keys.ts'
import { CustomEndpoints, EndpointError, } from '../custom-endpoints.ts'
import { KEY_CONNECTIONS, type KeyConnection, type KeyStatus, keyPage, modelsPage } from '../models-page.ts'
import { addServerPage, editServerPage, MODAL_PATH, modalPage, modalTyped, modalWaitingPage } from '../own-server-section.ts'
import { ChatGPTConnections, XAI, } from '../chatgpt.ts'
import { aboutAnswers, ABOUT_LIMITS, type OwnerProfile, } from '../records.ts'
import { displayNameOf, saveState, } from '../state.ts'
import { cookie, LoginError, returnPath, type Page, } from '../oauth.ts'
import { writeOwnerConsent, } from '../owner-space.ts'
import { checkSearchKey, languidSearch, SEARCH_PROVIDERS, ownSearchKey, ownSearchKeys, pickableById, providerById, providersFor, removeSearchKey, saveSearchKey, SearchKeyError, searchProviderFor, searchRefusal, } from '../web-search.ts'
import { comailConfig, startEmailLink, validEmail, } from '../notify.ts'
import { confirmLinkEmail, sendAccountEmail, type MailDeps } from '../account-email.ts'
import { SEARCH_ACTIONS } from '../search-settings.ts'
import { aboutYouPage } from '../about-you-page.ts'
import { AGENT_COOKIE, page, esc, notFoundPage, signupDonePage, signupGonePage, sentence, signupPage, simplePage, } from '../web.ts'
import { aboutFlowPage, aboutStateFrom, ABOUT_STEPS, type AboutState, type AboutStep } from '../about-page.ts'
import { managedPrice, returnOwnerInvite, takeOwnerInvite, houseModels, findOwnerInvite, HANDLE_LABEL, inviteRef, MIN_PASSWORD, ownerSpent, } from '../owners.ts'
import { clientErrorEvent } from '../client-errors.ts'
import { routeTemplate, } from '../visits.ts'
import { Funnel, inModelSetup, signupOwner, type FunnelEvent, type FunnelStep } from '../funnel.ts'
import { OpsLog, } from '../ops.ts'
import { Analytics } from '../analytics/index.ts'
import { NAV_ITEMS } from '../analytics-events.ts'
import { invalid, XrpcHttpError } from '../xrpc-error.ts'
import type { PageCtx } from './ctx.ts'
import { scrub } from '../telemetry.ts'
import { OPEN_SIGNIN_CREDIT_USD } from '../server.ts'
import { getEnv, processEnv } from '../config.ts'

const CLIENT_ERRORS_PER_MINUTE = 10
const OPENROUTER_CALLBACK = '/settings/models/openrouter'
const OPENROUTER_STATE_COOKIE = 'languid_openrouter_state'
const SIGNED_UP_COOKIE = 'languid_signed_up'
const errMsg = (e: unknown, fallback = '') => (e instanceof Error ? e.message : (e && typeof e === 'object' && 'message' in e ? String((e as { message?: unknown }).message ?? fallback) : String(e ?? fallback)))
const withRetry = (p: Page, retry: number): Page => ({ ...p, headers: { ...p.headers, 'retry-after': String(retry) } })

export interface OnboardingDeps {
  isHttps: boolean
  clientErrorTimes: Map<string, number[]>
  sharesUsage: (did: string) => boolean
  ops: OpsLog
  analytics: Analytics
  ownerActor: (did: string) => Promise<Actor>
  ownerProfileOf: (did: string) => Promise<OwnerProfile | null | undefined>
  saveOwnerAnswers: (did: string, answers: AboutState | 'skip' | { note: string }) => Promise<OwnerProfile>
  teachAgents: (did: string, profile: OwnerProfile) => Promise<void>
  funnel: Funnel
  funnelStep: (step: FunnelStep, did: string | undefined, extra?: { detail?: string; at?: string; when?: (mine: FunnelEvent[]) => boolean }) => void
  until: (step: FunnelStep) => (mine: FunnelEvent[]) => boolean
  failureText: (e: unknown) => string
  chatgpt: ChatGPTConnections
  claude: ClaudeConnections
  openrouter: OpenRouterConnections
  gemini: GeminiConnections
  vertex: VertexConnections
  sailKeys: SailConnections
  customEndpoints: CustomEndpoints
  creditReturn: (req: http.IncomingMessage, url: URL, did: string) => Promise<{ location?: string; cookie?: string; waiting?: boolean }>
  followCreditReturn: (res: http.ServerResponse, r: { location?: string; cookie?: string }, p?: Page) => boolean
  holdCreditReturn: (next: string) => string
  ownerDomain: () => Promise<string>
  withLock: <T>(key: string, fn: () => Promise<T>) => Promise<T>
  accountMailDeps: MailDeps
}

export function onboardingHandlers(ctx: PageCtx, deps: OnboardingDeps) {
  const { opts, readState, reads, log, signIn, webSession, signedInPage, limit, pageLimit, tooMany, readText, readJson, maxBody, writePage, seeOther, takeNotice, seeOtherWithNotice } = ctx
  const logins = ctx.logins
  const {
    isHttps, clientErrorTimes, sharesUsage, ops, analytics, ownerActor, ownerProfileOf, saveOwnerAnswers, teachAgents,
    funnel, funnelStep, until, failureText, chatgpt, claude, openrouter, gemini, vertex, sailKeys, customEndpoints,
    creditReturn, followCreditReturn, holdCreditReturn,
    ownerDomain, withLock, accountMailDeps,
  } = deps
  const keyById = { claude, openrouter, gemini, vertex, sail: sailKeys } as const

  async function clientErrorsRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const done = () => (res.writeHead(204, { 'cache-control': 'no-store' }), res.end())
    const who = webSession(req.headers.cookie)
    if (!who || !logins!.sameOrigin(req.headers.origin) || !sharesUsage(who.did)) return done()
    const t = Date.now()
    const recent = (clientErrorTimes.get(who.key) ?? []).filter((x) => t - x < 60_000)
    if (recent.length >= CLIENT_ERRORS_PER_MINUTE) return done()
    recent.push(t)
    clientErrorTimes.set(who.key, recent)
    if (clientErrorTimes.size > 10_000) for (const [k, v] of clientErrorTimes) if (!v.some((x) => t - x < 60_000)) clientErrorTimes.delete(k)
    let body: unknown
    try {
      body = await readJson(req, 8 * 1024)
    } catch {
      return done()
    }
    const ev = clientErrorEvent(body, who.did)
    if (ev) ops.event(ev)
    return done()
  }

  /**
   * A sidebar control an owner who shares usage used (NAV_JS): `nav.clicked` with which control (its data-nav name) and the
   * route template of the page it was on. Anything else, or from anyone else, is dropped with the same 204.
   */
  async function navClickRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const done = () => (res.writeHead(204, { 'cache-control': 'no-store' }), res.end())
    const who = webSession(req.headers.cookie)
    if (!who || !logins!.sameOrigin(req.headers.origin) || !sharesUsage(who.did)) return done()
    let body: Record<string, unknown>
    try {
      body = await readJson(req, 1024)
    } catch {
      return done()
    }
    const item = typeof body.item === 'string' && (NAV_ITEMS as readonly string[]).includes(body.item) ? body.item : undefined
    const from = typeof body.from === 'string' && body.from.startsWith('/') ? routeTemplate('GET', body.from.slice(0, 512), 'text/html') : undefined
    if (item) analytics.track('nav.clicked', who.did, from ? { item, from } : { item })
    return done()
  }

  /** Settings, About you: their answers and what their agents know, a way to redo them (/about), and Share usage. */
  async function profileRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who || !logins) return seeOther(res, '/')
    const origin = 'origin' in signIn ? signIn.origin : undefined
    if (req.method === 'GET' || req.method === 'HEAD') {
      // Old links to the Personal/Work step land on the questions.
      if (url.searchParams.has('about')) return seeOther(res, '/about?next=/profile')
      const current = (await ownerProfileOf(who.did)) ?? undefined
      const saved = url.searchParams.has('saved')
      return writePage(req, res, aboutYouPage({ current, sharing: sharesUsage(who.did), ...(saved ? { notice: 'Saved. Your agents know this now.' } : {}), origin }))
    }
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form on this page.</p>'))
    if (!logins.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const form = new URLSearchParams(await readText(req, maxBody.register))
    // Share usage with Languid: off unless they turn it on.
    if (form.get('action') === 'telemetry') {
      const on = form.get('telemetry') === 'on'
      const state = readState()
      const prefs = ((state.preferences ??= {})[who.did] ??= {})
      if (on) prefs.telemetry = true
      else delete prefs.telemetry
      saveState(state)
      log(`${who.handle} turned usage sharing ${on ? 'on' : 'off'}`)
      // The choice in their own space too (hybrid analytics, src/analytics/); state stays what the service reads.
      void ownerActor(who.did)
        .then((owner) => writeOwnerConsent(owner, analytics.nsid.consent, on, new Date().toISOString()))
        .catch((e: unknown) => log(`analytics consent of ${who.did} not written to their space: ${e instanceof Error ? e.message : String(e)}`))
      return seeOther(res, '/profile#sharing')
    }
    // About you as one text box: what they write is all their agents read about them.
    if (form.get('action') === 'note') {
      const note = (form.get('note') ?? '').replace(/\r\n/g, '\n').trim().slice(0, ABOUT_LIMITS.note)
      try {
        const saved = await saveOwnerAnswers(who.did, { note })
        await teachAgents(who.did, saved)
      } catch (e: unknown) {
        const error = e instanceof LoginError ? 'Sign out and sign in again to save this: Languid needs one more permission from your account.' : "That didn't save. Try again in a minute."
        if (!(e instanceof LoginError)) log(`owner note for ${who.did} not saved: ${e instanceof Error ? e.message : String(e)}`)
        const current = (await ownerProfileOf(who.did)) ?? undefined
        return writePage(req, res, aboutYouPage({ current, sharing: sharesUsage(who.did), draft: note, error, origin }))
      }
      return seeOther(res, '/profile?saved')
    }
    return seeOther(res, '/about?next=/profile')
  }

  /**
   * Getting to know you (/about): one question per screen (src/web.ts aboutFlowPage). GET shows a screen from the answers in
   * the query; POST saves them (`save`) or the skip (`skip`) in their profile, updates every agent's owner block, and goes on
   * to `next` (Home, which opens the welcome flow when they have no agent yet).
   */
  async function aboutRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    if (!who || !logins) return seeOther(res, '/')
    const nextOf = (q: URLSearchParams) => (q.get('next') === '/profile' ? '/profile' : '/')
    const names = reads.agentNamesOf(who.did)
    const agentName = (() => {
      const remembered = cookie(req.headers.cookie, AGENT_COOKIE)
      const pick = remembered && names.includes(remembered) ? remembered : names[0]
      const entry = pick ? reads.agent(pick) : undefined
      return entry ? displayNameOf(entry) : 'your agent'
    })()
    if (req.method === 'GET' || req.method === 'HEAD') {
      const q = url.searchParams
      const rawStep = q.get('s')
      const step = (ABOUT_STEPS as readonly string[]).includes(rawStep ?? '') ? (rawStep as AboutStep) : 'goal'
      const st = aboutStateFrom(q)
      // Every question is optional: Next with nothing picked just goes on.
      if (req.method === 'GET') {
        if (step === 'goal' && !q.has('goal')) funnelStep('about-opened', who.did, { when: until('onboarded') })
        funnelStep('about-step', who.did, { detail: step, when: until('onboarded') })
      }
      return writePage(req, res, aboutFlowPage({ step, state: st, agent: agentName, next: nextOf(q) }))
    }
    if (req.method !== 'POST') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the buttons on the page.</p>'))
    if (!logins.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
    const form = new URLSearchParams(await readText(req, maxBody.register))
    const next = nextOf(form)
    try {
      const st = aboutStateFrom(form)
      // Nothing answered at all is a skip.
      if (form.get('action') === 'skip' || !aboutAnswers({ ...st, createdAt: '', updatedAt: '' })) {
        const saved = await saveOwnerAnswers(who.did, 'skip')
        funnelStep('about-skipped', who.did, { detail: saved.goal ?? '', when: until('onboarded') })
        funnelStep('onboarded', who.did, { detail: 'skipped' })
        res.writeHead(303, { location: next, 'cache-control': 'no-store' })
        return res.end()
      }
      const saved = await saveOwnerAnswers(who.did, st)
      funnelStep('about-done', who.did, { detail: st.goal ?? '', when: until('onboarded') })
      funnelStep('onboarded', who.did, { detail: st.goal ?? 'answered' })
      await teachAgents(who.did, saved)
      res.writeHead(303, { location: next === '/profile' ? '/profile?saved' : next, 'cache-control': 'no-store' })
      return res.end()
    } catch (e: unknown) {
      const st = aboutStateFrom(form)
      const error = e instanceof LoginError ? 'Sign out and sign in again to save this: Languid needs one more permission from your account.' : "That didn't save. Try again in a minute."
      if (!(e instanceof LoginError)) log(`owner answers for ${who.did} not saved: ${errMsg(e)}`)
      return writePage(req, res, aboutFlowPage({ step: form.get('action') === 'skip' ? 'goal' : 'review', state: st, agent: agentName, next, error }))
    }
  }


  async function modelConnectionsRequest(req: http.IncomingMessage, res: http.ServerResponse, ip: string, url: URL) {
    const who = signedInPage(req, res, ip)
    if (!who) return
    const view = async (status = 200, returnCookie?: string) => {
      // A plan's status opens the owner's runtime; if that fails, show the plan as failed rather than losing the whole page.
      const planStatus = (provider?: typeof XAI) =>
        chatgpt.status(who.did, provider).catch((e: unknown) => {
          log(`${who.handle} /settings/models: ${provider ?? 'chatgpt'} status failed: ${failureText(e)}`)
          return { status: 'error' as const }
        })
      const connection = await planStatus()
      const grokConnection = await planStatus(XAI)
      const consume = req.method === 'GET'
      const done = takeNotice(who.did, '/settings/models', 'done', url.searchParams.get('done'), consume)
      const error = takeNotice(who.did, '/settings/models', 'error', url.searchParams.get('error'), consume)
      const state = reads.view()
      const prefs = state.preferences?.[who.did]
      const budget = state.owners?.[who.did]
      const keyOf = (c: ReturnType<typeof claude.status>): KeyStatus => (c.status === 'connected' ? { status: 'connected', hint: c.hint } : { status: 'disconnected' })
      const main = modelsPage({
        chatgpt: connection,
        grok: grokConnection,
        claude: keyOf(claude.status(who.did)),
        openrouter: keyOf(openrouter.status(who.did)),
        gemini: keyOf(gemini.status(who.did)),
        vertex: keyOf(vertex.status(who.did)),
        sail: keyOf(sailKeys.status(who.did)),
        servers: customEndpoints.list(who.did),
        search: {
          providers: providersFor(state, who.did).map((p) => ({ id: p.id, name: p.name, blurb: p.blurb, priceUsd: managedPrice(p.priceUsd) })),
          selected: searchProviderFor(state, who.did)?.id,
          languidUnavailable: !languidSearch(),
          creditOut: searchProviderFor(state, who.did)?.id === 'languid' && !!searchRefusal(state, who.did),
          all: SEARCH_PROVIDERS.map((p) => ({ id: p.id, name: p.name, hosted: !!processEnv()[p.env]?.trim() })),
          own: ownSearchKeys(state, who.did),
          ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
        },
        background: { autoTitle: prefs?.autoTitle !== false, idleSummaries: prefs?.idleSummaries !== false, homeIdeas: prefs?.homeIdeas !== false },
        summary: {
          // Languid's credit runs Inkling from the first message; connections are an optional upgrade.
          ...(houseModels()[0] === INKLING ? { house: 'Inkling 2 Small' } : {}),
          ...(budget?.budgetUsd !== undefined ? { creditLeft: Math.max(0, budget.budgetUsd - ownerSpent(state, who.did)) } : {}),
        },
      })
      const shown = page(status, 'Model connections · Languid', main, { app: true, settings: true, headers: connection.status === 'pending' || grokConnection.status === 'pending' ? { refresh: '3; url=/settings/models' } : {} })
      if (returnCookie) followCreditReturn(res, { cookie: returnCookie }, shown)
      return writePage(req, res, shown)
    }
    // One connection's own page (/settings/models/<id>): a key, OpenRouter's sign-in, or an own server's add or edit form
    // (Cameron, 2026-12-10: "This should not open an accordion, it should be a separate page. Progressive disclosure!").
    const rest = url.pathname.slice('/settings/models'.length)
    const keyId = Object.hasOwn(KEY_CONNECTIONS, rest.slice(1)) ? (rest.slice(1) as KeyConnection) : undefined
    const modalForm = rest === '/modal' || rest.startsWith('/modal/')
    const serverId = rest.startsWith('/own-server/') ? decodeURIComponent(rest.slice('/own-server/'.length)) : rest.startsWith('/modal/') ? decodeURIComponent(rest.slice('/modal/'.length)) : undefined
    const editing = serverId === undefined ? undefined : customEndpoints.list(who.did).find((e) => e.id === serverId)
    const subpage = (status: number, title: string, main: string) => writePage(req, res, page(status, `${title} · Languid`, main, { app: true, settings: true }))
    const keyView = (id: KeyConnection, status = 200, error?: string) => subpage(status, KEY_CONNECTIONS[id].name, keyPage(id, error))
    const serverView = (status = 200, own?: { error: string; input: URLSearchParams }) =>
      editing ? subpage(status, editing.name, editServerPage(editing, own ?? {})) : subpage(status, 'Your own server', addServerPage(own ?? {}))
    /** Modal's page: waiting while its background check runs, then how it ended, else its form. */
    const modalView = (status = 200, own?: { error: string; input: URLSearchParams }) => {
      if (own) return subpage(status, editing?.name ?? 'Modal', modalPage({ server: editing, error: own.error, values: modalTyped(own.input) }))
      const check = customEndpoints.check(who.did)
      if (check?.state === 'checking') return writePage(req, res, page(200, 'Modal · Languid', modalWaitingPage(editing?.name), { app: true, settings: true, headers: { refresh: `3; url=${MODAL_PATH}${editing ? `/${encodeURIComponent(editing.id)}` : ''}` } }))
      if (check) customEndpoints.clearCheck(who.did)
      if (check?.state === 'done') return seeOther(res, '/settings/models')
      const failed = check?.state === 'failed' && (check.id ?? '') === (editing?.id ?? '') ? check : undefined
      return subpage(failed ? 400 : status, editing?.name ?? 'Modal', modalPage({ server: editing, ...(failed ? { error: failed.error, values: modalTyped(failed.input) } : {}) }))
    }
    const known = rest === '' || keyId !== undefined || rest === '/own-server' || rest === '/modal' || editing !== undefined
    /** The Web search section's forms. Each answers with a notice above the section. */
    const searchSettings = async (action: string, form: URLSearchParams) => {
      const back = (notice: { text: string; error?: boolean }) => {
        seeOtherWithNotice(res, who.did, '/settings/models', notice, '#search')
      }
      const state = readState()
      const p = providerById(form.get('provider'))
      try {
        if (action === 'search-provider') {
          const picked = pickableById(form.get('provider'))
          if (!picked || !providersFor(state, who.did).some((x) => x.id === picked.id)) return back({ text: 'Pick a search service.', error: true })
          state.preferences ??= {}
          state.preferences[who.did] = { ...state.preferences[who.did], searchProvider: picked.id }
          saveState(state)
          return back({ text: picked.id === 'languid' ? 'Your agents search on your Languid credit now.' : `Your agents search with your ${picked.name} key now.` })
        }
        if (!p) return back({ text: 'Pick a search service.', error: true })
        if (action === 'search-key-remove') {
          const had = removeSearchKey(state, who.did, p.id)
          saveState(state)
          if (had) log(`${who.handle} removed their own ${p.id} search key`)
          return back(had ? { text: `Removed your ${p.name} key.` } : { text: `You have no ${p.name} key here.`, error: true })
        }
        if (action === 'search-key-test') {
          const key = ownSearchKey(state, who.did, p.id)
          if (!key) return back({ text: `You have no ${p.name} key here.`, error: true })
          const r = await checkSearchKey(p, key, opts.searchKeyFetch ?? fetch)
          return back(r === 'ok' ? { text: `Your ${p.name} key works.` } : { text: r === 'invalid' ? `${p.name} didn't accept your key.` : `Couldn't reach ${p.name}. Try again in a minute.`, error: true })
        }
        const retry = limit('signIn', who.did)
        if (retry) return tooMany(res, retry)
        try {
          await saveSearchKey(state, who.did, p, form.get('key') ?? '', opts.searchKeyFetch ?? fetch)
        } catch (e) {
          if (e instanceof SearchKeyError) return back({ text: e.message, error: true })
          throw e
        }
        state.preferences ??= {}
        state.preferences[who.did] = { ...state.preferences[who.did], searchProvider: p.id }
        saveState(state)
        log(`${who.handle} added their own ${p.id} search key`)
        return back({ text: `Saved your ${p.name} key. Your agents search with it now, at no cost to your credit.` })
      } catch (e: unknown) {
        log(`${who.handle} /settings/models ${action} failed: ${errMsg(e)}`)
        return back({ text: 'Could not save that. Try again.', error: true })
      }
    }
    try {
      if (req.method === 'POST') {
        if (!logins!.sameOrigin(req.headers.origin)) throw new XrpcHttpError(403, 'Forbidden', 'This request must come from Languid.')
        if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) throw invalid('send a form')
        // A removed server's page may still post (its Remove, from an old tab), so any server's address is fine here.
        if (!known && serverId === undefined) return writePage(req, res, simplePage(404, 'Not found', '<p><a href="/settings/models">Back to Model connections</a></p>'))
        const form = new URLSearchParams(await readText(req, maxBody.register))
        const action = form.get('action')
        // The welcome page's Credit step posts here with next=/ (its quick buttons): back to this page with next, so
        // creditReturn holds it until the plan sign-in finishes.
        const next = returnPath(form.get('next'))
        // The welcome page's Credit step connects in its own card (creditStepPage): answer back there, not here.
        const welcome = form.get('from') === 'welcome'
        if (action && SEARCH_ACTIONS.includes(action)) return await searchSettings(action, form)
        // Include More options, where the forms lack from=welcome. Never record the form or the provider.
        if (action && ['connect', 'grok-connect', 'claude-save', 'openrouter-connect', 'openrouter-save', 'gemini-save', 'vertex-save', 'sail-save', 'custom-save', 'modal-save'].includes(action)) {
          funnelStep('model-setup-attempted', who.did, { when: inModelSetup })
        }
        if (action === 'connect') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          await chatgpt.start(who.did)
          if (welcome) return seeOther(res, '/?connect=chatgpt')
        } else if (action === 'disconnect') await chatgpt.disconnect(who.did)
        else if (action === 'grok-connect') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          await chatgpt.start(who.did, XAI)
          if (welcome) return seeOther(res, '/?connect=grok')
        } else if (action === 'grok-disconnect') await chatgpt.disconnect(who.did, XAI)
        else if (action === 'background' || action === 'auto-title') {
          // Background work is the account's, so it lives here rather than on each agent's Settings.
          const state = readState()
          const prefs = ((state.preferences ??= {})[who.did] ??= {})
          for (const key of action === 'auto-title' ? (['autoTitle'] as const) : (['autoTitle', 'idleSummaries', 'homeIdeas'] as const)) {
            if (form.get(key) === 'on') delete prefs[key]
            else prefs[key] = false
          }
          saveState(state)
        } else if (action === 'claude-save') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          try {
            await claude.save(who.did, form.get('key') ?? '', await chatgpt.runtime(who.did))
          } catch (e) {
            if (e instanceof KeyError && welcome) return seeOtherWithNotice(res, who.did, '/', { text: e.message, error: true }, '&connect=claude')
            if (e instanceof KeyError) return keyView('claude', 400, e.message)
            throw e
          }
        } else if (action === 'claude-remove') await claude.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'openrouter-save') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          try {
            await openrouter.save(who.did, form.get('key') ?? '', await chatgpt.runtime(who.did))
          } catch (e) {
            if (e instanceof KeyError) return keyView('openrouter', 400, e.message)
            throw e
          }
        } else if (action === 'openrouter-connect') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          const origin = 'origin' in signIn ? signIn.origin : opts.url
          if (!origin) throw new XrpcHttpError(503, 'Unavailable', 'This service has no public URL for OpenRouter to return to.')
          const started = openrouter.begin(who.did, origin + OPENROUTER_CALLBACK)
          const stateCookie = `${OPENROUTER_STATE_COOKIE}=${started.state}; Path=${OPENROUTER_CALLBACK}; Max-Age=600; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`
          res.writeHead(303, { location: started.url, 'set-cookie': next ? [stateCookie, holdCreditReturn(next)] : stateCookie, 'cache-control': 'no-store' })
          return res.end()
        } else if (action === 'openrouter-remove') await openrouter.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'gemini-save' || action === 'vertex-save' || action === 'sail-save') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          const id = action === 'gemini-save' ? 'gemini' : action === 'vertex-save' ? 'vertex' : 'sail'
          try {
            await keyById[id].save(who.did, form.get('key') ?? '', await chatgpt.runtime(who.did))
          } catch (e) {
            if (e instanceof KeyError) return keyView(id, 400, e.message)
            throw e
          }
        } else if (action === 'gemini-remove') await gemini.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'vertex-remove') await vertex.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'sail-remove') await sailKeys.remove(who.did, await chatgpt.runtime(who.did))
        else if (action === 'custom-save' || action === 'custom-edit') {
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          const editing = action === 'custom-edit' ? (form.get('id') ?? '') : undefined
          try {
            const saved = await customEndpoints.save(who.did, {
              name: form.get('name') ?? '',
              baseUrl: form.get('baseUrl') ?? '',
              format: form.get('format') ?? '',
              key: form.get('key') ?? '',
              auth: form.get('auth') ?? '',
              models: form.get('models') ?? '',
              contextWindow: form.get('contextWindow') ?? '',
              maxTokens: form.get('maxTokens') ?? '',
              reasoning: form.get('reasoning') === 'on',
              images: form.get('images') === 'on',
            }, await chatgpt.runtime(who.did), editing)
            log(`${who.handle} ${editing === undefined ? 'added' : 'changed'} their own model server ${saved.provider} (${saved.models.length} models)`)
          } catch (e) {
            if (e instanceof EndpointError) return serverView(400, { error: e.message, input: form })
            throw e
          }
          return seeOther(res, '/settings/models')
        } else if (action === 'modal-save' || action === 'modal-edit') {
          // Modal's check can wait minutes on a cold start: it runs in the background, and the page (or the welcome card) waits.
          const retry = limit('signIn', who.did)
          if (retry) return tooMany(res, retry)
          const id = action === 'modal-edit' ? (form.get('id') ?? '') : undefined
          if (id !== undefined && !customEndpoints.list(who.did).some((e) => e.id === id)) return modalView(400, { error: 'That endpoint isn’t saved any more. Add it again.', input: form })
          customEndpoints.begin(who.did, {
            preset: 'modal',
            name: form.get('name') ?? '',
            baseUrl: form.get('baseUrl') ?? '',
            key: form.get('key') ?? '',
            proxyKey: form.get('proxyKey') ?? '',
            proxySecret: form.get('proxySecret') ?? '',
            models: form.get('models') ?? '',
            reasoning: form.get('reasoning') === 'on',
            images: form.get('images') === 'on',
          }, await chatgpt.runtime(who.did), id)
          log(`${who.handle} is connecting a Modal endpoint`)
          return seeOther(res, welcome ? '/?connect=modal' : `${MODAL_PATH}${id ? `/${encodeURIComponent(id)}` : ''}`)
        } else if (action === 'custom-remove') {
          if (await customEndpoints.remove(who.did, form.get('id') ?? '', await chatgpt.runtime(who.did))) log(`${who.handle} removed one of their own model servers`)
          return seeOther(res, '/settings/models')
        } else throw invalid('unknown action')
        if (welcome) return seeOther(res, '/')
        return seeOther(res, next ? `/settings/models?next=${encodeURIComponent(next)}` : '/settings/models')
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the connection form.</p>'))
      // OpenRouter's page and its sign-in's way back share an address: the way back always carries a query.
      if (url.pathname === OPENROUTER_CALLBACK && (url.searchParams.has('code') || url.searchParams.has('state') || url.searchParams.has('error'))) {
        // Back from OpenRouter. Only a code with a matching state nonce and cookie turns into a key.
        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')
        const cookieState = cookie(req.headers.cookie, OPENROUTER_STATE_COOKIE)
        if (!code || code.length > 512) return keyView('openrouter', 400, 'OpenRouter didn’t connect. Try again.')
        try {
          await openrouter.finish(who.did, code, await chatgpt.runtime(who.did), state, cookieState)
        } catch (e) {
          if (e instanceof KeyError) return keyView('openrouter', 400, e.message)
          throw e
        }
        const clearState = `${OPENROUTER_STATE_COOKIE}=; Path=${OPENROUTER_CALLBACK}; Max-Age=0; HttpOnly; SameSite=Lax${isHttps ? '; Secure' : ''}`
        res.writeHead(303, { location: '/settings/models', 'set-cookie': clearState, 'cache-control': 'no-store' })
        return res.end()
      }
      if (!known) return writePage(req, res, simplePage(404, 'Not found', '<p><a href="/settings/models">Back to Model connections</a></p>'))
      // The welcome page's old Claude button.
      if (rest === '' && url.searchParams.get('open') === 'claude') return seeOther(res, '/settings/models/claude')
      // A key that's already connected has nothing to set up: its row has Remove.
      if (keyId) return keyById[keyId].status(who.did).status === 'connected' ? seeOther(res, '/settings/models') : keyView(keyId)
      if (modalForm) return modalView()
      if (rest !== '') return serverView()
      const back = await creditReturn(req, url, who.did)
      if (followCreditReturn(res, back)) return
      return await view(200, back.cookie)
    } catch (e: unknown) {
      // Deliberately do not expose OAuth provider responses or credentials, to the page or the log (failureText scrubs).
      const status = e instanceof XrpcHttpError ? e.status : 500
      const what = req.method === 'POST' ? 'a form' : 'the page'
      log(`${who.handle} /settings/models ${what} failed (${status}): ${failureText(e)}`)
      if (status >= 500) ops.event({ level: 'error', kind: 'other', subject: who.did, method: 'settings/models', message: `Model connections ${what} failed: ${failureText(e)}` })
      // A form from another address (an old tab, a different host name): nothing went wrong with the owner's keys.
      if (status === 403) return writePage(req, res, simplePage(403, 'Reload and try again', '<p>That form came from an older or different page, so nothing was changed. Your keys and connections are as they were.</p><p><a href="/settings/models">Open Model connections</a></p>'))
      return writePage(req, res, simplePage(status, 'Couldn’t save that', '<p>Something went wrong on our side, and nothing was changed. Your keys and connections are as they were.</p><p><a href="/settings/models">Back to Model connections</a></p>'))
    }
  }

  async function signupRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const openSignup = getEnv('LANGUID_OPEN_SIGNIN') === '1'
    const page = (p: Page) => writePage(req, res, p)
    if (!pdsAccountsOpen()) return page(simplePage(404, 'No sign-up', '<p>New accounts on Languid are closed. <a href="/">Sign in</a> with your own account.</p>'))
    if (!logins || !('origin' in signIn)) return page(simplePage(404, 'No sign-up', `<p>This service doesn't offer sign-up: ${esc('reason' in signIn ? signIn.reason : 'sign-in is off')}.</p>`))
    // A spent link opened again by the person who just used it (Back after a failed PDS sign-in, a
    // resubmitted form): signed in goes home, and a browser that made an account here gets its sign-in
    // step again. Anyone else is told the link is used up.
    const gone = () => {
      if (webSession(req.headers.cookie)) return seeOther(res, '/')
      const made = cookie(req.headers.cookie, SIGNED_UP_COOKIE)
      const handle = made && Object.values(reads.view().owners ?? {}).find((o) => o.handle === made)?.handle
      return page(handle ? signupDonePage(handle, (signIn as { origin: string }).origin) : signupGonePage())
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const retry = limit('pages', ip)
      if (retry) return tooMany(res, retry)
      const code = url.searchParams.get('code') ?? ''
      // Open sign-in: anyone may make an account here, no invite (Create an account on the landing).
      if (!code && openSignup) return page(signupPage('', await ownerDomain(), signIn.origin, { emailOn: !!comailConfig(), open: true }))
      const invite = findOwnerInvite(reads.view(), code)
      if (!invite) return gone()
      // A test sign-up comes filled in: a fresh handle and a password to copy for the sign-in step.
      const test = invite.invite.test ? { test: true, handle: `test-${crypto.randomBytes(4).toString('hex').slice(0, 6)}`, password: crypto.randomBytes(9).toString('base64url') } : {}
      return page(signupPage(code, await ownerDomain(), signIn.origin, { ...test, emailOn: !!comailConfig() }))
    }
    if (req.method !== 'POST') return page(notFoundPage(url.pathname))
    const retry = limit('signIn', ip)
    if (retry) return page(withRetry(simplePage(429, 'Slow down', `<p>Too many sign-up attempts from this address. Try again in ${retry} seconds.</p>`), retry))
    const form = new URLSearchParams(await readText(req, maxBody.register))
    const code = form.get('code') ?? ''
    const password = form.get('password') ?? ''
    if (!logins.sameOrigin(req.headers.origin)) return page(simplePage(403, 'Not from here', `<p>This sign-up didn't come from this service's own page.</p>`))
    const domain = await ownerDomain()
    const typed = (form.get('handle') ?? '').trim().toLowerCase().replace(/^@/, '')
    const label = typed.endsWith(domain) ? typed.slice(0, -domain.length) : typed
    const email = comailConfig() ? (form.get('email') ?? '').trim() : ''
    const again = (error: string, status = 400) => {
      // No account, so no DID: the invite stands in for the owner (src/funnel.ts).
      const invite = findOwnerInvite(reads.view(), code)
      if (invite && !invite.invite.test && reads.owner()) void funnel.record('sign-up-failed', signupOwner(invite.key), { handle: label.slice(0, 40), detail: scrub(error, 300) })
      return page(signupPage(code, domain, signIn.origin, { error, handle: label, status, test: invite?.invite.test, email, emailOn: !!comailConfig(), open: !code && openSignup }))
    }
    const open = !code && openSignup
    if (!open && !findOwnerInvite(reads.view(), code)) return gone()
    if (email && !validEmail(email)) return again("That doesn't look like an email address. Leave it blank to skip it.")
    if (!HANDLE_LABEL.test(label) || label.includes('--')) return again('Handles are 3 to 20 characters: a–z, 0–9, and hyphens in the middle.')
    if (password.length < MIN_PASSWORD) return again(`Passwords need at least ${MIN_PASSWORD} characters.`)
    const handle = `${label}${domain}`
    try {
      checkHandle(handle)
    } catch (e: unknown) {
      return again(sentence(errMsg(e, 'Invalid handle.')))
    }
    // Per handle, not global: the invite is taken and put back with no await between reading and saving
    // the state, so sign-ups on one link can run side by side (a room arrives at once).
    return withLock(`signup:${handle}`, async () => {
      // Take the invite first, so two submissions of one link can't both make accounts; put it back if this fails.
      const state = readState()
      const found = open ? undefined : findOwnerInvite(state, code)
      if (!open && !found) return gone()
      if (state.agents[label] || state.deletedAgents?.[label]) return again(`${handle} is taken.`, 409)
      if (found) {
        takeOwnerInvite(state, found.key)
        saveState(state)
      }
      let did: string
      try {
        did = (await createAccount(state.pds, handle, password)).did
      } catch (e: unknown) {
        if (found) {
          const back = readState()
          returnOwnerInvite(back, found.key, found.invite)
          saveState(back)
        }
        const message = errMsg(e, String(e))
        log(`sign-up as ${handle} failed: ${message}`)
        if (/handle/i.test(message) && /taken|exists|unavailable/i.test(message)) return again(`${handle} is taken.`, 409)
        if (/handle/i.test(message)) return again(sentence(message))
        return again("The PDS didn't make the account. Try again in a minute.", 502)
      }
      const after = readState()
      after.owners = {
        ...after.owners,
        // Without an invite, the same owner open sign-in makes, with the same starting credit.
        [did]: !found
          ? { handle, createdAt: new Date().toISOString(), budgetUsd: OPEN_SIGNIN_CREDIT_USD, spentUsd: 0, open: true }
          : {
              handle,
              createdAt: new Date().toISOString(),
              ...(found.invite.budgetUsd !== undefined ? { budgetUsd: found.invite.budgetUsd, spentUsd: 0 } : {}),
              ...(found.invite.model ? { model: found.invite.model } : {}),
              ...(found.invite.test ? { test: true } : {}),
              invite: inviteRef(found.key),
            },
      }
      if (found && found.invite.budgetUsd !== undefined) after.creditGrants = { ...after.creditGrants, [`invite:${did}`]: { did, usd: found.invite.budgetUsd, source: 'invite', at: new Date().toISOString() } }
      // Their account email, confirmed by a link: there's no page to type a code on mid-sign-up.
      const emailToken = email ? startEmailLink(after, did, email) : undefined
      saveState(after)
      log(`sign-up: ${handle} (${did})${!found ? ' (open)' : `${found.invite.test ? ' (test)' : ''}${found.invite.budgetUsd !== undefined ? `, budget $${found.invite.budgetUsd}` : ''}`}`)
      funnelStep('signed-up', did)
      if (emailToken) {
        const link = `${(signIn as { origin: string }).origin}/settings/email/confirm?t=${emailToken}`
        void sendAccountEmail(accountMailDeps, 'confirm', email, confirmLinkEmail(link)).then((r) => r.error && log(`sign-up: ${handle}'s confirm email not sent: ${r.error}`))
      }
      // Remembered for a day so this browser coming back to the spent link gets its sign-in step (gone()).
      const secure = (signIn as { origin: string }).origin.startsWith('https:')
      const made = `${SIGNED_UP_COOKIE}=${handle}; Path=/signup; Max-Age=86400; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
      const remember = (p: Page): Page => {
        const prior = p.headers['set-cookie']
        return { ...p, headers: { ...p.headers, 'set-cookie': [...(prior === undefined ? [] : Array.isArray(prior) ? prior : [prior]), made] } }
      }
      // Straight on to signing in at the PDS, rather than a page with one more button to press.
      try {
        return page(remember(await logins!.startWeb(handle, req.headers.origin, undefined, undefined, undefined, undefined, undefined, undefined, undefined, ip)))
      } catch (e: unknown) {
        log(`sign-in after sign-up as ${handle} didn't start: ${errMsg(e)}`)
        return page(remember(signupDonePage(handle, (signIn as { origin: string }).origin)))
      }
    })
  }

  return { clientErrorsRequest, navClickRequest, profileRequest, aboutRequest, modelConnectionsRequest, signupRequest }
}
