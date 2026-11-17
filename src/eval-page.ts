// An agent's evals page (`/agents/<name>/evals`, docs/evals.md): the cases it's held to (the
// owner's, its own, and how many are held out), its recent runs with pass^k, one run trial by
// trial, and its eval settings. Plain forms, no script, like the settings page.

import { esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface EvalCaseRow {
  rkey: string
  name: string
  author: 'owner' | 'agent' | 'holdout'
  description?: string
  tags?: string[]
  saved?: 'good' | 'bad'
  gated: boolean
}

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
  heldOut: boolean
  trial: number
  status: string
  passed: boolean
  score?: number
  durationMs: number
  checks: { id: string; verdict: string; advisory?: boolean; reason?: string }[]
  error?: string
}

export interface EvalsView {
  agent: string
  handle: string
  cases: EvalCaseRow[]
  runs: EvalRunRow[]
  /** The run picked with ?run=, trial by trial. */
  run?: EvalRunRow & { results: EvalTrialRow[] }
  judge?: string
  /** Where the judge comes from when the agent has none of its own. */
  judgeDefault?: string
  dailyTrials: number
  usedToday: number
  /** Models for the judge picker, as provider/id with a name. */
  models: { value: string; name: string }[]
  notice?: Notice
}

const CSS =
  '<style>' +
  '.card{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.card h2{margin:0 0 .4rem;font-size:1rem}' +
  '.muted{color:var(--muted)}' +
  '.notice{border-left:3px solid var(--green);padding:.25rem .75rem;margin:1rem 0}.notice.error{border-color:#dc2626}' +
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
  '</style>'

const pct = (n: number) => `${Math.round(n / 10)}%`
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const noticeHtml = (v?: Notice) => (v ? `<p class="notice${v.error ? ' error' : ''}" role="${v.error ? 'alert' : 'status'}">${esc(v.text)}</p>` : '')
const when = (iso: string) => iso.slice(0, 16).replace('T', ' ')

function summaryLine(r: EvalRunRow): string {
  if (!r.summary) return `<span class="muted">${esc(r.status)}</span>`
  const s = r.summary
  const verdict = r.gate ? (s.passed ? ' <b class="pass">passed</b>' : ' <b class="fail">failed</b>') : ''
  return `<span class="nums">pass^${r.trials} ${pct(s.passAll)} · pass@${r.trials} ${pct(s.passAny)}${r.holdout ? ` · held out ${pct(r.holdout.passAll)}` : ''}</span>${verdict}`
}

export function evalsPage(v: EvalsView): Page {
  const base = `/agents/${encodeURIComponent(v.agent)}`
  const action = `${base}/evals`
  const form = (act: string, body: string) => `<form method="post" action="${action}">${hidden('action', act)}${body}</form>`

  const visible = v.cases.filter((c) => c.author !== 'holdout')
  const held = v.cases.filter((c) => c.author === 'holdout')
  const caseRow = (c: EvalCaseRow) =>
    `<li><span class="what">${esc(c.name)}${c.author === 'agent' ? '<span class="tag">written by the agent</span>' : ''}${c.gated && c.author === 'owner' ? '' : c.author === 'owner' ? '<span class="tag">advisory only</span>' : ''}` +
    `<small><code>${esc(c.rkey)}</code>${c.description ? ` · ${esc(c.description.split('\n')[0].slice(0, 160))}` : ''}</small></span>` +
    form('run', `${hidden('case', c.rkey)}<button class="small">Run</button>`) +
    `</li>`
  const casesCard =
    `<section class="card" id="cases"><h2>Cases</h2>` +
    `<p class="muted">What it's held to. Add one with 👍 or 👎 under any reply in the chat, or from a terminal with <code>languid eval add ${esc(v.agent)} &lt;case.json&gt;</code>. The agent can write its own; the gate counts only yours and the held-out ones.</p>` +
    (visible.length ? `<ul class="rows">${visible.map(caseRow).join('')}</ul>` : '<p>No cases yet.</p>') +
    `<p class="muted">${held.length ? `${held.length} held-out case${held.length === 1 ? '' : 's'}: the agent can't read ${held.length === 1 ? 'it' : 'them'}.` : 'No held-out cases. Tick “Hold out” when you save a reply to add one.'}</p>` +
    `<div class="field">` +
    form('run', `<label for="trials">Trials per case</label><input type="number" id="trials" name="trials" min="1" max="10" value="3"> <button class="small"${visible.length ? '' : ' disabled'}>Run all</button>`) +
    form('gate', `<button class="small"${visible.length || held.length ? '' : ' disabled'}>Run the gate</button>`) +
    `</div><p class="muted">Runs go in the background and spend your model credit. This page shows them as they finish.</p></section>`

  const runRow = (r: EvalRunRow) =>
    `<li><span class="what"><a href="${action}?run=${encodeURIComponent(r.rkey)}">${esc(when(r.createdAt))}</a>` +
    `${r.gate ? '<span class="tag">gate</span>' : ''}${r.by === 'agent' ? '<span class="tag">by the agent</span>' : ''}${r.changes?.length ? '<span class="tag">with changes</span>' : ''}` +
    `<small>${esc(r.model)} · ${r.trials} trial${r.trials === 1 ? '' : 's'} per case${r.summary ? ` · ${r.summary.cases} case${r.summary.cases === 1 ? '' : 's'}` : ''}${r.error ? ` · ${esc(r.error.slice(0, 160))}` : ''}</small></span>` +
    summaryLine(r) +
    `</li>`
  const runsCard =
    `<section class="card" id="runs"><h2>Runs</h2>` +
    `<p class="muted"><b>pass^k</b>: cases where every trial passed. <b>pass@k</b>: cases where at least one did.</p>` +
    (v.runs.length ? `<ul class="rows">${v.runs.map(runRow).join('')}</ul>` : '<p>No runs yet.</p>') +
    `</section>`

  let runCard = ''
  if (v.run) {
    const r = v.run
    const trialRow = (t: EvalTrialRow) => {
      const bad = t.checks.filter((k) => !k.advisory && k.verdict !== 'pass' && k.verdict !== 'skipped')
      return (
        `<li><span class="what">${t.heldOut ? '<span class="muted">held-out case</span>' : `<code>${esc(t.case)}</code>`} <span class="muted">trial ${t.trial}</span>` +
        `<small>${esc(t.status)} · ${Math.round(t.durationMs / 1000)}s${t.score !== undefined ? ` · advisory score ${pct(t.score)}` : ''}${t.error ? ` · ${esc(t.error.slice(0, 200))}` : ''}</small></span>` +
        `<b class="${t.passed ? 'pass' : 'fail'}">${t.passed ? 'pass' : 'fail'}</b>` +
        (t.heldOut || !t.checks.length
          ? ''
          : `<ul class="checks">${t.checks
              .map((k) => `<li><span class="${k.verdict === 'pass' ? 'pass' : k.verdict === 'fail' ? 'fail' : 'muted'}">${esc(k.verdict)}</span> <span class="id">${esc(k.id)}</span>${k.advisory ? ' <span class="muted">(advisory)</span>' : ''}${k.reason && (bad.includes(k) || k.verdict !== 'pass') ? ` <span class="muted">${esc(k.reason.slice(0, 300))}</span>` : ''}</li>`)
              .join('')}</ul>`) +
        `</li>`
      )
    }
    const sumRow = (label: string, s: EvalSummary) => `<tr><td>${label}</td><td>${s.cases}</td><td>${pct(s.passAll)}</td><td>${pct(s.passAny)}</td><td>${pct(s.mean)}</td></tr>`
    runCard =
      `<section class="card" id="run"><h2>Run of ${esc(when(r.createdAt))}${r.gate ? ' (gate)' : ''}</h2>` +
      `<p class="muted">${esc(r.model)} · ${esc(r.status)}${r.by === 'agent' ? ' · started by the agent' : ''}${r.changes?.length ? ` · tried with changes to ${esc(r.changes.join(', '))}` : ''}</p>` +
      (r.summary
        ? `<table class="sum"><tr><th></th><th>Cases</th><th>pass^${r.trials}</th><th>pass@${r.trials}</th><th>Mean</th></tr>${sumRow(r.gate ? 'Your gated cases' : 'Cases', r.summary)}${r.holdout ? sumRow('Held out', r.holdout) : ''}</table>`
        : '') +
      (r.results.length ? `<ul class="rows">${r.results.map(trialRow).join('')}</ul>` : '<p class="muted">No trials have finished yet. Reload to see them.</p>') +
      `</section>`
  }

  const judgeOptions =
    `<option value=""${v.judge ? '' : ' selected'}>${v.judgeDefault ? `The installation's (${esc(v.judgeDefault)})` : 'None'}</option>` +
    v.models.map((m) => `<option value="${esc(m.value)}"${m.value === v.judge ? ' selected' : ''}>${esc(m.name)}</option>`).join('')
  const settingsCard =
    `<section class="card" id="settings"><h2>Settings</h2>` +
    form(
      'settings',
      `<div class="field"><label for="judge">Judge model</label><select id="judge" name="judge">${judgeOptions}</select></div>` +
        `<p class="muted">Grades cases saved from conversations, and any other judged checks. It's never the model being tested.</p>` +
        `<div class="field"><label for="daily">Trials a day</label><input type="number" id="daily" name="dailyTrials" min="0" max="1000" value="${v.dailyTrials}"> <span class="muted">${v.usedToday} used today</span></div>` +
        `<p class="muted">How many trials the agent may start on itself each day (UTC). Runs you start don't count.</p>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    `</section>`

  return page(
    200,
    `Evals · @${v.handle} · Languid`,
    CSS +
      `<p class="crumbs"><a href="${base}">@${esc(v.handle)}</a> /</p>` +
      `<h1>Evals</h1>` +
      noticeHtml(v.notice) +
      runCard +
      casesCard +
      runsCard +
      settingsCard +
      `<p><a href="${base}">Back to the chat</a> · <a href="${base}/settings">Settings</a></p>`,
    { path: `/agents/@${v.handle}/evals`, app: true },
  )
}
