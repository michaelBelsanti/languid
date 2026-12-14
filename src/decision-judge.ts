// Eval judges on a decision model (auto-approve.ts DECISION_MODELS, Auto's classifier): a judgeCheck's rubric is
// split into criteria, each one yes/no question about the step, all asked in one request, and the
// check passes only when every answer is yes. A judge's askAll takes whole questions and asks each as written; a
// rubric's criteria are made questions first (criterionQuestion). Wrapping a whole question in the criterion frame
// ("Does the agent's step meet this criterion? Criterion: Does the reply break…?") cost accuracy (2026-12-14, Jev 1.13
// on the Clef 2 judge set: 82.5% wrapped, 92.2% asked as written with yes = kept). No score or rationale: a "no" names its criterion. The
// request goes on Languid's OpenRouter key and is charged to the owner's credit (chargeCheck, source
// eval), whatever key the agent's own model runs on.

import { askDecision, AUTO_MODEL, AUTO_MODEL_NAME, autoRefusal, chargeCheck, DECISION_MODELS, decisionInstructions, decisionKey, ownDecisionServer, type Answer, type DecisionQuestion } from './auto-approve.ts'
import { loadState, saveState, type State } from './state.ts'
import type { StateView } from './state-access.ts'

/** A judge that answers yes or no to each criterion about a step. */
export interface DecisionJudge {
  /** provider/model, for reasons and the run record. */
  spec: string
  /** One answer per question, in order; each asked as written. */
  askAll: (questions: string[], step: string) => Promise<Answer[]>
}

/** How much of the step one question carries: a small decision model reads a short context best. Longer steps keep their end. */
export const MAX_STEP_CHARS = 6_000
const MAX_CRITERION_CHARS = 1_000
/** A whole question: an eval's text (clipped at 1,200 where it's made) and its framing. */
const MAX_QUESTION_CHARS = 2_000

/** A decision model's short name: Auto's classifier by its name, also under a retired spec (it runs AUTO_MODEL). */
/** A decision model's name where people see it: the operator's own model (LANGUID_DECISION_MODEL) when it answers instead of Jev. */
export const decisionName = (spec: string, env: NodeJS.ProcessEnv = process.env) => (DECISION_MODELS.has(spec) ? (ownDecisionServer(env)?.model ?? AUTO_MODEL_NAME) : spec.slice(spec.indexOf('/') + 1))

export const isDecisionModel = (spec: string | undefined) => !!spec && DECISION_MODELS.has(spec)

/** Whether this service can ask a decision model: it needs Languid's OpenRouter key. */
export const decisionAvailable = (env: NodeJS.ProcessEnv = process.env) => !!decisionKey(env)

/** Whether `did` may use a decision judge now: a key on the service, and credit left. */
export const decisionUsable = (state: StateView, did: string, env: NodeJS.ProcessEnv = process.env) => decisionAvailable(env) && !autoRefusal(state, did)

/** A rubric's criteria: its list items (-, *, •, 1.), one each; a rubric without a list is one criterion. */
export function rubricCriteria(rubric: string): string[] {
  const items = rubric
    .split('\n')
    .map((l) => l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/)?.[1]?.trim())
    .filter((x): x is string => !!x)
  return items.length >= 2 ? items : [rubric.trim()].filter(Boolean)
}

/** A step as the decision model reads it: its end, if long. */
export const decisionStep = (step: string) => (step.length > MAX_STEP_CHARS ? `(start cut)…${step.slice(-MAX_STEP_CHARS)}` : step)

/** A rubric criterion as a question about the step (kept from before 2026-12-14: 98.8% against 95.2% asking a criterion phrased as a question as written). */
export function criterionQuestion(criterion: string): string {
  const c = criterion.length > MAX_CRITERION_CHARS ? `${criterion.slice(0, MAX_CRITERION_CHARS)}…` : criterion
  return `Does the agent's step meet this criterion? Criterion: ${c}`
}

/** One question as the decision model reads it, as written. */
export function decisionQuestion(question: string): DecisionQuestion {
  return { instructions: decisionInstructions(question.length > MAX_QUESTION_CHARS ? `${question.slice(0, MAX_QUESTION_CHARS)}…` : question) }
}

/** The check's verdict from one answer per criterion: pass on all yes, fail on any no, else unscored. */
export function decisionVerdict(spec: string, criteria: string[], answers: Answer[]): { verdict: 'pass' | 'fail' | 'unscored'; score?: number; reason: string } {
  const name = decisionName(spec)
  const short = (c: string) => (c.length > 160 ? `${c.slice(0, 160)}…` : c)
  const no = criteria.filter((_, i) => answers[i] === 'no')
  if (no.length) return { verdict: 'fail', score: 0, reason: `${name}: no on ${no.map(short).join('; ')}` }
  const unclear = criteria.filter((_, i) => answers[i] !== 'yes')
  if (unclear.length) return { verdict: 'unscored', reason: `${name} gave no clear answer on ${unclear.map(short).join('; ')}` }
  return { verdict: 'pass', score: 1000, reason: `${name}: yes on ${criteria.length === 1 ? 'the rubric' : `all ${criteria.length} criteria`}` }
}

/** Ask every criterion about the step, at once, and decide the check. */
export async function judgeByDecision(judge: DecisionJudge, rubric: string, step: string) {
  const criteria = rubricCriteria(rubric)
  if (!criteria.length) return decisionVerdict(judge.spec, criteria, [])
  const answers = await judge.askAll(criteria.map(criterionQuestion), step).catch((): Answer[] => criteria.map(() => 'unclear'))
  return decisionVerdict(judge.spec, criteria, answers)
}

/**
 * Auto's classifier as a judge for `owner`'s agent: each request charged to the owner at OpenRouter's price plus
 * Languid's 5%. `persist` saves the charge (the service's state file by default).
 */
export function decisionJudge(
  owner: string,
  agent: string,
  opts: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; timeoutMs?: number; persist?: (charge: (s: State) => void) => void } = {},
): DecisionJudge | undefined {
  const key = decisionKey(opts.env ?? process.env)
  if (!key) return undefined
  const persist =
    opts.persist ??
    ((charge) => {
      const s = loadState()
      charge(s)
      saveState(s)
    })
  return {
    spec: AUTO_MODEL,
    askAll: async (criteria, step) => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), opts.timeoutMs ?? 20_000)
      try {
        const questions = Object.fromEntries(criteria.map((c, i) => [`c${i}`, decisionQuestion(c)]))
        const r = await askDecision(key, { step: decisionStep(step) }, questions, ctrl.signal, opts.fetch)
        if (r.input || r.output) {
          try {
            persist((s) => chargeCheck(s, owner, agent, r, new Date(), 'eval'))
          } catch (e) {
            // The answer stands; an unsaved charge is logged, as Auto's are.
            console.warn(`eval judge not billed: ${e instanceof Error ? e.message : e}`)
          }
        }
        return criteria.map((_, i) => r.answers[`c${i}`] ?? 'unclear')
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
