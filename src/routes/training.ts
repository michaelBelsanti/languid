// /training: the owner's training runs (src/training.ts). Gated to TRAINING_HANDLES.
import type http from 'node:http'
import { newRunPage, runPage, trainingPage } from '../training-page.ts'
import { runFromForm, Training, TRAINING_PATH } from '../training.ts'
import { notFoundPage, sentence, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

export interface TrainingDeps {
  training: Training
  /** The one Training gate (server.ts canTrain). */
  canTrain: (did: string, handle?: string) => boolean
  /** The owner's agents, by name, with their DIDs. */
  agentsOf: (did: string) => { name: string; did?: string }[]
  /** Start the holdout gate for a checkpoint (src/train-promote.ts); throws a sentence when it can't start. */
  promote: (who: { did: string; handle?: string; via: 'session' }, key: string, step: number) => Promise<void>
}

export function trainingRoutes(ctx: PageCtx, deps: TrainingDeps): Route[] {
  const { log, signedInPage, readText, writePage, seeOther, seeOtherWithNotice, takeNotice } = ctx
  const { training, agentsOf, canTrain, promote } = deps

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
      if (form) return seeOther(res, TRAINING_PATH)
      return writePage(req, res, trainingPage({ runs: await training.list(who.did), now: Date.now(), notice: noticeFor(TRAINING_PATH) }))
    }

    if (path === `${TRAINING_PATH}/new`) {
      const checkpoints = async () =>
        (await training.list(who.did)).filter((r) => r.run.sampler && r.run.status === 'done').map((r) => ({ sampler: r.run.sampler!, label: r.run.name }))
      if (form) {
        try {
          const key = await training.create(runFromForm(form, agents, who.did))
          log(`training: ${who.handle} queued run ${key}`)
          return seeOtherWithNotice(res, who.did, `${TRAINING_PATH}/${key}`, { text: 'Queued. A computer running languid train work picks it up.' })
        } catch (e) {
          const text = sentence(e instanceof Error ? e.message : 'That failed. Try again.')
          log(`training: ${who.handle} couldn't queue a run: ${text}`)
          return writePage(req, res, newRunPage({ agents, checkpoints: await checkpoints(), notice: { text, error: true }, form }))
        }
      }
      return writePage(req, res, newRunPage({ agents, agent: url.searchParams.get('agent') ?? undefined, checkpoints: await checkpoints(), notice: noticeFor(path) }))
    }

    const key = /^\/training\/([a-z2-7]{13})$/.exec(path)?.[1]
    const view = key ? await training.get(who.did, key) : undefined
    if (!key || !view) return writePage(req, res, notFoundPage(url.pathname))
    if (form) {
      if (form.get('action') === 'stop') {
        await training.stop(who.did, key)
        log(`training: ${who.handle} stopped run ${key}`)
        return seeOtherWithNotice(res, who.did, path, { text: 'Stopped.' })
      }
      if (form.get('action') === 'use') {
        const step = Number(form.get('step'))
        try {
          await promote({ did: who.did, handle: who.handle, via: 'session' }, key, step)
          log(`training: ${who.handle} asked to use ${key} step ${step}`)
          return seeOtherWithNotice(res, who.did, path, { text: `Checking step ${step} against ${view.run.agent}'s held-out cases. ${view.run.agent} switches to it only if it does at least as well as its model now.` })
        } catch (e) {
          return seeOtherWithNotice(res, who.did, path, { text: sentence(e instanceof Error ? e.message : 'That failed. Try again.'), error: true })
        }
      }
      return seeOther(res, path)
    }
    return writePage(req, res, runPage({ view, notice: noticeFor(path) }))
  }

  return [{ match: (url) => url.pathname === TRAINING_PATH || url.pathname.startsWith(`${TRAINING_PATH}/`), handle: request }]
}
