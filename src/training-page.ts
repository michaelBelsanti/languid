// The Training pages (src/training.ts): every run of the owner's agents, a new run, and one run.
// Mockup Cameron picked on 2026-12-09 (its own rail item).

import { BASES, METHODS, READY_METHODS, TRAINING_PATH, type Promotion, type RunView, type TrainRun } from './training.ts'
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
  '.tr-form details{width:100%}.tr-form .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s-3);max-width:26rem;padding-top:var(--s-3)}.tr-form .grid label{display:grid;gap:var(--s-1);margin:0;font-size:var(--t-sm);color:var(--muted)}.tr-form .grid input{width:100%}' +
  '.tr-form details summary{cursor:pointer;font-size:var(--t-sm);color:var(--muted);width:fit-content}.tr-form .go{display:flex;justify-content:flex-end;gap:var(--s-2);padding-top:var(--s-5)}' +
  '.tr-chart{max-width:46rem}.tr-chart svg{display:block;width:100%;height:auto;color:var(--fg)}.tr-chart .ax{display:flex;justify-content:space-between;font-size:var(--t-xs);color:var(--muted);padding-top:var(--s-1);font-variant-numeric:tabular-nums}' +
  '.tr-table{width:100%;max-width:46rem;border-collapse:collapse;font-variant-numeric:tabular-nums}.tr-table th,.tr-table td{text-align:left;padding:var(--s-2) var(--s-3) var(--s-2) 0;border-bottom:var(--hairline) solid var(--hair);font-size:var(--t-sm)}' +
  '.tr-table th{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.tr-sampler{font-family:var(--mono,ui-monospace,monospace);font-size:var(--t-xs);color:var(--muted);overflow-wrap:anywhere}' +
  '</style>'

const statusLine = (r: TrainRun) =>
  r.status === 'queued' ? 'Waiting for a computer' :
  r.status === 'running' ? (r.steps ? `Step ${r.step ?? 0} of ${r.steps}` : 'Starting') :
  r.status === 'done' ? `Finished ${r.updatedAt.slice(0, 10)}` :
  r.status === 'stopped' ? 'Stopped' : 'Failed'

const statusTag = (r: TrainRun) => (r.status === 'failed' ? tag('Failed', 'bad') : r.status === 'running' ? tag('Running', 'on') : r.status === 'queued' ? tag('Queued') : '')

export function trainingPage(v: { runs: { key: string; run: TrainRun }[]; now: number; notice?: { text: string; error?: boolean } }): Page {
  const row = ({ key, run }: { key: string; run: TrainRun }) => {
    const best = run.evals?.find((e) => /holdout/i.test(e.label)) ?? run.evals?.[0]
    const meta = best ? `${best.label} ${pct(best.pass)}${run.basePass !== undefined ? ` · base ${pct(run.basePass)}` : ''}` : ago(run.updatedAt, v.now)
    return (
      `<li><a class="k-row" href="${TRAINING_PATH}/${key}"><span class="k-main"><span class="k-title">${esc(run.name)}</span>` +
      `<span class="k-sub">${esc(run.agent)} · ${esc(METHOD_NAME[run.method] ?? run.method)} · ${esc(modelName(run.base))} · ${esc(statusLine(run))}</span></span>` +
      `${statusTag(run)}<span class="k-meta">${esc(meta)}</span>${CHEVRON}</a></li>`
    )
  }
  const active = v.runs.filter((r) => r.run.status === 'queued' || r.run.status === 'running')
  const ended = v.runs.filter((r) => !active.includes(r))
  const body = !v.runs.length
    ? `<p class="k-empty">No runs yet.</p>`
    : (active.length ? section('Running', `<ul class="k-list">${active.map(row).join('')}</ul>`) : '') +
      (ended.length ? section('Finished', `<ul class="k-list">${ended.map(row).join('')}</ul>`) : '')
  return page(
    200,
    'Training · Languid',
    `${KIT_CSS}${CSS}<div class="k-head"><div><h1>Training</h1>${v.runs.length ? `<p>${v.runs.length} run${v.runs.length === 1 ? '' : 's'}</p>` : ''}</div><div class="k-acts"><a class="k-btn k-primary" href="${TRAINING_PATH}/new">New run</a></div></div>${toast(v.notice)}${body}`,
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
  const field = (id: string, label: string, control: string) => `<div><dt><label for="${id}">${label}</label></dt><dd>${control}</dd></div>`
  const num = (name: string, label: string, d: string) => `<label>${label}<input name="${name}" value="${val(name, d)}" inputmode="decimal"></label>`
  const form =
    `<form class="tr-form" method="post" action="${TRAINING_PATH}/new"><input type="hidden" name="action" value="create">${ready.length === 1 ? methods : ''}<dl class="k-kv">` +
    field('tr-agent', 'Agent', agents) +
    field('tr-name', 'Name', `<input id="tr-name" name="name" value="${val('name', '')}" placeholder="${esc(agent ? `${(v.agents.find((a) => a.name === agent)?.handle ?? agent).split('.')[0]}-${new Date().toISOString().slice(0, 10)}` : '')}" maxlength="60">`) +
    field('tr-base', 'Start from', bases) +
    (ready.length === 1 ? '' : `<div><dt>Method</dt><dd>${methods}</dd></div>`) +
    field('tr-file', 'Training data', `<input id="tr-file" name="file" value="${val('file', '')}" placeholder="~/data/train.jsonl" spellcheck="false">`) +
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

/** The loss curve as a polyline over hairlines, 640 by 200. */
export function lossChart(raw: [number, number][]): string {
  if (raw.length < 2) return '<p class="k-empty">No loss yet.</p>'
  // A noisy curve reads better as a moving average of 10 points once there are many.
  const points: [number, number][] = raw.length > 100 ? raw.map(([s], i) => { const w = raw.slice(Math.max(0, i - 9), i + 1); return [s, w.reduce((a, p) => a + p[1], 0) / w.length] }) : raw
  const maxStep = points[points.length - 1][0] || 1
  const ys = points.map((p) => p[1])
  const lo = Math.min(...ys)
  const hi = Math.max(...ys)
  const span = hi - lo || 1
  const xy = points.map(([s, l]) => `${((s / maxStep) * 640).toFixed(1)},${(8 + ((hi - l) / span) * 184).toFixed(1)}`).join(' ')
  const first = points[0]
  const last = points[points.length - 1]
  return (
    `<div class="tr-chart"><svg viewBox="0 0 640 200" role="img" aria-label="Loss from ${first[1].toFixed(1)} at step ${first[0]} to ${last[1].toFixed(1)} at step ${last[0]}">` +
    `<path d="M0 8H640M0 100H640M0 192H640" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke"/>` +
    `<polyline fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${xy}"/></svg>` +
    `<div class="ax"><span>Step ${first[0]} · ${first[1].toFixed(1)}</span><span>Step ${last[0]} · ${last[1].toFixed(1)}</span></div></div>`
  )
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

export function runPage(v: { view: RunView; notice?: { text: string; error?: boolean } }): Page {
  const { run, key } = v.view
  const stoppable = run.status === 'queued' || run.status === 'running'
  const acts = stoppable
    ? `<form method="post" action="${TRAINING_PATH}/${key}"><input type="hidden" name="action" value="stop"><button>Stop</button></form>`
    : ''
  const facts = [run.agent, METHOD_NAME[run.method] ?? run.method, modelName(run.base), `LoRA ${run.settings.rank}`, statusLine(run)].map(esc).join(' · ')
  const loss = section('Loss', lossChart(v.view.loss))
  const evals = run.evals?.length
    ? section(
        'Standards',
        `<table class="tr-table"><thead><tr><th>Set</th><th>Cases</th><th>This run</th></tr></thead><tbody>` +
          run.evals.map((e) => `<tr><td>${esc(e.label)}</td><td>${e.cases ?? ''}</td><td>${pct(e.pass)}</td></tr>`).join('') +
          `</tbody></table>${run.basePass !== undefined ? `<p class="k-tip">The base model passes ${pct(run.basePass)}.</p>` : ''}`,
      )
    : ''
  const ckpts = v.view.checkpoints.length
    ? section(
        'Checkpoints',
        `<ul class="k-list">` +
          v.view.checkpoints
            .map((c) => {
              const checking = v.view.checkpoints.some((x) => x.promotion?.status === 'checking')
              const use = c.promotion?.status === 'used' || checking ? '' : `<form method="post" action="${TRAINING_PATH}/${key}"><input type="hidden" name="action" value="use"><input type="hidden" name="step" value="${c.step}"><button>Use for ${esc(run.agent)}</button></form>`
              const meta = promotionLine(c.promotion, run.agent) ?? (c.probe ? `${c.probe.pass} of ${c.probe.total} probes pass` : '')
              return `<li><div class="k-row"><span class="k-main"><span class="k-title">Step ${c.step}</span><span class="k-sub tr-sampler">${esc(meta || c.sampler)}</span></span>${use}</div></li>`
            })
            .join('') +
          `</ul>`,
      )
    : ''
  const settings = section('Settings', kv([
    ['Training file', esc(run.data.file ?? '')],
    ['Batch', String(run.settings.batch)],
    ['Learning rate', String(run.settings.learningRate)],
    ['Epochs', String(run.settings.epochs)],
    ['Checks', run.checkEvery ? `Every ${run.checkEvery} steps, and at the end` : 'At the end'],
    ...(run.worker ? [['Computer', esc(run.worker)] as [string, string]] : []),
  ]))
  const err = run.status === 'failed' && run.error ? notice({ text: run.error, error: true }) : ''
  return page(
    200,
    `${run.name} · Training · Languid`,
    `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a></p><div class="k-head"><div><h1>${esc(run.name)}</h1><p>${facts}</p></div><div class="k-acts">${acts}</div></div>${toast(v.notice)}${err}${loss}${evals}${ckpts}${settings}`,
    { path: TRAINING_PATH, app: true },
  )
}
