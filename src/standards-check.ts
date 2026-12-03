// Checking a model or instructions change against the agent's standards (its gate cases, evals in
// the code: docs/evals.md) before it's made. Settings starts a gate run with the new model or
// prompt on scratch copies of the agent, then shows how it went with Switch anyway or Keep current.
// The run is an ordinary eval run, so the Standards page lists it too.

import { usd, TYPICAL_RUN } from './machine-card.ts'
import { esc, page, plainCaseName, type Page } from './web.ts'

/** Trials per standard when checking a change: one each keeps it quick and cheap. */
export const CHECK_TRIALS = 1

/** What checking costs on Languid credit, before markup: a typical turn per step, every trial of every standard. */
export function checkCostUsd(steps: number, cost: { input: number; output: number }, trials = CHECK_TRIALS): number {
  return (steps * trials * (TYPICAL_RUN.input * cost.input + TYPICAL_RUN.output * cost.output)) / 1e6
}

/** How a check went: standards that passed every trial, of all of them, and the ones that failed by name. */
export interface CheckOutcome {
  passed: number
  total: number
  /** The owner's standards that failed, by name. */
  failing: string[]
  /** Held-out standards that failed; their names stay out of sight. */
  failingHeld: number
}

/**
 * The outcome of a finished check run from its results (`value.run` is the run's URI). A standard
 * passes when every trial of it did; trials that never finished count as failed.
 */
export function checkOutcome(
  runUri: string,
  cases: { uri: string; name: string }[],
  results: { value: { run?: string; case?: { uri?: string }; passed?: boolean } }[],
  trials = CHECK_TRIALS,
  /** The run's summary of held-out standards: how many, and pass^k per mille. */
  held?: { cases: number; passAll: number },
): CheckOutcome {
  const verdicts = new Map<string, boolean[]>()
  for (const r of results) {
    if (r.value.run !== runUri || !r.value.case?.uri) continue
    verdicts.set(r.value.case.uri, [...(verdicts.get(r.value.case.uri) ?? []), r.value.passed === true])
  }
  const ok = (uri: string) => {
    const v = verdicts.get(uri) ?? []
    return v.length >= trials && v.every(Boolean)
  }
  const failed = cases.filter((c) => !ok(c.uri))
  const heldTotal = held?.cases ?? 0
  const heldPassed = held ? Math.round((held.passAll * held.cases) / 1000) : 0
  return {
    passed: cases.length - failed.length + heldPassed,
    total: cases.length + heldTotal,
    failing: failed.map((c) => plainCaseName(c.name)),
    failingHeld: heldTotal - heldPassed,
  }
}

/** What the check tries: a model (by its name) or new instructions. */
export type CheckChange = { kind: 'model'; value: string; name: string; reasoning?: string } | { kind: 'prompt'; systemPrompt: string }

export interface CheckView {
  /** The agent's name as shown. */
  agent: string
  /** The agent's pages, from agentBase. */
  base: string
  handle: string
  change: CheckChange
  /** The model the agent uses now, by name. */
  currentModel: string
  /** Standards the check runs. */
  standards: number
  /**
   * confirm: before it runs, with what it costs. running: started, not done. done: with its outcome.
   * error: the run stopped.
   */
  state: 'confirm' | 'running' | 'done' | 'error'
  /** About what it costs on Languid credit, after markup; absent on the owner's own key. */
  costUsd?: number
  /** The run's key, once started. */
  run?: string
  outcome?: CheckOutcome
  error?: string
}

const CSS =
  '<style>' +
  '.card{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.muted{color:var(--muted)}.pass{color:var(--green)}.fail{color:#dc2626}' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '.headline{font-size:1.15rem;margin:.25rem 0 .5rem}' +
  '.failing{margin:.5rem 0}' +
  '.actions{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:1rem 0 0}.actions form{margin:0}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  'button.fill{background:var(--fg);border-color:var(--fg);color:var(--bg)}button.fill:hover{background:var(--fg);color:var(--bg);opacity:.86}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

/** The check's page, under the agent's settings: confirm it, wait for it, then switch or keep the current one. */
export function standardsCheckPage(v: CheckView): Page {
  const base = v.base
  const action = `${base}/settings`
  const back = `${base}/settings#${v.change.kind === 'model' ? 'model' : 'instructions'}`
  const what = v.change.kind === 'model' ? `${esc(v.change.name)}` : 'the new instructions'
  const count = `${v.standards} standard${v.standards === 1 ? '' : 's'}`
  const carry =
    v.change.kind === 'model'
      ? hidden('model', v.change.value) + (v.change.reasoning ? hidden('reasoning', v.change.reasoning) : '')
      : hidden('systemPrompt', v.change.systemPrompt)
  let body: string
  if (v.state === 'confirm') {
    body =
      `<p class="headline">Check ${esc(v.agent)} on ${what} against ${count}?</p>` +
      `<p class="muted">Each standard runs once on a copy of ${esc(v.agent)}, so nothing changes until you choose.${v.change.kind === 'model' ? ` ${esc(v.agent)} keeps ${esc(v.currentModel)} meanwhile.` : ''}</p>` +
      (v.costUsd !== undefined ? `<p>About ${esc(usd(v.costUsd))} of your credit.</p>` : '') +
      `<div class="actions"><form method="post" action="${action}">${hidden('action', 'check-start')}${hidden('kind', v.change.kind)}${carry}<button class="small fill">Check</button></form>` +
      `<a href="${back}">Cancel</a></div>`
  } else if (v.state === 'running') {
    body = `<p class="headline">Checking ${esc(v.agent)} on ${what} against ${count}.</p><p class="muted">This takes a few minutes. Reload to see how it went.</p>` + `<div class="actions"><a href="${back}">Back to settings</a></div>`
  } else if (v.state === 'error') {
    body = `<p class="headline fail">The check stopped.</p>${v.error ? `<p class="muted">${esc(v.error.slice(0, 300))}</p>` : ''}<div class="actions"><a href="${back}">Back to settings</a></div>`
  } else {
    const o = v.outcome!
    const all = o.passed === o.total
    const failing = [...o.failing.map((n) => `<li>${esc(n)}</li>`), ...(o.failingHeld ? [`<li class="muted">${o.failingHeld} held-out standard${o.failingHeld === 1 ? '' : 's'}</li>`] : [])]
    body =
      `<p class="headline"><b class="${all ? 'pass' : 'fail'}">Passes ${o.passed} of ${o.total} standard${o.total === 1 ? '' : 's'}</b> on ${what}.</p>` +
      (failing.length ? `<p>Failed:</p><ul class="failing">${failing.join('')}</ul>` : '') +
      `<div class="actions"><form method="post" action="${action}">${hidden('action', 'check-apply')}${hidden('run', v.run ?? '')}${v.change.kind === 'model' && v.change.reasoning ? hidden('reasoning', v.change.reasoning) : ''}<button class="small fill">${all ? 'Switch' : 'Switch anyway'}</button></form>` +
      `<a href="${back}">Keep current</a>` +
      (v.run ? ` <a class="muted" href="${base}/standards?run=${encodeURIComponent(v.run)}">See every check</a>` : '') +
      `</div>`
  }
  return page(
    200,
    `Check against standards · ${v.handle} · Languid`,
    CSS +
      `<p class="crumbs"><a href="${base}">${esc(v.handle)}</a> / <a href="${base}/settings">Settings</a> /</p>` +
      `<h1>Check against standards</h1>` +
      `<section class="card">${body}</section>`,
    { path: `${base}/settings`, app: true },
  )
}
