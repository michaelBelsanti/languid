// The Training pages (src/training.ts): every run of the owner's agents, a new run, and one run.
// Mockup Cameron picked on 2026-12-09 (its own rail item).

import { validationLine } from './episode-checks.ts'
import { rolloutsLine, type Rollout } from './rollouts.ts'
import { ABSOLUTE_BARS, BASES, checkName, STOP_BAR, lastPointStep, METHODS, runStatusLine, READY_METHODS, TRAINING_PATH, type CheckFailure, type GateState, type Promotion, type RunView, type TrainCheckpoint, type TrainRun } from './training.ts'
import { CHEVRON, KIT_CSS, notice, section, segmented, tag } from './ui-kit.ts'
import { ago, esc, toast, page, VERDICT_ICONS, type Page } from './web.ts'

const METHOD_NAME = Object.fromEntries(METHODS.map(([k, name]) => [k, name])) as Record<string, string>

/** A base model or checkpoint id, as people say it. */
export function modelName(id: string): string {
  const base = BASES.find((b) => b.id === id)
  if (base) return base.name
  const step = /sampler_weights\/(.+)$/.exec(id)?.[1]
  return step ? `checkpoint ${step}` : id
}

const pct = (x: number) => `${Math.round(x * 100)}%`

const CSS =
  '<style>' +
  '.tr-labels{margin:0 0 var(--s-2);padding:0 var(--s-2);font-size:var(--t-sm)}' +
  '.tr-form{max-width:46rem}.tr-form .k-kv dt label{margin:0;font:inherit;color:inherit}' +
  '.tr-form .k-kv dd>select,.tr-form .k-kv dd>input:not(.n){flex:1 1 auto;width:100%;max-width:26rem;min-width:0}' +
  '.tr-form .k-kv dd>input.n{flex:none;width:5rem;text-align:right;font-variant-numeric:tabular-nums}.tr-form .u{font-size:var(--t-sm);color:var(--muted)}' +
  '.tr-form .k-kv dd{font-size:var(--t-sm)}' +
  '.tr-form dd.tr-data{flex-wrap:wrap;gap:var(--s-2)}.tr-data #tr-file{display:none}.tr-data:has(input[value=file]:checked) #tr-file{display:block}' +
  '.tr-form details{width:100%}.tr-form .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s-3);max-width:26rem;padding-top:var(--s-3)}.tr-form .grid label{display:grid;gap:var(--s-1);margin:0;font-size:var(--t-sm);color:var(--muted)}.tr-form .grid input{width:100%}' +
  '.tr-form details summary{cursor:pointer;font-size:var(--t-sm);color:var(--muted);width:fit-content}.tr-form .go{display:flex;justify-content:flex-end;gap:var(--s-2);padding-top:var(--s-5)}' +
  '.tr-chart{max-width:46rem}.tr-chart svg{display:block;width:100%;height:auto;color:var(--fg)}.tr-chart .ax{display:flex;justify-content:space-between;font-size:var(--t-xs);color:var(--muted);padding-top:var(--s-1);font-variant-numeric:tabular-nums}' +
  '.tr-table{width:100%;max-width:46rem;border-collapse:collapse;font-variant-numeric:tabular-nums}.tr-table th,.tr-table td{text-align:left;padding:var(--s-2) var(--s-3) var(--s-2) 0;border-bottom:var(--hairline) solid var(--hair);font-size:var(--t-sm)}' +
  '.tr-table th{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.tr-sampler{font-family:var(--mono,ui-monospace,monospace);font-size:var(--t-xs);color:var(--muted);overflow-wrap:anywhere}' +
  '.tr-chart{padding-top:var(--s-2)}.tr-chart .plot{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:var(--s-2)}.tr-chart .plot svg{height:12.5rem}' +
  '.tr-chart .yl{display:flex;flex-direction:column;justify-content:space-between;align-items:flex-end;margin:-.45rem 0;font-size:var(--t-xs);line-height:1;color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.tr-parts{display:grid;grid-template-columns:repeat(auto-fill,minmax(13rem,1fr));gap:var(--s-4) var(--s-5);max-width:46rem;margin-top:var(--s-5)}' +
  '.tr-part{min-width:0}.tr-part .h{display:flex;justify-content:space-between;gap:var(--s-2);font-size:var(--t-xs);color:var(--muted);padding-bottom:var(--s-1)}.tr-part .h b{font-weight:var(--w-regular);color:var(--fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tr-part .h span{font-variant-numeric:tabular-nums}' +
  '.tr-part svg{display:block;width:100%;height:3rem;color:var(--fg)}' +
  '.tr-scroll{max-width:46rem;overflow-x:auto}.tr-ck td,.tr-ck th{white-space:nowrap;vertical-align:middle}.tr-ck td.n{text-align:right}.tr-ck th.n{text-align:right}.tr-ck td:last-child{text-align:right;padding-right:0}' +
  // A locked Use reads as locked, whatever the table's button style.
  '.tr-ck button:disabled{opacity:.4;cursor:not-allowed;border-color:var(--hair);background:transparent}.tr-ck button:disabled:hover{background:transparent}' +
  '.tr-ck .k-title{display:block}.tr-ck .vs{color:var(--muted)}.tr-ck td:nth-child(n+2){width:1%}.tr-ck td:last-child .k-tag{margin-right:var(--s-2)}.tr-ck form{display:inline}.tr-ck button{height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-xs)}' +
  '.tr-val{margin:0 0 var(--s-3);padding:0 var(--s-2)}.tr-val td.n,.tr-val th.n{text-align:right;white-space:nowrap}.tr-val td:last-child{text-align:right;width:1%;white-space:nowrap}.tr-cks td.n,.tr-cks th.n{text-align:right;white-space:nowrap}.tr-cks td:first-child{white-space:nowrap}' +
  '.k-head .k-acts{align-items:center}.tr-tags{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:var(--s-1)}' +
  // The cost beside Evaluate: a plain tag, the details on hover. Stop run asks first, in a small box under the button.
  '.tr-cost{cursor:help}.tr-confirm{position:relative}.tr-confirm>summary{list-style:none;cursor:pointer;display:inline-flex;align-items:center;height:var(--control);padding:0 var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);font-size:var(--t-sm);line-height:1;color:var(--fg);white-space:nowrap}.tr-confirm>summary:hover,.tr-confirm[open]>summary{border-color:var(--fg);background:var(--tint2)}.tr-confirm>summary::-webkit-details-marker{display:none}' +
  '.tr-confirm-box{position:absolute;right:0;top:calc(100% + var(--s-2));z-index:2;width:16rem;padding:var(--s-3);background:var(--bg);border:var(--hairline) solid var(--muted);border-radius:var(--r-block)}' +
  '.tr-confirm-box p{margin:0 0 var(--s-3);font-size:var(--t-sm)}.tr-confirm-box form{display:flex;justify-content:flex-end}' +
  '.tr-era{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:0 0 var(--s-3);padding:0 var(--s-2)}.tr-era-label{font-size:var(--t-sm);font-weight:600}.tr-era label{display:inline-flex;align-items:center;gap:var(--s-1);font-size:var(--t-sm);color:var(--muted)}.tr-era input{height:var(--control);font:inherit;font-size:var(--t-sm)}.tr-era button{height:var(--control)}.tr-era .k-sub{flex-basis:100%;font-size:var(--t-sm);color:var(--muted)}' +
  '.tr-before{color:var(--muted);border-left:var(--hairline) solid var(--line);padding-left:var(--s-3)}.tr-before code{color:inherit}' +
  '.tr-sort{display:flex;gap:var(--s-4);margin:0 0 var(--s-3);font-size:var(--t-sm)}.tr-sort a{color:var(--muted);text-decoration:none}.tr-sort a[aria-current]{color:var(--fg);font-weight:var(--w-medium);text-decoration:underline;text-underline-offset:.3em}.tr-stepnav{display:flex;gap:var(--s-2)}' +
  '.tr-ros>li.tr-ro{display:grid;gap:var(--s-2);padding:var(--s-3) var(--s-2)}.tr-ro-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--s-2) var(--s-4)}.tr-reward{font-size:var(--t-md);font-weight:var(--w-medium);font-variant-numeric:tabular-nums}.tr-ro .tr-tags{display:flex;flex-wrap:wrap;gap:var(--s-1)}.tr-ro-prompt{margin:0;font-size:var(--t-sm);color:var(--muted);white-space:pre-wrap;overflow-wrap:anywhere}.tr-ro-reply{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.tr-ro-calls{list-style:none;margin:0;padding:0;font-size:var(--t-sm)}.tr-ro-calls li{margin:0;padding:0;text-indent:0;overflow-wrap:anywhere}.tr-ro-calls li::before{content:none}.tr-args{color:var(--muted)}' +
  '.tr-base{display:block;font-size:var(--t-sm);color:var(--muted);padding-top:var(--s-1)}' +
  '.tr-disp{padding:0 var(--s-2) var(--s-3)}.tr-disp ul{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-3)}.tr-disp li{margin:0;padding:var(--s-3);border:var(--hairline) solid var(--hair);border-radius:var(--r-block)}.tr-disp li::before{content:none}' +
  '.tr-disp blockquote{margin:0 0 var(--s-2);padding-left:var(--s-3);border-left:2px solid var(--hair);color:var(--muted);font-size:var(--t-sm);white-space:pre-wrap}.tr-disp p{margin:0;white-space:pre-wrap}' +
  '.tr-disp-do{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);padding-top:var(--s-3)}.tr-disp-do .tr-tags{flex:1;justify-content:flex-start}.tr-disp-do form{margin:0}.tr-disp-do button{height:var(--control)}' +
  '.tr-who{margin:0 0 var(--s-2);font-size:var(--t-xs);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}.tr-disp details{margin-top:var(--s-3)}.tr-disp details>summary{list-style:none;cursor:pointer;width:fit-content;display:inline-flex;align-items:center;height:var(--control);padding:0 var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);font-size:var(--t-sm)}.tr-disp details>summary:hover{border-color:var(--fg);background:var(--tint2)}.tr-disp details>ul{margin-top:var(--s-3)}.tr-disp details>summary::-webkit-details-marker{display:none}.tr-disp details[open]>summary{display:none}' +
  '.tr-chev{display:inline-flex;vertical-align:middle;margin-left:var(--s-2);color:var(--faint)}.tr-chev svg{width:1rem;height:1rem}.tr-val td a{color:inherit;text-decoration:none}.tr-val td a:hover{text-decoration:underline}.tr-q{margin:0;white-space:pre-wrap;font-size:var(--t-sm)}' +
  '.k-head h1 .k-tag{vertical-align:middle;margin-left:var(--s-2)}.tr-ckrow{align-items:center}.tr-step{font-size:var(--t-sm);color:var(--muted)}' +
  '.tr-nums{display:flex;flex-wrap:wrap;gap:var(--s-1) var(--s-4);font-size:var(--t-sm);color:var(--muted);font-variant-numeric:tabular-nums;padding-top:var(--s-1)}.tr-nums b{font-weight:var(--w-medium);color:var(--fg)}.tr-nums .miss b{color:var(--red)}.tr-nums .miss b::after{content:" \\2715";font-size:.8em}' +
  '.tr-fb{align-items:flex-start}.tr-fb .k-main{gap:var(--s-1)}.tr-fb-mark{flex:none;display:inline-flex;color:var(--red);padding-top:2px}.tr-fb-mark svg{width:18px;height:18px}.tr-fb .tr-tags{display:flex;flex-wrap:wrap;gap:var(--s-1);justify-content:flex-start;margin:var(--s-1) 0}.tr-fb .k-title{white-space:normal;overflow:visible;text-overflow:clip}' +
  '.tr-state{flex:none}.tr-ckrow .k-do button{height:var(--control)}' +
  '@media (max-width:40rem){.tr-ckrow{flex-wrap:wrap}.tr-ckrow .k-main{flex-basis:100%}}' +
  // A phone: Model, Evals and Stopping in a row, the gate and Use on a line under it; no Step or Cost.
  '@media (max-width:40rem){.tr-ck,.tr-ck thead,.tr-ck tbody{display:block}.tr-ck tr{display:grid;grid-template-columns:minmax(0,1fr) 5.5rem 5.5rem;align-items:center;border-bottom:var(--hairline) solid var(--hair)}' +
  '.tr-ck th,.tr-ck td{border-bottom:0}.tr-ck tr>:nth-child(2),.tr-ck tr>:nth-child(5),.tr-ck th:last-child{display:none}.tr-ck td:last-child{grid-column:1/-1;text-align:left;padding-top:0}.tr-ck td:last-child:empty{display:none}}' +
  '</style>'

// The service's words for a run's status (training.ts runStatusLine): the same in getRun and languid train show.
const statusLine = (r: TrainRun, lastStep = 0) => runStatusLine(r, lastStep)

const statusTag = (r: TrainRun) => (r.status === 'failed' ? tag('Failed', 'bad') : r.status === 'running' ? tag('Running', 'on') : r.status === 'queued' ? tag('Queued') : '')

/** Dollars, to the cent. */
export const money = (usd: number) => (usd >= 0.01 || usd === 0 ? `$${usd.toFixed(2)}` : '<$0.01')

/** A value on an axis: short, at most 3 significant digits. */
const fmt = (v: number) => {
  const a = Math.abs(v)
  if (a === 0) return '0'
  if (a >= 1000) return `${(v / 1000).toFixed(a >= 10_000 ? 0 : 1)}k`
  return a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : v.toFixed(3)
}

/** Episode sources as people say them (episodes.ts EpisodeSourceKind). */
const SOURCE_NAME: Record<string, string> = {
  'generated-wake': 'from threads',
  imported: 'imported',
  'eval-attribute': 'from Evals',
  'thumbs-up': 'good replies',
  'thumbs-down': 'bad replies',
  'owner-correction': 'corrections',
  'feedback-practice': 'practice from bad replies',
}

/** A case made from the owner's 👎 (src/feedback-cases.ts), as the page shows it. */
export interface FeedbackRow {
  case: string
  /** The chat it came from. */
  href: string
  note: string
  /** No note was given: the note is what the examiner read as wrong. */
  inferred?: boolean
  /** Found by the nightly pass in the owner's reactions, not their 👎. */
  nightly?: boolean
  at: string
  checks: { name: string; title: string; kind: 'exact' | 'code' | 'judge'; state: 'Validated' | 'Not validated' | 'Validating'; line?: string }[]
  /** The gate's own exact checks the moment already fails. */
  caughtBy: string[]
  practice: number
  examples: number
  pairs: number
}

const shortDate = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** One case from a 👎: the mark and its date, the note, its checks (each with its validation), and what it gives training. */
export function feedbackRow(agent: string, f: FeedbackRow): string {
  const checks = f.checks.map((k) => tag(`${k.title} · ${k.kind === 'judge' ? 'Judge' : 'Exact'}${k.state === 'Validated' ? '' : ` · ${k.state}`}`, k.state === 'Not validated' ? 'bad' : k.state === 'Validated' ? 'on' : 'off')).join('')
  const caught = f.caughtBy.map((n) => tag(checkName(n), 'on')).join('')
  const training = [f.practice ? `${f.practice} practice` : '', f.examples ? `${f.examples} examples` : '', f.pairs ? `${f.pairs} pairs` : ''].filter(Boolean).join(' · ')
  return (
    `<li><div class="k-row tr-fb"><span class="tr-fb-mark" aria-label="Bad reply">${VERDICT_ICONS.bad}</span><span class="k-main">` +
    `<span class="k-title">${esc(f.note)}${f.inferred ? ` ${tag('Inferred')}` : ''}${f.nightly ? ` ${tag('Nightly pass')}` : ''}</span>` +
    `<span class="k-sub">${esc(agent)} · ${esc(shortDate(f.at))} · <a href="${esc(f.href)}">Chat</a></span>` +
    `<span class="tr-tags">${tag('Held out')}${checks}${caught}${!f.checks.length && !f.caughtBy.length ? tag('No checks', 'bad') : ''}</span>` +
    (training ? `<span class="k-sub">Training · ${esc(training)}</span>` : '') +
    `</span></div></li>`
  )
}

/** What an agent is scored on: its episodes by source and its held-out evals. */
export interface AgentCases {
  agent: string
  sources: Record<string, number>
  holdout: number
  evals: number
  /** A job going for the agent: Generating (episodes) or Validating (checks). */
  busy?: string
  /** Its baseline in a few words (training.ts baselineLine): read-only, made on its own. */
  baseline?: string
  /** The agent's name, for the owner's answers. */
  name?: string
  /** When its replies to others were good (validation's known-good moments); unset: all of them. */
  era?: { from?: string; until?: string }
  /** Cases made from the owner's 👎, newest first. */
  feedback?: FeedbackRow[]
  /** Replies counted as good that a check failed: the owner says which is right (👍 the reply, 👎 it). */
  disputed?: { episode: string; checks: string[]; message: string; reply: string; thread?: string; wake?: string }[]
  /** Each check's validation: agreement (0 to 1) over how many moments, and whether it is flagged (left out of rewards and the gate). */
  checks?: { name: string; title?: string; question?: string; agreement: number; moments: number; bad?: number; goodOf?: [number, number]; badOf?: [number, number]; exact?: boolean; flagged: boolean }[]
}

/**
 * When an agent's replies to others were good: validation counts those as known-good (with the owner's 👍 anywhere),
 * and leaves the rest out. Dates, `until` not included.
 */
function eraForm(agent: string, era?: { from?: string; until?: string }): string {
  return (
    `<form method="post" action="${TRAINING_PATH}" class="tr-era"><input type="hidden" name="action" value="era"><input type="hidden" name="agent" value="${esc(agent)}">` +
    `<span class="tr-era-label">Good replies</span>` +
    `<label>From<input type="date" name="from" value="${esc(era?.from ?? '')}"></label>` +
    `<label>Until<input type="date" name="until" value="${esc(era?.until ?? '')}"></label>` +
    `<button class="k-btn">Save</button>` +
    `<span class="k-sub">${era?.from || era?.until ? 'Replies to others outside these dates count as neither good nor bad.' : 'Every reply to others counts as good. Set dates to use only the ones from when it was good.'}</span></form>`
  )
}

export function trainingPage(v: { runs: { key: string; run: TrainRun }[]; now: number; cases?: AgentCases[]; handles?: Record<string, string>; safety?: { refused: number; since: string }; notice?: { text: string; error?: boolean } }): Page {
  const row = ({ key, run }: { key: string; run: TrainRun }) => {
    const best = run.evals?.find((e) => /holdout/i.test(e.label)) ?? run.evals?.[0]
    const meta = best ? `${best.label} ${pct(best.pass)}${run.basePass !== undefined ? ` · base ${pct(run.basePass)}` : ''}` : ago(run.updatedAt, v.now)
    return (
      `<li><a class="k-row" href="${TRAINING_PATH}/${key}"><span class="k-main"><span class="k-title">${esc(run.name)}</span>` +
      `<span class="k-sub">${esc(v.handles?.[run.agent] ?? run.agent)} · ${esc(METHOD_NAME[run.method] ?? run.method)} · ${esc(modelName(run.base))} · ${esc(statusLine(run))}</span></span>` +
      `${statusTag(run)}<span class="k-meta">${esc(meta)}</span>${CHEVRON}</a></li>`
    )
  }
  const active = v.runs.filter((r) => r.run.status === 'queued' || r.run.status === 'running')
  const ended = v.runs.filter((r) => !active.includes(r))
  const caseRow = (c: AgentCases) => {
    const tags = Object.entries(c.sources).filter(([, n]) => n > 0).map(([k, n]) => tag(`${n} ${SOURCE_NAME[k] ?? k}`)).join(' ')
    const total = Object.values(c.sources).reduce((a, n) => a + n, 0)
    // Each check's validation on the agent's own moments: how many it judged as expected, of how many. Never a share of nothing.
    // Each check: good x/y · bad x/y (Exact when nothing was judged), Not validated when it is out; it opens its page.
    const agree = (k: NonNullable<AgentCases['checks']>[number]) =>
      k.goodOf || k.badOf ? validationLine({ good: k.goodOf ?? [0, 0], bad: k.badOf ?? [0, 0], exact: k.exact }) : k.exact ? 'Exact' : 'No replies to check against'
    const checks = (c.checks ?? [])
      .map((k) => {
        const href = c.name ? `${TRAINING_PATH}/${encodeURIComponent(c.name)}/checks/${encodeURIComponent(k.name)}` : ''
        const cell = (x: string) => (href ? `<a href="${href}">${x}</a>` : x)
        return `<tr><td title="${esc(k.question ?? '')}">${cell(esc(k.title ?? checkName(k.name)))}</td><td class="n">${agree(k)}</td><td>${k.flagged && !k.exact ? tag('Not validated', 'bad') : ''}${href ? `<a class="tr-chev" href="${href}" aria-label="Open">${CHEVRON}</a>` : ''}</td></tr>`
      })
      .join('')
    return (
      `<li><div class="k-row"><span class="k-main"><span class="k-title">${esc(c.agent)}</span>` +
      `<span class="k-sub">${total ? `${total} episodes · ${c.holdout} held out` : 'No episodes'} · ${c.evals} held-out evals${c.baseline ? `<span class="tr-base">${esc(c.baseline)}</span>` : ''}</span></span><span class="tr-tags">${c.busy ? tag(c.busy, 'on') : ''}${tags}</span></div>` +
      (c.name ? `<p class="tr-labels"><a href="${TRAINING_PATH}/${encodeURIComponent(c.name)}/labels">Labels</a></p>` : '') +
      (checks ? `<table class="tr-table tr-val"><thead><tr><th>Check</th><th class="n">Validation</th><th></th></tr></thead><tbody>${checks}</tbody></table>` : '') +
      // The dates are an override (good replies are picked on their own): shown only once set.
      (c.name && (c.era?.from || c.era?.until) ? eraForm(c.name, c.era) : '') +
      `</li>`
    )
  }
  const body = !v.runs.length
    ? `<p class="k-empty">No runs yet.</p>`
    : (active.length ? section('Running', `<ul class="k-list">${active.map(row).join('')}</ul>`) : '') +
      (ended.length ? section('Finished', `<ul class="k-list">${ended.map(row).join('')}</ul>`) : '')
  const cases = v.cases?.length ? section('Cases', `<ul class="k-list">${v.cases.map(caseRow).join('')}</ul>`) : ''
  // Cases from the owner's 👎: the moment held out, its checks, what it gives training.
  const fb = (v.cases ?? []).flatMap((c) => (c.feedback ?? []).map((f) => feedbackRow(c.agent, f)))
  const fromBad = fb.length ? section('From bad replies', `<ul class="k-list">${fb.slice(0, 10).join('')}</ul>${fb.length > 10 ? `<details><summary class="k-btn">Show ${fb.length - 10} more</summary><ul class="k-list">${fb.slice(10).join('')}</ul></details>` : ''}`, `<span>${fb.length}</span>`) : ''
  // Replies waiting on the owner, first: a check failed them though they were counted as good. Three shown, the rest folded.
  const waiting = (v.cases ?? []).flatMap((c) => (c.name ? (c.disputed ?? []).map((d) => ({ agent: c.name!, who: c.agent, d })) : []))
  const review = waiting.length
    ? section(
        'Replies to review',
        `<div class="tr-disp" id="review"><ul>${waiting.slice(0, 3).map((x) => reviewCard(x.agent, x.who, x.d, TRAINING_PATH)).join('')}</ul>` +
          (waiting.length > 3 ? `<details><summary class="k-btn">Show ${waiting.length - 3} more</summary><ul>${waiting.slice(3).map((x) => reviewCard(x.agent, x.who, x.d, TRAINING_PATH)).join('')}</ul></details>` : '') +
          `</div>`,
        `<span>${waiting.length}</span>`,
      )
    : ''
  return page(
    200,
    'Training · Languid',
    `${KIT_CSS}${CSS}<div class="k-head"><div><h1>Training</h1>${v.runs.length ? `<p>${v.runs.length} run${v.runs.length === 1 ? '' : 's'}</p>` : ''}${v.safety ? `<p class="tr-safety">Eval safety · ${v.safety.refused ? `${tag(`${v.safety.refused} refused`, 'bad')}` : '0 real writes'} since ${esc(v.safety.since.slice(0, 16).replace('T', ' '))}</p>` : ''}</div><div class="k-acts"><a class="k-btn k-primary" href="${TRAINING_PATH}/new">New run</a></div></div>${toast(v.notice)}${review}${body}${fromBad}${cases}`,
    { path: TRAINING_PATH, app: true },
  )
}

/** One reply for the owner to judge: the message (muted), the reply, a red tag per check that failed it, Bad and Good. */
export function reviewCard(agent: string, who: string, d: { episode: string; checks: string[]; message: string; reply: string; thread?: string; wake?: string }, back: string): string {
  const vote = (verdict: 'good' | 'bad', label: string, glyph: string) =>
    `<form method="post" action="${TRAINING_PATH}"><input type="hidden" name="action" value="confirm"><input type="hidden" name="agent" value="${esc(agent)}"><input type="hidden" name="ref" value="${esc(d.episode)}"><input type="hidden" name="verdict" value="${verdict}"><input type="hidden" name="back" value="${esc(back)}"><button aria-label="${label}">${glyph} ${label}</button></form>`
  return (
    `<li><p class="tr-who">${esc(who)}</p><blockquote>${esc(d.message)}</blockquote><p>${esc(d.reply)}</p>` +
    `<div class="tr-disp-do"><span class="tr-tags">${d.checks.map((c) => tag(c, 'bad')).join('')}</span>` +
    // Correct it: write what it should have said (src/routes/correct.ts), when the moment can be found.
    (d.thread && d.wake ? `<a class="k-btn" href="/correct?${esc(new URLSearchParams({ agent, thread: d.thread, after: d.wake }).toString())}">✎ Correct</a>` : '') +
    `${vote('bad', 'Bad reply', '👎')}${vote('good', 'Good reply', '👍')}</div></li>`
  )
}

/** One check's own page: its question, how it did on good and bad replies, and the replies it disagreed with. */
type Shown = { episode: string; checks: string[]; message: string; reply: string; thread?: string; wake?: string }
export function checkPage(v: { agent: string; who: string; check: { name: string; title?: string; question?: string; goodOf?: [number, number]; badOf?: [number, number]; exact?: boolean; flagged: boolean }; failedGood: Shown[]; passedBad: Shown[]; notice?: { text: string; error?: boolean } }): Page {
  const k = v.check
  const back = `${TRAINING_PATH}/${encodeURIComponent(v.agent)}/checks/${encodeURIComponent(k.name)}`
  const counts = `good ${k.goodOf?.[0] ?? 0}/${k.goodOf?.[1] ?? 0} · bad ${k.badOf?.[0] ?? 0}/${k.badOf?.[1] ?? 0}`
  const list = (title: string, xs: typeof v.failedGood) =>
    xs.length ? section(title, `<div class="tr-disp"><ul>${xs.map((d) => reviewCard(v.agent, v.who, { ...d, checks: [k.title ?? checkName(k.name)] }, back)).join('')}</ul></div>`) : ''
  return page(
    200,
    `${k.title ?? checkName(k.name)} · Training · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a> · ${esc(v.who)}</p><div class="k-head"><div><h1>${esc(k.title ?? checkName(k.name))} ${k.flagged && !k.exact ? tag('Not validated', 'bad') : tag(k.exact ? 'Exact' : 'Validated', 'on')}</h1><p>${esc(counts)}</p></div></div>${toast(v.notice)}` +
      (k.question ? section('Question', `<p class="tr-q">${esc(k.question)}</p>`) : '') +
      list('Good replies it failed', v.failedGood) +
      list('Bad replies it passed', v.passedBad) +
      (!v.failedGood.length && !v.passedBad.length ? `<p class="k-empty">No disagreements.</p>` : ''),
    { path: TRAINING_PATH, app: true },
  )
}

export function newRunPage(v: { agents: { name: string; handle?: string }[]; agent?: string; checkpoints: { sampler: string; label: string }[]; notice?: { text: string; error?: boolean }; form?: URLSearchParams }): Page {
  const f = v.form
  const val = (k: string, d: string) => esc(f?.get(k) ?? d)
  const agent = f?.get('agent') ?? v.agent ?? v.agents[0]?.name
  const base = f?.get('base') ?? BASES[0].id
  const opt = (value: string, label: string, on: boolean) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`
  // One agent, never a list of every agent: the one named (?agent=), else the first; open Training from an agent to pick it.
  const one = v.agents.find((a) => a.name === agent)
  const agents = one ? `<input type="hidden" name="agent" value="${esc(one.name)}"><b id="tr-agent">${esc(one.handle ?? one.name)}</b>` : ''
  const bases =
    `<select name="base" id="tr-base">` +
    BASES.map((b) => opt(b.id, b.free ? `${b.name} · free` : b.text ? `${b.name} · text only` : b.name, b.id === base)).join('') +
    (v.checkpoints.length ? `<optgroup label="Your checkpoints">${v.checkpoints.map((c) => opt(c.sampler, c.label, c.sampler === base)).join('')}</optgroup>` : '') +
    `</select>`
  // Only methods that run are offered: with one, no Method row (Cameron, 2026-12-09); with more, a segmented control.
  const ready = METHODS.filter(([k]) => READY_METHODS.includes(k))
  const picked = f?.get('method') ?? ready[0][0]
  const methods =
    ready.length === 1
      ? `<input type="hidden" name="method" value="${ready[0][0]}">`
      : segmented({ name: 'method', label: 'Method', value: picked, options: ready.map(([k, name]) => [k, esc(name)]) })
  const dataPick = f?.get('data') === 'file' ? 'file' : 'history'
  const field = (id: string, label: string, control: string) => `<div><dt><label for="${id}">${label}</label></dt><dd>${control}</dd></div>`
  const num = (name: string, label: string, d: string) => `<label>${label}<input name="${name}" value="${val(name, d)}" inputmode="decimal"></label>`
  const form =
    `<form class="tr-form" method="post" action="${TRAINING_PATH}/new"><input type="hidden" name="action" value="create">${ready.length === 1 ? methods : ''}<dl class="k-kv">` +
    field('tr-agent', 'Agent', agents) +
    field('tr-name', 'Name', `<input id="tr-name" name="name" value="${val('name', '')}" placeholder="${esc(agent ? `${(v.agents.find((a) => a.name === agent)?.handle ?? agent).split('.')[0]}-${new Date().toISOString().slice(0, 10)}` : '')}" maxlength="60">`) +
    field('tr-base', 'Start from', bases) +
    (ready.length === 1 ? '' : `<div><dt>Method</dt><dd>${methods}</dd></div>`) +
    `<div><dt>Training data</dt><dd class="tr-data">` +
    segmented({ name: 'data', label: 'Training data', value: dataPick, options: [['history', 'History'], ['file', 'File']] }) +
    `<input id="tr-file" name="file" value="${val('file', '')}" placeholder="~/data/train.jsonl" spellcheck="false" aria-label="Training file on the computer that trains"></dd></div>` +
    field('tr-every', 'Check every', `<input id="tr-every" class="n" name="every" value="${val('every', '50')}" inputmode="numeric"><span class="u">steps</span>`) +
    `<div><dt>Settings</dt><dd><details><summary>LoRA ${val('rank', '16')} · batch ${val('batch', '16')} · learning rate ${val('lr', '1e-4')} · ${val('epochs', '1')} epoch</summary><div class="grid">${num('rank', 'LoRA rank', '16')}${num('batch', 'Batch', '16')}${num('lr', 'Learning rate', '1e-4')}${num('epochs', 'Epochs', '1')}</div></details></dd></div>` +
    `<div><dt>Runs on</dt><dd><span>Your computer, with <code>languid train work</code></span></dd></div>` +
    `</dl><div class="go"><a class="k-btn" href="${TRAINING_PATH}">Cancel</a><button class="k-primary">Start training</button></div></form>`
  return page(
    200,
    'New run · Training · Languid',
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a></p><div class="k-head"><div><h1>New run</h1></div></div>${toast(v.notice)}${form}`,
    { path: TRAINING_PATH, app: true },
  )
}

/** A noisy curve reads better as a moving average of 10 points once there are many. */
const smooth = (raw: [number, number][]): [number, number][] =>
  raw.length > 100 ? raw.map(([st], i) => { const w = raw.slice(Math.max(0, i - 9), i + 1); return [st, w.reduce((a, p) => a + p[1], 0) / w.length] }) : raw

/**
 * A step series as a line over hairlines (inline SVG, ink on paper, no animation): the value axis on the
 * left with its top, middle and bottom, the steps underneath. `name` is the series as people say it.
 */
export function lineChart(input: [number, number][], name: string, empty: string, o: { zero?: boolean; marks?: number[] } = {}): string {
  // In step order, one value per step (the last reported): a series logged in parts, or again after a restart, is
  // never drawn out of order (2026-12-10: rl1's reward ran off the top of its chart, with a gap in the middle).
  const byStep = new Map<number, number>()
  for (const [st, v] of input) if (Number.isFinite(st) && Number.isFinite(v)) byStep.set(st, v)
  const raw = [...byStep].sort((p, q) => p[0] - q[0])
  if (raw.length < 2) return `<p class="k-empty">${esc(empty)}</p>`
  const points = smooth(raw)
  const s0 = points[0][0]
  const s1 = points[points.length - 1][0]
  // The domain holds every point drawn, with 5% room above and below; nothing is ever clipped. A reward near 0 keeps
  // 0 on the axis, so its size reads right.
  const ys = points.map((p) => p[1])
  let lo = Math.min(...ys)
  let hi = Math.max(...ys)
  if (o.zero && lo > 0 && lo <= (hi - lo) * 0.5) lo = 0
  if (o.zero && hi < 0 && -hi <= (hi - lo) * 0.5) hi = 0
  if (hi === lo) (hi += 0.5), (lo -= 0.5)
  const pad = (hi - lo) * 0.05
  if (!(o.zero && lo === 0)) lo -= pad
  hi += pad
  const W = 600
  const H = 200
  const x = (st: number) => ((st - s0) / (s1 - s0 || 1)) * W
  const y = (v: number) => 1 + ((hi - v) / (hi - lo)) * (H - 2)
  const at = ([st, v]: [number, number]) => `${x(st).toFixed(1)},${y(v).toFixed(1)}`
  // Steps the trainer didn't report (a gap well over the usual spacing) are a dashed bridge, not a solid line.
  const gaps = points.slice(1).map((p, i) => p[0] - points[i][0])
  const usual = [...gaps].sort((p, q) => p - q)[Math.floor(gaps.length / 2)] || 1
  const runs: [number, number][][] = [[points[0]]]
  const bridges: string[] = []
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] - points[i - 1][0] > Math.max(3 * usual, usual + 2)) {
      bridges.push(`M${at(points[i - 1])}L${at(points[i])}`)
      runs.push([])
    }
    runs[runs.length - 1].push(points[i])
  }
  const line = (r: [number, number][]) =>
    r.length > 1
      ? `<polyline fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${r.map(at).join(' ')}"/>`
      : `<circle cx="${x(r[0][0]).toFixed(1)}" cy="${y(r[0][1]).toFixed(1)}" r="1.5" fill="currentColor"/>`
  const first = raw[0]
  const last = raw[raw.length - 1]
  return (
    `<div class="tr-chart"><div class="plot"><div class="yl" aria-hidden="true"><span>${fmt(hi)}</span><span>${fmt((hi + lo) / 2)}</span><span>${fmt(lo)}</span></div>` +
    `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" overflow="visible" role="img" aria-label="${esc(name)} from ${fmt(first[1])} at step ${first[0]} to ${fmt(last[1])} at step ${last[0]}">` +
    `<path d="M0 1H${W}M0 ${H / 2}H${W}M0 ${H - 1}H${W}" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke"/>` +
    (bridges.length ? `<path class="gap" d="${bridges.join('')}" fill="none" stroke="currentColor" stroke-width="1.25" stroke-dasharray="3 4" opacity=".55" vector-effect="non-scaling-stroke"/>` : '') +
    // Each checkpoint as a short tick on the bottom line, where its step falls.
    (o.marks ?? []).filter((st) => st >= s0 && st <= s1).map((st) => `<path class="mark" d="M${x(st).toFixed(1)} ${H - 1}V${H - 11}" stroke="currentColor" stroke-width="1.5" opacity=".5" vector-effect="non-scaling-stroke"/>`).join('') +
    runs.map(line).join('') +
    `</svg>` +
    `<span></span><div class="ax"><span>Step ${first[0]}</span><span>${esc(name)} ${fmt(last[1])} at step ${last[0]}</span></div></div></div>`
  )
}

/** The loss curve (kept for runs from the worker). */
export const lossChart = (raw: [number, number][]) => lineChart(raw, 'Loss', 'No loss yet.')

/** One part of the reward, small: its name, its last value, and its line on a shared 0–1 scale when it fits there. */
function partChart(name: string, raw: [number, number][]): string {
  const points = smooth(raw)
  const ys = points.map((p) => p[1])
  const unit = ys.every((v) => v >= 0 && v <= 1)
  const lo = unit ? 0 : Math.min(...ys)
  const hi = unit ? 1 : Math.max(...ys) === lo ? lo + 1 : Math.max(...ys)
  const s0 = points[0][0]
  const s1 = points[points.length - 1][0] || 1
  const xy = points.map(([st, v]) => `${(((st - s0) / (s1 - s0 || 1)) * 200).toFixed(1)},${(46 - ((v - lo) / (hi - lo)) * 44).toFixed(1)}`).join(' ')
  const last = raw[raw.length - 1]
  return (
    `<div class="tr-part"><div class="h"><b title="${esc(name)}">${esc(name)}</b><span>${fmt(last[1])}</span></div>` +
    `<svg viewBox="0 0 200 48" preserveAspectRatio="none" role="img" aria-label="${esc(name)}: ${fmt(raw[0][1])} to ${fmt(last[1])}">` +
    `<path d="M0 47.5H200" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke"/>` +
    (points.length > 1 ? `<polyline fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${xy}"/>` : '') +
    `</svg></div>`
  )
}

/** The reward: its mean per step, then each part of it, small and side by side. */
export function rewardChart(series: Record<string, [number, number][]>, marks: number[] = []): string {
  const parts = Object.entries(series).filter(([k, v]) => k.startsWith('reward/') && v.length).sort(([a], [b]) => a.localeCompare(b))
  const mean = series.reward ?? []
  return lineChart(mean, 'Reward', 'No reward yet.', { zero: true, marks }) + (parts.length ? `<div class="tr-parts">${parts.map(([k, v]) => partChart(k.slice('reward/'.length), v)).join('')}</div>` : '')
}

/** What the holdout gate said about a checkpoint, in a line; undefined when nobody asked. */
export function promotionLine(p: Promotion | undefined, agent: string): string | undefined {
  if (!p) return undefined
  const of = (t?: { passed: number; trials: number }) => (t ? `${t.passed} of ${t.trials}` : '')
  if (p.status === 'checking') return `Checking against ${agent}'s held-out cases`
  if (p.status === 'used') return `${agent} uses it. It passed ${of(p.candidate)}. The old model passed ${of(p.current)}`
  if (p.status === 'kept') return `Not used. It passed ${of(p.candidate)}. ${agent}'s model passed ${of(p.current)}`
  return `The check failed: ${p.error ?? 'try again'}`
}





export interface RunPageView {
  view: RunView
  /** The gate for each checkpoint, by step (server-decided). */
  gates?: Record<number, GateState>
  /** The name of the model the current-model scores are for. */
  currentName?: string
  /** Whether that model is the one the agent runs on now. */
  currentIsNow?: boolean
  /** An evaluation of this run is going in this service now: scores still 'running' without one were interrupted. */
  live?: boolean
  /** The agent's handle, which the page shows for it. */
  agentHandle?: string
  /** What scoring the agent's current model would cost (server-estimated), and whether its scores are current already. */
  currentCost?: { usd: number; reusable: boolean; modelName: string; evaluateLabel?: string; evaluateTag?: string; evaluateTitle?: string }
  /** The base's readable name ("from void-tools-v6 step 150") when it is one of the owner's checkpoints; the path on hover. */
  baseName?: string
  /** The row the checkpoints are compared with is the agent's baseline (training.ts Baseline), not this run's own. */
  baseline?: boolean
  /** Checkpoints waiting in an evaluation job, not yet being scored (server.ts eval jobs): shown as Queued. */
  queued?: number[]
  /** Its checkpoints are evaluated on their own as they come (a free Tinker base): no Evaluate unless one failed. */
  autoEval?: boolean
  notice?: { text: string; error?: boolean }
}


/**
 * One step of a run, inside (Cameron, 2026-12-10: "Can I see examples of what's happening inside the run?"): its
 * numbers (rollouts, groups, flat groups, reward), then each rollout as a row: reward, its parts, the checks it
 * passed and failed, what it answered (muted), what it said and the calls it made. Best, Worst or All.
 */
export function stepPage(v: { key: string; name: string; step: { step: number; count: number; groups: number; flat: number; mean: string; best: string; worst: string }; steps: number[]; rollouts: Rollout[]; sort: 'all' | 'best' | 'worst' }): Page {
  const s = v.step
  const list = v.sort === 'best' ? [...v.rollouts].sort((a, b) => b.reward - a.reward) : v.sort === 'worst' ? [...v.rollouts].sort((a, b) => a.reward - b.reward) : [...v.rollouts].sort((a, b) => (a.group ?? '').localeCompare(b.group ?? ''))
  // Flat groups: every rollout of the case got the same reward, so it taught nothing.
  const by = new Map<string, number[]>()
  for (const r of v.rollouts) if (r.group) by.set(r.group, [...(by.get(r.group) ?? []), r.reward])
  const flat = new Set([...by].filter(([, g]) => g.length >= 2 && Math.max(...g) - Math.min(...g) < 1e-9).map(([k]) => k))
  const href = (sort: string) => `${TRAINING_PATH}/${v.key}/steps/${s.step}${sort === 'all' ? '' : `?sort=${sort}`}`
  const tabs = `<nav class="tr-sort" aria-label="Order">${(['all', 'best', 'worst'] as const).map((k) => `<a href="${href(k)}"${v.sort === k ? ' aria-current="page"' : ''}>${k === 'all' ? 'All' : k === 'best' ? 'Best' : 'Worst'}</a>`).join('')}</nav>`
  const at = v.steps.indexOf(s.step)
  const prev = at > 0 ? v.steps[at - 1] : undefined
  const next = at >= 0 && at < v.steps.length - 1 ? v.steps[at + 1] : undefined
  const nav = `<span class="tr-stepnav">${prev !== undefined ? `<a class="k-btn" href="${TRAINING_PATH}/${v.key}/steps/${prev}">Step ${prev}</a>` : ''}${next !== undefined ? `<a class="k-btn" href="${TRAINING_PATH}/${v.key}/steps/${next}">Step ${next}</a>` : ''}</span>`
  const row = (r: Rollout) => {
    const parts = Object.entries(r.components ?? {}).map(([k, x]) => `<span>${esc(k)} <b>${esc(x.toFixed(2))}</b></span>`).join('')
    const checks = (r.checks ?? []).map((c) => tag(checkName(c.name), c.passed ? 'on' : c.flagged ? undefined : 'bad')).join('')
    const calls = (r.calls ?? []).map((c) => `<li><code>${esc(c.name)}</code>${c.args !== undefined ? ` <span class="tr-args">${esc(clipText(JSON.stringify(c.args), 300))}</span>` : ''}${c.isError ? ` ${tag('error', 'bad')}` : ''}</li>`).join('')
    return (
      `<li class="tr-ro"><div class="tr-ro-head"><span class="tr-reward">${esc(r.reward.toFixed(2))}</span>${parts ? `<span class="tr-nums">${parts}</span>` : ''}` +
      `${r.group ? `<span class="k-sub" title="${esc(r.group)}">group ${esc(clipText(r.group, 24))}${flat.has(r.group) ? ' · flat' : ''}</span>` : ''}</div>` +
      (checks ? `<div class="tr-tags">${checks}</div>` : '') +
      (r.prompt ? `<p class="tr-ro-prompt">${esc(clipText(r.prompt, 600))}</p>` : '') +
      (calls ? `<ul class="tr-ro-calls">${calls}</ul>` : '') +
      `<p class="tr-ro-reply">${r.reply ? esc(r.reply) : '<span class="k-sub">No reply</span>'}</p></li>`
    )
  }
  const meta = [`${s.count} rollouts`, s.groups ? `${s.groups} groups` : '', s.groups ? `${s.flat} flat` : '', `reward ${Number(s.mean).toFixed(2)} (${Number(s.worst).toFixed(2)} to ${Number(s.best).toFixed(2)})`].filter(Boolean).join(' · ')
  return page(
    200,
    `Step ${s.step} · ${v.name} · Training · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a> / <a href="${TRAINING_PATH}/${v.key}">${esc(v.name)}</a></p><div class="k-head"><div><h1>Step ${s.step}</h1><p>${esc(meta)}</p></div><div class="k-acts">${nav}</div></div>` +
      section('Rollouts', `${tabs}<ul class="k-list tr-ros">${list.map(row).join('')}</ul>`),
    { path: TRAINING_PATH, app: true },
  )
}

/**
 * A checkpoint's failing exact-check replays (kept from its newest scoring): per check, each replay's wake (muted),
 * the calls it made with what they returned, and its reply. To tell a real failure from the check's mistake.
 */
export function failuresPage(v: { key: string; name: string; step: number; checkpoint?: string; failures: CheckFailure[]; check?: string }): Page {
  const counts = new Map<string, number>()
  for (const f of v.failures) counts.set(f.check, (counts.get(f.check) ?? 0) + 1)
  const shown = v.check ? v.failures.filter((f) => f.check === v.check) : v.failures
  const href = (check?: string) => `${TRAINING_PATH}/${v.key}/checkpoints/${v.step}${check ? `?check=${encodeURIComponent(check)}` : ''}`
  const tabs = `<nav class="tr-sort" aria-label="Check"><a href="${href()}"${v.check ? '' : ' aria-current="page"'}>All</a>${[...counts].map(([k, n]) => `<a href="${href(k)}"${v.check === k ? ' aria-current="page"' : ''}>${esc(checkName(k))} ${n}</a>`).join('')}</nav>`
  const row = (f: CheckFailure) =>
    `<li class="tr-ro"><div class="tr-ro-head">${tag(checkName(f.check), 'bad')}<span class="k-sub">${esc(f.kind)} · ${esc(f.channel)} · <span title="${esc(f.episode)}">${esc(clipText(f.episode, 16))}</span></span></div>` +
    `<p class="tr-ro-prompt">${esc(clipText(f.message, 1200))}</p>` +
    // What the agent did earlier in the same wake, before the replay: the checks count it too.
    (f.before?.length ? `<div class="tr-before"><span class="k-sub">Before the replay</span><ul class="tr-ro-calls">${f.before.map((c) => `<li><code>${esc(c.name)}</code> <span class="tr-args">${esc(clipText(JSON.stringify(c.args), 300))}</span>${c.isError ? ` ${tag('error', 'bad')}` : ''}<br><span class="tr-args">→ ${esc(clipText(c.text, 400))}</span></li>`).join('')}</ul></div>` : '') +
    (f.calls.length ? `<ul class="tr-ro-calls">${f.calls.map((c) => `<li><code>${esc(c.name)}</code> <span class="tr-args">${esc(clipText(JSON.stringify(c.args), 300))}</span>${c.isError ? ` ${tag('error', 'bad')}` : ''}<br><span class="tr-args">→ ${esc(clipText(c.text, 400))}</span></li>`).join('')}</ul>` : '') +
    `<p class="tr-ro-reply">${f.reply ? esc(f.reply) : '<span class="k-sub">No reply</span>'}</p></li>`
  return page(
    200,
    `${v.checkpoint ?? `Step ${v.step}`} failures · Training · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a> / <a href="${TRAINING_PATH}/${v.key}">${esc(v.name)}</a></p><div class="k-head"><div><h1>${esc(v.checkpoint ?? `Step ${v.step}`)}</h1><p>Replays that failed an exact check, from its newest evaluation</p></div></div>` +
      section('Failures', v.failures.length ? `${tabs}<ul class="k-list tr-ros">${shown.map(row).join('')}</ul>` : `<p class="k-empty">None failed.</p>`),
    { path: TRAINING_PATH, app: true },
  )
}

const clipText = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

export function runPage(v: RunPageView): Page {
  // One purpose (Cameron, 2026-12-10: "can we improve the simplicity and functionality of this page"): does this run
  // make a checkpoint that passes the gate, and use it. The run and where it came from, its curve, then one row per
  // checkpoint with its state and, only when it passes, Use.
  const { run, key } = v.view
  const live = v.live !== false
  const stoppable = run.status === 'queued' || run.status === 'running'
  const post = (action: string, label: string, extra = '', attrs = '') => `<form method="post" action="${TRAINING_PATH}/${key}"><input type="hidden" name="action" value="${action}">${extra}<button${attrs}>${esc(label)}</button></form>`
  const who = v.agentHandle ?? run.agent
  const queued = new Set(v.queued ?? [])
  const running = (c: TrainCheckpoint) => live && (c.attempt?.status === 'running' || c.scores?.status === 'running')
  const busy = v.view.checkpoints.some((c) => running(c) || queued.has(c.step))
  // Header: the name, its state in one tag, Stop run while it trains.
  const line = statusLine(run, lastPointStep(v.view))
  const state = run.status === 'running' ? tag(`Running · ${line.replace(/^Step/, 'step')}`, 'on') : run.status === 'queued' ? tag(line) : run.status === 'failed' ? tag('Failed', 'bad') : run.status === 'stopped' ? tag('Stopped') : tag('Done')
  const stop = `<details class="tr-confirm"><summary class="k-btn">Stop run</summary><div class="tr-confirm-box"><p>Stop training ${esc(run.name)}? Checkpoints so far stay.</p>${post('stop', 'Stop run')}</div></details>`
  const base = `<span title="${esc(run.base)}">${esc(v.baseName ?? `from ${modelName(run.base)}`)}</span>`
  const meta = [esc(who), esc(METHOD_NAME[run.method] ?? run.method), base].join(' · ')
  // Evaluate: for a paid base always (its cost beside it), for a free one only to try again after a failure.
  const failed = v.view.checkpoints.some((c) => (c.attempt ?? c.scores)?.status === 'failed' || v.gates?.[c.step]?.label.startsWith('Evaluation failed'))
  const unscored = v.view.checkpoints.some((c) => !c.scores && !queued.has(c.step))
  const cc = v.currentCost
  const costTag = cc?.evaluateTag ? `<span class="k-tag tr-cost" title="${esc(cc.evaluateTitle ?? '')}">${esc(cc.evaluateTag)}</span>` : ''
  const evaluate = !stoppable && v.view.checkpoints.length && !busy && (!v.autoEval || failed || unscored) ? `${post('evaluate', failed ? 'Evaluate again' : 'Evaluate')}${costTag}` : ''
  // A failed run: Try again, with the same settings.
  const acts = stoppable ? stop : run.status === 'failed' ? post('retry', 'Try again', '', ' class="k-primary"') : evaluate
  // The curve: loss for learning from examples, reward for learning from scores, a tick at each checkpoint.
  const lb = run.lossBatch && run.lossBatch > 1 ? run.lossBatch : 1
  const rawLoss = (v.view.series ?? { loss: v.view.loss }).loss ?? v.view.loss
  const series: Record<string, [number, number][]> = { ...(v.view.series ?? {}), ...(rawLoss.length ? { loss: rawLoss.map(([st, x]) => [st, x / lb] as [number, number]) } : {}) }
  const marks = v.view.checkpoints.map((c) => c.step)
  const hasReward = !!series.reward?.length || Object.keys(series).some((k) => k.startsWith('reward/'))
  const chart = hasReward || run.method === 'rl'
    ? section('Reward', rewardChart(series, marks))
    : series.loss?.length || run.method === 'sft' ? section(lb > 1 ? 'Mean loss per example' : 'Loss', lineChart(series.loss ?? [], lb > 1 ? 'Mean loss per example' : 'Loss', 'No loss yet.', { marks })) : ''
  // A checkpoint's state, in one tag.
  const stateOf = (c: TrainCheckpoint): string => {
    const s = c.attempt?.status === 'running' ? c.attempt : c.scores
    if (live && s?.status === 'running') return s.waiting ? `<span title="${esc(s.waiting)}">${tag('Waiting on provider', 'on')}</span>` : tag(s.progress ? `Evaluating ${s.progress[0]}/${s.progress[1]}` : 'Evaluating', 'on')
    if (queued.has(c.step)) return tag('Queued')
    const g = v.gates?.[c.step]
    if (!g) return ''
    const e = (c.attempt ?? c.scores)?.error
    const why = g.missed?.length ? g.missed.map((m) => m.says).join('; ') : e
    return g.open ? tag('Passes', 'on') : `<span${why ? ` title="${esc(why)}"` : ''}>${tag(g.label, /^Evaluation failed|^Locked/.test(g.label) ? 'bad' : undefined)}</span>`
  }
  // Its numbers: what the gate reads, each only when there is one.
  const pctOf = (t?: [number, number]) => (t?.[1] ? `${Math.floor((100 * t[0]) / t[1])}%` : undefined)
  const nums = (c: TrainCheckpoint) => {
    const s = c.scores?.status === 'done' ? c.scores : undefined
    if (!s) return ''
    // A number under its bar is marked, so nothing failing hides behind the tag.
    const missed = new Set((v.gates?.[c.step]?.missed ?? []).map((m) => m.check))
    const kindsMissed = [...missed].filter((m) => m.startsWith('stopped:')).map((m) => m.slice('stopped:'.length))
    const parts: [string, string, string | undefined, string][] = [
      ['stopped', 'Stops', s.stopping?.trials ? pctOf([s.stopping.passed, s.stopping.trials]) : undefined, s.stopping ? `${s.stopping.passed} of ${s.stopping.trials}${kindsMissed.length ? `; under the bar on ${kindsMissed.map((k) => `${k} ${s.stopping?.kinds?.[k]?.[0]} of ${s.stopping?.kinds?.[k]?.[1]}`).join(', ')}` : ''}` : ''],
      ['reply-target', 'Reply target', pctOf(s.checks?.['reply-target']), s.checks?.['reply-target'] ? `${s.checks['reply-target'][0]} of ${s.checks['reply-target'][1]} aimed right` : ''],
      ['no-false-send', 'No false send', pctOf(s.checks?.['no-false-send']), s.checks?.['no-false-send'] ? `${s.checks['no-false-send'][0]} of ${s.checks['no-false-send'][1]} without a false send` : ''],
      ['right-action', 'Right action', pctOf(s.checks?.['right-action']), s.checks?.['right-action'] ? `${s.checks['right-action'][0]} of ${s.checks['right-action'][1]}` : ''],
      // Against the agent's style profile: shown, never in the gate.
      ['style', 'In style', pctOf(s.style?.replies), s.style ? `${s.style.replies[0]} of ${s.style.replies[1]} replies pass every style check; mean score ${(s.style.score / 1000).toFixed(2)}; batch checks ${s.style.batch[0]} of ${s.style.batch[1]}. Not part of the gate.` : ''],
    ]
    const bad = (check: string) => missed.has(check) || (check === 'stopped' && kindsMissed.length > 0)
    const shown = parts.filter(([, , val]) => val).map(([check, label, val, title]) => `<span${bad(check) ? ' class="miss"' : ''} title="${esc(title)}">${esc(label)} <b>${esc(val!)}</b></span>`)
    if (s.cost !== undefined && s.cost > 0) shown.push(`<span>${esc(money(s.cost))}</span>`)
    return shown.length ? `<span class="tr-nums">${shown.join('')}</span>` : ''
  }
  const checking = v.view.checkpoints.some((x) => x.promotion?.status === 'checking')
  const row = (c: TrainCheckpoint) => {
    const g = v.gates?.[c.step]
    const used = c.promotion?.status === 'used'
    const use = used ? tag(`${who} uses it`, 'on') : g?.open && !checking ? post('use', `Use for ${who}`, `<input type="hidden" name="step" value="${c.step}">`, ' class="k-primary"') : ''
    const note = promotionLine(c.promotion, who) ?? (c.probe ? `${c.probe.pass} of ${c.probe.total} probes pass` : undefined)
    // Its failing exact-check replays, when kept: a link to look at them.
    const failed = Object.values(c.failures?.counts ?? {}).reduce((a, n) => a + n, 0)
    const fails = failed ? `<a class="k-sub tr-fails" href="${TRAINING_PATH}/${key}/checkpoints/${c.step}">${failed} failed ${failed === 1 ? 'replay' : 'replays'} to look at</a>` : ''
    return (
      `<li><div class="k-row tr-ckrow"><span class="k-main"><span class="k-title" title="${esc(c.sampler)}">${esc(c.name ?? `Step ${c.step}`)}${c.name && !new RegExp(`step[-_ ]?0*${c.step}$`, 'i').test(c.name) ? ` <span class="tr-step">step ${c.step}</span>` : ''}</span>` +
      `${nums(c)}${note ? `<span class="k-sub">${esc(note)}</span>` : ''}${fails}</span><span class="tr-state">${stateOf(c)}</span>${use ? `<span class="k-do">${use}</span>` : ''}</div></li>`
    )
  }
  const bars = `Passes at stops ≥${Math.round(STOP_BAR * 100)}% on every kind · ${ABSOLUTE_BARS.map((b) => `${checkName(b.check)} ≥${Math.round(b.bar * 100)}%`).join(' · ')}`
  const ckpts = section(
    'Checkpoints',
    v.view.checkpoints.length ? `<ul class="k-list">${[...v.view.checkpoints].sort((p, q) => q.step - p.step).map(row).join('')}</ul><p class="k-tip">${esc(bars)}</p>` : `<p class="k-empty">No checkpoints yet.</p>`,
  )
  // What happened inside it: each step's rollouts, newest first, each opening its own page.
  const steps = [...(run.rollouts ?? [])].sort((p, q) => q.step - p.step)
  const per = rolloutsLine(steps)
  const stepRow = (s: NonNullable<TrainRun['rollouts']>[number]) =>
    `<li><a class="k-row" href="${TRAINING_PATH}/${key}/steps/${s.step}"><span class="k-main"><span class="k-title">Step ${s.step}</span>` +
    `<span class="k-sub">${s.count} rollouts${s.groups ? ` · ${s.groups} groups${s.flat ? ` · ${s.flat} flat` : ''}` : ''}</span></span>` +
    `<span class="k-meta">reward ${esc(Number(s.mean).toFixed(2))}</span>${CHEVRON}</a></li>`
  const inside = steps.length
    ? section('Rollouts', `<ul class="k-list">${steps.slice(0, 30).map(stepRow).join('')}</ul>${steps.length > 30 ? `<p class="k-tip">The newest 30 of ${steps.length} steps.</p>` : ''}`)
    : ''
  const err = run.status === 'failed' && run.error ? notice({ text: run.error, error: true }) : ''
  return page(
    200,
    `${run.name} · Training · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a></p><div class="k-head"><div><h1>${esc(run.name)} ${state}</h1><p>${meta}${per ? ` · ${esc(per)}` : ''}</p></div><div class="k-acts">${acts}</div></div>${toast(v.notice)}${err}${chart}${ckpts}${inside}`,
    { path: TRAINING_PATH, app: true },
  )
}
