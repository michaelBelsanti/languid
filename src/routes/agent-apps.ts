// `/agents/<name>/apps`: the Apps tab, the apps on the account an agent operates (src/account-apps-page.ts), read through the
// agent's own session. Owner only. POST: `gate` sets one Read/Write/Delete gate (Bluesky writes go to the label page first),
// `label-bluesky` adds the bot self-label to the profile and then sets the gate, `undo` and `undo-run` reverse changes.
// `/agents/<name>/apps/bluesky-label` is the label's confirmation page.
import type http from 'node:http'
import type { PdsCall } from '../atproto/xrpc.ts'
import { tid } from '../atproto/tid.ts'
import { appOf, listApps, type AccountApp } from '../account-apps.ts'
import { accountAppsPage, blueskyLabelPage } from '../account-apps-page.ts'
import { isGate, isGatePattern, needsBlueskyLabel, setGate, withBotLabel, type AccountGates, type Gate, type GateAction } from '../account-gates.ts'
import { applyWrites, newestFirst, toUndo, undoChanges, type ChangeLog } from '../account-writes.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'
import { formPage } from './form-page.ts'

/** The account an agent operates, a call as its own session, and its gates and change log. */
export interface OperatedAccount {
  did: string
  handle: string
  call: PdsCall
  gates: () => AccountGates | undefined
  setGates: (g: AccountGates) => Promise<void>
  log: () => ChangeLog
}

export interface AgentAppsDeps {
  /** The agent's account, when `owner` owns it (throws otherwise). */
  account: (agent: string, owner: string) => Promise<OperatedAccount>
  /** How to read its apps (listApps; tests pass their own). */
  apps?: (call: PdsCall, did: string) => Promise<AccountApp[]>
}

const APPS_PATH = /^\/agents\/([^/]+)\/apps(\/bluesky-label)?\/?$/

/** The agent a path names, or '' when its name isn't valid percent-encoding. */
function agentName(path: string): string {
  try {
    return decodeURIComponent(APPS_PATH.exec(path)?.[1] ?? '')
  } catch {
    return ''
  }
}

class Refused extends Error {}

export function agentAppsRoutes(ctx: PageCtx, deps: AgentAppsDeps): Route[] {
  const { reads, signedInPage, writePage, zoneOf, log, seeOther, seeOtherWithNotice, takeNotice } = ctx
  const read = deps.apps ?? listApps

  async function appsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    // These routes run before the service swaps an agent's handle for its name, so the path may name either.
    const seg = agentName(url.pathname)
    const h = seg.replace(/^@/, '').toLowerCase()
    const known = seg ? (reads.agent(seg) ?? Object.values(reads.view().agents).find((a) => a.agent.handle.toLowerCase() === h)) : undefined
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const name = known.name
    const base = `/agents/${encodeURIComponent(known.agent.handle)}`
    if (req.method === 'GET' && url.pathname.replace(/\/$/, '') !== `${base}/apps${APPS_PATH.exec(url.pathname)?.[2] ?? ''}`) {
      res.writeHead(301, { location: `${base}/apps${APPS_PATH.exec(url.pathname)?.[2] ?? ''}${url.search}`, 'cache-control': 'no-store' })
      return res.end()
    }
    const appsPath = `${base}/apps`
    const labelPage = !!APPS_PATH.exec(url.pathname)?.[2]
    const zone = zoneOf(req)
    let account: OperatedAccount | undefined
    const acct = async () => (account ??= await deps.account(name, who.did))
    const back = (notice?: { text: string; error?: boolean }, open?: string) => {
      const q = open ? `&open=${encodeURIComponent(open)}` : ''
      return notice ? seeOtherWithNotice(res, who.did, appsPath, notice, q) : seeOther(res, open ? `${appsPath}?open=${encodeURIComponent(open)}` : appsPath)
    }
    const ownerEnv = async () => {
      const a = await acct()
      return { self: { did: a.did, handle: a.handle }, call: a.call, log: a.log(), run: `owner-${tid()}`, approval: 'owner' as const }
    }
    const saveGate = async (key: string, action: GateAction, gate: Gate | undefined) => {
      const a = await acct()
      await a.setGates(setGate(a.gates(), key, action, gate))
    }

    return formPage(ctx, req, res, {
      otherMethods: 'Use the controls on the page.',
      actions: {
        gate: async (form) => {
          const [key = '', act = '', value = ''] = (form.get('set') ?? '').split('|')
          if (!isGatePattern(key) || (act !== 'write' && act !== 'delete') || (value !== 'inherit' && !isGate(value))) throw new Refused('That setting is not valid.')
          const gate = value === 'inherit' ? undefined : value
          const a = await acct()
          if (needsBlueskyLabel(a.gates(), key, act, gate)) return seeOther(res, `${appsPath}/bluesky-label?${new URLSearchParams({ key, act, gate: gate ?? 'always' })}`)
          await saveGate(key, act, gate)
          return back(undefined, appOf(key.replace(/\.?\*$/, '')).id)
        },
        'label-bluesky': async (form) => {
          const key = form.get('key') ?? ''
          const act = form.get('act') ?? ''
          const gate = form.get('gate') ?? ''
          if (!isGatePattern(key) || (act !== 'write' && act !== 'delete') || !isGate(gate)) throw new Refused('That setting is not valid.')
          const a = await acct()
          // The label goes on the profile record as it is now, every other field kept; logged, so it can be undone.
          const profile = await a.call('com.atproto.repo.getRecord', { params: { repo: a.did, collection: 'app.bsky.actor.profile', rkey: 'self' } }).then(
            (r: { value?: Record<string, unknown> }) => r?.value,
            () => undefined,
          )
          const { $type: _t, ...value } = withBotLabel(profile)
          await applyWrites(await ownerEnv(), [{ action: profile ? 'update' : 'create', collection: 'app.bsky.actor.profile', rkey: 'self', value }], { mark: false })
          await a.setGates(setGate({ ...a.gates(), blueskyLabeled: true }, key, act, gate))
          return back({ text: 'Labelled as automated' }, appOf(key.replace(/\.?\*$/, '')).id)
        },
        undo: async (form) => {
          const a = await acct()
          const changes = toUndo(a.log().list(), { change: form.get('change') ?? '' })
          const out = await undoChanges(await ownerEnv(), changes)
          return back(out.error ? { text: out.error, error: true } : { text: 'Undone' })
        },
        'undo-run': async (form) => {
          const a = await acct()
          const changes = toUndo(a.log().list(), { run: form.get('run') ?? '' })
          const out = await undoChanges(await ownerEnv(), changes)
          return back(out.error ? { text: out.error, error: true } : { text: `Undid ${changes.length} changes` })
        },
      },
      otherwise: () => writePage(req, res, simplePage(400, 'Bad request', '<p>Use the controls on the page.</p>')),
      onError: (e) => {
        if (!(e instanceof Refused)) log(`apps for ${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
        return back({ text: e instanceof Refused ? e.message : e instanceof Error && /undo|already|nothing to undo|no change/.test(e.message) ? sentence(e.message) : 'That failed. Try again.', error: true })
      },
      render: async () => {
        if (labelPage) {
          const key = url.searchParams.get('key') ?? ''
          const act = url.searchParams.get('act') ?? ''
          const gate = url.searchParams.get('gate') ?? 'always'
          if (!isGatePattern(key) || (act !== 'write' && act !== 'delete') || !isGate(gate)) return writePage(req, res, notFoundPage(url.pathname))
          return writePage(req, res, blueskyLabelPage({ agent: name, key, action: act, gate }))
        }
        const consume = req.method === 'GET'
        const done = takeNotice(who.did, appsPath, 'done', url.searchParams.get('done'), consume)
        const error = takeNotice(who.did, appsPath, 'error', url.searchParams.get('error'), consume)
        const toast = error ? { done: { text: error, error: true } } : done ? { done: { text: done } } : {}
        const open = url.searchParams.get('open') ?? undefined
        let a: OperatedAccount
        try {
          a = await acct()
        } catch (e: unknown) {
          log(`apps for ${name}: ${e instanceof Error ? e.message : String(e)}`)
          return writePage(req, res, accountAppsPage({ agent: name, did: known.agent.did, apps: [], error: "Couldn't read this account's apps.", zone, ...toast }))
        }
        const common = { agent: name, did: a.did, gates: a.gates(), changes: newestFirst(a.log().list()), zone, ...(open ? { open } : {}), ...toast }
        try {
          return writePage(req, res, accountAppsPage({ ...common, apps: await read(a.call, a.did) }))
        } catch (e: unknown) {
          log(`apps for ${name}: ${e instanceof Error ? e.message : String(e)}`)
          return writePage(req, res, accountAppsPage({ ...common, apps: [], error: "Couldn't read this account's apps." }))
        }
      },
    })
  }

  return [{ match: (url) => APPS_PATH.test(url.pathname), handle: appsRequest }]
}

/** An error message as a sentence: capitalised, with a full stop. */
const sentence = (s: string) => {
  const t = s.trim().replace(/[.]+$/, '')
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}.`
}
