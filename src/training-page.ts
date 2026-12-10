// The Training pages (src/training.ts): every run of the owner's agents, a new run, and one run.
// Mockup Cameron picked on 2026-12-09 (its own rail item).

import { MIN_BAD } from './episode-checks.ts'
import { BASES, checkName, failReason, lastPointStep, METHODS, runStatusLine, stoppedAtCap, READY_METHODS, TRAINING_PATH, type GateState, type Promotion, type RunView, type Scores, type Tally, type TrainCheckpoint, type TrainRun } from './training.ts'
import { CHEVRON, KIT_CSS, kv, notice, section, tag } from './ui-kit.ts'
import { ago, esc, toast, page, type Page } from './web.ts'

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
  '.tr-form{max-width:46rem}.tr-form .k-kv dt label{margin:0;font:inherit;color:inherit}' +
  '.tr-form .k-kv dd>select,.tr-form .k-kv dd>input:not(.n){flex:1 1 auto;width:100%;max-width:26rem;min-width:0}' +
  '.tr-form .k-kv dd>input.n{flex:none;width:5rem;text-align:right;font-variant-numeric:tabular-nums}.tr-form .u{font-size:var(--t-sm);color:var(--muted)}' +
  '.tr-form .k-kv dd{font-size:var(--t-sm)}' +
  '.tr-seg{display:inline-flex;border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);height:var(--control);overflow:hidden}' +
  '.tr-seg label{display:flex;align-items:center;margin:0;padding:0 var(--s-3);font-size:var(--t-sm);color:var(--muted);cursor:pointer}.tr-seg label+label{border-left:var(--hairline) solid var(--muted)}' +
  '.tr-seg label:has(input:checked){background:var(--fg);color:var(--bg)}.tr-seg input{position:absolute;opacity:0;width:1px;height:1px}' +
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
  '.tr-confirm-box{position:absolute;right:0;top:calc(100% + var(--s-2));z-index:2;width:16rem;padding:var(--s-3);background:var(--bg);border:var(--hairline) solid var(--muted);border-radius:var(--r-2,8px);box-shadow:0 4px 16px rgba(0,0,0,.12)}' +
  '.tr-confirm-box p{margin:0 0 var(--s-3);font-size:var(--t-sm)}.tr-confirm-box form{display:flex;justify-content:flex-end}' +
  '.tr-base{display:block;font-size:var(--t-sm);color:var(--muted);padding-top:var(--s-1)}' +
  // A phone: Model, Evals and Stopping in a row, the gate and Use on a line under it; no Step or Cost.
  '@media (max-width:40rem){.tr-ck,.tr-ck thead,.tr-ck tbody{display:block}.tr-ck tr{display:grid;grid-template-columns:minmax(0,1fr) 5.5rem 5.5rem;align-items:center;border-bottom:var(--hairline) solid var(--hair)}' +
  '.tr-ck th,.tr-ck td{border-bottom:0}.tr-ck tr>:nth-child(2),.tr-ck tr>:nth-child(5),.tr-ck th:last-child{display:none}.tr-ck td:last-child{grid-column:1/-1;text-align:left;padding-top:0}.tr-ck td:last-child:empty{display:none}}' +
  '</style>'

// The service's words for a run's status (training.ts runStatusLine): the same in getRun and languid train show.
const statusLine = (r: TrainRun, lastStep = 0) => runStatusLine(r, lastStep)

const statusTag = (r: TrainRun) => (r.status === 'failed' ? tag('Failed', 'bad') : r.status === 'running' ? tag('Running', 'on') : r.status === 'queued' ? tag('Queued') : '')
/** The run page's tag: every status, done and stopped included. */
const runTag = (r: TrainRun) => (r.status === 'done' ? tag('Done') : r.status === 'stopped' ? tag('Stopped') : statusTag(r))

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
  /** Each check's validation: agreement (0 to 1) over how many moments, and whether it is flagged (left out of rewards and the gate). */
  checks?: { name: string; title?: string; question?: string; agreement: number; moments: number; bad?: number; exact?: boolean; flagged: boolean }[]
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
    const agree = (k: NonNullable<AgentCases['checks']>[number]) =>
      k.exact && !k.moments ? 'Exact' : !k.exact && (k.bad ?? 0) < MIN_BAD ? `Not validated (bad ${k.bad ?? 0})` : k.moments ? `${Math.round(k.agreement * k.moments)}/${k.moments} agree` : 'Not validated'
    const checks = (c.checks ?? [])
      .map((k) => `<tr><td title="${esc(k.question ?? '')}">${esc(k.title ?? checkName(k.name))}</td><td class="n">${agree(k)}</td><td>${k.flagged && !k.exact && k.name !== 'stopped' ? tag('Left out', 'bad') : ''}</td></tr>`)
      .join('')
    return (
      `<li><div class="k-row"><span class="k-main"><span class="k-title">${esc(c.agent)}</span>` +
      `<span class="k-sub">${total ? `${total} episodes · ${c.holdout} held out` : 'No episodes'} · ${c.evals} held-out evals${c.baseline ? `<span class="tr-base">${esc(c.baseline)}</span>` : ''}</span></span><span class="tr-tags">${c.busy ? tag(c.busy, 'on') : ''}${tags}</span></div>` +
      (checks ? `<table class="tr-table tr-val"><thead><tr><th>Check</th><th class="n">Validation</th><th></th></tr></thead><tbody>${checks}</tbody></table>` : '') +
      `</li>`
    )
  }
  const body = !v.runs.length
    ? `<p class="k-empty">No runs yet.</p>`
    : (active.length ? section('Running', `<ul class="k-list">${active.map(row).join('')}</ul>`) : '') +
      (ended.length ? section('Finished', `<ul class="k-list">${ended.map(row).join('')}</ul>`) : '')
  const cases = v.cases?.length ? section('Cases', `<ul class="k-list">${v.cases.map(caseRow).join('')}</ul>`) : ''
  return page(
    200,
    'Training · Languid',
    `${KIT_CSS}${CSS}<div class="k-head"><div><h1>Training</h1>${v.runs.length ? `<p>${v.runs.length} run${v.runs.length === 1 ? '' : 's'}</p>` : ''}${v.safety ? `<p class="tr-safety">Eval safety · ${v.safety.refused ? `${tag(`${v.safety.refused} refused`, 'bad')}` : '0 real writes'} since ${esc(v.safety.since.slice(0, 16).replace('T', ' '))}</p>` : ''}</div><div class="k-acts"><a class="k-btn k-primary" href="${TRAINING_PATH}/new">New run</a></div></div>${toast(v.notice)}${body}${cases}`,
    { path: TRAINING_PATH, app: true },
  )
}

export function newRunPage(v: { agents: { name: string; handle?: string }[]; agent?: string; checkpoints: { sampler: string; label: string }[]; notice?: { text: string; error?: boolean }; form?: URLSearchParams }): Page {
  const f = v.form
  const val = (k: string, d: string) => esc(f?.get(k) ?? d)
  const agent = f?.get('agent') ?? v.agent ?? v.agents[0]?.name
  const base = f?.get('base') ?? BASES[0].id
  const opt = (value: string, label: string, on: boolean) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`
  const agents = `<select name="agent" id="tr-agent">${v.agents.map((a) => opt(a.name, a.handle ?? a.name, a.name === agent)).join('')}</select>`
  const bases =
    `<select name="base" id="tr-base">` +
    BASES.map((b) => opt(b.id, b.free ? `${b.name} · free` : b.name, b.id === base)).join('') +
    (v.checkpoints.length ? `<optgroup label="Your checkpoints">${v.checkpoints.map((c) => opt(c.sampler, c.label, c.sampler === base)).join('')}</optgroup>` : '') +
    `</select>`
  // Only methods that run are offered: with one, no Method row (Cameron, 2026-12-09); with more, a segmented control.
  const ready = METHODS.filter(([k]) => READY_METHODS.includes(k))
  const picked = f?.get('method') ?? ready[0][0]
  const methods =
    ready.length === 1
      ? `<input type="hidden" name="method" value="${ready[0][0]}">`
      : `<span class="tr-seg" role="radiogroup" aria-label="Method">${ready.map(([k, name]) => `<label><input type="radio" name="method" value="${k}"${k === picked ? ' checked' : ''}>${esc(name)}</label>`).join('')}</span>`
  const dataPick = f?.get('data') === 'file' ? 'file' : 'history'
  const field = (id: string, label: string, control: string) => `<div><dt><label for="${id}">${label}</label></dt><dd>${control}</dd></div>`
  const num = (name: string, label: string, d: string) => `<label>${label}<input name="${name}" value="${val(name, d)}" inputmode="decimal"></label>`
  const form =
    `<form class="tr-form" method="post" action="${TRAINING_PATH}/new"><input type="hidden" name="action" value="create">${ready.length === 1 ? methods : ''}<dl class="k-kv">` +
    field('tr-agent', 'Agent', agents) +
    field('tr-name', 'Name', `<input id="tr-name" name="name" value="${val('name', '')}" placeholder="${esc(agent ? `${(v.agents.find((a) => a.name === agent)?.handle ?? agent).split('.')[0]}-${new Date().toISOString().slice(0, 10)}` : '')}" maxlength="60">`) +
    field('tr-base', 'Start from', bases) +
    (ready.length === 1 ? '' : `<div><dt>Method</dt><dd>${methods}</dd></div>`) +
    `<div><dt>Training data</dt><dd class="tr-data"><span class="tr-seg" role="radiogroup" aria-label="Training data">` +
    `<label><input type="radio" name="data" value="history"${dataPick === 'history' ? ' checked' : ''}>History</label>` +
    `<label><input type="radio" name="data" value="file"${dataPick === 'file' ? ' checked' : ''}>File</label></span>` +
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
export function lineChart(input: [number, number][], name: string, empty: string, o: { zero?: boolean } = {}): string {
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
export function rewardChart(series: Record<string, [number, number][]>): string {
  const parts = Object.entries(series).filter(([k, v]) => k.startsWith('reward/') && v.length).sort(([a], [b]) => a.localeCompare(b))
  const mean = series.reward ?? []
  return lineChart(mean, 'Reward', 'No reward yet.', { zero: true }) + (parts.length ? `<div class="tr-parts">${parts.map(([k, v]) => partChart(k.slice('reward/'.length), v)).join('')}</div>` : '')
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

const of = (t?: Tally) => (t ? `${t.passed} of ${t.trials}` : '')
const share = (t: Tally) => `${Math.round((t.passed / t.trials) * 100)}%`

/** A failed evaluation's tag: stopped at its cap, or failed with the reason. */
const failedTag = (sc: Scores) => tag(stoppedAtCap(sc) ? 'Stopped at cap' : `Failed · ${failReason(sc)}`, 'bad')

/**
 * An evaluation after the complete scores a row shows (training.ts keepComplete): running, or ended without a score.
 * Beside the name, so the scores stay the last complete ones.
 */
function attemptTag(a: Scores | undefined, live: boolean): string {
  if (!a) return ''
  const note = 'Not a score: the row shows the last complete evaluation.'
  if (a.status === 'running' && live && a.waiting) return ` <span title="${esc(`${a.waiting}. ${note}`)}">${tag('Waiting on provider', 'on')}</span>`
  if (a.status === 'running' && live) return ` <span title="${esc(note)}">${tag(a.progress ? `Evaluating ${a.progress[0]}/${a.progress[1]}` : 'Evaluating', 'on')}</span>`
  if (a.status === 'running') return ` <span title="${esc(note)}">${tag('Interrupted', 'bad')}</span>`
  return ` <span title="${esc(`${a.error ?? ''} ${note}`.trim())}">${failedTag(a)}</span>`
}

/** A model's scores in a table row's cells: Evals, Stopping (each a share, the counts on hover), cost. */
function scoreCells(sc: Scores | undefined, live = true): string {
  if (!sc) return `<td class="n"></td><td class="n"></td><td class="n"></td>`
  if (sc.status === 'running' && !live) return `<td class="n" colspan="3">${tag('Interrupted', 'bad')}</td>`
  // The reason on the tag itself, the full error on hover.
  if (sc.status === 'failed') return `<td class="n" colspan="3"><span${sc.error ? ` title="${esc(sc.error)}"` : ''}>${failedTag(sc)}</span></td>`
  if (sc.status === 'running' && sc.waiting) return `<td class="n" colspan="3"><span title="${esc(sc.waiting)}">${tag('Waiting on provider', 'on')}</span></td>`
  if (sc.status === 'running') return `<td class="n vs" colspan="3">${sc.progress ? `Evaluating ${sc.progress[0]}/${sc.progress[1]}` : 'Evaluating'}</td>`
  const cell = (t: Tally | undefined) => (t?.trials ? `<span title="${of(t)}">${share(t)}</span>` : '<span class="vs">None</span>')
  return `<td class="n">${cell(sc.evals)}</td><td class="n">${cell(sc.stopping)}</td><td class="n">${sc.cost !== undefined ? money(sc.cost) : ''}</td>`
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
  notice?: { text: string; error?: boolean }
}

const n = (x: number) => x.toLocaleString('en-US')
/** A history run's data: how many examples and threads, about how many tokens, and how many turns were held out. */
function dataRows(run: TrainRun): [string, string][] {
  const d = run.data.dataset
  if (!d) return [['Training data', 'History']]
  const tokens = d.tokens >= 1e6 ? `${(d.tokens / 1e6).toFixed(1)}M` : d.tokens >= 1e3 ? `${Math.round(d.tokens / 1e3)}K` : String(d.tokens)
  return [
    ['Training data', `History · ${n(d.examples)} examples from ${n(d.threads)} threads · about ${tokens} tokens`],
    ['Held out', `${n(d.heldOut)} turns`],
  ]
}

export function runPage(v: RunPageView): Page {
  const { run, key } = v.view
  const stoppable = run.status === 'queued' || run.status === 'running'
  const busy = v.live !== false && (v.view.checkpoints.some((c) => (c.scores?.status === 'running' && !v.gates?.[c.step]?.label.startsWith('Evaluation failed')) || c.attempt?.status === 'running') || run.current?.status === 'running' || run.currentAttempt?.status === 'running')
  const post = (action: string, label: string, extra = '', attrs = '') => `<form method="post" action="${TRAINING_PATH}/${key}"><input type="hidden" name="action" value="${action}">${extra}<button${attrs}>${esc(label)}</button></form>`
  // After a failed evaluation the button says so: the way to retry is the same button.
  const failedOnce = v.view.checkpoints.some((c) => c.scores?.status === 'failed' || c.attempt?.status === 'failed' || v.gates?.[c.step]?.label.startsWith('Evaluation failed'))
  // Buttons say only what they do (Cameron, 2026-12-10: "what do these buttons mean"). While the run trains: Stop run,
  // asked twice. Once it has ended: Evaluate, its cost in a tag beside it, the cap and how sampling is billed on hover.
  // No baseline button: the agent's baseline is made on its own when the gate first needs it.
  const cc = v.currentCost
  const costTag = cc?.evaluateTag && !busy ? `<span class="k-tag tr-cost" title="${esc(cc.evaluateTitle ?? '')}">${esc(cc.evaluateTag)}</span>` : ''
  const stop = `<details class="tr-confirm"><summary class="k-btn">Stop run</summary><div class="tr-confirm-box"><p>Stop training ${esc(run.name)}? Checkpoints so far stay.</p>${post('stop', 'Stop run')}</div></details>`
  const acts = stoppable
    ? stop
    : v.view.checkpoints.length
      ? `${post('evaluate', busy ? 'Evaluating' : failedOnce ? 'Evaluate again' : 'Evaluate', '', busy ? ' disabled' : '')}${costTag}`
      : ''
  const settingsKnown = run.settings.rank > 0
  const who = v.agentHandle ?? run.agent
  const base = v.baseName ? `<span title="${esc(run.base)}">${esc(v.baseName)}</span>` : `<span title="${esc(run.base)}">${esc(modelName(run.base))}</span>`
  const facts = [esc(who), esc(METHOD_NAME[run.method] ?? run.method), base, ...(settingsKnown ? [esc(`LoRA ${run.settings.rank}`)] : []), esc(statusLine(run, lastPointStep(v.view)))].join(' · ')
  const tags = `${runTag(run)}${run.cost !== undefined ? `<span class="k-tag">${esc(money(run.cost))}</span>` : ''}`
  // A trainer's batch sum divided by its batch (TrainRun.lossBatch): the mean over examples of each one's mean loss per token.
  const lb = run.lossBatch && run.lossBatch > 1 ? run.lossBatch : 1
  const rawLoss = (v.view.series ?? { loss: v.view.loss }).loss ?? v.view.loss
  const series: Record<string, [number, number][]> = { ...(v.view.series ?? {}), ...(rawLoss.length ? { loss: rawLoss.map(([st, x]) => [st, x / lb] as [number, number]) } : {}) }
  const hasReward = !!series.reward?.length || Object.keys(series).some((k) => k.startsWith('reward/'))
  const charts =
    (series.loss?.length || run.method === 'sft' ? section(lb > 1 ? 'Mean loss per example' : 'Loss', lineChart(series.loss ?? [], lb > 1 ? 'Mean loss per example' : 'Loss', 'No loss yet.')) : '') +
    (hasReward || run.method === 'rl' ? section('Reward', rewardChart(series)) : '')
  const evals = run.evals?.length
    ? section(
        'Evals',
        `<table class="tr-table"><thead><tr><th>Set</th><th>Cases</th><th>This run</th></tr></thead><tbody>` +
          run.evals.map((e) => `<tr><td>${esc(e.label)}</td><td>${e.cases ?? ''}</td><td>${pct(e.pass)}</td></tr>`).join('') +
          (run.basePass !== undefined ? `<tr><td>Base model</td><td></td><td>${pct(run.basePass)}</td></tr>` : '') +
          `</tbody></table>`,
      )
    : ''
  const checking = v.view.checkpoints.some((x) => x.promotion?.status === 'checking')
  const row = (c: TrainCheckpoint) => {
    const g = v.gates?.[c.step]
    const used = c.promotion?.status === 'used'
    const use = used
      ? tag(`${who} uses it`, 'on')
      : g
        ? `${g.open ? '' : tag(g.label)}${post('use', 'Use', `<input type="hidden" name="step" value="${c.step}">`, `${g.open && !checking ? '' : ' disabled'} aria-label="Use for ${esc(who)}"`)}`
        : ''
    const sub = promotionLine(c.promotion, who) ?? (c.probe ? `${c.probe.pass} of ${c.probe.total} probes pass` : '')
    return `<tr><td><span class="k-title" title="${esc(c.sampler)}">${esc(c.name ?? `Step ${c.step}`)}</span>${attemptTag(c.attempt, v.live !== false)}${sub ? `<span class="tr-sampler">${esc(sub)}</span>` : ''}</td><td class="n">${c.step}</td>${scoreCells(c.scores, v.live !== false)}<td>${use}</td></tr>`
  }
  const currentRow = run.current
    ? `<tr class="cur"><td><span class="k-title">${esc(v.currentName ?? modelName(run.current.model))}</span>${attemptTag(run.currentAttempt, v.live !== false)}<span class="tr-sampler">${esc(v.baseline ? `${who}'s baseline` : v.currentIsNow === false ? `${who} before` : `${who} now`)}</span></td><td class="n"></td>${scoreCells(run.current, v.live !== false)}<td></td></tr>`
    : ''
  const ckpts = v.view.checkpoints.length
    ? section(
        'Checkpoints',
        `<div class="tr-scroll"><table class="tr-table tr-ck"><thead><tr><th>Model</th><th class="n">Step</th><th class="n">Evals</th><th class="n">Stopping</th><th class="n">Cost</th><th></th></tr></thead><tbody>` +
          currentRow +
          v.view.checkpoints.map(row).join('') +
          `</tbody></table></div>`,
      )
    : ''
  // Each check other than Stopped, as a share, for the current model and the newest checkpoints; flagged ones marked.
  const scored = [...(run.current?.status === 'done' ? [{ label: v.currentName ?? modelName(run.current.model), s: run.current }] : []), ...v.view.checkpoints.filter((c) => c.scores?.status === 'done').slice(-4).map((c) => ({ label: c.name ?? `Step ${c.step}`, s: c.scores! }))]
  const names = [...new Set(scored.flatMap((x) => Object.keys(x.s.checks ?? {})))].sort((a, b) => (a === 'right-action' ? -1 : b === 'right-action' ? 1 : a === 'grounded' ? -1 : b === 'grounded' ? 1 : a.localeCompare(b)))
  const flaggedAny = new Set(scored.flatMap((x) => x.s.flagged ?? []))
  const checksTable = names.length
    ? section(
        'Checks',
        `<div class="tr-scroll"><table class="tr-table tr-cks"><thead><tr><th>Check</th>${scored.map((x) => `<th class="n">${esc(x.label)}</th>`).join('')}</tr></thead><tbody>` +
          names
            .map((n) => `<tr><td>${esc(checkName(n))}${flaggedAny.has(n) ? ` ${tag('Flagged', 'bad')}` : ''}</td>${scored.map((x) => { const t = x.s.checks?.[n]; return `<td class="n">${t?.[1] ? `<span title="${t[0]} of ${t[1]}">${Math.round((t[0] / t[1]) * 100)}%</span>` : ''}</td>` }).join('')}</tr>`)
            .join('') +
          `</tbody></table></div>`,
      )
    : ''
  const settings = section('Settings', kv([
    ...(run.data.file ? [['Training file', esc(run.data.file)] as [string, string]] : []),
    ...(run.data.source === 'history' ? dataRows(run) : []),
    ...(settingsKnown
      ? ([
          ['Batch', String(run.settings.batch)],
          ['Learning rate', String(run.settings.learningRate)],
          ['Epochs', String(run.settings.epochs)],
          ['Checks', run.checkEvery ? `Every ${run.checkEvery} steps, and at the end` : 'At the end'],
        ] as [string, string][])
      : []),
    // The run it started from by name ("void-tools-v6 · step 150"), the Tinker path on hover, as in the subtitle.
    ['Started from', `<span title="${esc(run.base)}">${esc(v.baseName ? v.baseName.replace(/^from /, '') : modelName(run.base))}</span>`],
    ...(run.worker ? [['Computer', esc(run.worker)] as [string, string]] : []),
  ]))
  const err = run.status === 'failed' && run.error ? notice({ text: run.error, error: true }) : ''
  return page(
    200,
    `${run.name} · Training · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a></p><div class="k-head"><div><h1>${esc(run.name)}</h1><p>${facts}</p></div><div class="k-acts">${tags}${acts}</div></div>${toast(v.notice)}${err}${charts}${ckpts}${checksTable}${evals}${settings}`,
    { path: TRAINING_PATH, app: true },
  )
}
