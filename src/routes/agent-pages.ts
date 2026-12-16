// Agent web pages: /agents/<name>/{threads,activity,routines,memory,records,evals}.

import http from 'node:http'
import { casePage, evalsPage, type EvalRunRow } from '../eval-page.ts'
import type { Actor } from '../atproto/space.ts'
import { sourceName } from '../import/types.ts'
import { NSID, type ApprovalRequest, type Machine } from '../records.ts'
import { displayNameOf, } from '../state.ts'
import { correctionPrompt, memoryPage } from '../memory-page.ts'
import { UNITS, validZone, zonedToIso } from '../schedules-page.ts'
import { formProblem, listWhen, machinePage, machinesPage, nextScheduledRun, type MachineRun } from '../machines-page.ts'
import { ACTIVITY_PAGE_SIZE, activityPage, matches, parseFilter } from '../activity-page.ts'
import { backlinksOf, collectionPage, navHref, recordPage, recordsIndexPage, refTarget, repoOf, repoPage, uriHref, type Listing, type Members, type RecordRow, type RepoRef, type Where } from '../records-page.ts'
import { SpaceRepo, type SpaceRecord } from '../atproto/space.ts'
import { guardedFetch, resolveRepo, xrpcUrl } from '../atproto/identity.ts'
import { decisionName, decisionUsable, isDecisionModel, } from '../decision-judge.ts'
import { agentBase, esc, notFoundPage, sentence, simplePage, } from '../web.ts'
import { budgetRefusal, } from '../owners.ts'
import { AGENT_OWN, CHANGE_OPTIONS, isMemoryMachine, suggestedMachine, } from '../machines.ts'
import { machineUsage, } from '../usage.ts'
import { runTotals, } from '../runs.ts'
import { tid } from '../atproto/tid.ts'
import { gradingOnly } from '../grading.ts'
import { threadsPage } from '../threads-page.ts'
import { XrpcHttpError } from '../xrpc-error.ts'
import type { PageCtx } from './ctx.ts'
import { isSpaceUri } from '../space-uri.ts'

import type { Api, Model, Models } from '@earendil-works/pi-ai'
import type { Harness } from '../harness.ts'
import type { Run } from '../server.ts'
import { dropped } from '../dropped.ts'

export interface AgentMachineView extends SpaceRecord<Machine> {
  runsToday: number
  last?: MachineRun
  runs: MachineRun[]
}

/** What the grader editor asks the service (src/grader-editor.ts). */
export interface GraderEditorDeps {
  judgeName: (h: Harness) => string
  /** Each grader's live record by URI: pass, fail and not applicable over the last 30 days. */
  stats: (h: Harness) => Promise<Map<string, import('../grader-editor.ts').GraderStat>>
  /** The agent's latest replies, newest first. */
  replies: (h: Harness, n: number) => Promise<import('../grader-editor.ts').RecentReply[]>
  /** A grader as drafted, judged on recent replies in two choice orders; nothing written. */
  tryLine: (h: Harness, g: import('../graders.ts').Grader) => Promise<import('../grader-editor.ts').TryRow[] | { error: string }>
  /** Check: Jev's hints per line. */
  check: (h: Harness, lines: import('../grader-help.ts').DraftLine[]) => Promise<import('../grader-help.ts').Hint[][] | { error: string }>
  /** Split: the house model's parts for a bundled line. */
  split: (h: Harness, text: string) => Promise<string[]>
}

export interface AgentPagesDeps {
  isHttps: boolean
  store: (agent: unknown, owner: string | null) => Promise<Harness>
  withLock: <T>(agent: string, fn: () => Promise<T>) => Promise<T>
  ownerActor: (did: string) => Promise<Actor>
  ownerModels: (did: string) => Promise<Models>
  keepRunnable: (h: Harness, did: string) => Promise<readonly Model<Api>[]>
  ownerFunded: (did: string, model: { provider: string }) => boolean
  startRun: (caller: { did: string; handle?: string; via: 'session' }, input: { agent: string; prompt: string; thread: string; via: 'memory' }, approval: 'deny') => Promise<{ run: string }>
  runs: { get(id: string): Run | undefined }
  machinesOf: (h: Harness) => Promise<AgentMachineView[]>
  createMachine: (h: Harness, input: Record<string, unknown>, owner: string) => Promise<{ machine: SpaceRecord<Machine> | null }>
  updateMachine: (h: Harness, rkey: unknown, input: Record<string, unknown>, owner: string) => Promise<{ machine: SpaceRecord<Machine> }>
  deleteMachine: (h: Harness, rkey: unknown) => Promise<unknown>
  syncHook: (agent: string, rkey: string, trigger: Machine['trigger'] | undefined, fresh?: boolean) => void
  hookUrlOf: (agent: string, rkey: string) => string | undefined
  pendingRequests: (h: Harness, thread?: string) => SpaceRecord<ApprovalRequest>[]
  invalidateWatch: (agentName: string, collection: string) => void
  gradingView: (h: Harness, graders: import('../graders.ts').GraderRec[], o?: { shown?: boolean }) => Promise<import('../eval-page.ts').GradingView>
  setGrading: (h: Harness, on: boolean) => Promise<unknown>
  /** Split the agent's cases into graders for good, once (src/graders.ts migrateRepo). */
  migrateGraders: (h: Harness, o?: { force?: boolean }) => Promise<unknown>
  /** Grade a thread's latest reply again, now (after the owner turns graders on from the chat). */
  regradeLatest: (h: Harness, thread: string) => boolean
  /** Shorthand titles for graders without one (Languid's house model). */
  titlesMade: (h: Harness) => Promise<number>
  /** The grader editor's service side (server.ts graderEditor). */
  graderEditor: GraderEditorDeps
  /** Where the owner signs in again so graders can be saved, when their sign-in can't yet. */
  graderSignInUrl: (h: Harness) => string | undefined
  startDurableEval: (h: Harness, ownerDid: string, owner: Actor, evals: typeof import('../evals.ts'), list: import('../evals.ts').CaseRef[], opts: { trials: number; model?: string; judge?: string; gate?: boolean }) => Promise<string>
  askedSleep: (p: { name: string; owner: string; hours: number; maxUsd: number; pass: string }) => Promise<unknown>
  sleepFailures: Map<string, string>
  sleepRunning: Map<string, string>
  sleepFailedFor: Map<string, string>
  jobFailed: (what: string, agent: string, e: unknown) => void
}

const asErr = (e: unknown) => (e && typeof e === 'object' ? (e as { message?: string; stack?: string; error?: string }) : undefined)
const errMsg = (e: unknown, fallback = 'That failed. Try again.') => asErr(e)?.message ?? fallback

export function agentPagesHandlers(ctx: PageCtx, deps: AgentPagesDeps) {
  const { reads, log, logins, signedInPage, limit, tooMany, readText, maxBody, writePage, seeOther, issueNotice, takeNotice, seeOtherWithNotice } = ctx
  const {
    isHttps, store, withLock, ownerActor, ownerModels, keepRunnable, ownerFunded, startRun, runs,
    machinesOf, createMachine, updateMachine, deleteMachine, syncHook, hookUrlOf,
    pendingRequests, invalidateWatch, gradingView, migrateGraders, regradeLatest, titlesMade, graderEditor, graderSignInUrl, setGrading, startDurableEval,
    askedSleep, sleepFailures, sleepRunning, sleepFailedFor, jobFailed,
  } = deps

  async function threadsListRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const h = await store(name, who.did)
    const path = `${agentBase(name)}/threads`
    if (req.method === 'POST') {
      // Restore: an archived thread back to Active, from its row in Archived.
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 64 * 1024))
      const th = form.get('thread') ?? ''
      const t = h.threads.find((x) => x.rkey === th)
      if (form.get('action') !== 'restore' || !t) return seeOtherWithNotice(res, who.did, path, { text: 'No such thread.', error: true }, '&show=archived')
      if (t.value.archivedAt) await withLock(h.entry.name, () => h.setThreadArchived(th, false))
      log(`${who.handle} restored ${name}'s thread ${th} from the threads list`)
      const title = h.threadList().find((x) => x.rkey === th)?.name ?? 'the thread'
      return seeOtherWithNotice(res, who.did, path, { text: `Restored “${title}”` }, '&show=archived')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), consume)
    const notice = error ? { text: error, error: true } : done ? { text: done } : undefined
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 200)
    const archived = url.searchParams.get('show') === 'archived'
    const threads = q
      ? (await h.searchAllThreads(q, 500)).filter((t) => !archived || t.archived)
      : archived
        ? h.threadList({ archived: true }).filter((t) => t.archived)
        : h.threadList()
    // Imported threads carry their tool (src/import/): a tag on each, and a filter when there are any.
    const from = new Map(h.threads.flatMap((t) => (t.value.imported?.source ? [[t.rkey, t.value.imported.source] as const] : [])))
    const ids = [...new Set(from.values())].sort()
    const source = url.searchParams.get('source') ?? ''
    const shown = threads.filter((t) => !source || from.get(t.rkey) === source).map((t) => (from.has(t.rkey) ? { ...t, source: sourceName(from.get(t.rkey)!) } : t))
    return writePage(req, res, threadsPage({ agent: name, threads: shown, q, archived, ...(notice ? { notice } : {}), ...((ids as string[]).includes(source) ? { source } : {}), sources: ids.map((id) => ({ id, name: sourceName(id) })) }))
  }

  /** `/agents/<name>/activity`: the Activity tab, the agent's runs from its ai.languid.run records. */
  async function activityRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows.</p>'))
    const cookieZone = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    let zone = 'UTC'
    try { if (cookieZone && validZone(decodeURIComponent(cookieZone))) zone = decodeURIComponent(cookieZone) } catch (e) { dropped('Invalid tz cookie: keep UTC', e) }
    const h = await store(name, who.did)
    const all = h.runRecords()
    const filter = parseFilter(url.searchParams.get('show'))
    const before = url.searchParams.get('before') ?? ''
    const shown = all.filter((r) => (!before || r.rkey < before) && matches(r.value, filter))
    const runs = shown.slice(0, ACTIVITY_PAGE_SIZE)
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
    const month = runTotals(all.filter((r) => r.value.startedAt >= since).map((r) => r.value))
    const modelName = (model: string) => {
      const slash = model.indexOf('/')
      try {
        return (slash > 0 && h.models.getModel(model.slice(0, slash) as never, model.slice(slash + 1))?.name) || model.slice(slash + 1) || model
      } catch {
        return model.slice(slash + 1) || model
      }
    }
    return writePage(req, res, activityPage({
      agent: name,
      handle: h.entry.agent.handle,
      runs,
      filter,
      ...(shown.length > runs.length ? { older: runs.at(-1)!.rkey } : {}),
      month,
      // The name the sidebar shows; a placeholder title ("run 2026-11-26T20:55") is no name at all.
      threads: (() => {
        const names = new Map(h.threadList({ runs: true, archived: true }).map((t) => [t.rkey, t.name]))
        return new Map(h.threads.flatMap((t) => {
          const name = names.get(t.rkey) ?? t.value.title
          return /^(run|thread|chat) \d{4}-\d\d-\d\dT/.test(name) ? [] : [[t.rkey, name] as [string, string]]
        }))
      })(),
      machines: new Map(h.recordsOf<Machine>(NSID.machine).map((m) => [m.rkey, m.value.name])),
      modelName,
      zone,
    }))
  }

  /** `/agents/<name>/routines` and `/agents/<name>/routines/<rkey>`: the Routines page, and one routine. */
  async function machinesRequest(name: string, rkey: string | undefined, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const list = `${agentBase(name)}/routines`
    const path = rkey ? `${list}/${encodeURIComponent(rkey)}` : list
    const cookieZone = /(?:^|;\s*)languid_tz=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    let zone = 'UTC'
    let zoneKnown = false
    try { if (cookieZone && validZone(decodeURIComponent(cookieZone))) (zone = decodeURIComponent(cookieZone)), (zoneKnown = true) } catch (e) { dropped('Invalid tz cookie: keep UTC', e) }
    const back = (notice: { text: string; error?: boolean }, to = path, anchor?: string, headers: Record<string, string> = {}) => {
      issueNotice(who.did, to, notice.error ? 'error' : 'done', notice.text)
      const q = new URLSearchParams(notice.error ? { error: notice.text } : { done: notice.text })
      // A problem with New routine goes back to New routine.
      if (anchor === 'new' && !rkey) q.set('new', '')
      res.writeHead(303, { location: `${to}?${q}${anchor ? `#${anchor}` : ''}`, 'cache-control': 'no-store', ...headers })
      res.end()
    }
    const h = await store(name, who.did)
    /** What both pages need: the Machines with their runs, waiting answers and cost, and the form's choices. */
    const viewOf = async (notice: { notice?: { text: string; error?: boolean } }) => {
      const machines = await machinesOf(h)
      const spent = machineUsage(reads.view(), who.did, name, 30)
      // Runs waiting on the owner's answer in the Inbox, per Machine.
      const waiting = new Map<string, number>()
      for (const r of pendingRequests(h)) if (r.value.machine && !r.value.elicitation) waiting.set(r.value.machine.uri, (waiting.get(r.value.machine.uri) ?? 0) + 1)
      const summary = (m: (typeof machines)[number]) => ({ ...m, waiting: waiting.get(m.uri) ?? 0, ...(spent.has(m.rkey) ? { charged: spent.get(m.rkey)!.charged } : {}) })
      const models = (await keepRunnable(h, who.did)).map((m) => ({ value: `${m.provider}/${m.id}`, label: m.name ?? `${m.provider}/${m.id}` }))
      let agentModel = h.config.model
      try {
        agentModel = h.models.getModel(h.config.provider as never, h.config.model)?.name || agentModel
      } catch (e) {
        dropped('Unknown model alias: fall back to configured id', e)
      }
      // The ops agent's form also offers its ops space and shared feedback under When something changes.
      const common = { agent: name, handle: h.entry.agent.handle, agentModel, models, zone, zoneKnown, now: Date.now(), ...(h.feedback?.inbox ? { maintainer: true } : {}), ...notice }
      /** One routine's page. */
      const one = (m: (typeof machines)[number], extra: { confirm?: boolean; draft?: Partial<Machine>; formError?: string } = {}) => {
        const hookUrl = m.value.trigger?.type === 'webhook' ? hookUrlOf(name, m.rkey) : undefined
        return machinePage({ ...common, machine: summary(m), runs: m.runs, ...(hookUrl ? { hookUrl } : {}), ...extra })
      }
      return { machines, summary, common, one }
    }
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 64 * 1024))
      const action = form.get('action') ?? ''
      /** The agent's Machines as last read. */
      const machinesNow = () => h.recordsOf<Machine>(NSID.machine)
      const wantsJson = /application\/json/.test(req.headers.accept ?? '')
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      try {
        if (action === 'save') {
          const when = form.get('when')
          let trigger: Machine['trigger'] | undefined
          let tz: Record<string, string> = {}
          const old = rkey ? machinesNow().find((x) => x.rkey === rkey)?.value : undefined
          const change = CHANGE_OPTIONS.find((o) => o.key === form.get('change') && (!o.maintainer || !!h.feedback?.inbox))
          /** What the owner typed, for the form shown again when it doesn't save. */
          const typed = (): Partial<Machine> => {
            const model = form.get('model') ?? ''
            const slash = model.indexOf('/')
            return {
              ...(old ?? {}),
              name: form.get('name') ?? '',
              goal: form.get('goal') ?? '',
              trigger: trigger === undefined ? (when === 'change' ? change?.trigger : old?.trigger) : (trigger ?? undefined),
              model: model && slash > 0 ? { provider: model.slice(0, slash), id: model.slice(slash + 1) } : undefined,
              ...(old ? {} : { enabled: form.has('enabled') }),
            }
          }
          // The form comes back with what was typed and why it didn't save, beside its button.
          const failed = async (text: string) => {
            const err = { text, error: true }
            const { machines, summary, common, one } = await viewOf({ notice: err })
            const m = rkey ? machines.find((x) => x.rkey === rkey) : undefined
            if (rkey && !m) return back(err, list, 'list')
            const p = m ? one(m, { draft: typed(), formError: text }) : machinesPage({ ...common, machines: machines.map(summary), template: typed(), creating: true, formError: text })
            return writePage(req, res, { ...p, status: 400 })
          }
          // Kept as it is: a trigger the form can't make (memory after conversations, a job, a filter set over XRPC).
          if (when === 'keep' && rkey) trigger = undefined
          else if (when === 'change') {
            if (!change) return failed('Pick what changes.')
            trigger = change.trigger
          } else if (when === 'webhook') trigger = { type: 'webhook' }
          else if (when === 'network') {
            const from = (form.get('from') ?? '').split(/[\s,]+/).map((x) => x.trim().replace(/^@/, '')).filter(Boolean)
            // Handles go to the service as typed; createMachine finds their DIDs and says which it can't.
            trigger = { type: 'networkRecord', collection: (form.get('collection') ?? '').trim(), ...(from.length ? { from } : {}), ...(form.get('naming') === 'mentions' ? { mentions: true as const } : {}) }
            if (!trigger.collection) return failed('Name the record type, like town.delve.feed.post.')
          }
          else if (when === 'schedule') {
            const picked = form.get('zone') ?? ''
            const repeat = form.get('repeat') === 'every'
            const unit = form.get('unit') ?? ''
            const k = Number(form.get('every'))
            const every = repeat && Object.hasOwn(UNITS, unit) && Number.isSafeInteger(k) && k >= 1 ? { intervalSeconds: k * UNITS[unit as keyof typeof UNITS] } : {}
            // The form sends a date and a time; older forms and scripts send them as one datetime-local `at`.
            const at = form.get('at') ?? `${form.get('date') ?? ''}T${form.get('time') ?? ''}`
            const startsAt = validZone(picked) ? zonedToIso(at, picked) : undefined
            // Shown again as typed when something here is off.
            trigger = { type: 'schedule', startsAt: startsAt ?? new Date().toISOString(), ...every }
            if (!validZone(picked)) return failed('Pick a time zone.')
            if (!startsAt) return failed('Pick a start date and time.')
            if (repeat && !every.intervalSeconds) return failed('Repeat every whole number of minutes, hours, days or weeks.')
            trigger = { type: 'schedule', startsAt, ...(repeat ? { intervalSeconds: k * UNITS[unit as keyof typeof UNITS] } : {}) }
            tz = { 'set-cookie': `languid_tz=${encodeURIComponent(picked)}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${isHttps ? '; Secure' : ''}` }
          } else return failed('Pick when it runs.')
          const model = form.get('model') ?? ''
          const slash = model.indexOf('/')
          const input = {
            name: form.get('name') ?? '',
            goal: form.get('goal') ?? '',
            ...(trigger === undefined ? {} : { trigger }),
            model: model && slash > 0 ? { provider: model.slice(0, slash), id: model.slice(slash + 1) } : null,
          }
          try {
            if (rkey) {
              // What it may do stays as it is: the form has no permissions.
              await updateMachine(h, rkey, input, who.did)
              log(`${who.handle} changed ${name}'s routine ${rkey}`)
              return back({ text: 'Saved.' }, path, undefined, tz)
            }
            // A new one may do what the agent may (AGENT_OWN), like any run of the agent's.
            const made = await createMachine(h, { ...input, permissions: AGENT_OWN, enabled: form.has('enabled') }, who.did)
            log(`${who.handle} added a routine for ${name}`)
            // One started by a link opens on its own page, where the link is to copy.
            if (made.machine && trigger?.type === 'webhook') return back({ text: 'Added. Copy its link below.' }, `${list}/${encodeURIComponent(made.machine.rkey)}`, undefined, tz)
            return back({ text: 'Added.' }, list, made.machine ? `m-${encodeURIComponent(made.machine.rkey)}` : 'list', tz)
          } catch (e) {
            if (!(e instanceof XrpcHttpError)) throw e
            return failed(sentence(formProblem(e.message)))
          }
        }
        if ((action === 'on' || action === 'off') && rkey) {
          const { machine } = await updateMachine(h, rkey, { enabled: action === 'on' }, who.did)
          log(`${who.handle} turned ${action} ${name}'s routine ${rkey}`)
          // The switch's background save (FORMS_JS): what the row shows now, and no page to load.
          if (wantsJson) {
            const next = machine.value.enabled === true ? nextScheduledRun(machine.value.trigger, Date.now()) : undefined
            return json(200, { enabled: machine.value.enabled === true, meta: machine.value.enabled !== true ? 'Off' : next !== undefined ? `Next run ${listWhen(next, zone, zoneKnown, Date.now())}` : null })
          }
          return back({ text: action === 'on' ? 'On.' : 'Off.' }, form.get('back') === 'machine' ? path : list, form.get('back') === 'machine' ? undefined : `m-${encodeURIComponent(rkey)}`)
        }
        if (action === 'new-link' && rkey) {
          const m = machinesNow().find((x) => x.rkey === rkey)
          if (!m || m.value.trigger?.type !== 'webhook') return back({ text: 'This routine isn’t started by a link.', error: true })
          syncHook(name, rkey, m.value.trigger, true)
          log(`${who.handle} made a new link for ${name}'s routine ${rkey}`)
          return back({ text: 'New link made. The old one no longer works.' })
        }
        if (action === 'delete' && rkey) {
          await deleteMachine(h, rkey)
          log(`${who.handle} deleted ${name}'s routine ${rkey}`)
          return back({ text: 'Deleted.' }, list, 'list')
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: unknown) {
        if (!(e instanceof XrpcHttpError)) log(`routines ${action} for ${name} failed: ${asErr(e)?.stack ?? e}`)
        if (wantsJson) return json(e instanceof XrpcHttpError ? e.status : 500, { error: sentence(errMsg(e, 'That didn’t save. Try again.')) })
        return back({ text: sentence(errMsg(e)), error: true }, path, rkey ? (action === 'save' ? 'edit' : undefined) : 'new')
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, url.pathname, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const notice = error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}
    const { machines, summary, common, one } = await viewOf(notice)
    if (rkey) {
      const m = machines.find((x) => x.rkey === rkey)
      if (!m) return writePage(req, res, notFoundPage(url.pathname))
      return writePage(req, res, one(m, url.searchParams.get('delete') ? { confirm: true } : {}))
    }
    const rawStart = url.searchParams.get('start')
    // A routine Home suggested: its name, message and schedule fill in New routine.
    if (rawStart === 'suggested') {
      const q = url.searchParams
      const template = suggestedMachine({ name: q.get('name') ?? '', goal: q.get('goal') ?? '', every: q.get('every') ?? '', hour: q.get('hour'), weekday: q.get('weekday') }, zone, Date.now())
      return writePage(req, res, machinesPage({ ...common, machines: machines.map(summary), template, creating: true }))
    }
    // New routine is a page of its own (?new; older ?start= template links land there too); the page itself is the list.
    const creating = url.searchParams.has('new') || rawStart !== null
    return writePage(req, res, machinesPage({ ...common, machines: machines.map(summary), creating }))
  }

  /** Resolves with the run once it has ended (or is gone), checking once a second. */
  const runEnded = (id: string) =>
    new Promise<Run | undefined>((resolve) => {
      const check = () => {
        const r = runs.get(id)
        if (!r || r.status !== 'running') return resolve(r)
        setTimeout(check, 1000)
      }
      check()
    })
  const runReply = (r: Run | undefined) =>
    (r?.events ?? [])
      .flatMap((e) => (e.type === 'text' ? [e.text] : []))
      .join('\n\n')
      .trim()

  /** `/agents/<name>/memory`: the agent's blocks, to read, to pin or unpin, and to correct. */
  async function memoryRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const path = `${agentBase(name)}/memory`
    const back = (notice: { text: string; error?: boolean }, label?: string) => {
      seeOtherWithNotice(res, who.did, path, notice, label ? `#block-${encodeURIComponent(label)}` : '')
    }
    const h = await store(name, who.did)
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, 512 * 1024))
      const action = form.get('action') ?? ''
      try {
        if (action === 'pin') {
          const label = form.get('label') ?? ''
          const pinned = form.get('pinned') === 'on'
          if (!h.blocks.has(label)) return back({ text: `There's no block named ${label}.`, error: true })
          await withLock(h.entry.name, () => h.exclusive(() => h.pinBlock(label, pinned, { by: who.did, via: 'web' })))
          log(`${who.handle} ${pinned ? 'pinned' : 'unpinned'} ${name}'s block ${label}`)
          return back({ text: pinned ? `Pinned ${label}: it sees it in full every turn.` : `Unpinned ${label}: it reads it when it needs it.` }, label)
        }
        if (action === 'edit') {
          // The owner's own edit: written as them, with the text before kept as a revision (via web).
          const label = form.get('label') ?? ''
          const text = (form.get('text') ?? '').replace(/\r\n/g, '\n')
          const rec = h.fileByLabel(label)
          if (!rec) return back({ text: `There's no file named ${label}.`, error: true })
          if (rec.value.readOnly) return back({ text: `${name} can't change ${label}: it's read-only.`, error: true }, label)
          if (text !== (rec.value.text ?? '')) await withLock(h.entry.name, () => h.exclusive(() => h.rewriteBlock(label, text, { by: who.did, via: 'web' })))
          log(`${who.handle} edited ${name}'s file ${rec.value.path}`)
          return back({ text: `Saved ${rec.value.path}.` }, label)
        }
        if (action === 'correct') {
          // The owner's correction goes to the agent in a thread of its own that is never listed and
          // is deleted once the run ends. The page (memory.js) follows the run; without scripts, this
          // waits for it a while and then shows the block.
          const json = /application\/json/.test(req.headers.accept ?? '')
          const label = form.get('label') ?? ''
          const correction = (form.get('correction') ?? '').trim()
          const selection = (form.get('selection') ?? '').trim()
          const block = h.blocks.get(label)?.value
          const refuse = (text: string) => {
            if (!json) return back({ text, error: true }, label)
            res.writeHead(400, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ error: 'InvalidRequest', message: text }))
          }
          if (!block) return refuse(`There's no block named ${label}.`)
          if (block.readOnly) return refuse(`${name} can't change ${label}: it's read-only.`)
          if (!correction) return refuse('Say what should change.')
          if (correction.length > 4000 || selection.length > 8000) return refuse('That correction is too long.')
          const retry = limit('model', who.did)
          if (retry) return tooMany(res, retry)
          const th = await withLock(h.entry.name, () => h.newThread(`Memory correction: ${label}`, { ephemeral: true }))
          const drop = () =>
            withLock(h.entry.name, () => h.deleteThread(th.rkey)).catch((e: unknown) => log(`deleting ${name}'s correction thread ${th.rkey} failed: ${errMsg(e, String(e))}`))
          let started
          try {
            started = await startRun(
              { did: who.did, handle: who.handle, via: 'session' },
              { agent: name, prompt: correctionPrompt(label, selection, correction), thread: th.rkey, via: 'memory' },
              'deny',
            )
          } catch (e) {
            await drop()
            throw e
          }
          log(`${who.handle} sent ${name} a correction to ${label} (run ${started.run})`)
          const ended = runEnded(started.run).then(async (r) => {
            await drop()
            return r
          })
          if (json) {
            res.writeHead(200, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
            return res.end(JSON.stringify({ run: started.run, label }))
          }
          const r = await Promise.race([ended, new Promise<'waiting'>((ok) => setTimeout(() => ok('waiting'), 45_000))])
          if (r === 'waiting') return back({ text: `${name} is still working on it. Reload in a minute to see ${label}.` }, label)
          if (r?.status === 'error') return back({ text: sentence(r.error ?? 'The correction failed.'), error: true }, label)
          return back({ text: runReply(r).slice(0, 600) || `${name} updated ${label}.` }, label)
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: unknown) {
        if (!(e instanceof XrpcHttpError)) log(`memory ${action} for ${name} failed: ${asErr(e)?.stack ?? e}`)
        return back({ text: sentence(errMsg(e)), error: true })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'), consume)
    return writePage(
      req,
      res,
      memoryPage({
        agent: name,
        handle: h.entry.agent.handle,
        blocks: [...h.blocks.values()].map((b) => b.value),
        memoryAfter: (await machinesOf(h).catch(() => [])).some((m) => isMemoryMachine(m.value) && m.value.enabled),
        ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      }),
    )
  }

  /** Each member's records in an agent's space, listed whole and kept briefly: the navigator reads them a lot. */
  const spaceListings = new Map<string, { at: number; rows: Promise<RecordRow[]> }>()
  function spaceRows(name: string, actor: () => Promise<Actor>, space: string, repo: string): Promise<RecordRow[]> {
    const key = `${name}\n${repo}`
    const hit = spaceListings.get(key)
    if (hit && Date.now() - hit.at < 20_000) return hit.rows
    const rows = actor().then((a) => new SpaceRepo(a, space, repo).list()).then((rs) => rs.map((r) => ({ collection: r.collection, rkey: r.rkey, cid: r.cid, value: r.value })))
    rows.catch(() => spaceListings.delete(key))
    const entry = { at: Date.now(), rows }
    spaceListings.set(key, entry)
    // Each entry is a whole space's records: let it go when it goes stale, not when 20 newer keys push it out.
    setTimeout(() => spaceListings.get(key) === entry && spaceListings.delete(key), 20_000).unref()
    if (spaceListings.size > 20) spaceListings.delete(spaceListings.keys().next().value!)
    return rows
  }

  /**
   * `/agents/<name>/records[/<space|repo>/<did>[/<collection>[/<rkey>]]]`: a navigator over the
   * agent's records, in its space (each member's repo, read as that member) and in both public repos.
   */
  async function recordsRequest(name: string, rest: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only reads.</p>'))
    const h = await store(name, who.did)
    let owner: Promise<Actor> | undefined
    const pds = reads.pds()
    const m: Members = {
      agent: name,
      space: h.entry.space,
      agentRepo: { did: h.session.did, handle: h.entry.agent.handle },
      ownerRepo: { did: who.did, handle: who.handle },
    }
    const b = { agent: name, handle: h.entry.agent.handle }
    const actorOf = async (r: RepoRef): Promise<Actor> => (r.role === 'agent' ? h.session : await (owner ??= ownerActor(who.did)))
    const rowsOf = (r: RepoRef) => spaceRows(name, () => actorOf(r), m.space, r.did)
    // A self agent is its owner: one repo, listed once.
    const members = (where: Where) => (m.agentRepo.did === m.ownerRepo.did ? [repoOf(m, where, m.agentRepo.did)!] : [repoOf(m, where, m.agentRepo.did)!, repoOf(m, where, m.ownerRepo.did)!])
    const listing = async (): Promise<Listing> => Promise.all(members('space').map(async (repo) => ({ repo, rows: await rowsOf(repo).catch(() => []) })))
    const publicCall = async (nsid: string, params: Record<string, unknown>) => {
      const at = await resolveRepo(String(params.repo), pds)
      return guardedFetch(xrpcUrl(at.pds, nsid, { ...params, repo: at.did }), [new URL(pds).origin])
    }
    const counts = (rows: RecordRow[]) => {
      const c = new Map<string, number>()
      for (const r of rows) c.set(r.collection, (c.get(r.collection) ?? 0) + 1)
      return [...c].sort(([a], [z]) => a.localeCompare(z)).map(([nsid, count]) => ({ nsid, count }))
    }
    const collectionsOf = async (r: RepoRef): Promise<{ nsid: string; count?: number }[]> =>
      r.where === 'space' ? counts(await rowsOf(r)) : ((await publicCall('com.atproto.repo.describeRepo', { repo: r.did })).collections ?? []).map((nsid: string) => ({ nsid }))
    const failed = (e: unknown) => sentence(errMsg(e, 'That failed.'))

    try {
      if (!rest) {
        const jump = url.searchParams.get('uri')
        if (jump !== null) {
          const href = uriHref(m, jump)
          if (href) {
            return seeOther(res, href)
          }
        }
        const repos = await Promise.all(
          [...members('space'), ...members('repo')].map(async (repo) => {
            try {
              return { repo, collections: await collectionsOf(repo) }
            } catch (e: unknown) {
              return { repo, collections: [], error: failed(e) }
            }
          }),
        )
        return writePage(req, res, recordsIndexPage({ ...b, repos, ...(jump !== null ? { notice: { text: `${jump.trim() || 'That'} isn't one of ${name}'s records.`, error: true } } : {}) }))
      }
      const parts = rest.split('/').map((p) => decodeURIComponent(p))
      const [where, did, collection, rkey] = parts
      const repo = (where === 'space' || where === 'repo') && parts.length <= 4 ? repoOf(m, where, did) : undefined
      if (!repo) return writePage(req, res, notFoundPage(url.pathname))
      if (!collection) return writePage(req, res, repoPage({ ...b, repo, collections: await collectionsOf(repo) }))
      const PAGE = 100
      if (!rkey) {
        if (repo.where === 'space') {
          const all = (await rowsOf(repo)).filter((r) => r.collection === collection).reverse()
          const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0))
          const q = (o: number) => (o > 0 ? `?offset=${o}` : '')
          return writePage(
            req,
            res,
            collectionPage({
              ...b,
              repo,
              collection,
              records: all.slice(offset, offset + PAGE),
              total: all.length,
              ...(offset + PAGE < all.length ? { next: q(offset + PAGE) } : {}),
              ...(offset > 0 ? { prev: q(Math.max(0, offset - PAGE)) } : {}),
            }),
          )
        }
        const cursor = url.searchParams.get('cursor') ?? undefined
        const page = await publicCall('com.atproto.repo.listRecords', { repo: repo.did, collection, limit: PAGE, cursor })
        const records: RecordRow[] = (page.records ?? []).map((r: { uri: string; cid: string; value: unknown }) => ({ collection, rkey: String(r.uri).split('/').pop()!, cid: r.cid, value: r.value }))
        return writePage(
          req,
          res,
          collectionPage({ ...b, repo, collection, records, ...(page.cursor && records.length === PAGE ? { next: `?cursor=${encodeURIComponent(page.cursor)}` } : {}), ...(cursor ? { prev: '' } : {}) }),
        )
      }
      let record: (RecordRow & { uri: string }) | undefined
      let all: Listing | undefined
      if (repo.where === 'space') {
        all = await listing()
        const row = all.find((l) => l.repo.did === repo.did)?.rows.find((r) => r.collection === collection && r.rkey === rkey)
        if (row) record = { ...row, uri: `${m.space}/${repo.did}/${collection}/${rkey}` }
      } else {
        try {
          const r = await publicCall('com.atproto.repo.getRecord', { repo: repo.did, collection, rkey })
          record = { collection, rkey, cid: r.cid, value: r.value, uri: r.uri ?? `at://${repo.did}/${collection}/${rkey}` }
        } catch (e: unknown) {
          if (asErr(e)?.error !== 'RecordNotFound') throw e
        }
      }
      if (!record) return writePage(req, res, notFoundPage(url.pathname))
      if (url.searchParams.get('format') === 'json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ uri: record.uri, cid: record.cid, value: record.value }, null, 2))
      }
      const resolve = (s: string, key?: string): string | undefined => {
        if (s.startsWith('at://') || isSpaceUri(s)) return uriHref(m, s)
        const member = repoOf(m, repo.where, s)
        if (member) return navHref(name, member)
        if (all && key) {
          const t = refTarget(all, repo, key, s)
          if (t) return navHref(name, t.repo, t.row.collection, t.row.rkey)
        }
        return undefined
      }
      return writePage(req, res, recordPage({ ...b, repo, record, resolve, ...(all ? { backlinks: backlinksOf(all, record) } : {}) }))
    } catch (e: unknown) {
      if (!(e instanceof XrpcHttpError)) log(`records ${rest} for ${name} failed: ${asErr(e)?.stack ?? e}`)
      return writePage(req, res, simplePage(502, "Couldn't read that", `<p>${esc(failed(e))}</p><p><a href="${agentBase(name)}/records">Back to the records</a></p>`))
    }
  }

  /**
   * Where a case saved from the chat came from, for its page: the conversation (and its title, while it's
   * still there), the owner's verdict and note, and the reply they marked, as the judge's rubric quotes it.
   */
  type SavedCase = {
    origin: { thread?: { uri?: string }; verdict?: string; note?: string; changedBlocks?: string[] }
    steps?: { checks?: { grader?: Record<string, unknown> }[] }[]
  }
  function savedOrigin(c: SavedCase, threads: { rkey: string; value: { title?: string } }[]) {
    const thread: string | undefined = c.origin.thread?.uri?.split('/').pop()
    const title = thread ? threads.find((t) => t.rkey === thread)?.value.title?.trim() : undefined
    const found = c.steps?.[0]?.checks?.find((x) => typeof x.grader?.rubric === 'string')?.grader?.rubric
    const rubric = typeof found === 'string' ? found : ''
    const at = rubric.indexOf('Original reply:\n')
    const end = rubric.lastIndexOf('\n\nPass ')
    const reply = at >= 0 && end > at ? rubric.slice(at + 'Original reply:\n'.length, end).trim() : ''
    return {
      ...(thread ? { thread } : {}),
      ...(title ? { threadTitle: title } : {}),
      verdict: c.origin.verdict,
      ...(c.origin.note ? { note: c.origin.note } : {}),
      ...(reply ? { reply } : {}),
      ...(c.origin.changedBlocks ? { changedBlocks: c.origin.changedBlocks } : {}),
    }
  }

  /**
   * `/agents/<name>/evals`: the agent's cases and runs, one run trial by trial, its eval settings,
   * and starting a run or the gate. Runs go in the background, written as the owner.
   */
  /** The owner's other agents, as judges (src/llm-judge.ts): agent:<name> with the name they see. */
  const judgeAgentsOf = (owner: string, except: string) =>
    Object.values(reads.view().agents)
      .filter((a) => a.owner === owner && a.name !== except)
      .map((a) => ({ value: `agent:${a.name}`, name: displayNameOf(a) }))
      .sort((a, b) => a.name.localeCompare(b.name))

  async function evalsRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string, caseKey?: string, editor?: { rkey?: string; grader?: boolean }) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const known = reads.agent(name)
    if (!known || known.owner !== who.did) return writePage(req, res, notFoundPage(url.pathname))
    const path = `${agentBase(name)}/evals`
    let backTo = path
    const back = (notice: { text: string; error?: boolean }, extra: Record<string, string> = {}) => {
      issueNotice(who.did, backTo, notice.error ? 'error' : 'done', notice.text)
      const q = new URLSearchParams({ ...extra, ...(notice.error ? { error: notice.text } : { done: notice.text }) })
      seeOther(res, `${backTo}?${q}`)
    }
    const evals = await import('../evals.ts')
    const h = await store(name, who.did)
    const owner = await ownerActor(who.did)
    const readers = { owner, agent: h.session }
    /** Why a judge can't be picked: a model this service can't call, or an agent that isn't another of the owner's. */
    const judgeRefusal = async (judge: string) => {
      const { agentJudgeName } = await import('../llm-judge.ts')
      const other = agentJudgeName(judge)
      if (other) return other === name ? `${displayNameOf(h.entry)} can’t judge itself.` : judgeAgentsOf(who.did, name).some((a) => a.value === `agent:${other}`) ? undefined : `You have no agent named ${other}.`
      const available = await (await ownerModels(who.did)).getAvailable()
      return available.some((m) => `${m.provider}/${m.id}` === judge) ? undefined : `This service can't call ${judge}.`
    }
    if (editor) return evalEditorRequest(name, url, req, res, who, h, owner, path, editor, judgeRefusal)
    // Cases written before graders are split for good on the way (once; the page reads them as new meanwhile). An
    // owner back from signing in again is tried at once.
    void migrateGraders(h, { force: req.method === 'GET' })
    if (req.method === 'POST') {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, maxBody.register))
      const action = form.get('action') ?? ''
      // A run started from a case's page goes back there, with the run's results on it.
      const byForm = form.get('by')
      const caseBy = byForm === 'agent' || byForm === 'holdout' ? byForm : 'owner'
      if (form.get('back') === 'case' && form.get('case')) backTo = `${path}/cases/${encodeURIComponent(form.get('case')!)}${caseBy === 'owner' ? '' : `?by=${caseBy}`}`
      try {
        if (action === 'settings') {
          const judge = form.get('judge') ?? ''
          const daily = Number(form.get('dailyTrials') ?? evals.DEFAULT_DAILY_TRIALS)
          if (!Number.isInteger(daily) || daily < 0 || daily > 1000) return back({ text: 'Checks a day must be a whole number from 0 to 1,000.', error: true })
          if (judge) {
            const why = await judgeRefusal(judge)
            if (why) return back({ text: why, error: true })
          }
          const { judge: _j, dailyTrials: _d, ...kept } = h.config.evals ?? {}
          const next = { ...kept, ...(judge ? { judge } : {}), ...(daily !== evals.DEFAULT_DAILY_TRIALS ? { dailyTrials: daily } : {}) }
          await withLock(h.entry.name, () => h.updateConfig({ evals: Object.keys(next).length ? next : undefined }))
          log(`${who.handle} set ${name}'s eval settings to ${JSON.stringify(next)}`)
          return back({ text: 'Saved the settings.' })
        }
        if (action === 'grade' || action === 'grade-ask') {
          const on = form.get('value') === 'on'
          await setGrading(h, on)
          log(`${who.handle} turned ${on ? 'on' : 'off'} grading for ${name}${action === 'grade-ask' ? ' (asked)' : ''}`)
          return back({ text: on ? `Grading ${displayNameOf(h.entry)}’s replies from now on.` : action === 'grade-ask' ? 'Not grading.' : 'Stopped grading.' })
        }
        if (action === 'grade-cap') {
          const usd = Number(form.get('usd'))
          if (!Number.isFinite(usd) || usd < 0.01 || usd > 10) return back({ text: 'Set a daily limit from $0.01 to $10.', error: true })
          const cents = Math.round(usd * 100)
          const { gradeDailyCents: _g, gradeCap: _c, ...rest } = h.config.evals ?? {}
          await withLock(h.entry.name, () => h.updateConfig({ evals: cents === 10 ? rest : { ...rest, gradeDailyCents: cents } }))
          log(`${who.handle} set ${name}'s grading limit to $${(cents / 100).toFixed(2)} a day`)
          return back({ text: 'Saved.' })
        }
        if (action === 'grade-judge') {
          // Who grades live replies (src/llm-judge.ts): the decision model unless the owner picks a model or an agent.
          const judge = (form.get('judge') ?? '').trim()
          const why = judge ? await judgeRefusal(judge) : undefined
          if (why) return back({ text: why, error: true })
          const { gradeJudge: _g, ...rest } = h.config.evals ?? {}
          await withLock(h.entry.name, () => h.updateConfig({ evals: judge ? { ...rest, gradeJudge: judge } : rest }))
          log(`${who.handle} set who grades ${name}'s replies: ${judge || 'the default'}`)
          return back({ text: judge ? `Grading with ${judge.replace(/^agent:/, '')}.` : 'Grading with the default judge.' })
        }
        if (action === 'judge-context') {
          const { judgeContextOf } = await import('../grading.ts')
          const next = judgeContextOf({ mode: form.get('mode'), chars: form.get('chars') })
          if (!next) return back({ text: 'Pick what the judge reads.', error: true })
          const { judgeContext: _c, ...rest } = h.config.evals ?? {}
          await withLock(h.entry.name, () => h.updateConfig({ evals: next.mode === 'full' ? rest : { ...rest, judgeContext: next } }))
          log(`${who.handle} set what ${name}'s judge reads: ${next.mode}${next.chars ? ` ${next.chars}` : ''}`)
          return back({ text: 'Saved.' })
        }
        if (action === 'learn-nightly') {
          const on = form.get('value') === 'on'
          const { sleep: _s, ...rest } = h.config.evals ?? {}
          await withLock(h.entry.name, () => h.updateConfig({ evals: on ? { ...rest, sleep: true } : Object.keys(rest).length ? rest : undefined }))
          log(`${who.handle} turned ${on ? 'on' : 'off'} the nightly sleep-time pass for ${name}`)
          return back({ text: on ? `${displayNameOf(h.entry)} learns from the day's conversations every night.` : 'Stopped learning every night.' })
        }
        if (action === 'learn-run') {
          if (sleepRunning.has(name)) return back({ text: 'Already looking. Reload in a few minutes.' })
          const { LEARN_NOW_DAYS, LEARN_NOW_USD } = await import('../eval-page.ts')
          const pass = tid()
          sleepRunning.set(name, pass)
          sleepFailedFor.delete(name)
          void askedSleep({ name, owner: who.did, hours: LEARN_NOW_DAYS * 24, maxUsd: LEARN_NOW_USD, pass })
            .catch((e) => {
              sleepFailures.set(pass, e instanceof Error ? e.message : String(e))
              sleepFailedFor.set(name, e instanceof Error ? e.message : String(e))
              log(`sleep pass ${pass} for ${name} failed: ${e instanceof Error ? e.message : e}`)
              jobFailed('examiner pass', name, e)
            })
            .finally(() => sleepRunning.delete(name))
          log(`${who.handle} started a sleep-time pass for ${name} (${pass})`)
          return back({ text: `Looking over the last ${LEARN_NOW_DAYS} days. Reload in a few minutes.` })
        }
        // The chat margin's "Turn on N graders" (chat-page.ts enableForm): the ticked ones, "author:rkey" each.
        if (action === 'graders-on') {
          const th = form.get('thread') ?? ''
          const at = /^[A-Za-z0-9._~-]{1,64}$/.test(th) ? { thread: th } : undefined
          if (at) backTo = agentBase(name)
          const keys = new Set(form.getAll('grader').slice(0, 200))
          if (!keys.size) return back({ text: 'Tick a grader to turn on.', error: true }, at)
          await migrateGraders(h)
          const gr = await import('../graders.ts')
          const { graders: all } = await evals.agentEvals(readers, h.entry, { holdout: true })
          const now = new Date().toISOString()
          let n = 0
          for (const g of gr.offGraders(all.filter((x) => !x.virtual && keys.has(`${x.author}:${x.rkey}`)))) {
            const repo = g.author === 'holdout' ? new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner) : g.author === 'agent' ? new SpaceRepo(h.session, h.entry.space) : new SpaceRepo(owner, h.entry.space, h.entry.owner)
            await repo.put(NSID.evalGrader, g.rkey, { $type: NSID.evalGrader, ...gr.editedGrader(g.value, { enabled: true }, now) } as unknown as Record<string, unknown>)
            n++
          }
          invalidateWatch(name, NSID.evalGrader)
          log(`${who.handle} turned on ${n} of ${name}'s graders from the chat`)
          // Its latest reply is graded on them now, not only the next one.
          if (at && n) regradeLatest(h, at.thread)
          return back({ text: n ? `Grading live replies on ${n === 1 ? 'one grader' : `${n} graders`}.` : 'Those graders are already on.' }, at)
        }
        if (action === 'grader-group') {
          const group = (form.get('group') ?? '').trim()
          const on = form.get('value') === 'on'
          if (!group) return back({ text: 'Pick a group.', error: true })
          await migrateGraders(h)
          const gr = await import('../graders.ts')
          const { graders: all } = await evals.agentEvals(readers, h.entry, { holdout: true })
          const now = new Date().toISOString()
          let n = 0
          for (const g of all.filter((x) => x.value.group === group && !x.value.retired && !x.virtual && x.value.kind !== 'style' && x.value.enabled !== on)) {
            const repo = g.author === 'holdout' ? new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner) : g.author === 'agent' ? new SpaceRepo(h.session, h.entry.space) : new SpaceRepo(owner, h.entry.space, h.entry.owner)
            await repo.put(NSID.evalGrader, g.rkey, { $type: NSID.evalGrader, ...gr.editedGrader(g.value, { enabled: on }, now) } as unknown as Record<string, unknown>)
            n++
          }
          invalidateWatch(name, NSID.evalGrader)
          log(`${who.handle} turned ${on ? 'on' : 'off'} ${n} of ${name}'s graders in ${group}`)
          return back({ text: on ? `Grading live replies on ${group}.` : `Not grading live replies on ${group}.` })
        }
        if (action === 'grader-enable' || action === 'grader-retire') {
          const key = form.get('grader') ?? ''
          if (!key) return back({ text: 'Pick a grader.', error: true })
          // A grader still read out of an old case is written as its own record first.
          await migrateGraders(h)
          const gr = await import('../graders.ts')
          // One the agent proposed lives in its repo: the service writes it as the agent, for the owner.
          const repo = caseBy === 'holdout' ? new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner) : caseBy === 'agent' ? new SpaceRepo(h.session, h.entry.space) : new SpaceRepo(owner, h.entry.space, h.entry.owner)
          const had = await repo.get<import('../graders.ts').Grader>(NSID.evalGrader, key)
          if (!had) return back({ text: 'That grader is gone.', error: true })
          const on = form.get('value') === 'on'
          const next = gr.editedGrader(had.value, action === 'grader-enable' ? { enabled: on } : { retired: on, ...(on ? { enabled: false } : {}) }, new Date().toISOString())
          await repo.put(NSID.evalGrader, key, { $type: NSID.evalGrader, ...next } as unknown as Record<string, unknown>)
          invalidateWatch(name, NSID.evalGrader)
          log(`${who.handle} ${action === 'grader-enable' ? (on ? 'enabled' : 'disabled') : on ? 'retired' : 'restored'} ${name}'s grader ${key}`)
          if (form.get('back') === 'grader') backTo = `${path}/graders/${encodeURIComponent(key)}${caseBy === 'owner' ? '' : `?by=${caseBy}`}`
          return back({ text: action === 'grader-enable' ? (on ? 'Grading live replies on it.' : 'Not grading live replies on it.') : on ? 'Retired.' : 'Restored.' })
        }
        if (action === 'run' || action === 'gate') {
          const trials = Number(form.get('trials') ?? 3)
          if (!Number.isInteger(trials) || trials < 1 || trials > 10) return back({ text: 'Trials per case must be 1 to 10.', error: true })
          const only = form.get('case')
          const gate = action === 'gate'
          // One case from its page names who wrote it, so a held-out one (the owner's feedback) runs too.
          // A hand-written eval grades replies only: nothing to run.
          const cases = (
            gate
              ? await evals.gateCases(readers, h.entry)
              : only && byForm
                ? await evals.agentCases(readers, h.entry, { only: [only], holdout: caseBy === 'holdout', authors: [caseBy] })
                : await evals.agentCases(readers, h.entry, { only: only ? [only] : [] })
          ).filter((c) => !gradingOnly(c.value))
          if (!cases.length) return back({ text: gate ? 'None of these tests count yet: rate a reply with thumbs up or thumbs down.' : 'There are no tests to check.', error: true })
          const uri = startDurableEval(h, owner.did, owner, evals, cases, { trials, gate })
          const run = (await uri).split('/').pop()!
          log(`${who.handle} started ${gate ? 'the gate' : `a run of ${cases.length} case(s)`} for ${name} (${run})`)
          if (form.get('back') === 'case') return back({ text: `Checking now, ${trials} trial${trials === 1 ? '' : 's'}. Reload to see how it went.` }, { run })
          return back({ text: `Checking ${cases.length === 1 ? 'one test' : `${cases.length} tests`}. Reload to see how it went.` }, { run })
        }
        if (action === 'delete') {
          // The owner's own cases and the holdout; the agent's cases are the agent's to delete.
          const key = form.get('case') ?? ''
          if (!key || caseBy === 'agent') return back({ text: 'Only your own feedback can be deleted here.', error: true })
          const repo = caseBy === 'holdout' ? new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner) : new SpaceRepo(owner, h.entry.space, h.entry.owner)
          await repo.delete(NSID.evalCase, key)
          if (caseBy === 'owner') invalidateWatch(name, NSID.evalCase)
          log(`${who.handle} deleted ${name}'s ${caseBy === 'holdout' ? 'held-out ' : ''}case ${key}`)
          backTo = path
          return back({ text: 'Deleted the feedback.' })
        }
        return back({ text: 'Unknown action.', error: true })
      } catch (e: unknown) {
        if (!(e instanceof XrpcHttpError)) log(`evals ${action} for ${name} failed: ${asErr(e)?.stack ?? e}`)
        if (action.startsWith('grader') && /ScopeMissing|missing required scope/i.test(errMsg(e))) return back({ text: 'Sign in again to save graders.', error: true })
        return back({ text: sentence(errMsg(e)), error: true })
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))

    const { cases, graders } = await evals.agentEvals(readers, h.entry, { holdout: true })
    const { runs: runRecs, results: allResults } = await evals.runsOf(readers, h.entry)
    const row = (r: (typeof runRecs)[number]): EvalRunRow => {
      const v = evals.shownEvalRun(r.value)
      const changes = v.changes
        ? [
            ...(v.changes.systemPrompt !== undefined ? ['the system prompt'] : []),
            ...(v.changes.reasoning !== undefined ? [`reasoning (${v.changes.reasoning})`] : []),
            ...(v.changes.blocks ?? []).map((b: { label: string }) => `block ${b.label}`),
            ...(v.changes.machines ?? []).map((m: { rkey: string }) => `Routine ${m.rkey}`),
          ]
        : undefined
      return {
        rkey: r.rkey,
        by: r.by,
        createdAt: v.createdAt,
        model: v.target?.model ?? '',
        trials: v.trials,
        status: v.status,
        ...(v.gate ? { gate: true } : {}),
        ...(changes?.length ? { changes } : {}),
        ...(v.summary ? { summary: v.summary } : {}),
        ...(v.holdout ? { holdout: v.holdout } : {}),
        ...(v.error ? { error: v.error } : {}),
      }
    }
    const caseByUri = new Map(cases.map((k) => [k.uri, k]))
    const checkDescription = (uri: string, id: string) => caseByUri.get(uri)?.value.steps.flatMap((st) => st.checks ?? []).find((k) => k.id === id)?.description
    const picked = url.searchParams.get('run')
    let run
    const pickedRec = picked ? runRecs.find((r) => r.rkey === picked) : undefined
    if (pickedRec) {
      const results = allResults.filter((x) => x.value.run === pickedRec.uri)
      run = {
        ...row(pickedRec),
        results: results
          .sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
          .map((x) => ({
            case: x.value.case.uri.split('/').pop(),
            ...(caseByUri.get(x.value.case.uri) ? { caseName: caseByUri.get(x.value.case.uri)!.value.name, author: caseByUri.get(x.value.case.uri)!.author as 'owner' | 'agent' | 'holdout' } : {}),
            heldOut: evals.authorOfRef(x.value.case, h.entry) === 'holdout',
            trial: x.value.trial,
            status: x.value.status,
            passed: x.value.passed,
            ...(x.value.score !== undefined ? { score: x.value.score } : {}),
            durationMs: x.value.usage?.durationMs ?? 0,
            checks: ((x.value.checks ?? []) as { id: string; verdict: string; advisory?: boolean; reason?: string }[]).map((k) => {
              const description = checkDescription(x.value.case.uri, k.id)
              return description ? { ...k, description } : k
            }),
            ...(x.value.error ? { error: x.value.error } : {}),
          })),
      }
    }
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, url.pathname, 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, url.pathname, 'error', url.searchParams.get('error'), consume)
    const runByUri = new Map(runRecs.map((r) => [r.uri, r]))
    // A case's trials, newest run first: results point at the case by URI, whatever its version.
    const trialsOf = (uri: string) =>
      allResults
        .filter((x) => x.value.case?.uri === uri && runByUri.has(x.value.run))
        .map((x) => ({ x, run: runByUri.get(x.value.run)! }))
        .sort((a, b) => (a.run.rkey === b.run.rkey ? a.x.value.trial - b.x.value.trial : a.run.rkey < b.run.rkey ? 1 : -1))

    if (caseKey !== undefined) {
      const by = url.searchParams.get('by')
      const k = cases.find((c) => c.rkey === caseKey && c.author === (by === 'agent' || by === 'holdout' ? by : 'owner'))
      if (!k) return writePage(req, res, notFoundPage(url.pathname))
      const c = k.value as typeof k.value & { tags?: string[]; createdAt?: string; origin?: SavedCase['origin'] }
      const seed = c.seed ?? []
      const counts = new Map<string, number>()
      for (const r of seed) counts.set(r.collection, (counts.get(r.collection) ?? 0) + 1)
      const textOf = (m: { parts?: { type: string; text?: string }[] }) => (m.parts ?? []).filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n')
      const long = (name: string, v: string) => ['code', 'rubric'].includes(name) || v.length > 120 || v.includes('\n')
      const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))
      // What would make it grade wrongly (src/eval-review.ts), rules only: free, and shown before anyone relies on it.
      const named = (c.graders ?? []).flatMap((r) => graders.filter((g) => g.rkey === r.uri.slice(r.uri.lastIndexOf('/') + 1)).slice(0, 1).map((g) => ({ uri: g.uri, text: g.value.text, kind: g.value.kind, name: g.value.name })))
      const review = await (await import('../eval-review.ts')).reviewCase(c, { graders: named }).catch((e: unknown) => (log(`eval review of ${name}'s case ${k.rkey} failed: ${errMsg(e)}`), undefined))
      return writePage(
        req,
        res,
        casePage({
          ...(review?.findings.length ? { review: review.findings } : {}),
          agent: name,
          displayName: displayNameOf(h.entry),
          handle: h.entry.agent.handle,
          rkey: k.rkey,
          author: k.author as 'owner' | 'agent' | 'holdout',
          name: c.name,
          ...(c.description ? { description: c.description } : {}),
          tags: c.tags ?? [],
          gated: c.steps.some((st) => (st.checks ?? []).some((x) => !x.advisory)),
          ...(c.limits ? { limits: c.limits } : {}),
          seed: [...counts].map(([collection, count]) => ({ collection, count })),
          history: seed.filter((r) => r.collection === NSID.message).map((r) => ({ role: String((r.value as { role?: unknown }).role ?? ''), text: textOf(r.value as { parts?: { type: string; text?: string }[] }) })),
          steps: c.steps.map((st) => ({
            ...(st.thread ? { thread: st.thread } : {}),
            turns: st.turns ?? [],
            ...(st.machine ? { machine: st.machine } : {}),
            checks: (st.checks ?? []).map((x) => {
              const { $type, ...rest } = x.grader ?? {}
              return {
                id: x.id,
                ...(x.description ? { description: x.description } : {}),
                ...(x.advisory ? { advisory: true } : {}),
                ...(x.weight !== undefined ? { weight: x.weight } : {}),
                kind: String($type ?? '').split('#').pop() || 'check',
                fields: Object.entries(rest).map(([n, v]) => ({ name: n, value: show(v), long: long(n, show(v)) })),
              }
            }),
          })),
          ...(c.createdAt ? { createdAt: c.createdAt } : {}),
          ...(c.origin ? { origin: savedOrigin({ ...c, origin: c.origin }, h.threads) } : {}),
          trials: trialsOf(k.uri).map(({ x, run }) => ({
            run: run.rkey,
            createdAt: run.value.createdAt,
            model: run.value.target?.model ?? '',
            ...(run.value.gate ? { gate: true } : {}),
            trial: x.value.trial,
            status: x.value.status,
            passed: x.value.passed,
            ...(x.value.score !== undefined ? { score: x.value.score } : {}),
            durationMs: x.value.usage?.durationMs ?? 0,
            ...(x.value.error ? { error: x.value.error } : {}),
            checks: ((x.value.checks ?? []) as { id: string; verdict: string; advisory?: boolean; reason?: string }[]).map((ck) => {
              const description = checkDescription(k.uri, ck.id)
              return description ? { ...ck, description } : ck
            }),
            transcript: x.value.transcript ?? [],
          })),
          ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
        }),
      )
    }
    const lastOf = (uri: string) => {
      const all = trialsOf(uri)
      if (!all.length) return undefined
      const latest = all.filter((t) => t.run.rkey === all[0].run.rkey)
      return { passed: latest.filter((t) => t.x.value.passed).length, trials: latest.length, when: all[0].run.value.createdAt as string }
    }

    const models = await (await ownerModels(who.did)).getAvailable()
    const state = reads.view()
    // The latest sleep-time pass not undone, for Learn from your corrections.
    const { SLEEP_NSID } = await import('../sleep.ts')
    type SleepRec = { createdAt?: string; turns?: number; findings?: unknown[]; costUsdMicros?: number; stopped?: string; undoneAt?: string; items?: { description?: string; kept?: boolean; why?: string; via?: 'rewrite' | 'replay' }[]; added?: Record<string, string[]> }
    const lastSleep = (await new SpaceRepo(owner, h.entry.space).list<SleepRec>(SLEEP_NSID).catch(() => []))
      .filter((r) => !r.value.undoneAt)
      .sort((a, b) => (a.rkey < b.rkey ? 1 : -1))[0]?.value
    const learn: import('../eval-page.ts').LearnView = {
      nightly: !!h.config.evals?.sleep,
      ...(sleepRunning.has(name) ? { running: true } : {}),
      ...(sleepFailedFor.has(name) ? { failed: sleepFailedFor.get(name)!.slice(0, 200) } : {}),
      ...(lastSleep?.createdAt
        ? {
            last: {
              createdAt: lastSleep.createdAt,
              turns: lastSleep.turns ?? 0,
              findings: lastSleep.findings?.length ?? 0,
              costUsd: (lastSleep.costUsdMicros ?? 0) / 1e6,
              ...(lastSleep.stopped ? { stopped: lastSleep.stopped } : {}),
              lessons: (lastSleep.items ?? []).map((i) => ({ description: String(i.description ?? ''), kept: i.kept === true, why: String(i.why ?? ''), ...(i.via ? { via: i.via } : {}) })),
              added: Object.values(lastSleep.added ?? {}).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0),
            },
          }
        : {}),
    }
    // The judge the agent gets without one of its own: the installation's if the owner can use it, else the agent's model.
    const ownSpec = `${h.config.provider}/${h.config.model}`
    const judgeDefault = evals.resolveJudge(state, { provider: h.config.provider, model: h.config.model }, {
      underTest: ownSpec,
      usable: (spec) => {
        if (isDecisionModel(spec)) return decisionUsable(state, h.entry.owner)
        const m = models.find((x) => `${x.provider}/${x.id}` === spec)
        return !!m && !budgetRefusal(state, h.entry.owner, m, ownerFunded(h.entry.owner, m))
      },
    })?.spec
    const { casesByGrader, rkeyOf } = await import('../graders.ts')
    const graderNames = new Map(graders.map((g) => [g.rkey, g.value.title?.trim() || g.value.name]))
    const usedBy = casesByGrader(cases)
    return writePage(
      req,
      res,
      evalsPage({
        agent: name,
        ...(h.config.evals?.rubricAware ? { rubricAware: true } : {}),
        displayName: displayNameOf(h.entry),
        handle: h.entry.agent.handle,
        cases: cases.map((k) => ({
          rkey: k.rkey,
          name: k.value.name,
          author: k.author as 'owner' | 'agent' | 'holdout',
          ...(k.value.description ? { description: k.value.description } : {}),
          gated: k.value.steps.some((st) => (st.checks ?? []).some((x) => !x.advisory)),
          ...(gradingOnly(k.value) ? { grading: true } : {}),
          ...((k.value as { createdAt?: string }).createdAt ? { createdAt: (k.value as { createdAt?: string }).createdAt } : {}),
          ...(lastOf(k.uri) ? { last: lastOf(k.uri) } : {}),
          ...(k.value.graders?.length ? { graders: k.value.graders.flatMap((r) => graderNames.get(rkeyOf(r.uri)) ?? []) } : {}),
        })),
        // The same grader once, whichever repos hold a copy: the owner's, else the agent's, else held out.
        graders: graders
          .filter((g, i) => {
            const rank = (x: typeof g) => (x.author === 'owner' ? 0 : x.author === 'agent' ? 1 : 2)
            const best = graders.filter((x) => x.rkey === g.rkey).sort((a, b) => rank(a) - rank(b))[0]
            return best === g && graders.indexOf(best) === i
          })
          .map((g) => ({
            rkey: g.rkey,
            name: g.value.title?.trim() || g.value.name,
            text: g.value.name,
            kind: g.value.kind,
            ...(g.value.group ? { group: g.value.group } : {}),
            enabled: g.value.enabled,
            ...(g.value.retired ? { retired: true } : {}),
            author: g.author,
            ...(g.value.provenance?.by ? { by: g.value.provenance.by } : {}),
            cases: usedBy.get(g.rkey)?.length ?? 0,
          })),
        tab: url.searchParams.get('tab') === 'cases' || url.searchParams.has('run') ? 'cases' : 'graders',
        ...(graderSignInUrl(h) ? { signIn: graderSignInUrl(h) } : {}),
        runs: runRecs.slice(0, 20).map(row),
        ...(run ? { run } : {}),
        ...(h.config.evals?.judge ? { judge: h.config.evals.judge } : {}),
        ...(judgeDefault ? { judgeDefault, judgeDefaultName: isDecisionModel(judgeDefault) ? decisionName(judgeDefault) : (models.find((m) => `${m.provider}/${m.id}` === judgeDefault)?.name ?? judgeDefault) } : {}),
        dailyTrials: h.config.evals?.dailyTrials ?? evals.DEFAULT_DAILY_TRIALS,
        usedToday: await evals.trialsToday(h.session, h.entry),
        models: models.map((m) => ({ value: `${m.provider}/${m.id}`, name: `${m.name} (${m.provider})` })),
        judgeAgents: judgeAgentsOf(who.did, name),
        learn,
        grading: await gradingView(h, graders, url.searchParams.get('shown') === 'yes' ? { shown: true } : url.searchParams.get('shown') === 'no' ? { shown: false } : {}),
        ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}),
      }),
    )
  }

  /**
   * The grader editor (src/grader-editor.ts): `/agents/<name>/evals/new` a new eval, `/evals/graders/<rkey>` the eval a
   * grader belongs to (its group's graders, by the same author), open on that grader. Saved by the owner in the agent's
   * space, a held-out one in the holdout space. An agent's proposal, a code or style grader and a retired one keep
   * their own page (src/eval-editor.ts graderPage). The old `/evals/<rkey>/edit` goes to the list.
   * POST `action`: save (the form; Done goes back to the list), and for the page's script, answered as JSON: hints,
   * check, try, split-propose, split.
   */
  async function evalEditorRequest(name: string, url: URL, req: http.IncomingMessage, res: http.ServerResponse, who: { did: string; handle: string }, h: Harness, owner: Actor, list: string, editor: { rkey?: string; grader?: boolean }, judgeRefusal: (judge: string) => Promise<string | undefined>) {
    const [ed, ge, help, gr, evals] = await Promise.all([import('../eval-editor.ts'), import('../grader-editor.ts'), import('../grader-help.ts'), import('../graders.ts'), import('../evals.ts')])
    if (editor.rkey && !editor.grader) return seeOther(res, list)
    const byHoldout = url.searchParams.get('by') === 'holdout'
    // A grader the agent proposed lives in its own repo (read and switched as the agent, for the owner).
    const byAgent = editor.grader && url.searchParams.get('by') === 'agent'
    // Who may judge a grader (src/llm-judge.ts): the agent's grading judge by default, any model, another of your agents.
    const judges = {
      default: h.config.evals?.gradeJudge?.replace(/^agent:/, '') ?? decisionName((await import('../auto-approve.ts')).AUTO_MODEL),
      models: (await (await ownerModels(who.did)).getAvailable()).map((m) => ({ value: `${m.provider}/${m.id}`, name: `${m.name} (${m.provider})` })),
      agents: judgeAgentsOf(who.did, name),
    }
    const view = { agent: name, handle: h.entry.agent.handle, judges }
    const wantsJson = /application\/json/.test(String(req.headers.accept ?? ''))
    const json = (status: number, body: unknown) => ctx.sendJson(res, status, body)
    const takeNoticeFor = (u: URL) => {
      const consume = req.method === 'GET'
      const done = takeNotice(who.did, u.pathname, 'done', u.searchParams.get('done'), consume)
      const error = takeNotice(who.did, u.pathname, 'error', u.searchParams.get('error'), consume)
      return error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : undefined
    }
    const goList = (text: string, to = list) => {
      issueNotice(who.did, to.split('?')[0], 'done', text)
      seeOther(res, `${to}${to.includes('?') ? '&' : '?'}${new URLSearchParams({ done: text })}`)
    }
    const post = req.method === 'POST'
    if (post) {
      if (!logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the form on the page.</p>'))
    // Graders still read out of old cases are written as their own records before one is shown or changed.
    await migrateGraders(h)
    const { cases, graders: every } = await evals.agentEvals({ owner, agent: h.session }, h.entry, { holdout: true })

    // The grader asked for, if any: an agent's proposal, a code or style grader, or a retired one keeps its own page.
    const key = editor.rkey ?? ''
    const wantAuthor = byHoldout ? 'holdout' : byAgent ? 'agent' : 'owner'
    const found = editor.grader ? (every.find((g) => g.rkey === key && g.author === wantAuthor) ?? every.find((g) => g.rkey === key)) : undefined
    if (editor.grader && !found) return writePage(req, res, notFoundPage(url.pathname))
    if (found && (found.author === 'agent' || found.value.kind !== 'judge' || found.value.retired)) {
      const using = cases
        .filter((c) => (c.value.graders ?? []).some((r) => gr.rkeyOf(r.uri) === key))
        .map((c) => ({ name: c.value.name, href: `${list}/cases/${encodeURIComponent(c.rkey)}${c.author === 'owner' ? '' : `?by=${c.author}`}` }))
      if (post) return writePage(req, res, simplePage(400, 'Bad request', '<p>Use the form on the page.</p>'))
      const review = (await import('../eval-review.ts')).reviewGrader(found.value, { cases: using.length }).findings
      return writePage(req, res, ed.graderPage({ ...view, rkey: key, author: found.author, grader: found.value, cases: using, ...(review.length ? { review } : {}), ...(takeNoticeFor(url) ?? {}) }))
    }
    const author: 'owner' | 'holdout' = found?.author === 'holdout' ? 'holdout' : 'owner'
    const repo = author === 'holdout' ? new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner) : new SpaceRepo(owner, h.entry.space, h.entry.owner)
    // The document: the opened grader's group, by the same author, oldest first; or that grader alone.
    const mine = every.filter((g) => g.author === author && g.value.kind === 'judge' && !g.value.retired)
    const docGraders = found ? (found.value.group ? mine.filter((g) => g.value.group === found.value.group) : [found]).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt) || a.rkey.localeCompare(b.rkey)) : []
    const hrefOf = (rkey: string) => `${list}/graders/${encodeURIComponent(rkey)}${author === 'holdout' ? '?by=holdout' : ''}`
    const self = found ? hrefOf(found.rkey) : `${list}/new`
    const codeRecs = every.filter((g) => g.author === 'owner' && g.value.kind === 'code')
    const codesNow = () => gr.CODE_GRADERS.filter((c) => c.live).map((c) => ({ code: c.code, on: codeRecs.some((g) => g.value.code === c.code && g.value.enabled && !g.value.retired) }))
    const render = async (o: { group: string; lines: import('../grader-help.ts').DraftLine[]; focus?: number; error?: string; notice?: { text: string; error?: boolean } }) => {
      const [stats, replies] = await Promise.all([graderEditor.stats(h).catch((e: unknown) => (dropped('Editor without stats', e), new Map())), graderEditor.replies(h, 8).catch((e: unknown) => (dropped('Editor without recent replies', e), []))])
      const uriOf = (k?: string) => (k ? every.find((g) => g.rkey === k && g.author === author)?.uri : undefined)
      const lines = o.lines.map((l) => {
        const stat = stats.get(uriOf(l.key) ?? '')
        return { ...l, ...(stat ? { stat } : {}), hints: help.hintsFor(l) }
      })
      return ge.editorPage({ agent: name, self, group: o.group, lines, judges, ...(o.focus !== undefined ? { focus: o.focus } : {}), ...(author === 'owner' ? { codes: codesNow() } : {}), replies, judge: graderEditor.judgeName(h), ...(author === 'holdout' ? { heldOut: true } : {}), ...(o.error ? { error: o.error } : {}), ...(o.notice ? { notice: o.notice } : {}) })
    }
    const stored = docGraders.map((g) => ge.lineOf(g.rkey, g.value, undefined, []))

    if (!post) return writePage(req, res, await render({ group: found?.value.group ?? '', lines: stored, focus: Math.max(0, docGraders.findIndex((g) => g.rkey === key)), ...(takeNoticeFor(url) ?? {}) }))

    const form = new URLSearchParams(await readText(req, Math.min(maxBody.owner, 512 * 1024)))
    const action = form.get('action') ?? 'save'
    const lineAt = (): import('../grader-help.ts').DraftLine | { error: string } => {
      const n = form.get('line') ?? ''
      return /^\d{1,3}$/.test(n) ? help.parseLine(form, `g.${n}`) : { error: 'Pick a line.' }
    }
    // A grader as drafted: the stored one with the page's unsaved text and guidance, or a new one.
    const draftGrader = (l: import('../grader-help.ts').DraftLine): import('../graders.ts').Grader => {
      const had = l.key ? every.find((g) => g.rkey === l.key && g.author === author)?.value : undefined
      const base = had ?? gr.ownerGrader({ text: l.text }, new Date().toISOString()).value
      return gr.editedGrader(base, { text: l.text, judge: l.judge ?? null, guidance: { scope: l.scope ?? null, when: l.when ?? null, passWhen: l.passWhen ?? null, failWhen: l.failWhen ?? null, notes: l.notes ?? null, examples: l.examples } }, new Date().toISOString())
    }

    if (action === 'hints') {
      const l = lineAt()
      if ('error' in l) return json(400, l)
      return json(200, { html: ge.hintsHtml(help.hintsFor(l)) })
    }
    if (action === 'check') {
      const doc = help.parseDoc(form)
      if ('error' in doc) return json(400, { error: doc.error })
      const ns = [...new Set([...form.keys()].flatMap((k) => /^g\.(\d{1,3})\./.exec(k)?.[1] ?? []))].map(Number).sort((a, b) => a - b)
      const checked = await graderEditor.check(h, doc.lines)
      if ('error' in checked) return json(200, checked)
      return json(200, { lines: Object.fromEntries(ns.map((n, i) => [n, ge.hintsHtml(help.mergeHints(help.hintsFor(doc.lines[i]), checked[i] ?? []))])) })
    }
    if (action === 'try') {
      const l = lineAt()
      if ('error' in l) return json(400, l)
      if (!l.text) return json(400, { error: 'Write the line first.' })
      return json(200, { html: ge.tryHtml(await graderEditor.tryLine(h, draftGrader(l)), l.text) })
    }
    if (action === 'split-propose') {
      const l = lineAt()
      if ('error' in l) return json(400, l)
      if (!l.text) return json(400, { error: 'Write the line first.' })
      const parts = await graderEditor.split(h, l.text).catch((e: unknown) => (dropped('Split proposal failed', e), [] as string[]))
      return json(200, { html: ge.splitHtml(form.get('line') ?? '', l.key, parts) })
    }
    if (found?.virtual) {
      const error = 'Sign in again to save graders.'
      return wantsJson ? json(409, { error }) : writePage(req, res, await render({ group: found.value.group ?? '', lines: stored, error }))
    }
    const now = new Date().toISOString()
    const put = (rkey: string, value: import('../graders.ts').Grader) => repo.put(NSID.evalGrader, rkey, { $type: NSID.evalGrader, ...value } as unknown as Record<string, unknown>)
    if (action === 'split') {
      // The confirmed parts become graders of their own (provenance split, from the original), the original retired.
      const l = lineAt()
      if ('error' in l) return json(400, l)
      const orig = l.key ? every.find((g) => g.rkey === l.key && g.author === author) : undefined
      if (!orig) return json(400, { error: 'Save the line first.' })
      const parts = form.getAll('split.part').map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6)
      if (parts.length < 2 || parts.some((p) => p.length > 300)) return json(400, { error: 'Split into two to six lines under 300 characters.' })
      let first = ''
      for (const text of parts) {
        const g = gr.ownerGrader({ text, by: 'split', from: orig.uri, ...(orig.value.group ? { group: orig.value.group } : {}) }, now)
        const had = await repo.get<import('../graders.ts').Grader>(NSID.evalGrader, g.rkey)
        await put(g.rkey, had ? gr.editedGrader(had.value, { enabled: true, retired: false }, now) : g.value)
        first ||= g.rkey
      }
      await put(orig.rkey, gr.editedGrader(orig.value, { retired: true }, now))
      invalidateWatch(name, NSID.evalGrader)
      void titlesMade(h)
      log(`${who.handle} split ${name}'s grader ${orig.rkey} into ${parts.length}`)
      return json(200, { href: hrefOf(first) })
    }
    if (action !== 'save') return wantsJson ? json(400, { error: 'Use the form on the page.' }) : writePage(req, res, simplePage(400, 'Bad request', '<p>Use the form on the page.</p>'))

    const doc = help.parseDoc(form)
    if ('error' in doc) return wantsJson ? json(400, { error: doc.error }) : writePage(req, res, await render({ group: doc.group, lines: doc.lines, error: doc.error }))
    // A judge named anew must be one the owner can use (src/llm-judge.ts).
    for (const l of doc.lines) {
      const had = l.key ? every.find((g) => g.rkey === l.key && g.author === author)?.value.judge : undefined
      const why = l.judge && l.judge !== had ? await judgeRefusal(l.judge) : undefined
      if (why) return wantsJson ? json(400, { error: why }) : writePage(req, res, await render({ group: doc.group, lines: doc.lines, error: why }))
    }
    // A new eval with no line and no code check switched: nothing to save.
    if (!found && !doc.lines.some((l) => l.text) && !doc.codes?.length) {
      const error = 'Write at least one line.'
      return wantsJson ? json(400, { error }) : writePage(req, res, await render({ group: doc.group, lines: doc.lines, error }))
    }
    const ns = [...new Set([...form.keys()].flatMap((k) => /^g\.(\d{1,3})\./.exec(k)?.[1] ?? []))].map(Number).sort((a, b) => a - b)
    const keys: Record<number, string> = {}
    let saved = 0
    for (const [i, l] of doc.lines.entries()) {
      const guidance = { scope: l.scope ?? null, when: l.when ?? null, passWhen: l.passWhen ?? null, failWhen: l.failWhen ?? null, notes: l.notes ?? null, examples: l.examples }
      const had = l.key ? every.find((g) => g.rkey === l.key && g.author === author) : undefined
      if (had && !l.text) {
        // A line emptied: its grader retired.
        await put(had.rkey, gr.editedGrader(had.value, { retired: true }, now))
        saved++
        continue
      }
      if (!l.text) continue
      if (had) {
        const next = gr.editedGrader(had.value, { text: l.text, ...(l.title ? { title: l.title } : {}), group: doc.group || null, judge: l.judge ?? null, guidance }, now)
        if (JSON.stringify({ ...next, updatedAt: '' }) !== JSON.stringify({ ...had.value, updatedAt: '' })) {
          await put(had.rkey, next)
          saved++
        }
        keys[ns[i]] = had.rkey
        continue
      }
      // A new line: the same line again is the same grader, back on and not retired.
      // A millisecond apart, so the document reopens in the order it was written.
      const g = gr.ownerGrader({ text: l.text, ...(l.title ? { title: l.title } : {}), ...(doc.group ? { group: doc.group } : {}) }, new Date(Date.parse(now) + i).toISOString())
      const there = await repo.get<import('../graders.ts').Grader>(NSID.evalGrader, g.rkey)
      const made = gr.editedGrader(there?.value ?? g.value, { enabled: true, retired: false, group: doc.group || null, judge: l.judge ?? null, guidance }, now)
      await put(g.rkey, there ? made : { ...made, version: 1 })
      keys[ns[i]] = g.rkey
      saved++
    }
    // Code checks, on the owner's page: each switched as posted, made the first time it's switched on.
    if (author === 'owner' && doc.codes) {
      const ownerRepo = new SpaceRepo(owner, h.entry.space, h.entry.owner)
      for (const c of gr.CODE_GRADERS.filter((x) => x.live)) {
        const on = doc.codes.includes(c.code)
        const had = codeRecs.find((g) => g.value.code === c.code)
        if (had && !had.virtual && (had.value.enabled && !had.value.retired) !== on) {
          await ownerRepo.put(NSID.evalGrader, had.rkey, { $type: NSID.evalGrader, ...gr.editedGrader(had.value, { enabled: on, ...(on ? { retired: false } : {}) }, now) } as unknown as Record<string, unknown>)
          saved++
        } else if (!had && on) {
          const g = gr.ownerGrader({ text: '', kind: 'code', code: c.code }, now)
          await ownerRepo.put(NSID.evalGrader, g.rkey, { $type: NSID.evalGrader, ...g.value } as unknown as Record<string, unknown>)
          saved++
        }
      }
    }
    if (saved) {
      invalidateWatch(name, NSID.evalGrader)
      void titlesMade(h)
      log(`${who.handle} saved ${saved} grader${saved === 1 ? '' : 's'} of ${name}`)
    }
    const firstKey = Object.values(keys)[0]
    const nextSelf = found ? self : firstKey ? hrefOf(firstKey) : self
    const count = Object.keys(keys).length
    if (wantsJson) return json(200, { keys, self: nextSelf, meta: [`${count} grader${count === 1 ? '' : 's'}`, `Judge: ${graderEditor.judgeName(h)}`, author === 'holdout' ? 'Held out' : ''].filter(Boolean).join(' · ') })
    if (form.get('done')) return goList(saved ? 'Saved.' : 'No changes.')
    return goList('Saved.', nextSelf)
  }

  return { threadsListRequest, activityRequest, machinesRequest, memoryRequest, spaceRows, recordsRequest, evalsRequest }
}
