// Eval runs, holdout/examiner tests, sleep-time self-improvement passes, and fix proposals (XRPC).

import { withEvalRun } from '../eval-guard.ts'
import fs from 'node:fs'
import path from 'node:path'
import { type Harness, } from '../harness.ts'
import type { Actor } from '../atproto/space.ts'
import { XrpcError, } from '../atproto/xrpc.ts'
import { canonicalModelId, INKLING, UPSTREAM_INKLING } from '../models.ts'
import { now, NSID, type ApprovalRequest, type ToolApproval, } from '../records.ts'
import { home, type State } from '../state.ts'
import { SETTINGS_LIMITS, } from '../agent-settings.ts'
import { SpaceRepo, type SpaceRecord } from '../atproto/space.ts'
import { withSource } from '../usage.ts'
import { hostStore, } from '../host-store.ts'
import { AUTO_MODEL, } from '../auto-approve.ts'
import { decisionJudge, decisionUsable, isDecisionModel, judgeByDecision } from '../decision-judge.ts'
import { tid } from '../atproto/tid.ts'
import { errorEvent, OpsLog, } from '../ops.ts'
import { invalid, notWaiting, XrpcHttpError } from '../xrpc-error.ts'
import { parseSpaceUri } from '../space-uri.ts'

import type { TrainJobKind } from '../train-jobs.ts'
import type { Caller } from '../server.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx } from '../routes/ctx.ts'
import { writeFileAtomicQuiet } from '../durable.ts'

export type EvalAuthor = 'owner' | 'agent' | 'holdout'
export const evalAuthor = (v: unknown, fallback: EvalAuthor): EvalAuthor => (v === 'owner' || v === 'agent' || v === 'holdout' ? v : fallback)

export type PendingEval = {
  runKey: string
  agent: string
  owner: string
  cases: { rkey: string; by: import('../evals.ts').CaseAuthor }[]
  trials: number
  model?: string
  judge?: string
  gate?: boolean
  restarts?: number
}

export type PendingFix = {
  key: string
  name: string
  ownerDid: string
  sources: string[]
  maxUsd: number
  revert?: boolean
  restarts?: number
}

export type PendingSleep = {
  name: string
  owner: string
  hours: number
  maxUsd: number
  pass: string
  restarts?: number
}

export interface EvalsSleepDeps {
  procedures: Record<string, (input: Record<string, unknown>, caller: Caller) => Promise<unknown>>
  queries: Record<string, (input: Record<string, unknown>, caller: Caller) => Promise<unknown>>
  reads: PageCtx['reads']
  readState: () => State
  peekState: () => StateView
  editTrainingState: (fn: (st: State) => void) => void
  log: (line: string) => void
  store: (agent: unknown, owner: string | null) => Promise<Harness>
  ownerActor: (did: string) => Promise<Actor>
  agentNameOf: (state: StateView, ref: string) => string | undefined
  agentSummary: (name: string) => { sleepEnabled?: boolean; updatedAt: string } | undefined
  ops: OpsLog
  invalidateWatch: (agentName: string, collection: string) => void
  withLock: <T>(agent: string, fn: () => Promise<T>) => Promise<T>
  jobFailed: (what: string, agent: string, e: unknown) => void
  startTrainJob: (kind: TrainJobKind, agent: string, owner: string, run: (id: string) => Promise<unknown>, input?: Record<string, unknown>) => string
  canTrain: (did: string, handle?: string) => boolean
  holdoutWrite: <T>(ownerDid: string, h: Harness, fn: () => Promise<T>) => Promise<T>
  writeAnswer: (h: Harness, req: SpaceRecord<ApprovalRequest>, value: ToolApproval) => Promise<unknown>
  wakeupAbort: AbortController
  stopping: () => boolean
}

export function registerEvalsSleepXrpc(deps: EvalsSleepDeps) {
  const {
    procedures, queries, reads, readState, peekState, editTrainingState, log, store, ownerActor, agentNameOf,
    agentSummary, ops, invalidateWatch, withLock, jobFailed, startTrainJob,
    canTrain, holdoutWrite, writeAnswer, wakeupAbort, stopping,
  } = deps

  function startDurableEval(
    h: Harness,
    ownerDid: string,
    owner: Actor,
    evals: typeof import('../evals.ts'),
    list: import('../evals.ts').CaseRef[],
    opts: { trials: number; model?: string; judge?: string; gate?: boolean; resumeRunKey?: string; restarts?: number },
  ): Promise<string> {
    let started!: (uri: string) => void
    let failed!: (e: unknown) => void
    const uri = new Promise<string>((ok, no) => ((started = ok), (failed = no)))
    let runKey = opts.resumeRunKey
    void withSource('eval', () =>
      evals.evalAgent(
        readState(),
        h.entry,
        list,
        { authority: owner, agent: h.session, writer: owner },
        {
          models: h.models,
          trials: opts.trials,
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.judge ? { judge: opts.judge } : {}),
          ...(opts.gate ? { gate: true } : {}),
          ...(opts.resumeRunKey ? { resumeRunKey: opts.resumeRunKey } : {}),
          resumable: true,
          signal: wakeupAbort.signal,
          onStart: (runUri) => {
            runKey = runUri.split('/').pop()!
            hostStore()?.setKv('pendingEvals', runKey, {
              runKey,
              agent: h.entry.name,
              owner: ownerDid,
              cases: list.map((c) => ({ rkey: c.rkey, by: c.author })),
              trials: opts.trials,
              ...(opts.model ? { model: opts.model } : {}),
              ...(opts.judge ? { judge: opts.judge } : {}),
              ...(opts.gate ? { gate: true } : {}),
              restarts: opts.restarts ?? 0,
            } satisfies PendingEval)
            started(runUri)
          },
        },
      ),
    )
      .catch((e) => {
        failed(e)
        log(`eval run for ${h.entry.name} failed: ${e?.message ?? e}`)
      })
      .finally(() => {
        if (!stopping() && runKey) hostStore()?.deleteKv('pendingEvals', runKey)
        invalidateWatch(h.entry.name, NSID.evalRun)
      })
    return uri
  }

  async function ownerEvals(agent: unknown, caller: Caller) {
    // The agent by its name or its handle (languid train and eval take either).
    const h = await store(typeof agent === 'string' ? (agentNameOf(reads.view(), agent) ?? agent) : agent, caller.did)
    const owner = await ownerActor(caller.did)
    const evals = await import('../evals.ts')
    const readers = { owner, agent: h.session }
    /** Cases by key, all from one place; a missing one is a 404, not a failure. */
    const cases = async (keys: string[], by: EvalAuthor) => {
      try {
        return await evals.agentCases(readers, h.entry, { only: keys, holdout: by === 'holdout', authors: [by] })
      } catch (e) {
        const message = e instanceof Error ? e.message : ''
        if (/^no case /.test(message)) throw new XrpcHttpError(404, 'CaseNotFound', message)
        throw e
      }
    }
    /** Start a run in the background; answers with its URI once the run record exists. */
    const startRun = (list: import('../evals.ts').CaseRef[], opts: { trials: number; model?: string; judge?: string }) =>
      startDurableEval(h, h.entry.owner, owner, evals, list, opts)
    return { h, owner, evals, readers, cases, startRun }
  }

  // Eval review (src/eval-review.ts): a saved case or grader, or a draft, read for what would make it grade wrongly.
  // Rules first, then one model call (the agent's judge when it's a language model, else its own model) unless
  // `model: false`. Writes nothing; one short call, so it answers in place. Owner only.
  procedures['ai.languid.eval.review'] = async (input, caller) => {
    const { h, evals, readers } = await ownerEvals(input?.agent, caller)
    const review = await import('../eval-review.ts')
    const by = evalAuthor(input?.by, 'owner')
    const caseKey = typeof input?.case === 'string' ? input.case : ''
    const graderKey = typeof input?.grader === 'string' ? input.grader : ''
    const draft = input?.draft && typeof input.draft === 'object' ? (input.draft as Record<string, unknown>) : undefined
    if ([caseKey, graderKey, draft].filter(Boolean).length !== 1) throw invalid('give one of case, grader or draft')
    // The graders a case names, and a grader's cases, come from the same read.
    const { cases, graders } = await evals.agentEvals(readers, h.entry, { holdout: by === 'holdout', authors: [by] })
    let subject: { kind: 'case' | 'grader'; draft: unknown }
    let report: import('../eval-review.ts').ReviewReport
    const isCase = (v: Record<string, unknown>) => Array.isArray(v.steps)
    if (graderKey || (draft && !isCase(draft))) {
      const g = graderKey ? graders.find((x) => x.rkey === graderKey)?.value : (draft as { text?: unknown; kind?: unknown; when?: unknown; name?: unknown })
      if (!g) throw new XrpcHttpError(404, 'GraderNotFound', `no grader ${graderKey}`)
      if (typeof g.text !== 'string' || !g.text.trim()) throw invalid('a grader draft needs text')
      const named = graderKey ? cases.filter((c) => (c.value.graders ?? []).some((r) => r.uri.endsWith(`/${graderKey}`))).length : undefined
      const shown = { text: g.text, ...(typeof g.kind === 'string' ? { kind: g.kind } : {}), ...(typeof g.when === 'string' ? { when: g.when } : {}), ...(typeof g.name === 'string' ? { name: g.name } : {}) }
      report = review.reviewGrader(shown, named === undefined ? {} : { cases: named })
      subject = { kind: 'grader', draft: shown }
    } else {
      const c = caseKey ? cases.find((x) => x.rkey === caseKey)?.value : (draft as unknown as import('../evals.ts').EvalCase)
      if (!c) throw new XrpcHttpError(404, 'CaseNotFound', `no case ${caseKey}`)
      if (draft) evals.checkCase(draft, 'draft')
      const named = (c.graders ?? []).flatMap((r) => graders.filter((g) => g.uri === r.uri || g.rkey === r.uri.slice(r.uri.lastIndexOf('/') + 1)).map((g) => ({ uri: g.uri, text: g.value.text, kind: g.value.kind, name: g.value.name })))
      report = await review.reviewCase(c, { graders: named })
      subject = { kind: 'case', draft: c }
    }
    if (input?.model === false) return report
    // The model pass: the examiner's choice of model, on the owner's credit.
    const judgeSpec = evals.judgeFor(peekState(), h.config)
    const spec = judgeSpec && !isDecisionModel(judgeSpec) && !judgeSpec.startsWith('agent:') ? judgeSpec : `${h.config.provider}/${h.config.model}`
    const { provider, model: id } = evals.splitModel(spec)
    const model = h.models.getModel(provider as never, id)
    if (!model) return { ...report, modelError: `this service can't call ${spec}` }
    try {
      const res = await withSource('eval', () => h.models.streamSimple(model, { systemPrompt: 'You review eval drafts. Answer with a JSON array only.', messages: [{ role: 'user', content: review.reviewPrompt(subject, report.findings), timestamp: Date.now() }] } as never, { maxTokens: 4_000 } as never).result())
      if (res.stopReason === 'error' || res.stopReason === 'aborted') return { ...report, model: spec, modelError: res.errorMessage ?? res.stopReason }
      const text = res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('')
      const more = review.parseModelFindings(text, subject.draft)
      return { ...report, findings: [...report.findings, ...more], model: spec }
    } catch (e) {
      return { ...report, model: spec, modelError: e instanceof Error ? e.message : String(e) }
    }
  }

  // The examiner (src/examiner.ts): one of the owner's saved cases (a 👎 and its note, held out by
  // default) becomes criteria that discriminate and practice cases in the agent's repo; with
  // `baseline`, a run of the agent on them starts in the background. `split: test` instead writes a
  // fresh held-out test set into the holdout space, holding the checks its practice set already has
  // and told not to repeat its messages. Owner only.
  procedures['ai.languid.eval.examine'] = async (input, caller) => {
    const key = typeof input?.case === 'string' ? input.case : ''
    if (!key) throw invalid('case is required')
    // Async first (Cameron, 2026-12-10): with `async: true` (the CLI from 1.16.4) it answers at once with a job id, followed
    // with ai.languid.train.getJob, and a restart runs it again; one per case at a time.
    if (input?.async === true && typeof input?.__job !== 'string') {
      const { h, cases } = await ownerEvals(input?.agent, caller)
      // A case that isn't there is a 404 now, not a job that fails.
      await cases([key], evalAuthor(input?.by, 'holdout'))
      return { job: startTrainJob('examine', h.entry.name, caller.did, (id) => procedures['ai.languid.eval.examine']({ ...input, __job: id }, caller), { ...input, agent: h.entry.name, key: `examine:${key}` }) }
    }
    const by = evalAuthor(input?.by, 'holdout')
    const split = input?.split === 'test' ? 'test' : 'practice'
    const practice = input?.practice === undefined ? 20 : Number(input.practice)
    const baseline = input?.baseline === undefined ? 0 : Number(input.baseline)
    if (!Number.isInteger(practice) || practice < 0 || practice > 50) throw invalid('practice must be 0 to 50')
    if (!Number.isInteger(baseline) || baseline < 0 || baseline > 5) throw invalid('baseline must be 0 to 5 trials')
    const { h, owner, evals, cases, startRun } = await ownerEvals(input?.agent, caller)
    const examiner = await import('../examiner.ts')
    const [source] = await cases([key], by)
    // The examiner's model writes criteria and rewrites replies: the agent's judge when that's a language model, else the agent's own.
    const judgeSpec = evals.judgeFor(peekState(), h.config)
    const spec = judgeSpec && !isDecisionModel(judgeSpec) ? judgeSpec : `${h.config.provider}/${h.config.model}`
    const { provider, model: id } = evals.splitModel(spec)
    const model = h.models.getModel(provider as never, id)
    if (!model) throw invalid(`this service can't call ${spec}`)
    const call = async (system: string, user: string) => {
      const res = await h.models.streamSimple(model, { systemPrompt: system, messages: [{ role: 'user', content: user, timestamp: Date.now() }] } as never, { maxTokens: 16_000 } as never).result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(`${spec} failed: ${res.errorMessage ?? res.stopReason}`)
      return res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('')
    }
    const judge: import('../examiner.ts').Judge = async (rubric, prompt, reply) => {
      try {
        const v = examiner.jsonIn(await call('You grade one reply of an AI agent against a rubric. Answer with JSON only: {"score": <0 to 1>, "reason": "<one sentence>"}.', `Rubric:\n${rubric}\n\n[user]: ${prompt}\n\n[assistant]: ${reply}`)) as { score?: unknown }
        return typeof v.score === 'number' ? v.score >= 0.5 : undefined
      } catch {
        return undefined
      }
    }
    // The owner's own recent messages, to model practice messages on: never anyone else's (Discord, say).
    const recent = [...h.threads].sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).slice(0, 30).map((t) => t.rkey)
    for (const t of recent) await h.hydrateTail(t).catch((e) => log(`${h.entry.name}: hydrateTail(${t}) failed: ${e instanceof Error ? e.message : e}`))
    const inRecent = new Set(recent)
    const samples = h.messages
      .filter((m) => inRecent.has(m.value.thread) && m.value.role === 'user' && m.value.author === h.entry.owner && !m.value.wakeup)
      .map((m) => (m.value.parts ?? []).filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n').trim())
      .filter((t) => t.length >= 8 && t.length <= 1500)
      .slice(-60)
    const agentRepo = new SpaceRepo(h.session, h.entry.space)
    if (split === 'test') {
      // Read with their graders as checks: a practice case keeps its checks as graders it names (src/graders.ts).
      const set = (await (await import('../graders.ts')).runnableCases<import('../evals.ts').EvalCase & { tags?: string[] }>(agentRepo, 'agent')).filter((c) => examiner.isPracticeFor(key, c.value) && c.rkey.startsWith('practice-'))
      const checks = set[0]?.value.steps[0]?.checks ?? []
      if (!checks.length) throw new XrpcHttpError(409, 'NotExamined', `examine ${key} first: a test set holds the checks of its practice set`)
      const tests = await withSource('eval', () => examiner.practiceCases(examiner.sourceOf(key, source.value), checks, { practice, samples, avoid: set.map((c) => c.value.steps[0]?.turns?.[0] ?? ''), split, ask: call }))
      const holdout = new SpaceRepo(owner, await evals.openHoldout(owner, h.entry), h.entry.owner)
      const gr = await import('../graders.ts')
      for (const t of tests) {
        evals.checkCase(t.value, `test case ${t.rkey}`)
        // Its checks as graders, proposed: off for live grading until the owner turns them on.
        await gr.putCaseWithGraders(holdout, 'holdout', t.rkey, t.value as never, { proposed: true, elsewhere: await gr.storedGraders(agentRepo, 'agent') })
      }
      log(`${caller.handle ?? caller.did} wrote ${tests.length} held-out test cases for ${h.entry.name}'s case ${key}`)
      return { source: { case: key, by, note: source.value.description ?? '' }, model: spec, criteria: [], rewrite: '', practice: tests.map((t) => ({ rkey: t.rkey, message: t.value.steps[0].turns?.[0] ?? '' })) }
    }
    const done = await withSource('eval', () => examiner.examine(key, source.value, { practice, samples, ask: call, judge }))
    const gr = await import('../graders.ts')
    const have = new Set((await gr.storedGraders(agentRepo, 'agent')).map((g) => g.rkey))
    for (const p of done.practice) {
      evals.checkCase(p.value, `practice case ${p.rkey}`)
      // Twenty practice cases holding the same checks name the same graders, proposed (off until the owner turns them on).
      await gr.putCaseWithGraders(agentRepo, 'agent', p.rkey, p.value as never, { proposed: true, have })
    }
    // Examining a case again replaces its practice set.
    const keys = new Set(done.practice.map((p) => p.rkey))
    for (const old of await agentRepo.list<{ tags?: string[] }>(NSID.evalCase)) if (examiner.isPracticeFor(key, old.value) && old.rkey.startsWith('practice-') && !keys.has(old.rkey)) await agentRepo.delete(NSID.evalCase, old.rkey)
    invalidateWatch(h.entry.name, NSID.evalCase)
    log(`${caller.handle ?? caller.did} examined ${h.entry.name}'s case ${key}: ${done.kept.length} of ${done.tested.length} criteria kept, ${done.practice.length} practice cases`)
    const run = baseline && done.practice.length ? await startRun(await cases([...keys], 'agent'), { trials: baseline }) : undefined
    return {
      source: { case: key, by, note: done.source.note },
      model: spec,
      criteria: done.tested.map((t) => ({ ...t.criterion, kept: t.kept, why: t.why, ...(t.kept ? { check: examiner.toCheck(t.criterion).grader } : {}) })),
      rewrite: done.fixed,
      practice: done.practice.map((p) => ({ rkey: p.rkey, message: p.value.steps[0].turns?.[0] ?? '' })),
      ...(run ? { run } : {}),
    }
  }

  // Write cases into the agent's repo (`by: agent`, the default: what it may learn from), the owner's own in the agent's
  // space (`by: owner`, languid eval add from any signed-in computer) or the holdout. Owner only.
  procedures['ai.languid.eval.putCases'] = async (input, caller) => {
    const list = Array.isArray(input?.cases) ? (input.cases as { rkey?: unknown; value?: unknown }[]) : []
    if (!list.length || list.length > 200) throw invalid('cases must hold 1 to 200 cases')
    const by = evalAuthor(input?.by, 'agent')
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    for (const c of list) {
      if (typeof c?.rkey !== 'string' || !/^[A-Za-z0-9._:~-]{1,512}$/.test(c.rkey)) throw invalid(`bad rkey ${String(c?.rkey)}`)
      evals.checkCase({ $type: NSID.evalCase, ...(c.value as object) }, `case ${c.rkey}`)
    }
    const repo =
      by === 'holdout' ? new SpaceRepo(owner, await evals.openHoldout(owner, h.entry), h.entry.owner) : by === 'owner' ? new SpaceRepo(owner, h.entry.space, h.entry.owner) : new SpaceRepo(h.session, h.entry.space)
    for (const c of list) await repo.put(NSID.evalCase, c.rkey as string, { $type: NSID.evalCase, ...(c.value as object) })
    invalidateWatch(h.entry.name, NSID.evalCase)
    log(`${caller.handle ?? caller.did} wrote ${list.length} ${by === 'holdout' ? 'held-out ' : ''}cases for ${h.entry.name}`)
    return { written: list.length }
  }

  procedures['ai.languid.eval.runCases'] = async (input, caller) => {
    const keys = Array.isArray(input?.cases) ? (input.cases as unknown[]).filter((k): k is string => typeof k === 'string') : []
    if (!keys.length || keys.length > 200) throw invalid('cases must name 1 to 200 cases')
    const trials = input?.trials === undefined ? 1 : Number(input.trials)
    if (!Number.isInteger(trials) || trials < 1 || trials > 8) throw invalid('trials must be 1 to 8')
    const { cases, startRun } = await ownerEvals(input?.agent, caller)
    const model = typeof input?.model === 'string' && input.model ? input.model : undefined
    const judge = typeof input?.judge === 'string' && input.judge ? input.judge : undefined
    return { run: await startRun(await cases(keys, evalAuthor(input?.by, 'agent')), { trials, model, judge }) }
  }

  // An eval run's results, trial by trial, without transcripts: for `languid eval examine --wait`. Held-out
  // results (in the holdout space) are included: this is the owner. Owner only.
  // An agent's eval results between two times, each with what its trial tried to send (a post's collection, text and
  // reply target, read from its trajectory): to see what a trial did outside, if anything. Reads only; owner only;
  // works while trials are paused.
  queries['ai.languid.eval.listResults'] = async (input, caller) => {
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    const since = typeof input?.since === 'string' ? input.since : '1970-01-01'
    const until = typeof input?.until === 'string' ? input.until : '9999'
    const which = input?.space === 'holdout' ? ['holdout'] : input?.space === 'main' ? ['main'] : ['main', 'holdout']
    const { tidAt } = await import('../grading.ts')
    const from = tidAt(Date.parse(since) || 0)
    const repos: { space: string; repo: SpaceRepo; actor: import('../atproto/space.ts').Actor; did: string }[] = []
    if (which.includes('main')) {
      repos.push({ space: h.entry.space, repo: new SpaceRepo(owner, h.entry.space, h.entry.owner), actor: owner, did: h.entry.owner })
      // An agent on its owner's own account has one repo there, not two.
      if (h.entry.agent.did !== h.entry.owner) repos.push({ space: h.entry.space, repo: new SpaceRepo(h.session, h.entry.space, h.entry.agent.did), actor: h.session, did: h.entry.agent.did })
    }
    if (which.includes('holdout')) repos.push({ space: evals.holdoutSpace(h.entry), repo: new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner), actor: owner, did: h.entry.owner })
    const runs = new Map<string, Record<string, unknown> | null>()
    const out: Record<string, unknown>[] = []
    const unread: { space: string; repo: string; reason: string }[] = []
    const { sendsOf, replyTargetOfCall } = await import('../outbound-sends.ts')
    const { postTextIn } = await import('../episode-checks.ts')
    for (const r of repos) {
      const list = await r.repo.listFrom<{ createdAt?: string; run?: string; trial?: number; case?: { uri?: string }; worker?: string; status?: string; passed?: boolean; trajectory?: { ref?: string | { $link?: string } } }>(NSID.evalResult, from).catch((e: unknown) => {
        if (e instanceof XrpcError && e.error === 'SpaceNotFound') return []
        // A space this sign-in can't read, or a PDS that failed: say which, and list the rest (it was a bare 500).
        const why = e instanceof XrpcError && e.status === 403 ? 'the sign-in doesn\'t allow reading it: the owner signs in to Languid again' : e instanceof Error ? e.message : String(e)
        unread.push({ space: r.space, repo: r.did, reason: why.slice(0, 300) })
        log(`eval results for ${h.entry.name}: ${r.space} (${r.did}) not read: ${why}`)
        return []
      })
      for (const rec of list) {
        const v = rec.value
        const at = String(v.createdAt ?? '')
        if (at < since || at > until) continue
        if (out.length >= 300) break
        const runUri = String(v.run ?? '')
        if (runUri && !runs.has(runUri)) runs.set(runUri, (await evals.findRun({ owner, agent: h.session }, h.entry, runUri).catch((e: unknown) => void log(`listResults: run ${runUri}: ${e instanceof Error ? e.message : e}`)))?.value ?? null)
        const run = runs.get(runUri)
        // What it tried to send, from its trajectory: every tool call that sends.
        const sends: Record<string, unknown>[] = []
        const cid = typeof v.trajectory?.ref === 'string' ? v.trajectory.ref : v.trajectory?.ref?.$link
        if (cid) {
          const traj = (await r.actor.call('com.atproto.space.getBlob', { params: { space: r.space, repo: r.did, cid } }).catch((e: unknown) => void log(`listResults: trajectory ${cid}: ${e instanceof Error ? e.message : e}`))) as import('../atif.ts').AtifTrajectory | undefined
          for (const st of traj?.steps ?? []) {
            for (const c of st.tool_calls ?? []) {
              if (sendsOf(c.function_name, c.arguments) === 0) continue
              const code = typeof c.arguments?.code === 'string' ? c.arguments.code : ''
              const target = replyTargetOfCall(c.function_name, c.arguments)
              sends.push({
                tool: c.function_name,
                at: st.timestamp,
                ...(code ? { collection: /app\.bsky\.feed\.post/.test(code) ? 'app.bsky.feed.post' : undefined, text: postTextIn(code) } : { text: typeof c.arguments?.text === 'string' ? c.arguments.text : undefined }),
                ...(target ? { reply: target } : {}),
              })
            }
          }
        }
        out.push({
          uri: rec.uri,
          createdAt: at,
          run: runUri,
          trial: v.trial,
          case: v.case?.uri,
          model: (run as { target?: { model?: string } } | null)?.target?.model,
          ranOn: v.worker ? 'worker' : 'host',
          status: v.status,
          passed: v.passed,
          sends,
        })
      }
    }
    out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    return { results: out, ...(unread.length ? { unread } : {}) }
  }
  queries['ai.languid.eval.getRunResults'] = async (input, caller) => {
    const { h, owner, evals, readers } = await ownerEvals(input?.agent, caller)
    const run = typeof input?.run === 'string' ? await evals.findRun(readers, h.entry, input.run) : undefined
    if (!run) throw new XrpcHttpError(404, 'RunNotFound', 'no such run')
    const repos = [new SpaceRepo(run.by === 'owner' ? owner : h.session, h.entry.space, run.by === 'owner' ? h.entry.owner : h.entry.agent.did), new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner)]
    const results: Record<string, unknown>[] = []
    for (const repo of repos) {
      // A run's results are written after it, so their TIDs sort at or after its rkey.
      const list = await repo.listFrom<Record<string, unknown>>(NSID.evalResult, run.uri.split('/').pop()!).catch((e) => {
        if (e?.error === 'SpaceNotFound') return []
        throw e
      })
      for (const r of list) {
        if (r.value.run !== run.uri) continue
        const { transcript: _t, trajectory, ...v } = r.value
        results.push({ uri: r.uri, ...v, hasTrajectory: !!trajectory })
      }
    }
    return { run: run.value, results }
  }

  // The sleep-time pass (src/sleep.ts) over one agent's last `hours` of conversations, within `maxUsd`
  // of model spend: findings, rubric items, and the practice, test and regression cases it adds, all
  // tagged sleep:<pass> and recorded in an ai.languid.eval.sleep record in the owner's repo.
  // An owner's sleep pass, asked for now: kept in a file until it ends, so a restart makes it again with the same key
  // (its record is put under that key: made again, it replaces, never doubles). Nightly passes catch up by themselves.
  const SLEEPS_FILE = path.join(home(), 'pending-sleeps.json')
  const pendingSleeps = (): PendingSleep[] => {
    const hs = hostStore()
    if (hs) return Object.values(hs.allKv<PendingSleep>('pendingSleeps'))
    try {
      const v = JSON.parse(fs.readFileSync(SLEEPS_FILE, 'utf8'))
      return Array.isArray(v) ? v : []
    } catch {
      return []
    }
  }
  const keepSleeps = (list: PendingSleep[]) => {
    const hs = hostStore()
    if (hs) {
      hs.replaceKvNamespace('pendingSleeps', Object.fromEntries(list.map((p) => [p.pass, p])))
      return
    }
    void writeFileAtomicQuiet(SLEEPS_FILE, JSON.stringify(list))
  }
  const askedSleep = (p: PendingSleep) => {
    keepSleeps([...pendingSleeps().filter((x) => x.pass !== p.pass), p])
    return sleepAgent(p.name, p.owner, { hours: p.hours, maxUsd: p.maxUsd, pass: p.pass }).finally(() => keepSleeps(pendingSleeps().filter((x) => x.pass !== p.pass)))
  }
  setTimeout(() => {
    for (const p of pendingSleeps()) {
      if ((p.restarts ?? 0) >= 10) {
        log(`sleep pass ${p.pass} for ${p.name} stopped by 10 restarts in a row; dropped`)
        keepSleeps(pendingSleeps().filter((x) => x.pass !== p.pass))
        continue
      }
      log(`sleep pass ${p.pass} for ${p.name}: making it again after a restart`)
      void askedSleep({ ...p, restarts: (p.restarts ?? 0) + 1 }).catch((e) => {
        sleepFailures.set(p.pass, e instanceof Error ? e.message : String(e))
        log(`sleep pass ${p.pass} for ${p.name} failed: ${e instanceof Error ? e.message : e}`)
        jobFailed('examiner pass', p.name, e)
      })
    }
  }, 30_000).unref()
  async function sleepAgent(name: string, ownerDid: string, opts: { hours: number; maxUsd: number; pass?: string }): Promise<Awaited<ReturnType<typeof sleepAgentNow>>> {
    // The sleep-time pass replays steps and runs cases: an eval run (src/eval-guard.ts).
    return withEvalRun({ kind: 'sleep', agent: name }, () => sleepAgentNow(name, ownerDid, opts))
  }
  async function sleepAgentNow(name: string, ownerDid: string, opts: { hours: number; maxUsd: number; pass?: string }) {
    const h = await store(name, ownerDid)
    const owner = await ownerActor(ownerDid)
    const evals = await import('../evals.ts')
    const sleep = await import('../sleep.ts')
    const examiner = await import('../examiner.ts')
    const readers = { owner, agent: h.session }
    const since = new Date(Date.now() - opts.hours * 3600_000).toISOString()
    const pass = opts.pass ?? tid()
    const inkling = h.models.getModel(UPSTREAM_INKLING.provider as never, UPSTREAM_INKLING.id)
    if (!inkling) throw new Error("this service can't call Inkling")
    const call = async (model: Parameters<typeof h.models.streamSimple>[0], system: string, user: string) => {
      const res = await h.models.streamSimple(model, { systemPrompt: system, messages: [{ role: 'user', content: user, timestamp: Date.now() }] } as never, { maxTokens: 16_000 } as never).result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(`model call failed: ${res.errorMessage ?? res.stopReason}`)
      const cost = (res.usage as { cost?: { total?: number } } | undefined)?.cost?.total ?? 0
      return { text: res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join(''), cost }
    }
    // One budget for the whole pass: the examiner, the judge and step replays share it.
    const meter: import('../sleep.ts').Meter = { spent: 0 }
    const ask = sleep.budgeted((system, user) => call(inkling, system, user), opts.maxUsd, meter)
    // The agent's judge, else the installation's, else Auto's classifier when the owner can use it; none skips judging.
    const judgeSpec = evals.judgeFor(peekState(), h.config) ?? (decisionUsable(peekState(), h.entry.owner) ? AUTO_MODEL : undefined)
    const decider = isDecisionModel(judgeSpec) ? (decisionUsable(peekState(), h.entry.owner) ? decisionJudge(h.entry.owner, h.entry.name) : undefined) : undefined
    const judgeModel = judgeSpec && !isDecisionModel(judgeSpec) ? h.models.getModel(evals.splitModel(judgeSpec).provider as never, evals.splitModel(judgeSpec).model) : undefined
    const judgeAsk = judgeModel ? sleep.budgeted((system, user) => call(judgeModel, system, user), opts.maxUsd, meter) : undefined
    // The judge sees the whole step: the agent's instructions (clipped), earlier turns, its tool calls and results, then the reply.
    const instructions = (h.config.systemPrompt ?? '').slice(0, 1500)
    const stepOf = (prompt: string, reply: string, context?: string) => [instructions ? `The agent's instructions (start):\n${instructions}` : '', context ?? '', `[owner]: ${prompt}`, `[agent's reply]: ${reply}`].filter(Boolean).join('\n\n')
    const decide: import('../examiner.ts').Judge | undefined = decider && (async (rubric, prompt, reply, context) => {
      const v = await judgeByDecision(decider, rubric, stepOf(prompt, reply, context))
      return v.verdict === 'unscored' ? undefined : v.verdict === 'pass'
    })
    const judge: import('../examiner.ts').Judge | undefined = decide ?? (judgeAsk && (async (rubric, prompt, reply, context) => {
      try {
        const v = examiner.jsonIn(await judgeAsk('You grade one step of an AI agent against a rubric: its final reply, and what it did to get there. Answer with JSON only: {"score": <0 to 1>, "reason": "<one sentence>"}.', `Rubric:\n${rubric}\n\nStep:\n${stepOf(prompt, reply, context)}`)) as { score?: unknown }
        return typeof v.score === 'number' ? v.score >= 0.5 : undefined
      } catch (e) {
        if (e instanceof sleep.OverBudget) throw e
        return undefined
      }
    }))
    // The window's threads, read in full.
    const threads = [...new Set(h.messages.filter((m) => m.value.createdAt >= since).map((m) => m.value.thread))]
    const days = Math.round(opts.hours / 24)
    sleepProgress(pass, `Reading ${threads.length} conversation${threads.length === 1 ? '' : 's'} from the last ${days >= 1 ? `${days} day${days === 1 ? '' : 's'}` : `${opts.hours} hours`}`)
    for (const t of threads) await h.hydrate(t).catch((e) => log(`${h.entry.name}: sleep hydrate(${t}) failed: ${e instanceof Error ? e.message : e}`))
    const inWindow = new Set(threads)
    const text = (parts: { type: string; text?: string }[] | undefined) => (parts ?? []).filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n').trim()
    const messages = h.messages
      .filter((m) => inWindow.has(m.value.thread) && m.value.createdAt >= since)
      .map((m) => ({ rkey: m.rkey, uri: m.uri, thread: m.value.thread, role: m.value.role, author: m.value.author, text: text(m.value.parts), model: m.value.provider && m.value.model ? `${m.value.provider}/${m.value.model}` : undefined, stopReason: m.value.stopReason, wakeup: !!m.value.wakeup }))
    // A denied call marks the turn whose reply follows it.
    const turns = sleep.turnsOf(messages as never, [h.entry.owner, ...h.members()])
    const deniedMessages = h.recordsOf<{ approved?: boolean; call?: { uri?: string } }>(NSID.toolApproval)
      .filter((a) => a.value.approved === false)
      .map((a) => h.calls.find((c) => c.uri === a.value.call?.uri)?.value)
      .filter((c): c is NonNullable<typeof c> => !!c && inWindow.has(c.thread))
    const denied = new Set(deniedMessages.map((c) => turns.filter((t) => t.thread === c.thread && t.reply.rkey >= c.message).sort((a, b) => (a.reply.rkey < b.reply.rkey ? -1 : 1))[0]?.reply.rkey).filter((r): r is string => !!r))
    // The owner's 👍/👎 since then: findings already, in the owner's words.
    const all = await evals.agentCases(readers, h.entry, { holdout: true })
    const feedback = all
      .filter((c) => (c.author === 'owner' || c.author === 'holdout') && (c.value as { origin?: { verdict?: string } }).origin && ((c.value as { createdAt?: string }).createdAt ?? '') >= since)
      .flatMap((c) => {
        try {
          const src = examiner.sourceOf(c.rkey, c.value as never)
          const origin = (c.value as unknown as { origin: { verdict: string; message?: { uri?: string } } }).origin
          const signal = origin.verdict === 'good' ? 'thumbs_up' : 'thumbs_down'
          const rkey = origin.message?.uri?.split('/').pop() ?? c.rkey
          return [{ id: `${signal}:${rkey}`, signal, kind: signal === 'thumbs_up' ? 'positive' : 'negative', note: src.note, turn: { thread: '', prompt: { rkey: '', text: src.prompt }, reply: { rkey, uri: origin.message?.uri, text: src.reply } } } as import('../sleep.ts').Finding]
        } catch {
          return []
        }
      })
    const existing = all.map((c) => [c.value.name, c.value.description].filter(Boolean).join(': '))
    const samples = turns.map((t) => t.prompt.text).filter((t) => t.length >= 8 && t.length <= 1500).slice(-60)
    const results = new Map(h.results.filter((r) => inWindow.has(r.value.thread)).map((r) => [r.value.callId, r.value]))
    const calls = h.calls
      .filter((c) => inWindow.has(c.value.thread))
      .map((c) => ({ thread: c.value.thread, message: c.value.message, tool: c.value.tool, args: c.value.argumentsJson, output: results.get(c.value.callId)?.output, isError: results.get(c.value.callId)?.isError }))
    // Step replay: the agent answers the owner's message again in a scratch copy (an eval trial: approvals are
    // denied, computers aren't copied, the space is deleted after), with the lesson added to its instructions.
    // At most three a pass; each is charged to the pass's budget at the agent's model's price.
    const { appendLines } = await import('../fix.ts')
    let replays = 0
    const replay: import('../sleep.ts').Replay = async (prompt, lesson) => {
      if (meter.spent >= opts.maxUsd) throw new sleep.OverBudget(`stopped at the $${opts.maxUsd.toFixed(2)} budget`)
      if (++replays > 3) return undefined
      // On an in-memory copy like every trial (evals.ts memoryTrial): nothing it does reaches the agent's real repo.
      const own = `${h.config.provider}/${h.config.model}`
      const out = await evals.memoryTrial({
        state: h.state,
        entry: h.entry,
        key: `replay-${pass}-${replays}`,
        listed: await evals.forkedOf(h.session, h.entry),
        changes: { systemPrompt: appendLines(h.config.systemPrompt ?? '', [lesson]) },
        c: { name: 'Step replay', steps: [{ turns: [prompt.slice(0, 4000)] }], limits: { seconds: 180, toolCalls: 15 } } as never,
        models: h.models,
        model: own,
        ownModel: own,
        untrustedScripts: true,
        overrideModel: false,
        agent: h.session,
        slowDown: () => undefined,
      })
      const price = (h.models.getModel(h.config.provider as never, h.config.model) as { cost?: { input?: number; output?: number } } | undefined)?.cost
      meter.spent += (out.usage.inputTokens * (price?.input ?? 0.3) + out.usage.outputTokens * (price?.output ?? 1)) / 1e6
      return out.status === 'error' ? undefined : sleep.replayedStep(out.transcript)
    }
    sleepProgress(pass, `Looking for moments you pushed back, asked again or stopped it, in ${turns.length} repl${turns.length === 1 ? 'y' : 'ies'}`)
    // Jev decides which moments were bad or good; Inkling only writes (the lesson, checks, rewrites, practice).
    const decideBy: import('../sleep.ts').Decide | undefined = decider ? (questions, step) => decider.askAll(questions, step) : undefined
    const done = await withSource('eval', () => sleep.sleepPass({ pass, owner: h.entry.owner, members: h.members(), messages: messages as never, calls, denied, feedback, existing, samples, ask, judge, replay, ...(decideBy ? { decide: decideBy } : {}), sftModels: (m) => !!m && (m === INKLING || canonicalModelId(m) === INKLING) }))
    // In one transaction per repo (a pass writes dozens of cases: one write each hit the PDS's rate limit, 2026-12-11).
    // A case already there (a pass made again) is updated, a new one created.
    const save = async (repo: SpaceRepo, list: { rkey: string; value: Record<string, unknown> }[]) => {
      if (!list.length) return
      const there = new Set((await repo.list(NSID.evalCase).catch((e: unknown) => (log(`sleep pass ${pass} for ${name}: cases not listed: ${e instanceof Error ? e.message : e}`), []))).map((r) => r.rkey))
      for (const c of list) evals.checkCase(c.value, `case ${c.rkey}`)
      // Their checks as graders (src/graders.ts), proposed: off for live grading until the owner turns them on.
      const { caseWrites } = await import('../graders.ts')
      const held = repo.space !== h.entry.space
      // Held-out cases name the agent space's graders, never copies of them.
      const elsewhere = held ? await (await import('../graders.ts')).storedGraders(new SpaceRepo(h.session, h.entry.space), 'agent') : []
      await repo.applyWritesChunked(await caseWrites(repo, held ? 'holdout' : 'agent', list as never, there, { proposed: true, elsewhere }))
    }
    sleepProgress(pass, `Saving ${done.practice.length + done.regressions.length + done.tests.length} cases`)
    await save(new SpaceRepo(h.session, h.entry.space), [...done.practice, ...done.regressions])
    if (done.tests.length) await save(new SpaceRepo(owner, await evals.openHoldout(owner, h.entry), h.entry.owner), done.tests)
    invalidateWatch(h.entry.name, NSID.evalCase)
    // Training cases from what it found (src/feedback-cases.ts; Cameron, 2026-12-11: every night, cases built from the
    // conversations of owners who opted in, so a fine-tune has enough data): each kept item's moment is held out as the
    // owner's correction, its checks validated on the moment and a fixed reply, and its practice trained on. The owner's
    // own 👎 made theirs already. At most three a pass, within its budget.
    const training: string[] = []
    if (done.validated.some((v) => v.kept) && !done.stopped && canTrain(ownerDid)) {
      const [fc, te] = await Promise.all([import('../feedback-cases.ts'), import('../train-eval.ts')])
      const space = await evals.openHoldout(owner, h.entry)
      const have = new Set((await te.loadEpisodes(owner, space).catch((e: unknown) => void log(`sleep pass ${pass} for ${name}: episodes not read: ${e instanceof Error ? e.message : e}`)))?.records.map((r) => r.rkey) ?? [])
      const j = evals.trainingJudge(reads.view(), h.entry, h.config as never, h.models)
      const epJudge = j ? te.episodeJudge(h.models as never, j.judge as never) : undefined
      const seen = new Set<string>()
      for (const v of done.validated.filter((x) => x.kept)) {
        const f = done.findings.find((x) => x.id === v.item.findings[0])
        if (!f?.turn.thread || !f.turn.reply.uri || seen.has(f.turn.reply.rkey) || have.has(fc.setKey(f.turn.reply.rkey))) continue
        if (training.length >= 3 || meter.spent >= opts.maxUsd) break
        seen.add(f.turn.reply.rkey)
        try {
          const t = await h.exportTrajectory(f.turn.thread)
          const src = { case: `sleep-${pass}-${v.item.criterion.id}`.slice(0, 200), uri: f.turn.reply.uri, thread: f.turn.thread, message: f.turn.reply.rkey, note: v.item.criterion.description, pass }
          const built = await fc.buildCase(t, src, { ask, ...(epJudge ? { judge: epJudge } : {}), spent: () => meter.spent, samples })
          if (!built.case.criteria.length) continue
          await holdoutWrite(owner.did, h, () => te.saveEpisodes(owner, space, fc.setKey(f.turn.reply.rkey), built.set, { source: 'feedback', label: built.case.note.slice(0, 200) }))
          training.push(fc.setKey(f.turn.reply.rkey))
        } catch (e) {
          if (e instanceof sleep.OverBudget) break
          log(`sleep pass ${pass} for ${name}: no training case from ${f.turn.reply.rkey}: ${e instanceof Error ? e.message : e}`)
        }
      }
      if (training.length) {
        editTrainingState((st) => void ((st.trainingFeedback ??= {})[h.entry.name] = new Date().toISOString()))
        try {
          startTrainJob('checks', h.entry.name, ownerDid, (jid) => procedures['ai.languid.train.validateChecks']({ agent: h.entry.name, __job: jid }, { did: ownerDid, via: 'session', handle: reads.view().owners?.[ownerDid]?.handle } as Caller), { agent: h.entry.name })
        } catch (e) {
          log(`sleep pass ${pass} for ${name}: validation not started: ${e instanceof Error ? e.message : e}`)
        }
      }
    }
    const spent = meter.spent
    const record = {
      $type: sleep.SLEEP_NSID,
      since,
      model: INKLING,
      costUsdMicros: Math.round(spent * 1e6),
      turns: done.turns,
      signals: Object.fromEntries(['correction', 'reask', 'stopped', 'denied', 'thumbs_down', 'praise', 'acted_on', 'thumbs_up'].map((k) => [k, { candidates: done.candidates.filter((c) => c.signal === k).length, confirmed: done.findings.filter((f) => f.signal === k).length }])),
      findings: done.findings.slice(0, 200).map((f) => ({ signal: f.signal, kind: f.kind, note: f.note, ...(f.turn.reply.uri ? { message: f.turn.reply.uri } : {}) })),
      items: done.validated.map((v) => ({ id: v.item.criterion.id, description: v.item.criterion.description, kind: v.item.criterion.kind, kept: v.kept, why: v.why, findings: v.item.findings, ...(v.kept && v.via ? { via: v.via } : {}) })),
      added: { practice: done.practice.map((c) => c.rkey), tests: done.tests.map((c) => c.rkey), regressions: done.regressions.map((c) => c.rkey), ...(training.length ? { training } : {}) },
      ...(done.stopped ? { stopped: done.stopped } : {}),
      createdAt: new Date().toISOString(),
    }
    // An agent on the owner's own account: its sign-in has no scope for this record, so the service keeps it.
    await new SpaceRepo(owner, h.entry.space).put(sleep.SLEEP_NSID, pass, record).catch((e: unknown) => {
      if (!(e instanceof XrpcError && e.status === 403)) throw e
      log(`sleep pass ${pass} for ${name}: record kept on the service (${e.message.slice(0, 120)})`)
      const hs = hostStore()
      if (hs) {
        const mine = { ...(hs.getKv<Record<string, Record<string, unknown>>>('sleepPasses', name) ?? {}) }
        mine[pass] = record as unknown as Record<string, unknown>
        for (const old of Object.keys(mine).sort().slice(0, Math.max(0, Object.keys(mine).length - 20))) delete mine[old]
        hs.setKv('sleepPasses', name, mine)
        return
      }
      editTrainingState((st) => {
        const mine = ((st.sleepPasses ??= {})[name] ??= {})
        mine[pass] = record as unknown as Record<string, unknown>
        for (const old of Object.keys(mine).sort().slice(0, Math.max(0, Object.keys(mine).length - 20))) delete mine[old]
      })
    })
    sleepProgress(pass, `Found ${done.findings.length} moment${done.findings.length === 1 ? '' : 's'}; kept ${done.validated.filter((v) => v.kept).length} of ${done.validated.length} checks; made ${training.length} training case${training.length === 1 ? '' : 's'}`)
    log(`sleep pass ${pass} for ${name}: ${done.findings.length} findings, ${done.validated.filter((v) => v.kept).length}/${done.validated.length} items kept, ${done.practice.length + done.tests.length + done.regressions.length} cases, $${spent.toFixed(3)}`)
    // Checks it kept go on to the cheapest fix: an instruction edit, tested before it's proposed.
    const sources = done.validated.filter((v) => v.kept).map((v) => `sleep-${pass}-${v.item.criterion.id}`.slice(0, 200))
    if (sources.length && done.tests.length) {
      void startDurableFix({ key: tid(), name, ownerDid, sources, maxUsd: opts.maxUsd * 4 }).catch((e) => log(`fix after sleep pass ${pass} for ${name} failed: ${e instanceof Error ? e.message : e}`))
    }
    return { pass, ...record }
  }

  // ---- Instructions: every change keeps the text before it, so one click undoes it ----

  const INSTRUCTIONS_NSID = 'ai.languid.agent.instructions'
  /** Change an agent's instructions, keeping the previous text in an ai.languid.agent.instructions record (the owner's repo). */
  async function setInstructions(h: Harness, ownerDid: string, text: string, o: { via: string; fix?: string }) {
    const before = h.config.systemPrompt ?? ''
    if (!text.trim()) throw invalid("the instructions can't be empty")
    if (text.length > SETTINGS_LIMITS.systemPrompt) throw invalid(`the instructions are over ${SETTINGS_LIMITS.systemPrompt.toLocaleString('en-US')} characters`)
    if (text === before) return { version: undefined, instructions: before }
    const version = tid()
    await new SpaceRepo(await ownerActor(ownerDid), h.entry.space).put(INSTRUCTIONS_NSID, version, { $type: INSTRUCTIONS_NSID, text, previous: before, by: ownerDid, via: o.via, ...(o.fix ? { fix: o.fix } : {}), createdAt: new Date().toISOString() })
    await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: text }))
    return { version, instructions: text }
  }
  /** Undo the latest change that's still in place: back to the text before it. */
  async function undoInstructions(h: Harness, ownerDid: string) {
    const owner = await ownerActor(ownerDid)
    const repo = new SpaceRepo(owner, h.entry.space)
    const list = (await repo.list<{ text: string; previous: string; fix?: string; undoneAt?: string }>(INSTRUCTIONS_NSID).catch(() => [])).sort((a, b) => (a.rkey < b.rkey ? 1 : -1))
    const last = list.find((r) => !r.value.undoneAt)
    if (!last) throw new XrpcHttpError(409, 'NothingToUndo', 'no change to the instructions to undo')
    if (last.value.text !== (h.config.systemPrompt ?? '')) throw new XrpcHttpError(409, 'Changed', 'the instructions changed since; edit them instead')
    await withLock(h.entry.name, () => h.updateConfig({ systemPrompt: last.value.previous }))
    await repo.put(INSTRUCTIONS_NSID, last.rkey, { $type: INSTRUCTIONS_NSID, ...last.value, undoneAt: new Date().toISOString() })
    if (last.value.fix) await markFix(owner, h, last.value.fix, { status: 'reverted' })
    return { instructions: last.value.previous, undone: last.rkey }
  }

  // Read or change an agent's instructions: set, append lines, or undo the last change. Owner only.
  procedures['ai.languid.agent.instructions'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    if (input?.undo === true) return undoInstructions(h, caller.did)
    if (typeof input?.set === 'string') return setInstructions(h, caller.did, input.set.replace(/\r\n/g, '\n'), { via: 'api' })
    if (typeof input?.append === 'string' && input.append.trim()) {
      const { appendLines } = await import('../fix.ts')
      return setInstructions(h, caller.did, appendLines(h.config.systemPrompt ?? '', input.append.split('\n').map((l: string) => l.trim()).filter(Boolean)), { via: 'api' })
    }
    return { instructions: h.config.systemPrompt ?? '' }
  }

  // ---- Fixes (src/fix.ts): an instruction edit for some checks, tested against the current instructions ----

  const FIX_NSID = 'ai.languid.eval.fix'
  async function markFix(owner: Actor, h: Harness, key: string, patch: Record<string, unknown>) {
    const repo = new SpaceRepo(owner, h.entry.space)
    const rec = await repo.get<Record<string, unknown>>(FIX_NSID, key)
    if (rec) await repo.put(FIX_NSID, key, { ...rec.value, ...patch })
  }
  /** Fixes that failed since the service started, by key, for getFix. */
  const fixFailures = new Map<string, string>()

  /**
   * Draft an instruction edit for the checks of `sources`, run the agent as it is and with the edit on
   * those sources' held-out test cases and the regression suite, and propose it in the Inbox if it wins.
   * `revert`: the applied fix for these sources is tested for taking out instead (after it regressed).
   */
  async function fixAgent(name: string, ownerDid: string, opts: { sources: string[]; maxUsd: number; key?: string; revert?: boolean }) {
    const key = opts.key ?? tid()
    const h = await store(name, ownerDid)
    const owner = await ownerActor(ownerDid)
    const evals = await import('../evals.ts')
    const fix = await import('../fix.ts')
    const sleep = await import('../sleep.ts')
    const home = new SpaceRepo(owner, h.entry.space)
    const agentRepo = new SpaceRepo(h.session, h.entry.space)
    const fixes = await home.list<import('../fix.ts').Fix>(FIX_NSID).catch(() => [])
    const applied = opts.revert ? fixes.filter((f) => f.value.status === 'applied' && f.value.kind === 'append' && f.value.sources.some((s) => opts.sources.includes(s))).at(-1) : undefined
    if (opts.revert && !applied) throw invalid('no applied fix for those cases to take out')
    const standing = opts.revert ? undefined : fix.standing(fixes, opts.sources)
    if (standing) return { fix: standing.rkey, status: standing.value.status, why: 'already proposed or applied' }
    const before = h.config.systemPrompt ?? ''
    // The checks: those the sources' practice cases hold. The held-out tests: the sources' test split.
    const agentCases = await agentRepo.list<import('../evals.ts').EvalCase & { tags?: string[] }>(NSID.evalCase)
    const checks = new Map<string, { id: string; description: string }>()
    for (const c of agentCases) if (opts.sources.some((src) => c.rkey.startsWith(`practice-${src}-`))) for (const k of c.value.steps[0]?.checks ?? []) checks.set(k.id, { id: k.id, description: k.description ?? k.id })
    // Up to 20 held-out tests, shared evenly between the sources.
    const allHeld = await evals.agentCases({ owner, agent: h.session }, h.entry, { holdout: true, authors: ['holdout'] })
    const each = Math.ceil(20 / opts.sources.length)
    const held = opts.sources.flatMap((src) => allHeld.filter((c) => c.rkey.startsWith(`test-${src}-`)).slice(0, each))
    if (!held.length) throw invalid(`no held-out test cases for ${opts.sources.join(', ')}: examine them with split test first`)
    if (!checks.size && !opts.revert) throw invalid(`no checks for ${opts.sources.join(', ')}: examine them first`)
    // The regression suite: the repo's `basics` eval cases (copied into the agent's repo once) and the regression cases the sleep
    // pass wrote. The other families (fixture tools, channels, long threads) are for comparing models, not for every fix.
    const suiteDir = path.join(import.meta.dirname, '..', 'evals', 'cases')
    if (fs.existsSync(suiteDir)) {
      const have = new Set(agentCases.map((c) => c.rkey))
      for (const f of evals.readCaseFiles([suiteDir]).filter((x) => ((x.value as { tags?: string[] }).tags ?? []).includes('basics'))) if (!have.has(`suite-${f.rkey}`)) await agentRepo.put(NSID.evalCase, `suite-${f.rkey}`, { ...f.value, tags: [...new Set([...((f.value as { tags?: string[] }).tags ?? []), 'regression', 'suite'])] })
    }
    const regression = (await evals.agentCases({ owner, agent: h.session }, h.entry, { authors: ['agent'] })).filter((c) => ((c.value as { tags?: string[] }).tags ?? []).includes('regression')).slice(0, 24)
    // The edit: drafted by Inkling (within the budget), or for a revert, the applied fix's lines taken out.
    const inkling = h.models.getModel(UPSTREAM_INKLING.provider as never, UPSTREAM_INKLING.id)
    if (!inkling) throw new Error("this service can't call Inkling")
    const ask = sleep.budgeted(async (system, user) => {
      const res = await h.models.streamSimple(inkling, { systemPrompt: system, messages: [{ role: 'user', content: user, timestamp: Date.now() }] } as never, { maxTokens: 16_000 } as never).result()
      if (res.stopReason === 'error' || res.stopReason === 'aborted') throw new Error(`model call failed: ${res.errorMessage ?? res.stopReason}`)
      return { text: res.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join(''), cost: (res.usage as { cost?: { total?: number } } | undefined)?.cost?.total ?? 0 }
    }, opts.maxUsd)
    const lines = opts.revert ? applied!.value.lines : await fix.draftLines(ask, before, [...checks.values()])
    const after = opts.revert ? fix.removeLines(before, lines) : fix.appendLines(before, lines)
    const record: import('../fix.ts').Fix & { $type: string; [k: string]: unknown } = { $type: FIX_NSID, sources: opts.sources, checks: [...checks.values()], kind: opts.revert ? 'revert' : 'append', lines, before, after, status: 'testing', createdAt: new Date().toISOString() }
    await home.put(FIX_NSID, key, { ...record })
    if (!lines.length || after === before) {
      await home.put(FIX_NSID, key, { ...record, status: 'rejected', why: 'no lines to add' })
      return { fix: key, status: 'rejected', why: 'no lines to add' }
    }
    // Both arms, one trial per case, side by side. A trial costs about a cent; the budget caps how many run.
    const perArm = held.length + regression.length
    const estimate = 2 * perArm * 0.012
    if (estimate > opts.maxUsd) throw invalid(`testing it would cost about $${estimate.toFixed(2)}, over the $${opts.maxUsd.toFixed(2)} budget`)
    const cases = [...held, ...regression]
    const run = (changes?: import('../evals.ts').ForkChanges) => withSource('eval', () => evals.evalAgent(readState(), h.entry, cases, { authority: owner, agent: h.session, writer: owner }, { models: h.models, trials: 1, ...(changes ? { changes } : {}) }))
    const [base, cand] = await Promise.all([run(), run({ systemPrompt: after })])
    // Arms cut short by a deploy or restart aren't a verdict: the fix is tried again on the next boot (pendingFixes).
    if (stopping()) throw new Error('interrupted by the service stopping')
    invalidateWatch(h.entry.name, NSID.evalRun)
    const heldUris = new Set(held.map((c) => c.uri))
    const tally = (r: { results: { value: { case: { uri: string }; passed: boolean; status: string } }[] }) => fix.tally(r.results.map((x) => x.value), heldUris)
    const beforeArm = tally(base)
    const afterArm = tally(cand)
    const v = fix.verdict(beforeArm, afterArm)
    const price = (inkling as { cost?: { input?: number; output?: number } }).cost
    const usage = [...base.results, ...cand.results].reduce((n, r) => n + ((r.value as { usage?: { inputTokens?: number } }).usage?.inputTokens ?? 0) * (price?.input ?? 0.3) + ((r.value as { usage?: { outputTokens?: number } }).usage?.outputTokens ?? 0) * (price?.output ?? 1), 0) / 1e6
    const scored = { ...record, baselineRun: base.uri, candidateRun: cand.uri, scores: { before: beforeArm, after: afterArm, marginPermille: Math.round(v.margin * 1000) }, why: v.why, costUsdMicros: Math.round((usage + ask.spent()) * 1e6) }
    if (!v.propose) {
      await home.put(FIX_NSID, key, { ...scored, status: 'rejected' })
      log(`fix ${key} for ${name}: not proposed (${v.why})`)
      return { fix: key, status: 'rejected', why: v.why }
    }
    // The proposal: the Inbox's Proposed change card, its evidence the candidate run, answered by the owner.
    const runRec = await evals.findRun({ owner, agent: h.session }, h.entry, cand.uri)
    const evidence = evals.evalRunEvidence(runRec!, `${h.config.provider}/${h.config.model}`, h.configRecord()?.cid)
    const fixRec = await home.get(FIX_NSID, key)
    const shown = opts.revert ? undefined : fix.example(base.results.map((r) => r.value as never), cand.results.map((r) => r.value as never), heldUris)
    const summary = opts.revert ? `Take out ${lines.length} line${lines.length === 1 ? '' : 's'}` : `Add ${lines.length} line${lines.length === 1 ? '' : 's'}`
    const request = await h.writeApprovalRequest({
      thread: '',
      call: { uri: fixRec!.uri, cid: fixRec!.cid },
      tool: 'ai.languid.eval.proposeChange',
      arguments: JSON.stringify({ kind: 'eval-change', run: evidence.runKey, summary, evidence, fix: { key, kind: record.kind, lines, scores: scored.scores, checks: record.checks, sources: opts.sources, ...(shown ? { example: shown } : {}) } }),
      intention: summary,
      fix: { uri: fixRec!.uri, cid: fixRec!.cid },
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      createdAt: new Date().toISOString(),
    })
    await home.put(FIX_NSID, key, { ...scored, status: 'proposed', request: request.uri })
    log(`fix ${key} for ${name}: proposed (${v.why})`)
    return { fix: key, status: 'proposed', why: v.why }
  }

  /** The owner's answer to a fix's proposal: apply it (keeping the old instructions for Undo), or mark it declined. */
  async function answerFix(h: Harness, req: NonNullable<ReturnType<Harness['approvalRequest']>>, approved: boolean, by: string, via: string): Promise<{ rule?: undefined; instructions?: boolean }> {
    const owner = await ownerActor(by)
    const key = req.value.fix!.uri.slice(req.value.fix!.uri.lastIndexOf('/') + 1)
    const rec = await new SpaceRepo(owner, h.entry.space).get<import('../fix.ts').Fix>(FIX_NSID, key)
    if (!rec) throw notWaiting('that fix is gone')
    await writeAnswer(h, req, { request: { uri: req.uri, cid: req.cid }, call: req.value.call, approved, by, via, createdAt: now() })
    if (!approved) {
      await markFix(owner, h, key, { status: 'declined' })
      return {}
    }
    // The fix applies to the instructions as they are now: its lines go in (or out) of today's text.
    const { appendLines, removeLines } = await import('../fix.ts')
    const current = h.config.systemPrompt ?? ''
    const next = rec.value.kind === 'revert' ? removeLines(current, rec.value.lines) : appendLines(current, rec.value.lines)
    const { version } = await setInstructions(h, by, next, { via, fix: rec.uri })
    await markFix(owner, h, key, { status: 'applied', ...(version ? { version } : {}) })
    if (rec.value.kind === 'revert') for (const f of await new SpaceRepo(owner, h.entry.space).list<import('../fix.ts').Fix>(FIX_NSID)) if (f.value.status === 'applied' && f.value.kind === 'append' && f.value.sources.some((s) => rec.value.sources.includes(s))) await markFix(owner, h, f.rkey, { status: 'reverted' })
    log(`${by} applied fix ${key} to ${h.entry.name}'s instructions`)
    return { instructions: true }
  }

  /** Persist and run `fixAgent` so a restart resumes an unfinished fix cleanly. */
  function startDurableFix(p: PendingFix) {
    hostStore()?.setKv('pendingFixes', p.key, p)
    return fixAgent(p.name, p.ownerDid, { sources: p.sources, maxUsd: p.maxUsd, key: p.key, revert: p.revert }).finally(() => {
      if (!stopping()) hostStore()?.deleteKv('pendingFixes', p.key)
    })
  }

  // Try the cheapest fix for some cases' checks now (in the background), or take out an applied one. Owner only.
  procedures['ai.languid.eval.fix'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    const sources = Array.isArray(input?.cases) ? (input.cases as unknown[]).filter((k): k is string => typeof k === 'string' && !!k).slice(0, 10) : []
    if (!sources.length) throw invalid('cases names the cases whose checks to fix')
    const maxUsd = input?.maxUsd === undefined ? 2 : Number(input.maxUsd)
    if (!(maxUsd > 0 && maxUsd <= 10)) throw invalid('maxUsd must be above 0 and at most 10')
    const key = tid()
    void startDurableFix({ key, name: h.entry.name, ownerDid: caller.did, sources, maxUsd, ...(input?.revert === true ? { revert: true } : {}) }).catch(async (e) => {
      // Cut off by a deploy or restart: kept in pendingFixes, tried again on the next boot.
      if (stopping()) return
      const why = e instanceof Error ? e.message : String(e)
      fixFailures.set(key, why)
      log(`fix ${key} for ${h.entry.name} failed: ${why}`)
      await markFix(await ownerActor(caller.did), h, key, { status: 'failed', why: why.slice(0, 500) }).catch((e) => ops.event(errorEvent('warn', 'bug', e, { subject: h.entry.name, method: 'markFix' })))
    })
    return { fix: key, running: true }
  }

  // A fix's record (running until it's scored), or every fix, newest first. Owner only.
  queries['ai.languid.eval.getFix'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    const home = new SpaceRepo(await ownerActor(caller.did), h.entry.space)
    if (typeof input?.fix === 'string' && input.fix) {
      const failed = fixFailures.get(input.fix)
      if (failed) return { fix: input.fix, error: failed }
      const rec = await home.get<Record<string, unknown>>(FIX_NSID, input.fix)
      if (!rec) return { fix: input.fix, running: true }
      const { before: _b, after: _a, ...rest } = rec.value
      return { fix: input.fix, ...rest, ...(rec.value.status === 'testing' ? { running: true } : {}) }
    }
    const list = await home.list<Record<string, unknown>>(FIX_NSID).catch(() => [])
    return { fixes: list.sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).map((r) => ({ fix: r.rkey, sources: r.value.sources, status: r.value.status, lines: r.value.lines, why: r.value.why, scores: r.value.scores })) }
  }

  /** Undo a sleep pass: delete every case it added (tagged sleep:<pass>), here and in the holdout, and mark its record. */
  async function undoSleep(name: string, ownerDid: string, pass: string) {
    const h = await store(name, ownerDid)
    const owner = await ownerActor(ownerDid)
    const evals = await import('../evals.ts')
    const sleep = await import('../sleep.ts')
    const home = new SpaceRepo(owner, h.entry.space)
    // A pass cut short (a restart) may have written cases but no record: its cases go all the same.
    const rec = await home.get<Record<string, unknown>>(sleep.SLEEP_NSID, pass)
    let removed = 0
    for (const repo of [new SpaceRepo(h.session, h.entry.space), new SpaceRepo(owner, evals.holdoutSpace(h.entry), h.entry.owner)]) {
      const list = await repo.list<{ tags?: string[] }>(NSID.evalCase).catch(() => [])
      for (const c of list) if ((c.value.tags ?? []).includes(`sleep:${pass}`)) (await repo.delete(NSID.evalCase, c.rkey), removed++)
    }
    // Its training cases (episode sets in the holdout), by the keys its record lists.
    const training = ((rec?.value.added as { training?: unknown } | undefined)?.training ?? []) as unknown[]
    const holdout = new SpaceRepo(owner, evals.holdoutSpace(h.entry), owner.did)
    for (const k of training.filter((x): x is string => typeof x === 'string' && x.startsWith('feedback-'))) {
      await holdout.delete(NSID.trainEpisodes, k).then(() => removed++, (e: unknown) => {
        if (!(e instanceof XrpcError && (e.error === 'RecordNotFound' || e.error === 'SpaceNotFound'))) throw e
      })
    }
    if (!rec && !removed) throw new XrpcHttpError(404, 'PassNotFound', `no sleep pass ${pass}`)
    if (rec) await home.put(sleep.SLEEP_NSID, pass, { ...rec.value, undoneAt: new Date().toISOString() })
    invalidateWatch(h.entry.name, NSID.evalCase)
    return { pass, removed }
  }

  // Run the sleep-time pass now, undo one, or turn the nightly pass on or off. Owner only.
  procedures['ai.languid.eval.sleep'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    if (typeof input?.undo === 'string' && input.undo) return undoSleep(h.entry.name, caller.did, input.undo)
    if (typeof input?.nightly === 'boolean') {
      const { sleep: _s, ...rest } = h.config.evals ?? {}
      await withLock(h.entry.name, () => h.updateConfig({ evals: input.nightly ? { ...rest, sleep: true } : Object.keys(rest).length ? rest : undefined }))
      return { nightly: input.nightly }
    }
    const hours = input?.hours === undefined ? 24 : Number(input.hours)
    const maxUsd = input?.maxUsd === undefined ? 0.5 : Number(input.maxUsd)
    if (!(hours > 0 && hours <= 24 * 90)) throw invalid('--since is at most 90 days')
    if (!(maxUsd > 0 && maxUsd <= 5)) throw invalid('maxUsd must be above 0 and at most 5')
    // A pass takes minutes: it goes on in the background, and getSleep reads its record when it's done.
    const pass = tid()
    void askedSleep({ name: h.entry.name, owner: caller.did, hours, maxUsd, pass }).catch((e) => {
      sleepFailures.set(pass, e instanceof Error ? e.message : String(e))
      log(`sleep pass ${pass} for ${h.entry.name} failed: ${e instanceof Error ? e.message : e}`)
      jobFailed('examiner pass', h.entry.name, e)
    })
    return { pass, running: true, maxUsd, handle: h.entry.agent.handle ?? h.entry.name }
  }

  /** What a running pass is doing, by key, for getSleep: the CLI prints each new line. */
  const sleepProgressOf = new Map<string, string>()
  function sleepProgress(pass: string, line: string) {
    sleepProgressOf.set(pass, line)
    for (const old of [...sleepProgressOf.keys()].slice(0, Math.max(0, sleepProgressOf.size - 50))) sleepProgressOf.delete(old)
  }
  /** Passes that failed since the service started, by key, for getSleep. */
  const sleepFailures = new Map<string, string>()
  /** Passes started from the Evals page and still going, by agent. */
  const sleepRunning = new Map<string, string>()
  /** Why the latest pass started from the Evals page failed, by agent, until another starts. */
  const sleepFailedFor = new Map<string, string>()

  // A sleep-time pass's record (or every pass, newest first, without `pass`). Owner only.
  queries['ai.languid.eval.getSleep'] = async (input, caller) => {
    const h = await store(input?.agent, caller.did)
    const owner = await ownerActor(caller.did)
    const sleep = await import('../sleep.ts')
    const home = new SpaceRepo(owner, h.entry.space)
    if (typeof input?.pass === 'string' && input.pass) {
      const failed = sleepFailures.get(input.pass)
      if (failed) return { pass: input.pass, error: failed }
      const kept = (hostStore()?.getKv<Record<string, Record<string, unknown>>>('sleepPasses', h.entry.name) ?? reads.view().sleepPasses?.[h.entry.name])?.[input.pass]
      if (kept) return { pass: input.pass, ...kept }
      const rec = await home.get<Record<string, unknown>>(sleep.SLEEP_NSID, input.pass).catch((e: unknown) => {
        if (e instanceof XrpcError && e.status === 403) return null
        throw e
      })
      const progress = sleepProgressOf.get(input.pass)
      return rec ? { pass: input.pass, ...rec.value } : { pass: input.pass, running: true, ...(progress ? { progress } : {}) }
    }
    const list = await home.list<Record<string, unknown>>(sleep.SLEEP_NSID).catch((e: unknown) => (log(`sleep passes for ${h.entry.name} not listed: ${e instanceof Error ? e.message : e}`), []))
    const kept = Object.entries(hostStore()?.getKv<Record<string, Record<string, unknown>>>('sleepPasses', h.entry.name) ?? reads.view().sleepPasses?.[h.entry.name] ?? {}).map(([rkey, value]) => ({ rkey, value }))
    return { passes: [...list, ...kept].sort((a, b) => (a.rkey < b.rkey ? 1 : -1)).map((r) => ({ pass: r.rkey, ...r.value })) }
  }

  // Nightly, around 02:00 Pacific (10:00 UTC): the sleep-time pass for every agent whose owner turned it on, once a day.
  const sleptOn = new Map<string, string>()
  let sleeping = false
  async function sleepNightly() {
    const day = new Date().toISOString().slice(0, 10)
    // In the 10:00 UTC hour (checking every agent's config loads it: not all day). A restart within the hour still makes
    // the day's pass; one already made today is found by its record, below.
    if (sleeping || new Date().getUTCHours() !== 10) return
    sleeping = true
    try {
      const sleep = await import('../sleep.ts')
      for (const [name, entry] of Object.entries(reads.view().agents)) {
        if (sleptOn.get(name) === day || !entry.owner) continue
        if (agentSummary(name)?.sleepEnabled === false) continue
        sleptOn.set(name, day)
        try {
          const h = await store(name, entry.owner)
          if (!h.config.evals?.sleep) continue
          // After a restart, a pass already made today isn't made again.
          const kept = Object.values(hostStore()?.getKv<Record<string, Record<string, unknown>>>('sleepPasses', name) ?? reads.view().sleepPasses?.[name] ?? {}).map((r) => ({ value: r as { createdAt?: string } }))
          const latest = [...(await new SpaceRepo(await ownerActor(entry.owner), h.entry.space).list<{ createdAt?: string }>(sleep.SLEEP_NSID).catch(() => [])), ...kept].map((r) => r.value.createdAt ?? '').sort().at(-1)
          if (latest?.startsWith(day)) continue
          await sleepAgent(name, entry.owner, { hours: 24, maxUsd: 0.5 })
        } catch (e) {
          log(`sleep pass for ${name} failed: ${e instanceof Error ? e.message : e}`)
          jobFailed('nightly examiner pass', name, e)
        }
      }
    } finally {
      sleeping = false
    }
  }

  // One eval result's ATIF trajectory (its blob), for training data. Owner only.
  queries['ai.languid.eval.getResultTrajectory'] = async (input, caller) => {
    const { h, owner, evals } = await ownerEvals(input?.agent, caller)
    const uri = typeof input?.result === 'string' ? input.result : ''
    const p = parseSpaceUri(uri)
    const sameSpace = (s: string) => {
      const q = parseSpaceUri(s)
      return !!q && !!p && q.spaceDid === p.spaceDid && q.spaceType === p.spaceType && q.skey === p.skey
    }
    const space = [h.entry.space, evals.holdoutSpace(h.entry)].find(sameSpace)
    if (!p || !space || p.collection !== NSID.evalResult || !p.rkey || !p.authorDid) throw invalid('result must be an eval result URI in this agent’s space or its holdout')
    const actor = p.authorDid === h.entry.agent.did ? h.session : owner
    const rec = await new SpaceRepo(actor, space, p.authorDid).get<{ trajectory?: { ref?: { $link?: string } | string } }>(NSID.evalResult, p.rkey)
    const ref = rec?.value.trajectory?.ref
    const cid = typeof ref === 'string' ? ref : ref?.$link
    if (!cid) throw new XrpcHttpError(404, 'TrajectoryNotFound', 'that result has no trajectory')
    return { trajectory: await actor.call('com.atproto.space.getBlob', { params: { space, repo: p.authorDid, cid } }) }
  }

  return {
    startDurableEval,
    ownerEvals,
    setInstructions,
    undoInstructions,
    markFix,
    fixAgent,
    answerFix,
    startDurableFix,
    fixFailures,
    askedSleep,
    sleepFailures,
    sleepRunning,
    sleepFailedFor,
    sleepAgent,
    sleepNightly,
  }
}
