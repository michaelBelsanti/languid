// An agent's Evals page (`/agents/<name>/evals`, docs/evals.md): the
// cases it's held to (the owner's, its own, and how many are held out), its recent runs with pass^k, one run trial by
// trial, and its eval settings. Plain forms, no script, like the settings page.

import { reviewSection } from './eval-editor.ts'
import { CHEVRON, KIT_CSS, emptyState, section, switchRow } from './ui-kit.ts'
import { AGENT_HEAD, VERDICT_ICONS, agentBase, esc, toast, page, plainCaseName, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface EvalCaseRow {
  rkey: string
  name: string
  author: 'owner' | 'agent' | 'holdout'
  description?: string
  tags?: string[]
  saved?: 'good' | 'bad'
  gated: boolean
  /** Written by hand on the Evals page (src/eval-editor.ts): grades replies only, never runs. */
  grading?: boolean
  createdAt?: string
  /** Its trials in the latest run that had it. */
  last?: { passed: number; trials: number; when: string }
  /** The graders it applies, by name (src/graders.ts). */
  graders?: string[]
}

/** A grader as the Graders tab lists it (src/graders.ts). */
export interface GraderRow {
  rkey: string
  name: string
  text: string
  kind: 'judge' | 'code' | 'style'
  group?: string
  enabled: boolean
  retired?: boolean
  author: 'owner' | 'agent' | 'holdout'
  /** Who made it: the owner, or proposed by the sleep pass or the examiner. */
  by?: string
  /** How many cases name it. */
  cases: number
}

/** The Evals page's tabs (Cameron, 2026-12-14): graders, what good is; cases, situations to try it in. */
export type EvalsTab = 'graders' | 'cases'


export interface EvalSummary {
  cases: number
  passAll: number
  passAny: number
  mean: number
  passed?: boolean
}

export interface EvalRunRow {
  rkey: string
  by: 'owner' | 'agent'
  createdAt: string
  model: string
  trials: number
  status: string
  gate?: boolean
  changes?: string[]
  summary?: EvalSummary
  holdout?: EvalSummary
  error?: string
}

export interface EvalTrialRow {
  case: string
  /** The case's name and who wrote it, when it's still there. */
  caseName?: string
  author?: 'owner' | 'agent' | 'holdout'
  heldOut: boolean
  trial: number
  status: string
  passed: boolean
  score?: number
  durationMs: number
  checks: { id: string; verdict: string; advisory?: boolean; reason?: string; description?: string }[]
  error?: string
}

export interface EvalsView {
  agent: string
  /** Rubric-aware: its graders in its prompt, kept out of training data (src/graders.ts); from agent Settings since 2026-12-16. */
  rubricAware?: boolean
  /** The agent's name as the owner sees it. */
  displayName?: string
  handle: string
  cases: EvalCaseRow[]
  graders: GraderRow[]
  tab: EvalsTab
  /** The owner's sign-in can't save graders yet: where to sign in again. */
  signIn?: string
  runs: EvalRunRow[]
  /** The run picked with ?run=, trial by trial. */
  run?: EvalRunRow & { results: EvalTrialRow[] }
  judge?: string
  /** The judge the agent gets when it has none of its own (evals.resolveJudge), as provider/model. */
  judgeDefault?: string
  /** That model's name. */
  judgeDefaultName?: string
  dailyTrials: number
  usedToday: number
  /** Models for the judge picker, as provider/id with a name. */
  models: { value: string; name: string }[]
  /** The owner's other agents, for the judge pickers: agent:<name> with a name (src/llm-judge.ts). */
  judgeAgents?: { value: string; name: string }[]
  /** Learning from conversations (the sleep-time pass): whether it runs nightly, and the latest pass. */
  learn?: LearnView
  /** Grading replies against evals (src/grading.ts). */
  grading?: GradingView
  notice?: Notice
}

/** The grading cap in words, or undefined for no limit. */
const capLimit = (g: GradingView) => (g.capText === undefined ? `$${g.capPerDay.toFixed(2)} a day` : (g.capText ?? undefined))

/** The Evals page's view of grading: the switch, the one-time question, and how the agent is doing. */
export interface GradingView {
  on: boolean
  /** Ask the owner once (they have evals and never answered): with what it should cost a day. */
  ask?: { costPerDay: number }
  /** What grading may spend a day, in dollars (a week's or month's cap spread over its days; Infinity: no limit). */
  capPerDay: number
  /** The cap in words, "$0.10 a day" (src/grade-caps.ts capWords); null: no limit. Absent: capPerDay a day. */
  capText?: string | null
  /** What the judge reads (src/grading.ts JudgeContext). */
  context?: { mode: 'full' | 'turn' | 'recent' | 'chars'; chars?: number }
  /** Who grades (evals.gradeJudge): provider/model or agent:<name>; unset, the decision model, by its name. */
  judge?: string
  /** The default judge's name. Unset: Jev. */
  judgeDefaultName?: string
  summary?: import('./grading.ts').GradingSummary
  /** Some replies were graded with the rubric in the agent's prompt (rubric-aware): the filter, and which is picked. */
  rubric?: { shown?: boolean }
  /** A reply's link, by its thread. */
  threadHref: (thread: string) => string
}

/** The Evals page's view of the sleep-time pass (src/sleep.ts). */
export interface LearnView {
  nightly: boolean
  /** A pass started from the page is still going. */
  running?: boolean
  /** Why the last Run now failed. */
  failed?: string
  last?: {
    createdAt: string
    turns: number
    findings: number
    costUsd: number
    stopped?: string
    lessons: { description: string; kept: boolean; why: string; via?: 'rewrite' | 'replay' }[]
    added: number
  }
}

/** How far back Run now looks, and what it may spend. The nightly pass looks at one day, within $0.50. */
export const LEARN_NOW_DAYS = 7
export const LEARN_NOW_USD = 1

const CSS =
  '<style>' +
  '.sub-crumbs{margin:0;font-size:var(--t-xs);color:var(--muted)}.sub-crumbs a{color:inherit}.app-body>main h2.sub-title{margin:var(--s-1) 0 var(--s-3);font-size:var(--d-sm)}' +
  '.card{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.card h2{margin:0 0 .4rem;font-size:1rem}' +
  '.muted{color:var(--muted)}' +
  'p.notice{margin:1rem 0}' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '.rows{list-style:none;padding:0;margin:.5rem 0}' +
  '.rows li{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:baseline;justify-content:space-between;padding:.55rem 0;border-bottom:1px solid var(--line);padding-left:0}' +
  '.rows li::before{content:none}.rows li:last-child{border-bottom:none}' +
  '.rows .what{flex:1 1 16rem;min-width:0}' +
  '.rows .what small{display:block;color:var(--muted);font-size:.85rem;overflow-wrap:anywhere}' +
  '.tag{display:inline-block;font-size:.72rem;padding:0 .4rem;border-radius:6px;border:1px solid var(--line);color:var(--muted);margin-left:.35rem;white-space:nowrap}' +
  '.pass{color:var(--green)}.fail{color:#dc2626}' +
  '.nums{font-variant-numeric:tabular-nums;white-space:nowrap;font-size:.9rem}' +
  '.field{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.5rem 0}' +
  '.field label{min-width:9rem;font-size:.92rem}' +
  'select,input[type=number]{font:inherit;padding:.25rem .5rem;border:2px solid var(--line);border-radius:8px;background:transparent;color:inherit;max-width:100%}' +
  'input[type=number]{width:6rem;flex:none}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  '.checks{list-style:none;padding:0;margin:.25rem 0 0;flex-basis:100%;font-size:.85rem}' +
  '.checks li{border:0;padding:.1rem 0;display:block}' +
  '.checks .id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem}' +
  'table.sum{border-collapse:collapse;font-size:.9rem;margin:.5rem 0}' +
  'table.sum th,table.sum td{text-align:left;padding:.2rem 1rem .2rem 0;font-variant-numeric:tabular-nums}' +
  'table.sum th{color:var(--muted);font-weight:500}' +
  '.headline{font-size:1.05rem;margin:.25rem 0 .5rem}' +
  '.marks{white-space:nowrap}.marks .tmark{display:inline-block;width:1.1em;text-align:center;font-weight:700}' +
  'ul.why{list-style:none;padding:0;margin:.35rem 0 0;flex-basis:100%;font-size:.88rem}ul.why li{border:0;padding:.1rem 0;display:block}' +
  'details.more{flex-basis:100%;margin:.35rem 0 0;font-size:.85rem}details.more summary{cursor:pointer;color:var(--muted)}' +
  '</style>'

const pct = (n: number) => `${Math.round(n / 10)}%`
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const when = (iso: string) => iso.slice(0, 16).replace('T', ' ')

const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
/** "One test", "Twelve tests": a count in words up to ten, as on the Inbox's fix card. */
const tests = (n: number) => `${COUNT_WORDS[n] ?? String(n)} test${n === 1 ? '' : 's'}`
const shortDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** How many tests a finished run passed (every try), counting the private ones, and of how many. */
const runScore = (r: EvalRunRow) => {
  const of = (s?: EvalSummary) => (s ? { passed: Math.round((s.passAll * s.cases) / 1000), cases: s.cases } : { passed: 0, cases: 0 })
  const a = of(r.summary)
  const b = of(r.holdout)
  return { passed: a.passed + b.passed, of: a.cases + b.cases }
}
const finished = (r: EvalRunRow) => !!r.summary && r.status !== 'running'

/** A case's title: the name less the 👍/👎 it was saved with, which the row shows on its own. */
const caseTitle = plainCaseName
/** A hand-written eval: its lines, each one graded. */
const ITEMS_GLYPH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7.5l1.5 1.5L9 6.5M5 15.5l1.5 1.5L9 14.5M12 8h7M12 16h7"/></svg>'
const caseGlyph = (c: EvalCaseRow) => c.grading ? ITEMS_GLYPH : VERDICT_ICONS[c.author === 'agent' ? 'agent' : c.saved === 'bad' || /^\s*\u{1F44E}/u.test(c.name) ? 'bad' : 'good']

const EYE_OFF =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3.5 3.5l17 17M10.6 6.1c.5-.1.9-.1 1.4-.1 5 0 8.5 4.5 9.5 6a15 15 0 0 1-2.7 3.2M6.6 6.6A15.4 15.4 0 0 0 2.5 12c1 1.5 4.5 6 9.5 6 1.6 0 3-.4 4.4-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>'
/** A thumb, the empty page's icon (the same as under a reply): the inside of the svg. */
const THUMB = VERDICT_ICONS.good.replace(/^<svg[^>]*>|<\/svg>$/g, '')

/** Score first (Cameron, 2026-12-03): one figure on top as on the Inbox's fix card, then the tests, past checks and the rest folded away. */
const GRADE_CSS =
  '<style>' +
  '.sp-ask{border:var(--hairline) solid var(--line);border-radius:var(--r-panel);padding:var(--s-4) var(--s-5);margin:0 0 var(--s-6);max-width:40rem}.sp-ask .cc-head{margin:0}.sp-ask .sp-sub{margin:var(--s-1) 0 var(--s-4)}' +
  '.sp-ask-go{display:inline-block;margin:0 var(--s-2) 0 0}' +
  '.sp-grades{width:100%;border-collapse:collapse;margin-top:var(--s-4);font-variant-numeric:tabular-nums}.sp-grades th,.sp-grades td{text-align:left;padding:var(--s-2) var(--s-3) var(--s-2) 0;border-bottom:var(--hairline) solid var(--hair);font-size:var(--t-sm)}' +
  '.sp-grades th{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}.sp-grades .n{text-align:right;width:4.5rem}.sp-grades .t{width:7rem}' +
  '.sp-trend{display:block;width:7rem;height:1.5rem;color:var(--fg)}.sp-h{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:var(--s-5) 0 var(--s-2)}' +
  '</style>'

const SP_CSS =
  '<style>' +
  '.sp-tabs{margin:0 0 var(--s-6)}.sp-shown{margin:var(--s-4) 0 0}' +
  '.sp-ctx-form{display:flex;align-items:center;gap:var(--s-2);margin:0}.sp-usd{color:var(--muted);font-size:var(--t-sm)}.app-body>main .sp-ctx-form input.sp-chars{width:7rem}.sp-ctx-form:has(select option[value=chars]:not(:checked)) .sp-chars{display:none}' +
  '.sp-group{display:flex;align-items:center;justify-content:space-between;gap:var(--s-3);margin:var(--s-5) 0 var(--s-1);padding:0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}.sp-group form{margin:0}.sp-group .k-sw{text-transform:none;letter-spacing:0}' +
  '.k-sw.mixed .track::after{left:50%;margin-left:-.4rem}' +
  '.k-row.sp-gr{min-height:3.5rem}.sp-gr .k-title a{color:inherit;text-decoration:none}.sp-gr .k-title a:hover{text-decoration:underline;text-underline-offset:.2em}' +
  '.sp-gr.off .k-title{color:var(--muted)}' +
  '.sp-uses{display:block;font-size:var(--t-sm);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.sp-top{max-width:46rem;margin:0 0 var(--s-6)}' +
  '.sp-top .cc-head{font-size:var(--d-sm);line-height:1.25}' +
  '.sp-sub{margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  '.sp-top .cc-score{max-width:22rem}' +
  '.sp-acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-3);margin:var(--s-5) 0 0}.sp-acts .cp-cost,.k-do .cp-cost{font-size:var(--t-sm);color:var(--muted)}' +
  '.sp-learn .k-title,.sp-learn .k-sub{white-space:normal}.sp-learn .sp-glyph{font-size:var(--t-md)}.sp-learn .sp-glyph.pass{color:var(--fg)}.sp-learn-foot{margin:var(--s-2) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  '.k-row .sp-glyph{flex:none;display:grid;place-items:center;width:1.5rem;color:var(--muted)}.sp-glyph svg{width:1.125rem;height:1.125rem}' +
  '.k-row .sp-right{flex:none;display:flex;align-items:center;gap:var(--s-3)}' +
  '.sp-new{margin:var(--s-4) 0 0}' +
  '.sp-priv{gap:.3rem}.sp-priv svg{width:.8rem;height:.8rem}' +
  '.sp-marks{font-size:var(--t-sm);letter-spacing:.1em;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--fg)}.sp-marks .no{color:var(--red)}' +
  '.sp-past{max-width:46rem;margin:0}.sp-past>summary{margin-bottom:var(--s-2)}' +
  '.sp-past .k-row{min-height:3rem}' +
  '.sp-run{max-width:46rem;margin:0 0 var(--s-6);padding:var(--s-4) var(--s-5);border:var(--hairline) solid var(--line);border-radius:var(--r-block)}' +
  '.sp-run .cc-head{margin:0}.sp-run .sp-verdict{margin:var(--s-1) 0 0;font-size:var(--t-md)}.sp-run .sp-verdict.bad{color:var(--red)}' +
  '.sp-run .rows{margin:var(--s-3) 0 0}' +
  '.cp-dev .field label{min-width:9rem;font-size:var(--t-sm)}.cp-dev .cmd{margin:var(--s-2) 0 0}' +
  '@media(max-width:47.99rem){.sp-run{padding:var(--s-3) var(--s-4)}}' +
  '</style>'

export function evalsPage(v: EvalsView): Page {
  const base = agentBase(v.agent)
  const action = `${base}/evals`
  const who = v.displayName || v.handle
  const form = (act: string, body: string, attrs = '') => `<form method="post" action="${action}"${attrs}>${hidden('action', act)}${body}</form>`
  const modelName = (m: string) => v.models.find((x) => x.value === m)?.name.replace(/ \([^)]*\)$/, '') ?? (m.split('/').pop() || m)

  // ---- the score: the latest full check (every test, the private ones too), and the one before it.
  const checks = v.runs.filter((r) => r.gate && finished(r))
  const [latest, previous] = checks
  const runnable = v.cases.filter((c) => !c.grading)
  const mine = runnable.filter((c) => c.author !== 'agent').length
  let top: string
  if (!v.cases.length) {
    top = emptyState({ icon: THUMB, title: 'No cases yet', line: 'Rate any reply thumbs up or thumbs down to make one' })
  } else if (!runnable.length) {
    top = emptyState({ icon: THUMB, title: 'No cases yet', line: 'Rate any reply thumbs up or thumbs down to make one' })
  } else {
    const score = latest && runScore(latest)
    const pct = (n: number) => `width:${score && score.of ? Math.round((100 * n) / score.of) : 0}%`
    top =
      `<div class="sp-top">` +
      (score
        ? `<p class="cc-head">${esc(who)} passes ${score.passed} of ${score.of} tests</p>` +
          `<p class="sp-sub">Checked ${esc(shortDay(latest.createdAt))} on ${esc(modelName(latest.model))}</p>` +
          `<div class="cc-score"><p class="cc-pass"><strong>${score.passed} of ${score.of}</strong> tests pass${previous ? `<span class="cc-was-n">was ${runScore(previous).passed}</span>` : ''}</p>` +
          `<div class="cc-meter" aria-hidden="true">${previous ? `<span class="cc-bar cc-was" style="${pct(runScore(previous).passed)}"></span>` : ''}<span class="cc-bar cc-now" style="${pct(score.passed)}"></span></div></div>`
        : `<p class="cc-head">Not checked yet</p>` +
          `<p class="sp-sub">${mine ? `${tests(mine)} from your feedback` : tests(runnable.length)}</p>`) +
      form('gate', `<button class="k-primary">Check now</button><span class="cp-cost">Uses model credit</span>`, ' class="sp-acts" id="sp-check"') +
      `</div>`
  }

  // ---- the tests: yours, the private ones and the agent's own, newest first.
  const caseHref = (c: EvalCaseRow) => (c.grading ? `${action}/${encodeURIComponent(c.rkey)}/edit` : `${action}/cases/${encodeURIComponent(c.rkey)}${c.author === 'owner' ? '' : `?by=${c.author}`}`)
  const marks = (l: NonNullable<EvalCaseRow['last']>) =>
    `<span class="sp-marks" title="${l.passed} of ${l.trials} passed">${'✓'.repeat(l.passed)}${l.trials > l.passed ? `<span class="no">${'✗'.repeat(l.trials - l.passed)}</span>` : ''}</span>`
  const sorted = [...runnable].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || caseTitle(a.name).localeCompare(caseTitle(b.name)))
  const caseRow = (c: EvalCaseRow) => {
    const sub = c.author === 'agent' ? `By ${esc(who)}` : c.createdAt ? esc(day(c.createdAt)) : ''
    const right = (c.grading ? '<span class="k-tag">Grading</span>' : '') + (c.author === 'holdout' ? `<span class="k-tag sp-priv" title="${esc(who)} can’t read this one">${EYE_OFF}Private</span>` : '') + (c.last ? marks(c.last) : '')
    return (
      `<li><a class="k-row" href="${caseHref(c)}"><span class="sp-glyph" aria-hidden="true">${caseGlyph(c)}</span>` +
      `<span class="k-main"><span class="k-title">${esc(caseTitle(c.name))}</span>${sub ? `<span class="k-sub">${sub}</span>` : ''}${c.graders?.length ? `<span class="sp-uses" title="${esc(c.graders.join('\n'))}">${esc(c.graders.join(' · '))}</span>` : ''}</span>` +
      (right ? `<span class="sp-right">${right}</span>` : '') +
      `${CHEVRON}</a></li>`
    )
  }
  const testsSec = runnable.length ? section('Cases', `<ul class="k-list">${sorted.map(caseRow).join('')}</ul>`, `<span>${runnable.length}</span>`) : ''

  // ---- past checks, folded.
  const pastRow = (r: EvalRunRow) => {
    const s = finished(r) ? runScore(r) : undefined
    const state = r.status === 'running' ? 'Running' : s ? `${s.passed} of ${s.of}` : 'Stopped'
    return (
      `<li><a class="k-row" href="${action}?run=${encodeURIComponent(r.rkey)}#run"><span class="k-main"><span class="k-title">${esc(shortDay(r.createdAt))}</span>` +
      `<span class="k-sub">${esc(modelName(r.model))}${r.by === 'agent' ? ` · by ${esc(who)}` : ''}${r.changes?.length ? ' · with changes' : ''}</span></span>` +
      `<span class="k-meta">${state}</span>${CHEVRON}</a></li>`
    )
  }
  const past = v.runs.length ? `<details class="cc-more sp-past"${v.run ? ' open' : ''}><summary>Past checks</summary><ul class="k-list">${v.runs.map(pastRow).join('')}</ul></details>` : ''

  // ---- one check, test by test (?run=).
  let runCard = ''
  if (v.run) {
    const r = v.run
    // One row a test, failing ones first, each try a mark; what failed said in words under it.
    const byCase = new Map<string, EvalTrialRow[]>()
    for (const t of r.results) {
      const key = t.heldOut ? `held:${t.case}` : t.case
      byCase.set(key, [...(byCase.get(key) ?? []), t])
    }
    const groups = [...byCase.values()].map((ts) => ts.sort((a, b) => a.trial - b.trial))
    const allPassed = (ts: EvalTrialRow[]) => ts.every((t) => t.passed)
    groups.sort((a, b) => Number(allPassed(a)) - Number(allPassed(b)) || Number(a[0].heldOut) - Number(b[0].heldOut) || (a[0].caseName ?? a[0].case).localeCompare(b[0].caseName ?? b[0].case))
    const mark = (t: EvalTrialRow) => `<span class="tmark ${t.passed ? 'pass' : 'fail'}" title="Try ${t.trial}: ${t.passed ? 'passed' : esc(t.status === 'completed' ? 'failed' : t.status)}">${t.passed ? '✓' : '✗'}</span>`
    const checkName = (k: EvalTrialRow['checks'][number]) => (k.description ? esc(k.description) : `<code>${esc(k.id)}</code>`)
    const why = (ts: EvalTrialRow[]) => {
      const lines: string[] = []
      for (const t of ts) {
        if (t.passed) continue
        if (t.status !== 'completed') {
          lines.push(`<li>Try ${t.trial} ${t.status === 'timeout' ? 'ran out of time' : 'hit an error'}${t.error ? `: <span class="muted">${esc(t.error.slice(0, 200))}</span>` : ''}</li>`)
          continue
        }
        for (const k of t.checks.filter((k) => !k.advisory && k.verdict !== 'pass' && k.verdict !== 'skipped'))
          lines.push(`<li>Try ${t.trial} ${k.verdict === 'unscored' ? "couldn't be graded on" : 'failed'} <b>${checkName(k)}</b>${k.reason ? `: <span class="muted">${esc(k.reason.slice(0, 300))}</span>` : ''}</li>`)
      }
      return lines.length ? `<ul class="why">${lines.join('')}</ul>` : ''
    }
    const detail = (ts: EvalTrialRow[]) =>
      `<details class="more"><summary>Every check</summary>` +
      ts
        .map(
          (t) =>
            `<p class="muted">Try ${t.trial}: ${t.passed ? 'passed' : 'failed'} in ${Math.round(t.durationMs / 1000)}s${t.score !== undefined ? `, score ${pct(t.score)}` : ''}</p>` +
            `<ul class="checks">${t.checks
              .map((k) => `<li><span class="${k.verdict === 'pass' ? 'pass' : k.verdict === 'fail' ? 'fail' : 'muted'}">${k.verdict === 'pass' ? '✓' : k.verdict === 'fail' ? '✗' : '–'}</span> ${checkName(k)}${k.advisory ? ' <span class="muted">(doesn’t count)</span>' : ''}${k.reason && k.verdict !== 'pass' ? ` <span class="muted">${esc(k.reason.slice(0, 300))}</span>` : ''}</li>`)
              .join('')}</ul>`,
        )
        .join('') +
      `</details>`
    const runCaseRow = (ts: EvalTrialRow[]) => {
      const t0 = ts[0]
      const passed = ts.filter((t) => t.passed).length
      const name = t0.heldOut
        ? `<a href="${action}/cases/${encodeURIComponent(t0.case)}?by=holdout">${esc(caseTitle(t0.caseName ?? 'A private test'))}</a> <span class="muted">private</span>`
        : `<a href="${action}/cases/${encodeURIComponent(t0.case)}${t0.author === 'agent' ? '?by=agent' : ''}">${esc(caseTitle(t0.caseName ?? t0.case))}</a>`
      return (
        `<li><span class="what">${name}</span><span class="marks">${ts.map(mark).join('')} <span class="muted nums">${passed} of ${ts.length}</span></span>` +
        (t0.heldOut ? '' : why(ts) + detail(ts)) +
        `</li>`
      )
    }
    const failed = groups.filter((g) => !allPassed(g)).length
    const verdict =
      r.status === 'running'
        ? '<p class="sp-verdict">Still checking. Reload to see results as they come in.</p>'
        : !groups.length
          ? '<p class="sp-verdict">No tests finished.</p>'
          : failed
            ? `<p class="sp-verdict bad">${tests(failed)} failed</p>`
            : '<p class="sp-verdict">Every test passed</p>'
    runCard =
      `<section class="sp-run" id="run"><p class="cc-head">Check of ${esc(shortDay(r.createdAt))}</p>` +
      verdict +
      `<p class="sp-sub">${esc(modelName(r.model))}, each test run ${r.trials === 1 ? 'once' : `${r.trials} times`}${r.status === 'error' ? `, stopped by an error${r.error ? `: ${esc(r.error.slice(0, 200))}` : ''}` : ''}${r.by === 'agent' ? `, started by ${esc(who)}` : ''}${r.changes?.length ? `, trying changes to ${esc(r.changes.join(', '))}` : ''}</p>` +
      (groups.length ? `<ul class="rows run">${groups.map(runCaseRow).join('')}</ul>` : '') +
      `</section>`
  }

  // ---- learning from conversations: the nightly switch, Run now, and what the latest pass kept.
  const learnSec = v.learn ? learnSection(v.learn, form, who) : ''

  // ---- how the agent is doing: each reply graded against the evals, the one-time question first.
  const gradeSec = v.grading ? gradingSection(v.grading, form, who, judgeChoices(v.models, v.judgeAgents ?? [], v.grading.judge)) : ''
  const gradeAsk = v.grading?.ask
    ? `<section class="sp-ask" role="dialog" aria-labelledby="sp-ask-t"><p class="cc-head" id="sp-ask-t">Grade ${esc(who)} against its evals?</p>` +
      `<p class="sp-sub">About ${v.grading.ask.costPerDay < 0.01 ? 'a cent' : `$${v.grading.ask.costPerDay.toFixed(2)}`} a day${capLimit(v.grading) ? `, at most ${capLimit(v.grading)}` : ''}</p>` +
      form('grade-ask', `${hidden('value', 'on')}<button class="k-primary">Start grading</button>`, ' class="sp-ask-go"') +
      form('grade-ask', `${hidden('value', 'off')}<button>Not now</button>`, ' class="sp-ask-go"') +
      `</section>`
    : ''

  // ---- developer details: the judge, the daily budget, tries per test and the CLI, folded away.
  const judgeOptions =
    `<option value=""${v.judge ? '' : ' selected'}>${v.judgeDefault ? `${esc(v.judgeDefaultName ?? v.judgeDefault)} (default)` : 'None'}</option>` +
    judgeChoices(v.models, v.judgeAgents ?? [], v.judge)
  const cli = `languid eval add ${v.handle} case.json`
  const dev =
    `<details class="cp-dev"><summary>Developer details</summary>` +
    form(
      'settings',
      `<div class="field"><label for="judge">Judge model</label><select id="judge" name="judge">${judgeOptions}</select></div>` +
        `<div class="field"><label for="daily">Checks a day</label><input type="number" id="daily" name="dailyTrials" min="0" max="1000" value="${v.dailyTrials}"> <span class="muted">${v.usedToday} used today</span></div>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    (runnable.length ? `<div class="field"><label for="trials">Trials per test</label><input type="number" id="trials" name="trials" form="sp-check" min="1" max="10" value="3"> <span class="muted">for Check now</span></div>` : '') +
    `<h3>Add a test from a file</h3>` +
    `<div class="cmd"><pre><code>${esc(cli)}</code></pre><button type="button" class="copy" data-copy-text="${esc(cli)}" aria-label="Copy command">Copy</button></div>` +
    `</details>`

  // ---- the tabs: graders (what good is) and cases (situations to try it in).
  const tabs =
    `<nav class="k-seg sp-tabs" aria-label="Evals">` +
    `<a href="${action}"${v.tab === 'graders' ? ' aria-current="page"' : ''}>Graders <span>${v.graders.filter((g) => !g.retired).length}</span></a>` +
    `<a href="${action}?tab=cases"${v.tab === 'cases' ? ' aria-current="page"' : ''}>Cases <span>${runnable.length}</span></a>` +
    `</nav>`
  const body =
    v.tab === 'graders'
      ? gradeAsk + (v.signIn ? `<div class="k-next"><p><b>Sign in again to save graders</b></p><a class="k-btn k-primary" href="${esc(v.signIn)}">Sign in again</a></div>` : '') + gradersSection(v, form, who) + gradeSec + learnSec
      : top + runCard + testsSec + past + dev

  return page(
    200,
    `Evals · Languid`,
    KIT_CSS +
      CSS +
      CASE_CSS +
      SP_CSS +
      GRADE_CSS +
      AGENT_HEAD('evals') +
      toast(v.notice) +
      tabs +
      body,
    { path: `${base}/evals`, app: true },
  )
}

const GRADER_KIND: Record<GraderRow['kind'], string> = { judge: 'Judged', code: 'Code', style: 'Style' }
const BY: Record<string, string> = { sleep: 'Proposed from your ratings', examiner: 'Proposed by the examiner', agent: 'Written by the agent', feedback: 'From a 👎' }

/** The Graders tab: each grader with its switch, grouped as written; retired ones folded away; New grader. */
function gradersSection(v: EvalsView, form: (act: string, body: string, attrs?: string) => string, who: string): string {
  const action = `${agentBase(v.agent)}/evals`
  const href = (g: GraderRow) => `${action}/graders/${encodeURIComponent(g.rkey)}${g.author === 'owner' ? '' : `?by=${g.author}`}`
  const live = v.graders.filter((g) => !g.retired)
  const retired = v.graders.filter((g) => g.retired)
  const sw = (g: GraderRow) =>
    form(
      'grader-enable',
      hidden('grader', g.rkey) + hidden('by', g.author) + hidden('value', g.enabled ? 'off' : 'on') +
        `<button type="submit" class="k-sw" role="switch" aria-checked="${g.enabled}" aria-label="Grade live replies on “${esc(g.name)}”"><span class="lbl">${g.enabled ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button>`,
    )
  const sub = (g: GraderRow) =>
    [g.kind !== 'judge' ? GRADER_KIND[g.kind] : '', g.by && BY[g.by] ? BY[g.by] : '', g.author === 'holdout' ? 'Held out' : '', g.cases ? `${g.cases === 1 ? 'One case' : `${g.cases} cases`}` : ''].filter(Boolean).join(' · ')
  const row = (g: GraderRow) =>
    `<li><div class="k-row sp-gr${g.enabled ? '' : ' off'}"><span class="k-main"><span class="k-title" title="${esc(g.text)}"><a href="${href(g)}">${esc(g.name)}</a></span>${sub(g) ? `<span class="k-sub">${esc(sub(g))}</span>` : ''}</span>` +
    `<span class="k-do">${g.kind === 'style' ? '<span class="k-meta">Cases only</span>' : sw(g)}</span></div></li>`
  // Grouped as written (an eval of several items), the ungrouped first.
  const groups = new Map<string, GraderRow[]>()
  for (const g of [...live].sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || a.name.localeCompare(b.name))) groups.set(g.group ?? '', [...(groups.get(g.group ?? '') ?? []), g])
  // A group turns on or off at once (Cameron, 2026-12-16: "Group needs an on switch"): on when all are, mixed when some.
  const groupSw = (group: string, gs: GraderRow[]) => {
    const can = gs.filter((g) => g.kind !== 'style')
    const on = can.filter((g) => g.enabled).length
    const state = on === can.length ? 'true' : on ? 'mixed' : 'false'
    return can.length
      ? form(
          'grader-group',
          hidden('group', group) + hidden('value', state === 'true' ? 'off' : 'on') +
            `<button type="submit" class="k-sw${state === 'mixed' ? ' mixed' : ''}" role="switch" aria-checked="${state}" aria-label="Grade live replies on every grader in ${esc(group)}"><span class="lbl">${state === 'true' ? 'On' : state === 'mixed' ? `${on} of ${can.length}` : 'Off'}</span><span class="track" aria-hidden="true"></span></button>`,
        )
      : ''
  }
  const list = [...groups].map(([group, gs]) => (group ? `<div class="sp-group"><span>${esc(group)}</span>${groupSw(group, gs)}</div>` : '') + `<ul class="k-list">${gs.map(row).join('')}</ul>`).join('')
  const on = live.filter((g) => g.enabled).length
  const newGrader = `<p class="sp-new"><a class="k-btn" href="${action}/new">New grader</a></p>`
  const restore = (g: GraderRow) =>
    `<li><div class="k-row sp-gr off"><span class="k-main"><span class="k-title" title="${esc(g.text)}"><a href="${href(g)}">${esc(g.name)}</a></span></span>` +
    `<span class="k-do">${form('grader-retire', hidden('grader', g.rkey) + hidden('by', g.author) + hidden('value', 'off') + '<button class="small">Restore</button>')}</span></div></li>`
  const retiredFold = retired.length ? `<details class="cc-more sp-past"><summary>Retired ${retired.length}</summary><ul class="k-list">${retired.map(restore).join('')}</ul></details>` : ''
  if (!v.graders.length) return emptyState({ icon: THUMB, title: 'No graders yet', line: `Write what a good reply from ${who} does, one line at a time`, action: { href: `${action}/new`, label: 'New grader' } })
  const aware = `<ul class="k-list sp-aware">${switchRow({ title: `Show ${who} its graders`, on: !!v.rubricAware, action: `${agentBase(v.agent)}/settings`, name: 'rubricAware', fields: { action: 'rubric', to: action }, id: 'graders-aware' })}</ul>`
  return section('Graders', list + newGrader + retiredFold + aware, `<span>${on} of ${live.length} grade live replies</span>`)
}

/** A line of daily pass rates over 30 days, small; days with no graded reply leave a gap. */
function trendLine(days: [number, number][]): string {
  const pts = days.map(([p, n], i) => (n ? `${((i / 29) * 100).toFixed(1)},${(22 - (p / n) * 20).toFixed(1)}` : undefined))
  const runs: string[][] = [[]]
  for (const p of pts) p ? runs[runs.length - 1].push(p) : runs[runs.length - 1].length && runs.push([])
  const lines = runs.filter((r) => r.length).map((r) => (r.length === 1 ? `<circle cx="${r[0].split(',')[0]}" cy="${r[0].split(',')[1]}" r="1.2" fill="currentColor"/>` : `<polyline fill="none" stroke="currentColor" stroke-width="1.25" vector-effect="non-scaling-stroke" points="${r.join(' ')}"/>`))
  return `<svg class="sp-trend" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true"><path d="M0 23.5H100" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke"/>${lines.join('')}</svg>`
}

/** A judge picker's options after its default: models, then the owner's other agents (src/llm-judge.ts). */
function judgeChoices(models: { value: string; name: string }[], agents: { value: string; name: string }[], picked?: string): string {
  const opt = (m: { value: string; name: string }) => `<option value="${esc(m.value)}"${m.value === picked ? ' selected' : ''}>${esc(m.name)}</option>`
  return agents.length ? `<optgroup label="Models">${models.map(opt).join('')}</optgroup><optgroup label="Your agents">${agents.map(opt).join('')}</optgroup>` : models.map(opt).join('')
}

function gradingSection(g: GradingView, form: (act: string, body: string, attrs?: string) => string, who: string, judges: string): string {
  const sw = form(
    'grade',
    `${hidden('value', g.on ? 'off' : 'on')}<button type="submit" class="k-sw" role="switch" aria-checked="${g.on}" aria-label="Grade ${esc(who)}’s replies against its evals"><span class="lbl">${g.on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button>`,
  )
  const head = `<li><div class="k-row"><span class="k-main"><span class="k-title">Grade every reply</span><span class="k-sub">${capLimit(g) ? `Up to ${capLimit(g)} of credit` : 'No spending limit'}</span></span><span class="k-do">${sw}</span></div></li>`
  // What the judge reads (Cameron, 2026-12-16: "a dropdown for most recent, turn only, N characters, and full context window").
  const ctx = g.context ?? { mode: 'full' as const }
  const opt = (v: string, l: string) => `<option value="${v}"${ctx.mode === v ? ' selected' : ''}>${l}</option>`
  // What grading may spend a day (Cameron, 2026-12-16: Void's raised to $1). A week's or month's cap, or none (languid
  // grade cap), shows in the field's placeholder; saving here sets a day cap instead.
  const dayCap = Number.isFinite(g.capPerDay) && (g.capText === undefined || g.capText?.endsWith(' a day'))
  const capRow =
    `<li><div class="k-row"><span class="k-main"><label class="k-title" for="sp-cap">Daily limit</label></span><span class="k-do">` +
    form('grade-cap', `<span class="sp-usd">$</span><input type="number" id="sp-cap" name="usd" min="0.01" max="10" step="0.01" ${dayCap ? `value="${g.capPerDay.toFixed(2)}"` : `placeholder="${esc(g.capText ?? 'No limit')}"`} class="sp-chars"><button class="small">Save</button>`, ' class="sp-ctx-form"') +
    `</span></div></li>`
  const ctxRow =
    `<li><div class="k-row"><span class="k-main"><label class="k-title" for="sp-ctx">Judge reads</label></span><span class="k-do">` +
    form(
      'judge-context',
      `<select id="sp-ctx" name="mode">${opt('full', 'Full context window')}${opt('turn', 'The turn')}${opt('recent', 'Message and reply')}${opt('chars', 'Last characters')}</select>` +
        `<input type="number" name="chars" min="1000" max="240000" step="1000" value="${ctx.chars ?? 20000}" aria-label="Characters" class="sp-chars">` +
        `<button class="small">Save</button>`,
      ' class="sp-ctx-form"',
    ) +
    `</span></div></li>`
  // Who grades (Cameron's call with a researcher, 2026-12-15: an LLM, or one of your agents, for complicated cases).
  const judgeRow =
    `<li><div class="k-row"><span class="k-main"><label class="k-title" for="sp-judge">Judge</label></span><span class="k-do">` +
    form('grade-judge', `<select id="sp-judge" name="judge"><option value=""${g.judge ? '' : ' selected'}>${esc(g.judgeDefaultName ?? 'Jev')} (default)</option>${judges}</select><button class="small">Save</button>`, ' class="sp-ctx-form"') +
    `</span></div></li>`
  const s = g.summary
  const share = (t: [number, number]) => (t[1] ? `<span title="${t[0]} of ${t[1]}">${Math.round((t[0] / t[1]) * 100)}%</span>` : '<span class="muted">–</span>')
  const table = s?.evals.length
    ? `<table class="sp-grades"><thead><tr><th>Grader</th><th class="n">7 days</th><th class="n">30 days</th><th>Trend</th></tr></thead><tbody>` +
      s.evals.map((t) => `<tr><td>${esc(t.title)}</td><td class="n">${share(t.week)}</td><td class="n">${share(t.month)}</td><td class="t">${trendLine(t.days)}</td></tr>`).join('') +
      `</tbody></table>`
    : ''
  const failing = s?.failing.length
    ? `<p class="sp-h">Failing replies</p><ul class="k-list">` +
      s.failing.map((f) => `<li><a class="k-row" href="${esc(g.threadHref(f.thread))}"><span class="k-main"><span class="k-title">${esc(f.failed.join(', '))}</span><span class="k-sub">${esc(shortDay(f.at))}</span></span>${CHEVRON}</a></li>`).join('') +
      `</ul>`
    : ''
  const count = s ? `<span>${s.replies.week} ${s.replies.week === 1 ? 'reply' : 'replies'} this week</span>` : ''
  // Rubric-aware: pass rates with the graders in the prompt, without them, or all.
  const pick = g.rubric
  const filter = pick
    ? `<nav class="k-seg sm sp-shown" aria-label="Graders in the prompt">` +
      ([['', 'All'], ['yes', 'Shown'], ['no', 'Not shown']] as const).map(([v, l]) => `<a href="?${v ? `shown=${v}` : ''}"${(pick.shown === undefined ? '' : pick.shown ? 'yes' : 'no') === v ? ' aria-current="page"' : ''}>${l}</a>`).join('') +
      `</nav>`
    : ''
  return section(`How ${who} is doing`, `<div class="sp-learn"><ul class="k-list">${head}${capRow}${judgeRow}${ctxRow}</ul>${filter}${table}${failing}</div>`, g.on || s?.replies.month ? count : '')
}

function learnSection(l: LearnView, form: (act: string, body: string, attrs?: string) => string, who: string): string {
  const sw =
    form(
      'learn-nightly',
      `${hidden('value', l.nightly ? 'off' : 'on')}<button type="submit" class="k-sw" role="switch" aria-checked="${l.nightly}" aria-label="Learn from ${esc(who)}’s conversations every night"><span class="lbl">${l.nightly ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button>`,
    )
  const last = l.last
  const kept = last ? last.lessons.filter((x) => x.kept).length : 0
  const status = l.running
    ? 'Looking now. Reload in a few minutes.'
    : l.failed
      ? `The last look failed: ${esc(l.failed)}`
      : last
        ? `Last looked ${esc(shortDay(last.createdAt))}: ${last.turns === 1 ? 'one reply' : `${last.turns} replies`}, ${kept === 1 ? 'one lesson' : `${kept} lessons`} kept${last.stopped ? ', stopped at its credit limit' : ''}`
        : 'Not looked yet'
  const run = form('learn-run', `<button type="submit"${l.running ? ' disabled' : ''}>Run now</button>`)
  const rows =
    `<li><div class="k-row"><span class="k-main"><span class="k-title">Every night</span><span class="k-sub">Up to $0.50 of credit a night</span></span><span class="k-do">${sw}</span></div></li>` +
    `<li><div class="k-row"><span class="k-main"><span class="k-title">Last ${LEARN_NOW_DAYS} days</span><span class="k-sub">Up to $${LEARN_NOW_USD.toFixed(2)} of credit</span></span><span class="k-do">${run}</span></div></li>`
  // Ids in a reason (praise:3m2x) mean nothing to the owner.
  const reason = (why: string) => why.replace(/ \([a-z_]+:[^)]*\)/g, '').slice(0, 200)
  const lesson = (x: NonNullable<LearnView['last']>['lessons'][number]) =>
    `<li><div class="k-row"><span class="sp-glyph${x.kept ? ' pass' : ''}" aria-hidden="true">${x.kept ? '✓' : '–'}</span><span class="k-main"><span class="k-title">${esc(x.description)}</span>` +
    `<span class="k-sub">${x.kept ? (x.via === 'replay' ? 'Kept: a replay with this lesson passes' : 'Kept') : `Dropped: ${esc(reason(x.why))}`}</span></span></div></li>`
  const lessons = last?.lessons.length && !l.running && !l.failed
    ? `<details class="cc-more"><summary>${status}</summary><ul class="k-list">${last.lessons.map(lesson).join('')}</ul>` +
      `<p class="sp-learn-foot">${last.added === 1 ? 'One test' : `${last.added} tests`} added, $${last.costUsd.toFixed(2)} of credit</p></details>`
    : `<p class="sp-learn-foot">${status}</p>`
  return section('Learn from your corrections', `<div class="sp-learn"><ul class="k-list">${rows}</ul>${lessons}</div>`)
}

// ---- one case: /agents/<name>/evals/cases/<rkey> ---------------------------------

export interface CaseCheckView {
  id: string
  description?: string
  advisory?: boolean
  weight?: number
  /** recordCheck, callCheck, scriptCheck, judgeCheck, … */
  kind: string
  /** The grader's settings, less its type: a rubric, code, a record path. */
  fields: { name: string; value: string; long: boolean }[]
}

export interface CaseTrialView {
  run: string
  createdAt: string
  model: string
  gate?: boolean
  trial: number
  status: string
  passed: boolean
  score?: number
  durationMs: number
  error?: string
  checks: { id: string; verdict: string; advisory?: boolean; reason?: string; description?: string }[]
  transcript: { role: string; text: string; calls?: { tool: string; arguments: string; output?: string; isError?: boolean }[] }[]
}

export interface CaseView {
  agent: string
  /** The agent's name as the owner sees it. */
  displayName?: string
  handle: string
  rkey: string
  author: 'owner' | 'agent' | 'holdout'
  name: string
  description?: string
  tags: string[]
  gated: boolean
  limits?: { seconds?: number; toolCalls?: number }
  /** Records the trial starts from, by collection, and the conversation they replay. */
  seed: { collection: string; count: number }[]
  history: { role: string; text: string }[]
  steps: { thread?: string; turns: string[]; machine?: { rkey?: string; name?: string; thread?: string; afterMessage?: string; record?: { collection: string; rkey: string }; prompt?: string }; checks: CaseCheckView[] }[]
  createdAt?: string
  /** Saved from a conversation: which (and its title), what the owner said, and the reply they marked. */
  origin?: { thread?: string; threadTitle?: string; verdict?: string; note?: string; reply?: string; changedBlocks?: string[] }
  trials: CaseTrialView[]
  /** What the review's rules found (src/eval-review.ts): problems and warnings are shown. */
  review?: import('./eval-review.ts').ReviewFinding[]
  notice?: Notice
}

const CASE_CSS =
  '<style>' +
  '.prose{white-space:pre-wrap;overflow-wrap:anywhere;margin:.35rem 0;padding:0 0 0 .9rem;border-left:1px solid var(--line);font-size:.92rem;line-height:1.6}' +
  'pre.code{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.8rem;margin:.35rem 0;padding:.5rem .75rem;border:1px solid var(--line);border-radius:8px}' +
  'dl.kv{display:grid;grid-template-columns:max-content 1fr;gap:.15rem 1rem;margin:.35rem 0;font-size:.88rem}dl.kv dt{color:var(--muted)}dl.kv dd{margin:0;overflow-wrap:anywhere}' +
  '.turn{margin:.6rem 0}.turn .who{font-size:.78rem;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}' +
  '.call{font-size:.82rem;margin:.25rem 0 .25rem .9rem}.call code{font-size:.78rem}' +
  'details.tx{margin:.4rem 0 0;flex-basis:100%}details.tx summary{cursor:pointer;color:var(--muted);font-size:.85rem}' +
  '.check{padding:.5rem 0;border-bottom:1px solid var(--line)}.check:last-child{border-bottom:none}' +
  // The owner's view: their words as the title, the reply they marked, how it's used, then Check now and Delete.
  '.app-body>main h2.cp-title{margin:var(--s-1) 0 var(--s-2);font-size:var(--d-md);line-height:1.25;overflow-wrap:anywhere}' +
  '.cp-meta{margin:0 0 var(--s-6);font-size:var(--t-sm);color:var(--muted)}.cp-meta a{color:inherit}' +
  '.cp-reply{margin:0;padding:var(--s-3) var(--s-4);border:var(--hairline) solid var(--line);border-radius:var(--r-block);white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-sm);line-height:1.6;max-height:24rem;overflow:auto}' +
  '.cp-use{margin:0;font-size:var(--t-md)}' +
  '.cp-title .sp-glyph{display:inline-grid;vertical-align:-.05em;margin-right:var(--s-2);color:var(--muted)}.cp-title .sp-glyph svg{width:.8em;height:.8em}' +
  '.k-row.cp-acts{max-width:46rem;min-height:0;padding:0;margin:0 0 var(--s-6);flex-wrap:wrap}.cp-acts .k-do form{display:flex;align-items:center;gap:var(--s-3)}.cp-acts .cp-cost{font-size:var(--t-sm);color:var(--muted)}' +
  '.cp-acts .k-main{flex:1 1 auto}.cp-acts.asking .k-main{flex-basis:100%;order:-1}' +
  'details.cp-dev{max-width:46rem;margin:var(--s-6) 0 0;border-top:var(--hairline) solid var(--hair);padding-top:var(--s-3)}' +
  'details.cp-dev>summary{cursor:pointer;width:fit-content;font-size:var(--t-sm);color:var(--muted)}details.cp-dev>summary:hover{color:var(--fg)}' +
  'details.cp-dev[open]>summary{margin-bottom:var(--s-3)}' +
  '.app-body>main details.cp-dev h3{margin:var(--s-5) 0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '</style>'

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

function transcriptHtml(t: CaseTrialView['transcript']): string {
  return t
    .map(
      (e) =>
        `<div class="turn"><div class="who">${e.role === 'user' ? 'Message' : 'Agent'}</div>` +
        (e.text ? `<div class="prose">${esc(clip(e.text, 4000))}</div>` : '') +
        (e.calls ?? [])
          .map((c) => `<div class="call"><code>${esc(c.tool)}</code> <span class="muted">${esc(clip(c.arguments, 300))}</span>${c.output !== undefined ? `<pre class="code">${c.isError ? '<span class="fail">error</span> ' : ''}${esc(clip(c.output, 1500))}</pre>` : ''}</div>`)
          .join('') +
        `</div>`,
    )
    .join('')
}

/** Trials a Check now runs: the same as the Evals page's default. */
const CHECK_NOW_TRIALS = 3

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export function casePage(v: CaseView): Page {
  const base = agentBase(v.agent)
  const evalsHref = `${base}/evals`
  const who = v.displayName || v.agent
  const passed = v.trials.filter((t) => t.passed).length
  const mine = v.author !== 'agent'
  const caseFields = hidden('case', v.rkey) + hidden('by', v.author) + hidden('back', 'case')

  // Written from the owner's side: their own words are the title, then the reply they marked.
  const note = v.origin?.note?.trim()
  const title = note ? `“${note}”` : plainCaseName(v.name)
  const verdict = v.origin?.verdict === 'good' || v.origin?.verdict === 'bad' ? v.origin.verdict : undefined
  const thread = v.origin?.thread
    ? `<a href="${base}?thread=${encodeURIComponent(v.origin.thread)}">${esc(v.origin.threadTitle || 'a conversation')}</a>`
    : ''
  const meta =
    `<p class="cp-meta">${mine ? 'You' : esc(who)}${v.createdAt ? `, ${esc(day(v.createdAt))}` : ''}` +
    (thread ? ` · from ${thread}` : '') +
    `</p>`

  const reply = v.origin?.reply
    ? section(v.origin.verdict === 'good' ? 'The reply you liked' : 'The reply you flagged', `<div class="cp-reply">${esc(v.origin.reply)}</div>`)
    : ''

  const use =
    v.author === 'holdout'
      ? `Private test. ${esc(who)} never sees this, so it shows whether ${esc(who)} really learned.`
      : v.author === 'agent'
        ? `${esc(who)} wrote this test to check their own work. It doesn’t count when you check a change to ${esc(who)}.`
        : `Shared test. ${esc(who)} can read this and learn from it${v.gated ? `, and a change to ${esc(who)} has to pass it` : ''}.`
  const how = section('How it’s used', `<p class="cp-use">${use}</p>`)

  const acts =
    `<div class="k-row cp-acts">` +
    `<span class="k-do"><form method="post" action="${evalsHref}">${hidden('action', 'run')}${caseFields}${hidden('trials', String(CHECK_NOW_TRIALS))}` +
    `<button class="k-primary">Check now</button><span class="cp-cost">Uses model credit</span></form></span>` +
    (mine
      ? `<span class="k-main"><span class="k-sub k-ask">Delete this feedback?</span></span>` +
        `<span class="k-do"><button type="button" class="k-quiet" data-ask>Delete feedback</button></span>` +
        `<span class="k-do k-ask"><button type="button" class="k-quiet" data-cancel>Cancel</button>` +
        `<form method="post" action="${evalsHref}">${hidden('action', 'delete')}${caseFields}<button class="small k-danger-go">Delete</button></form></span>`
      : '') +
    `</div>`

  const trialRow = (t: CaseTrialView) =>
    `<li><span class="what"><a href="${evalsHref}?run=${encodeURIComponent(t.run)}">${esc(when(t.createdAt))}</a> <span class="muted">trial ${t.trial}</span>${t.gate ? '<span class="tag">gate</span>' : ''}` +
    `<small>${esc(t.model)} · ${esc(t.status)} · ${Math.round(t.durationMs / 1000)}s${t.score !== undefined ? ` · advisory score ${pct(t.score)}` : ''}${t.error ? ` · ${esc(clip(t.error, 200))}` : ''}</small></span>` +
    `<b class="${t.passed ? 'pass' : 'fail'}">${t.passed ? 'pass' : 'fail'}</b>` +
    (t.checks.length
      ? `<ul class="checks">${t.checks.map((k) => `<li><span class="${k.verdict === 'pass' ? 'pass' : k.verdict === 'fail' ? 'fail' : 'muted'}">${esc(k.verdict)}</span> ${k.description ? esc(k.description) : `<span class="id">${esc(k.id)}</span>`}${k.advisory ? ' <span class="muted">(advisory)</span>' : ''}${k.reason ? ` <span class="muted">${esc(clip(k.reason, 400))}</span>` : ''}</li>`).join('')}</ul>`
      : '') +
    (t.transcript.length ? `<details class="tx"><summary>Transcript</summary>${transcriptHtml(t.transcript)}</details>` : '') +
    `</li>`
  const trials = v.trials.length
    ? section('Checks so far', `<ul class="rows">${v.trials.map(trialRow).join('')}</ul>`, `<span>${passed} of ${v.trials.length} passed</span>`).replace('<section class="k-sec"', '<section class="k-sec" id="trials"')
    : ''

  // ---- developer details: the case as stored and run, folded away.
  const facts =
    `<dl class="kv">` +
    `<dt>Key</dt><dd><code>${esc(v.rkey)}</code></dd>` +
    `<dt>Written by</dt><dd>${v.author === 'agent' ? esc(who) : v.author === 'holdout' ? `you, held out (${esc(who)} can’t read it)` : 'you'}</dd>` +
    `<dt>Counts for the gate</dt><dd>${v.author === 'agent' ? `no: written by ${esc(who)}` : v.author === 'holdout' || v.gated ? 'yes' : 'no: every check is advisory'}</dd>` +
    (v.tags.length ? `<dt>Tags</dt><dd>${v.tags.map(esc).join(', ')}</dd>` : '') +
    (v.limits ? `<dt>Limits</dt><dd>${[v.limits.seconds ? `${v.limits.seconds}s a step` : '', v.limits.toolCalls ? `${v.limits.toolCalls} tool calls a step` : ''].filter(Boolean).join(', ') || 'defaults'}</dd>` : '') +
    `</dl>` +
    (v.description && !v.origin ? `<div class="prose">${esc(v.description)}</div>` : '') +
    (v.origin?.changedBlocks?.length ? `<p class="muted">Blocks changed since the reply: ${esc(v.origin.changedBlocks.join(', '))}. The check runs on their current values.</p>` : '') +
    `<form method="post" action="${evalsHref}" class="field">${hidden('action', 'run')}${caseFields}` +
    `<label for="trials">Trials</label><input type="number" id="trials" name="trials" min="1" max="10" value="${CHECK_NOW_TRIALS}"> <button class="small">Run</button></form>`

  const setup =
    v.seed.length || v.history.length
      ? `<h3>Starting point</h3>` +
        (v.seed.length ? `<p class="muted">The copy of ${esc(who)} starts with ${v.seed.map((s) => `${s.count} <code>${esc(s.collection)}</code>`).join(', ')}.</p>` : '') +
        (v.history.length ? `<details class="tx"><summary>The conversation so far (${v.history.length} message${v.history.length === 1 ? '' : 's'})</summary>${transcriptHtml(v.history)}</details>` : '')
      : ''

  const checkHtml = (k: CaseCheckView) =>
    `<div class="check"><b class="id"><code>${esc(k.id)}</code></b> <span class="tag">${esc(k.kind.replace(/Check$/, ''))}</span>${k.advisory ? `<span class="tag">advisory${k.weight && k.weight !== 1 ? `, weight ${k.weight}` : ''}</span>` : '<span class="tag">gate</span>'}` +
    (k.description ? `<div class="muted">${esc(k.description)}</div>` : '') +
    (k.fields.filter((f) => !f.long).length ? `<dl class="kv">${k.fields.filter((f) => !f.long).map((f) => `<dt>${esc(f.name)}</dt><dd><code>${esc(f.value)}</code></dd>`).join('')}</dl>` : '') +
    k.fields.filter((f) => f.long).map((f) => `<div class="muted" style="font-size:.8rem;margin-top:.35rem">${esc(f.name)}</div><pre class="code">${esc(f.value)}</pre>`).join('') +
    `</div>`
  const machineStepHtml = (m: NonNullable<CaseView['steps'][number]['machine']>) =>
    `<dl class="kv">` +
    `<dt>Routine</dt><dd><code>${esc(m.rkey ?? m.name ?? '')}</code></dd>` +
    (m.thread ? `<dt>Conversation</dt><dd><code>${esc(m.thread)}</code>${m.afterMessage ? ` <span class="muted">(after <code>${esc(m.afterMessage)}</code>)</span>` : ''}</dd>` : '') +
    (m.record ? `<dt>Trigger</dt><dd><code>${esc(`${m.record.collection}/${m.record.rkey}`)}</code></dd>` : '') +
    `</dl>` +
    (m.prompt ? `<div class="turn"><div class="who">Prompt override</div><div class="prose">${esc(m.prompt)}</div></div>` : '')
  const steps = v.steps
    .map(
      (s, i) =>
        `<h3>${v.steps.length > 1 ? `Step ${i + 1}` : s.machine ? 'What runs' : 'What it asks'}${s.thread === 'new' ? ' <span class="tag">new thread</span>' : ''}${s.machine ? ' <span class="tag">Routine</span>' : ''}</h3>` +
        (s.machine ? machineStepHtml(s.machine) : s.turns.map((t) => `<div class="turn"><div class="who">Message</div><div class="prose">${esc(t)}</div></div>`).join('')) +
        (s.checks.length ? `<h3>Checks</h3>${s.checks.map(checkHtml).join('')}` : '<p class="muted">No checks in this step.</p>'),
    )
    .join('')

  const dev = `<details class="cp-dev"><summary>Developer details</summary>${facts}${setup}${steps}</details>`

  return page(
    200,
    `${title} · Languid`,
    KIT_CSS +
      CSS +
      CASE_CSS +
      AGENT_HEAD('evals') +
      `<p class="sub-crumbs"><a href="${evalsHref}">Feedback</a> /</p><h2 class="cp-title">${verdict ? `<span class="sp-glyph" role="img" aria-label="${verdict === 'good' ? 'Liked' : 'Flagged'}">${VERDICT_ICONS[verdict]}</span>` : ''}${esc(title)}</h2>` +
      meta +
      toast(v.notice) +
      reply +
      how +
      reviewSection(v.review) +
      acts +
      trials +
      dev,
    { path: `${base}/evals/cases/${encodeURIComponent(v.rkey)}`, app: true },
  )
}
