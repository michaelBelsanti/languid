// An agent's Standards page (`/agents/<name>/standards`, evals in the code, docs/evals.md): the
// cases it's held to (the owner's, its own, and how many are held out), its recent runs with pass^k, one run trial by
// trial, and its eval settings. Plain forms, no script, like the settings page.

import { KIT_CSS, section } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface EvalCaseRow {
  rkey: string
  name: string
  author: 'owner' | 'agent' | 'holdout'
  description?: string
  tags?: string[]
  saved?: 'good' | 'bad'
  gated: boolean
  /** Its trials in the latest run that had it. */
  last?: { passed: number; trials: number; when: string }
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
  '.sub-crumbs{margin:0;font-size:var(--t-xs);color:var(--muted)}.sub-crumbs a{color:inherit}.app-body>main h2.sub-title{margin:var(--s-1) 0 var(--s-3);font-size:var(--d-sm)}' +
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
  '.headline{font-size:1.05rem;margin:.25rem 0 .5rem}' +
  '.marks{white-space:nowrap}.marks .tmark{display:inline-block;width:1.1em;text-align:center;font-weight:700}' +
  'ul.why{list-style:none;padding:0;margin:.35rem 0 0;flex-basis:100%;font-size:.88rem}ul.why li{border:0;padding:.1rem 0;display:block}' +
  'details.more{flex-basis:100%;margin:.35rem 0 0;font-size:.85rem}details.more summary{cursor:pointer;color:var(--muted)}' +
  '</style>'

const pct = (n: number) => `${Math.round(n / 10)}%`
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const noticeHtml = (v?: Notice) => (v ? `<p class="notice${v.error ? ' error' : ''}" role="${v.error ? 'alert' : 'status'}">${esc(v.text)}</p>` : '')
const when = (iso: string) => iso.slice(0, 16).replace('T', ' ')

function summaryLine(r: EvalRunRow): string {
  if (!r.summary) return `<span class="muted">${esc(r.status)}</span>`
  const s = r.summary
  const passed = Math.round((s.passAll * s.cases) / 1000)
  const verdict = r.gate ? (s.passed ? ' <b class="pass">gate passed</b>' : ' <b class="fail">gate failed</b>') : ''
  return `<span class="nums"><b class="${passed === s.cases ? 'pass' : 'fail'}">${passed} of ${s.cases}</b> <span class="muted">passed every trial</span></span>${verdict}`
}

export function evalsPage(v: EvalsView): Page {
  const base = agentBase(v.agent)
  const action = `${base}/standards`
  const form = (act: string, body: string) => `<form method="post" action="${action}">${hidden('action', act)}${body}</form>`

  const visible = v.cases.filter((c) => c.author !== 'holdout')
  const held = v.cases.filter((c) => c.author === 'holdout')
  const caseHref = (c: EvalCaseRow) => `${action}/cases/${encodeURIComponent(c.rkey)}${c.author === 'owner' ? '' : `?by=${c.author}`}`
  const caseRow = (c: EvalCaseRow) =>
    `<li><span class="what"><a href="${caseHref(c)}">${esc(c.name)}</a>${c.author === 'agent' ? `<span class="tag">by ${esc(v.agent)}</span>` : ''}${c.author === 'owner' && !c.gated ? '<span class="tag">advisory</span>' : ''}</span>` +
    (c.last
      ? `<span class="nums"><b class="${c.last.passed === c.last.trials ? 'pass' : 'fail'}">${c.last.passed}/${c.last.trials}</b> <span class="muted">${esc(c.last.when.slice(5, 10))}</span></span>`
      : '<span class="muted nums">not run</span>') +
    `</li>`
  const casesCard =
    `<section class="card" id="cases"><h2>Your standards</h2>` +
    `<p class="muted">Add one with 👍 or 👎 under a reply, or with <code>languid eval add ${esc(v.agent)} &lt;case.json&gt;</code>. The gate counts only yours and the held-out ones.</p>` +
    (visible.length ? `<ul class="rows">${visible.map(caseRow).join('')}</ul>` : '<p>No standards yet.</p>') +
    (held.length ? `<p class="muted">Held out, so ${esc(v.agent)} can't read ${held.length === 1 ? 'this one' : 'these'}:</p><ul class="rows">${held.map(caseRow).join('')}</ul>` : '<p class="muted">No held-out standards.</p>') +
    // Checking needs something to check: no standards, no buttons.
    (visible.length || held.length
      ? `<div class="field">` +
        (visible.length ? form('run', `<label for="trials">Trials per standard</label><input type="number" id="trials" name="trials" min="1" max="10" value="3"> <button class="small">Check all</button>`) : '') +
        form('gate', `<button class="small">Run the gate</button>`) +
        `</div><p class="muted">Runs spend model credit.</p>`
      : '') +
    `</section>`

  const runRow = (r: EvalRunRow) =>
    `<li><span class="what"><a href="${action}?run=${encodeURIComponent(r.rkey)}">${esc(when(r.createdAt))}</a>` +
    `${r.gate ? '<span class="tag">gate</span>' : ''}${r.by === 'agent' ? `<span class="tag">by ${esc(v.agent)}</span>` : ''}${r.changes?.length ? '<span class="tag">with changes</span>' : ''}` +
    `<small>${esc(r.model)} · ${r.trials} trial${r.trials === 1 ? '' : 's'} per standard${r.summary ? ` · ${r.summary.cases} standard${r.summary.cases === 1 ? '' : 's'}` : ''}${r.error ? ` · ${esc(r.error.slice(0, 160))}` : ''}</small></span>` +
    summaryLine(r) +
    `</li>`
  const runsCard =
    `<section class="card" id="runs"><h2>Runs</h2>` +
    (v.runs.length ? `<ul class="rows">${v.runs.map(runRow).join('')}</ul>` : '<p>No runs yet.</p>') +
    `</section>`

  let runCard = ''
  if (v.run) {
    const r = v.run
    // One row a case, failing cases first, each trial a mark; what failed said in words under it.
    const byCase = new Map<string, EvalTrialRow[]>()
    for (const t of r.results) {
      const key = t.heldOut ? `held:${t.case}` : t.case
      byCase.set(key, [...(byCase.get(key) ?? []), t])
    }
    const groups = [...byCase.values()].map((ts) => ts.sort((a, b) => a.trial - b.trial))
    const allPassed = (ts: EvalTrialRow[]) => ts.every((t) => t.passed)
    groups.sort((a, b) => Number(a[0].heldOut) - Number(b[0].heldOut) || Number(allPassed(a)) - Number(allPassed(b)) || (a[0].caseName ?? a[0].case).localeCompare(b[0].caseName ?? b[0].case))
    const mark = (t: EvalTrialRow) => `<span class="tmark ${t.passed ? 'pass' : 'fail'}" title="Trial ${t.trial}: ${t.passed ? 'passed' : esc(t.status === 'completed' ? 'failed' : t.status)}">${t.passed ? '✓' : '✗'}</span>`
    const checkName = (k: EvalTrialRow['checks'][number]) => (k.description ? esc(k.description) : `<code>${esc(k.id)}</code>`)
    const why = (ts: EvalTrialRow[]) => {
      const lines: string[] = []
      for (const t of ts) {
        if (t.passed) continue
        if (t.status !== 'completed') {
          lines.push(`<li>Trial ${t.trial} ${t.status === 'timeout' ? 'ran out of time' : 'hit an error'}${t.error ? `: <span class="muted">${esc(t.error.slice(0, 200))}</span>` : ''}</li>`)
          continue
        }
        for (const k of t.checks.filter((k) => !k.advisory && k.verdict !== 'pass' && k.verdict !== 'skipped'))
          lines.push(`<li>Trial ${t.trial} ${k.verdict === 'unscored' ? "couldn't be graded on" : 'failed'} <b>${checkName(k)}</b>${k.reason ? `: <span class="muted">${esc(k.reason.slice(0, 300))}</span>` : ''}</li>`)
      }
      return lines.length ? `<ul class="why">${lines.join('')}</ul>` : ''
    }
    const detail = (ts: EvalTrialRow[]) =>
      `<details class="more"><summary>Every check</summary>` +
      ts
        .map(
          (t) =>
            `<p class="muted">Trial ${t.trial}: ${t.passed ? 'passed' : 'failed'} in ${Math.round(t.durationMs / 1000)}s${t.score !== undefined ? `, advisory score ${pct(t.score)}` : ''}</p>` +
            `<ul class="checks">${t.checks
              .map((k) => `<li><span class="${k.verdict === 'pass' ? 'pass' : k.verdict === 'fail' ? 'fail' : 'muted'}">${k.verdict === 'pass' ? '✓' : k.verdict === 'fail' ? '✗' : '–'}</span> ${checkName(k)}${k.advisory ? ' <span class="muted">(advisory)</span>' : ''}${k.reason && k.verdict !== 'pass' ? ` <span class="muted">${esc(k.reason.slice(0, 300))}</span>` : ''}</li>`)
              .join('')}</ul>`,
        )
        .join('') +
      `</details>`
    const caseRow = (ts: EvalTrialRow[]) => {
      const t0 = ts[0]
      const passed = ts.filter((t) => t.passed).length
      const name = t0.heldOut ? '<span class="muted">A held-out standard</span>' : `<a href="${action}/cases/${encodeURIComponent(t0.case)}${t0.author === 'agent' ? '?by=agent' : ''}">${esc(t0.caseName ?? t0.case)}</a>`
      return (
        `<li><span class="what">${name}</span><span class="marks">${ts.map(mark).join('')} <span class="muted nums">${passed} of ${ts.length}</span></span>` +
        (t0.heldOut ? '' : why(ts) + detail(ts)) +
        `</li>`
      )
    }
    const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`
    const s = r.summary
    const visibleGroups = groups.filter((g) => !g[0].heldOut)
    const visibleTrials = visibleGroups.flat()
    const trialsPassed = visibleTrials.filter((t) => t.passed).length
    const casesPassed = visibleGroups.filter(allPassed).length
    const headline = visibleTrials.length
      ? `${casesPassed} of ${n(visibleGroups.length, 'standard')} passed every trial. ${trialsPassed} of ${n(visibleTrials.length, 'trial')} passed in all.`
      : r.status === 'running'
        ? 'Running. Reload to see trials as they finish.'
        : r.results.length
          ? 'Only held-out standards ran.'
          : 'No trials finished.'
    const gateLine = r.gate && s ? `<p><b class="${s.passed ? 'pass' : 'fail'}">${s.passed ? 'The gate passed.' : 'The gate failed.'}</b> It needs every trial of your gated standards and the held-out ones to pass.</p>` : ''
    const heldGroups = groups.filter((g) => g[0].heldOut)
    const heldLine = heldGroups.length ? `<p class="muted">Held out: ${heldGroups.filter(allPassed).length} of ${n(heldGroups.length, 'standard')} passed every trial.</p>` : ''
    runCard =
      `<section class="card" id="run"><h2>Run of ${esc(when(r.createdAt))}</h2>` +
      `<p class="headline">${headline}</p>` +
      gateLine +
      heldLine +
      `<p class="muted">${esc(r.model)}, ${n(r.trials, 'trial')} a standard${r.status === 'running' ? ', still running' : r.status === 'error' ? `, stopped by an error${r.error ? `: ${esc(r.error.slice(0, 200))}` : ''}` : ''}${r.by === 'agent' ? `, started by ${esc(v.agent)}` : ''}${r.changes?.length ? `, trying changes to ${esc(r.changes.join(', '))}` : ''}.</p>` +
      (groups.length ? `<ul class="rows run">${groups.map(caseRow).join('')}</ul>` : '') +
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
        `<p class="muted">Grades judged checks. Never the model under test.</p>` +
        `<div class="field"><label for="daily">Trials a day</label><input type="number" id="daily" name="dailyTrials" min="0" max="1000" value="${v.dailyTrials}"> <span class="muted">${v.usedToday} used today</span></div>` +
        `<p class="muted">Trials ${esc(v.agent)} may start on their own each UTC day. Yours don't count.</p>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    `</section>`

  return page(
    200,
    `Standards · Languid`,
    CSS +
      AGENT_HEAD('standards') +
      `<p class="lede">What you expect from ${esc(v.agent)}. Check them before you change ${esc(v.agent)}’s model or instructions.</p>` +
      noticeHtml(v.notice) +
      runCard +
      casesCard +
      runsCard +
      settingsCard,
    { path: `${base}/standards`, app: true },
  )
}

// ---- one case: /agents/<name>/standards/cases/<rkey> ---------------------------------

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

/** Trials a Check now runs: the same as the Standards page's default. */
const CHECK_NOW_TRIALS = 3

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export function casePage(v: CaseView): Page {
  const base = agentBase(v.agent)
  const evalsHref = `${base}/standards`
  const who = v.displayName || v.agent
  const passed = v.trials.filter((t) => t.passed).length
  const mine = v.author !== 'agent'
  const caseFields = hidden('case', v.rkey) + hidden('by', v.author) + hidden('back', 'case')

  // Written from the owner's side: their own words are the title, then the reply they marked.
  const note = v.origin?.note?.trim()
  const title = note ? `“${note}”` : v.name.replace(/^(👍|👎)\s*/u, '')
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
    `<dt>Machine</dt><dd><code>${esc(m.rkey ?? m.name ?? '')}</code></dd>` +
    (m.thread ? `<dt>Conversation</dt><dd><code>${esc(m.thread)}</code>${m.afterMessage ? ` <span class="muted">(after <code>${esc(m.afterMessage)}</code>)</span>` : ''}</dd>` : '') +
    (m.record ? `<dt>Trigger</dt><dd><code>${esc(`${m.record.collection}/${m.record.rkey}`)}</code></dd>` : '') +
    `</dl>` +
    (m.prompt ? `<div class="turn"><div class="who">Prompt override</div><div class="prose">${esc(m.prompt)}</div></div>` : '')
  const steps = v.steps
    .map(
      (s, i) =>
        `<h3>${v.steps.length > 1 ? `Step ${i + 1}` : s.machine ? 'What runs' : 'What it asks'}${s.thread === 'new' ? ' <span class="tag">new thread</span>' : ''}${s.machine ? ' <span class="tag">Machine</span>' : ''}</h3>` +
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
      AGENT_HEAD('standards') +
      `<p class="sub-crumbs"><a href="${evalsHref}">Feedback</a> /</p><h2 class="cp-title">${esc(title)}</h2>` +
      meta +
      noticeHtml(v.notice) +
      reply +
      how +
      acts +
      trials +
      dev,
    { path: `${base}/standards/cases/${encodeURIComponent(v.rkey)}`, app: true },
  )
}
