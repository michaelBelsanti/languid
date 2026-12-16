// /training: the owner's training runs (src/training.ts). Gated to LANGUID_TRAINING_HANDLES.
import { cookie } from '../oauth.ts'
import { AGENT_COOKIE } from '../web-assets.ts'
import type http from 'node:http'
import { failuresPage, newRunPage, runPage, stepPage, trainingPage } from '../training-page.ts'
import { runFromForm, Training, TRAINING_PATH, type GateState, type RunView } from '../training.ts'
import { esc, notFoundPage, sentence, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

export interface TrainingDeps {
  training: Training
  /** The one Training gate (server.ts canTrain). */
  canTrain: (did: string, handle?: string) => boolean
  /** The owner's agents, by name, with their DIDs. */
  agentsOf: (did: string) => { name: string; did?: string }[]
  /** Use a checkpoint for its agent if its gate is open (server.ts promoteCheckpoint); throws a sentence when it can't. */
  promote: (who: { did: string; handle?: string; via: 'session' }, key: string, step: number) => Promise<void>
  /** Score a run's checkpoints in the background (never the current model); throws a sentence when it can't start. */
  evaluate?: (who: { did: string; handle?: string; via: 'session' }, key: string) => Promise<unknown>
  /** Score the agent's current model, on the owner's click, under a cap from the estimate. */
  scoreCurrent?: (who: { did: string; handle?: string; via: 'session' }, key: string) => Promise<unknown>
  /** What scoring the current model would cost, and whether its scores are current already. */
  estimate?: (who: { did: string; handle?: string; via: 'session' }, key: string) => Promise<{ usd: number; reusable: boolean; modelName: string; evaluateLabel?: string; evaluateTag?: string; evaluateTitle?: string } | undefined>
  /** A base that is one of the owner's checkpoints, by its readable name ("from void-tools-v6 step 150"). */
  baseName?: (did: string, base: string) => Promise<string | undefined>
  /** The owner's 👍 (good) or 👎 on a reply a check failed (a disputed moment): a mark that validation uses. */
  confirm?: (who: { did: string; handle?: string; via: 'session' }, agent: string, ref: string, good: boolean) => Promise<void>
  /** When the agent's replies to others were good (YYYY-MM-DD, `until` not included); both empty clears it. Throws a sentence. */
  setEra?: (who: { did: string; handle?: string; via: 'session' }, agent: string, era: { from?: string; until?: string }) => Promise<void>
  /** Replies of each agent waiting on the owner's 👍/👎 (for the Inbox too). */
  toMark?: (did: string) => Promise<{ agent: string; label: string; count: number }[]>
  /** One check's page: its validation and the replies it disagreed with. Undefined: no such check. */
  checkPage?: (who: { did: string; handle?: string; via: 'session' }, agent: string, check: string) => Promise<Parameters<typeof import('../training-page.ts').checkPage>[0] | undefined>
  /** What each agent with a run is scored on: episodes by source, held-out evals. */
  cases?: (did: string, agents: string[]) => Promise<import('../training-page.ts').AgentCases[]>
  /** Build a history run's training data in the background (server.ts buildDataset); one build per run at a time. */
  buildData?: (who: { did: string; handle?: string; via: 'session' }, key: string) => Promise<void>
  /** Each checkpoint's gate, and the agent's model now by name. */
  /** Annotation (src/annotate-service.ts): an agent's label tasks, for the Labels pages. */
  annotate?: import('../annotate-service.ts').AnnotateService
  gates?: (did: string, view: RunView) => Promise<{ gates: Record<number, GateState>; currentName?: string; currentIsNow?: boolean; live?: boolean; queued?: number[]; autoEval?: boolean; baseline?: { scores?: import('../training.ts').Scores; attempt?: import('../training.ts').Scores; running: boolean; model?: string } }>
}

export function trainingRoutes(ctx: PageCtx, deps: TrainingDeps): Route[] {
  const { log, signedInPage, readText, writePage, seeOther, seeOtherWithNotice, takeNotice } = ctx
  const { training, agentsOf, canTrain, promote, evaluate, gates, cases, scoreCurrent, estimate, buildData, baseName } = deps
  const build = (who: { did: string; handle?: string }, key: string) =>
    buildData?.({ did: who.did, handle: who.handle, via: 'session' }, key).catch((e: unknown) => log(`training: data for ${key} not started: ${e instanceof Error ? e.message : e}`))

  async function request(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    if (!canTrain(who.did, who.handle)) return writePage(req, res, notFoundPage(url.pathname))
    const path = url.pathname.replace(/\/$/, '') || TRAINING_PATH
    const consume = req.method === 'GET'
    const noticeFor = (p: string) => {
      const done = takeNotice(who.did, p, 'done', url.searchParams.get('done'), consume)
      if (done) return { text: done }
      const error = takeNotice(who.did, p, 'error', url.searchParams.get('error'), consume)
      return error ? { text: error, error: true } : undefined
    }
    let form: URLSearchParams | undefined
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      form = new URLSearchParams(await readText(req, 16 * 1024))
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Not allowed', '<p>Use the page.</p>'))
    const agents = agentsOf(who.did).map((a) => ({ ...a, handle: ctx.handleOf(a.name) }))

    if (path === TRAINING_PATH) {
      if (form) {
        const agent = form.get('agent') ?? ''
        const ref = form.get('ref') ?? ''
        const verdict = form.get('verdict')
        if (form.get('action') === 'confirm' && deps.confirm && agents.some((a) => a.name === agent) && /^[\w:~.-]{1,200}$/.test(ref) && (verdict === 'good' || verdict === 'bad')) {
          try {
            await deps.confirm({ did: who.did, handle: who.handle, via: 'session' }, agent, ref, verdict === 'good')
            const back = form.get('back') ?? ''
            return seeOtherWithNotice(res, who.did, back.startsWith(`${TRAINING_PATH}/`) && /^[\w/%.:-]+$/.test(back) ? back : TRAINING_PATH, { text: verdict === 'good' ? 'Marked good.' : 'Marked bad.' })
          } catch (e) {
            log(`training: ${who.handle} couldn't mark ${ref}: ${e instanceof Error ? e.message : e}`)
            return seeOtherWithNotice(res, who.did, TRAINING_PATH, { text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
          }
        }
        if (form.get('action') === 'era' && deps.setEra && agents.some((a) => a.name === agent)) {
          try {
            await deps.setEra({ did: who.did, handle: who.handle, via: 'session' }, agent, { from: form.get('from') ?? '', until: form.get('until') ?? '' })
            return seeOtherWithNotice(res, who.did, TRAINING_PATH, { text: 'Saved. Validate the checks again to use it.' })
          } catch (e) {
            log(`training: ${who.handle} couldn't set ${agent}'s good era: ${e instanceof Error ? e.message : e}`)
            return seeOtherWithNotice(res, who.did, TRAINING_PATH, { text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
          }
        }
        return seeOther(res, TRAINING_PATH)
      }
      const runs = await training.list(who.did)
      const counts = cases ? await cases(who.did, [...new Set(runs.map((r) => r.run.agent))]).catch((e: unknown) => (log(`training: case counts failed: ${e instanceof Error ? e.message : e}`), [])) : []
      const handles = Object.fromEntries([...new Set(runs.map((r) => r.run.agent))].map((a) => [a, ctx.handleOf(a)]))
      // Evals are just evals (src/eval-guard.ts): what the last layer refused since this process started.
      const { breaches, guardSince } = await import('../eval-guard.ts')
      return writePage(req, res, trainingPage({ runs, now: Date.now(), cases: counts, handles, safety: { refused: breaches.length, since: guardSince }, notice: noticeFor(TRAINING_PATH) }))
    }

    if (path === `${TRAINING_PATH}/new`) {
      const checkpoints = async () =>
        (await training.list(who.did)).filter((r) => r.run.sampler && r.run.status === 'done').map((r) => ({ sampler: r.run.sampler!, label: r.run.name }))
      if (form) {
        try {
          const input = runFromForm(form, agents, who.did)
          // Continuing from a checkpoint of a text-only run (a base model's) stays text-only.
          if (input.base.startsWith('tinker://') && (await training.list(who.did)).some((r) => r.run.format === 'text' && r.run.sampler === input.base)) input.format = 'text'
          const key = await training.create(input)
          log(`training: ${who.handle} queued run ${key}`)
          if (input.data.source === 'history') await build(who, key)
          return seeOtherWithNotice(res, who.did, `${TRAINING_PATH}/${key}`, { text: input.data.source === 'history' ? 'Queued. Its training data is being built.' : 'Queued. A computer running languid train work picks it up.' })
        } catch (e) {
          const text = sentence(e instanceof Error ? e.message : 'That failed. Try again.')
          log(`training: ${who.handle} couldn't queue a run: ${text}`)
          return writePage(req, res, newRunPage({ agents, checkpoints: await checkpoints(), notice: { text, error: true }, form }))
        }
      }
      return writePage(req, res, newRunPage({ agents, agent: url.searchParams.get('agent') ?? (() => { const c = cookie(req.headers.cookie, AGENT_COOKIE); return c ? decodeURIComponent(c) : undefined })(), checkpoints: await checkpoints(), notice: noticeFor(path) }))
    }

    // An agent's labels: /training/<agent>/labels, one task at /training/<agent>/labels/<task>, either as JSON with .json.
    const lb = /^\/training\/([^/]+)\/labels(?:\/([\w.:~-]{1,100}?))?(\.json)?$/.exec(path)
    if (lb && deps.annotate) {
      const an = deps.annotate
      const [agent, task, json] = [decodeURIComponent(lb[1]), lb[2], !!lb[3]]
      if (!agents.some((a) => a.name === agent)) return writePage(req, res, notFoundPage(url.pathname))
      const caller = { did: who.did, handle: who.handle }
      const { annotateErrorText, labelsPage, labelTaskPage, labelsPath, answersFromForm } = await import('../annotate-page.ts')
      const back = labelsPath(agent, task)
      try {
        if (json) {
          const body = JSON.stringify(await an.exportTasks(agent, caller, task ? { task } : {}), null, 2)
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${agent.replace(/[^\w.-]/g, '_')}-labels${task ? `-${task}` : ''}.json"` })
          return void res.end(body)
        }
        if (form && !task && form.get('action') === 'replies') {
          const made = await an.create(agent, caller, {})
          return seeOtherWithNotice(res, who.did, labelsPath(agent, made.key), { text: `${sentence(made.says)}` })
        }
        if (form && task && form.get('action') === 'answer') {
          const got = await an.answer(agent, caller, { task, item: form.get('item') ?? '', answers: answersFromForm(form) })
          return seeOther(res, got.next ? `${back}?at=${got.next}` : back)
        }
        if (form && task && form.get('action') === 'delete') {
          await an.remove(agent, caller, { task })
          return seeOtherWithNotice(res, who.did, labelsPath(agent), { text: 'Deleted.' })
        }
        if (form) return seeOther(res, back)
        const list = await an.list(agent, caller)
        if (!task) return writePage(req, res, labelsPage({ agent, list, notice: noticeFor(path) }))
        const one = await an.item(agent, caller, { task, ...(url.searchParams.get('at') ? { at: url.searchParams.get('at') } : {}) })
        return writePage(req, res, labelTaskPage({ agent, one, summary: list.tasks.find((t) => t.key === task), notice: noticeFor(path) }))
      } catch (e) {
        const text = annotateErrorText(e)
        if (text === undefined) return writePage(req, res, notFoundPage(url.pathname))
        log(`training: labels ${agent}${task ? `/${task}` : ''}: ${e instanceof Error ? e.message : e}`)
        if (form || json) return seeOtherWithNotice(res, who.did, form?.get('action') === 'replies' ? labelsPath(agent) : back.replace(/\.json$/, ''), { text, error: true })
        return writePage(req, res, simplePage(500, 'Labels', `<p>${esc(text)}</p>`))
      }
    }
    // One check of an agent: /training/<agent>/checks/<check>.
    const ck = /^\/training\/([^/]+)\/checks\/([^/]+)$/.exec(path)
    if (ck && deps.checkPage) {
      const [agent, check] = [decodeURIComponent(ck[1]), decodeURIComponent(ck[2])]
      if (!agents.some((a) => a.name === agent)) return writePage(req, res, notFoundPage(url.pathname))
      const v = await deps.checkPage({ did: who.did, handle: who.handle, via: 'session' }, agent, check).catch((e: unknown) => void log(`training: check page ${agent}/${check}: ${e instanceof Error ? e.message : e}`))
      if (!v) return writePage(req, res, notFoundPage(url.pathname))
      const { checkPage } = await import('../training-page.ts')
      return writePage(req, res, checkPage({ ...v, notice: noticeFor(path) }))
    }
    // A checkpoint's failing exact-check replays: /training/<key>/checkpoints/<step>.
    const fp = /^\/training\/([a-z2-7]{13})\/checkpoints\/(\d{1,7})$/.exec(path)
    if (fp) {
      const v = await training.get(who.did, fp[1])
      const c = v?.checkpoints.find((x) => x.step === Number(fp[2]))
      const got = v && c ? await training.failures(who.did, fp[1], c.step).catch((e: unknown) => void log(`training: failures ${fp[1]}/${fp[2]}: ${e instanceof Error ? e.message : e}`)) : undefined
      if (!v || !c || !got) return writePage(req, res, notFoundPage(url.pathname))
      return writePage(req, res, failuresPage({ key: fp[1], name: v.run.name, step: c.step, ...(c.name ? { checkpoint: c.name } : {}), failures: got, ...(url.searchParams.get('check') ? { check: url.searchParams.get('check')! } : {}) }))
    }
    // One step's rollouts: /training/<key>/steps/<n>.
    const st = /^\/training\/([a-z2-7]{13})\/steps\/(\d{1,7})$/.exec(path)
    if (st) {
      const got = await training.rollouts(who.did, st[1], Number(st[2])).catch((e: unknown) => void log(`training: rollouts ${st[1]}/${st[2]}: ${e instanceof Error ? e.message : e}`))
      const v = got ? await training.get(who.did, st[1]) : undefined
      if (!got || !v) return writePage(req, res, notFoundPage(url.pathname))
      const sort = url.searchParams.get('sort')
      return writePage(req, res, stepPage({ key: st[1], name: v.run.name, step: got.step, steps: (v.run.rollouts ?? []).map((s) => s.step), rollouts: got.rollouts, sort: sort === 'best' || sort === 'worst' ? sort : 'all' }))
    }
    const key = /^\/training\/([a-z2-7]{13})$/.exec(path)?.[1]
    const view = key ? await training.get(who.did, key) : undefined
    if (!key || !view) return writePage(req, res, notFoundPage(url.pathname))
    if (form) {
      if (form.get('action') === 'retry') {
        // A failed run again, same settings: queued, and a history run's data built anew.
        const run = await training.retry(who.did, key)
        if (run.data.source === 'history') build(who, key)
        log(`training: ${who.handle} retried run ${key}`)
        return seeOtherWithNotice(res, who.did, path, { text: 'Trying again.' })
      }
      if (form.get('action') === 'stop') {
        await training.stop(who.did, key)
        log(`training: ${who.handle} stopped run ${key}`)
        return seeOtherWithNotice(res, who.did, path, { text: 'Stopped.' })
      }
      if (form.get('action') === 'use') {
        const step = Number(form.get('step'))
        try {
          await promote({ did: who.did, handle: who.handle, via: 'session' }, key, step)
          log(`training: ${who.handle} used ${key} step ${step}`)
          return seeOtherWithNotice(res, who.did, path, { text: `${view.run.agent} uses it now.` })
        } catch (e) {
          return seeOtherWithNotice(res, who.did, path, { text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
        }
      }
      if (form.get('action') === 'score-current' && scoreCurrent) {
        try {
          await scoreCurrent({ did: who.did, handle: who.handle, via: 'session' }, key)
          log(`training: ${who.handle} asked to score the current model for ${key}`)
          return seeOtherWithNotice(res, who.did, path, { text: 'Scoring.' })
        } catch (e) {
          return seeOtherWithNotice(res, who.did, path, { text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
        }
      }
      if (form.get('action') === 'evaluate' && evaluate) {
        try {
          await evaluate({ did: who.did, handle: who.handle, via: 'session' }, key)
          log(`training: ${who.handle} asked to evaluate ${key}`)
          return seeOtherWithNotice(res, who.did, path, { text: 'Evaluating.' })
        } catch (e) {
          return seeOtherWithNotice(res, who.did, path, { text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
        }
      }
      return seeOther(res, path)
    }
    // A history run still without its data (its build was lost to restarts): build it again; a running build is reused.
    if (view.run.status === 'queued' && view.run.data.source === 'history' && !view.run.data.dataset) void build(who, key)
    const g = gates
      ? await gates(who.did, view).catch((e: unknown) => {
          log(`training: no gates for ${key}: ${e instanceof Error ? e.message : e}`)
          return undefined
        })
      : undefined
    const est = estimate
      ? await estimate({ did: who.did, handle: who.handle, via: 'session' }, key).catch((e: unknown) => {
          log(`training: no estimate for ${key}: ${e instanceof Error ? e.message : e}`)
          return undefined
        })
      : undefined
    const from = baseName ? await baseName(who.did, view.run.base).catch((e: unknown) => void log(`training: no name for ${view.run.base}: ${e instanceof Error ? e.message : e}`)) : undefined
    // The row checkpoints are compared with: the agent's baseline when it has one (its scores, or none yet while it is made).
    const shown = g?.baseline ? { ...view, run: { ...view.run, current: g.baseline.scores ?? (g.baseline.running ? { status: 'running' as const, model: g.baseline.model ?? '', at: new Date().toISOString() } : undefined), currentAttempt: g.baseline.attempt } } : view
    return writePage(req, res, runPage({ view: shown, agentHandle: ctx.handleOf(view.run.agent) ?? view.run.agent, notice: noticeFor(path), ...(g ? { gates: g.gates, currentName: g.currentName, currentIsNow: g.currentIsNow, live: g.live, baseline: !!g.baseline, queued: g.queued ?? [], autoEval: !!g.autoEval } : {}), ...(est ? { currentCost: est } : {}), ...(from ? { baseName: from } : {}) }))
  }

  return [{ match: (url) => url.pathname === TRAINING_PATH || url.pathname.startsWith(`${TRAINING_PATH}/`), handle: request }]
}
