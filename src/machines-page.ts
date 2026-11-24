// An agent's Machines tab (`/agents/<name>/machines`): a row per Machine (name, when it fires and
// its model, last run, a tag when it's off or broken) and a form for a new one (from "Memory",
// "Memory consolidator" or blank). A Machine's own page (`/agents/<name>/machines/<rkey>`) has its
// switch, details, recent runs (each linking to its thread), its settings, and delete last.
// Built on the page kit (src/ui-kit.ts). Plain forms, no script.

import { DEFAULT_DAILY_RUNS, DEFAULT_QUIET_MINUTES, mayOf, MEMORY_MACHINE, memoryConsolidator, resolveMachine, TEMPLATE_WHEN, watchedWords, type BlockChange } from './machines.ts'
import type { Machine, MachineTrigger, Wakeup } from './records.ts'
import { cadence, UNITS, when, zones } from './schedules-page.ts'
import { shortWhen } from './activity-page.ts'
import { CHEVRON, KIT_CSS, kv, notice, section, tag } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }
type Row<T> = { rkey: string; uri: string; value: T }

export interface MachineRun {
  wakeup: Row<Wakeup>
  /** done: replied; waiting: asked the owner; pending: not finished yet. */
  status: 'done' | 'waiting' | 'pending'
  /** The conversation this run reviewed, when it came from one. */
  sourceThread?: { rkey: string; title: string }
  /** Memory blocks this run successfully created, updated, pinned or unpinned. */
  changes?: BlockChange[]
  /** Whether the Machine can edit memory (so empty `changes` reads as "No changes"). */
  tracksMemory?: boolean
  /** Short snippet of the run's closing reply. */
  note?: string
}

export interface MachineSummary extends Row<Machine> {
  runsToday: number
  last?: MachineRun
  /** What its runs cost the owner over the last 30 days, in dollars. */
  charged?: number
}

export interface ModelOption {
  value: string
  label: string
}

export interface MachinesView {
  agent: string
  handle: string
  machines: MachineSummary[]
  /** The agent's own model, for the "Agent's model" option. */
  agentModel: string
  models: ModelOption[]
  zone: string
  now: number
  /** Which template the new-Machine form starts from. Defaults to 'memory'. */
  start?: 'memory' | 'consolidator' | 'blank'
  /** Legacy alias for start: 'blank'. */
  blank?: boolean
  /** What New Machine starts from instead of a template, such as a Machine Home suggested. */
  template?: Partial<Machine>
  notice?: Notice
}

export interface MachineView {
  agent: string
  handle: string
  machine: MachineSummary
  runs: MachineRun[]
  agentModel: string
  models: ModelOption[]
  zone: string
  now: number
  /** The delete waits for a second click. */
  confirm?: boolean
  notice?: Notice
  /** The agent's other Machines, for "Inherits from" and the ones that inherit from this one. */
  family?: Row<Machine>[]
  /** The goals it inherits, root first, when it extends another Machine. */
  inheritedGoal?: string
  /** Why it can't run (its chain of Machines is broken), when it can't. */
  broken?: string
}

const CSS =
  '<style>' +
  '.sub-crumbs{margin:0;font-size:var(--t-xs);color:var(--muted)}.sub-crumbs a{color:inherit}.app-body>main h2.sub-title{margin:var(--s-1) 0 0;font-size:var(--d-sm)}' +
  '.m-head{margin-top:0;max-width:46rem}.m-head>div:first-child{min-width:0}' +
  '.k-row .k-tag{flex:none}' +
  // Recent runs: the time, then a line of what the run did, and the closing note under it.
  '.m-run{min-width:0}.m-line{margin:0;display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-1) var(--s-3)}.m-line .m-open{margin-left:auto}' +
  '@media(max-width:47.99rem){.k-log>li{grid-template-columns:6rem minmax(0,1fr)}}' +
  '.m-note{margin:var(--s-1) 0 0;color:var(--muted);line-height:1.45;overflow-wrap:anywhere}' +
  '.goal{margin:0;padding:var(--s-3) var(--s-2);border-top:var(--hairline) solid var(--hair);border-bottom:var(--hairline) solid var(--hair);white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-sm);line-height:1.55;max-width:46rem}' +
  // Starting points for a new Machine: whole chips that wrap.
  '.starts{display:flex;flex-wrap:wrap;gap:var(--s-2);margin:0 0 var(--s-3);font-size:var(--t-sm)}.starts a{text-decoration:none;padding:.2rem .7rem;border:var(--hairline) solid var(--line);border-radius:var(--r-pill);color:var(--muted);white-space:nowrap}' +
  '.starts a[aria-current]{border-color:var(--fg);color:var(--fg)}' +
  // The form: label and value rows, a field to each.
  '.m-form{max-width:46rem;margin:0}.m-form .k-kv>div{align-items:start}.m-form .k-kv dt{padding-top:.55rem}' +
  '.m-form dd>input:not([type=radio]):not([type=checkbox]),.m-form dd>textarea,.m-form dd>select{flex:1 1 100%;width:100%;min-width:0}' +
  '.m-form textarea{min-height:7rem;resize:vertical}' +
  '.m-form .m-choices{display:grid;gap:var(--s-2);width:100%;padding:.35rem 0}' +
  '.m-form .m-choices>label{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-1) var(--s-2);margin:0;font-size:var(--t-sm);color:var(--fg)}' +
  '.m-form input[type=radio],.m-form input[type=checkbox]{flex:none;width:auto;margin:0}' +
  '.m-form .inline{display:inline-flex;gap:var(--s-2);align-items:center;font-size:var(--t-sm)}.m-form input[type=number]{width:5rem}' +
  '.m-form .sub{display:flex;gap:var(--s-2);flex-wrap:wrap;align-items:center;padding-left:1.5rem}.m-form .sub>select,.m-form .sub>input{width:auto;flex:none;max-width:100%}.m-form .sub>input[type=number]{width:5rem}' +
  '.m-form .m-acts{margin:var(--s-4) 0 0}' +
  '.app-body>main a.k-quiet{color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em;font-size:var(--t-sm)}.app-body>main a.k-quiet:hover{color:var(--red)}' +
  '.k-danger .m-ask{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2) var(--s-4);font-size:var(--t-sm)}.k-danger .m-ask button.k-quiet{color:var(--red)}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const n = (x: number) => x.toLocaleString('en-US')
const base = (agent: string) => agentBase(agent)

/** When a Machine fires, in words. */
export function firesWhen(t: MachineTrigger | undefined, zone: string): string {
  if (!t) return TEMPLATE_WHEN
  if (t.type === 'recordWritten') return watchedWords(t)
  if (t.type === 'threadSettled') return `After a conversation goes quiet for ${n(t.quietMinutes)} minute${t.quietMinutes === 1 ? '' : 's'}`
  if (t.type === 'jobEnd') return 'When a job finishes'
  return t.intervalSeconds === undefined ? `Once, ${when(t.startsAt, zone)}` : `${cadence(t.intervalSeconds)} from ${when(t.startsAt, zone)}`
}

/** A model's name for people: its label when the owner can pick it, else the id without the provider. */
function modelName(m: Machine['model'], v: { agentModel: string; models: ModelOption[] }): string {
  if (!m) return v.agentModel
  const value = `${m.provider}/${m.id}`
  return v.models.find((o) => o.value === value)?.label ?? m.id
}

const machineHref = (b: string, rkey: string) => `${b}/machines/${encodeURIComponent(rkey)}`

const CHANGE_VERB: Record<BlockChange['action'], string> = { created: 'Created', updated: 'Updated', pinned: 'Pinned', unpinned: 'Unpinned' }
const CHANGE_ORDER: BlockChange['action'][] = ['created', 'updated', 'pinned', 'unpinned']

function renderChanges(r: MachineRun, agent: string): string {
  const changes = r.changes ?? []
  if (changes.length) {
    const groups: string[] = []
    for (const action of CHANGE_ORDER) {
      const labels = changes.filter((c) => c.action === action).map((c) => c.label)
      if (!labels.length) continue
      groups.push(`${CHANGE_VERB[action]} ${labels.map((l) => `<a href="${base(agent)}/memory#block-${encodeURIComponent(l)}">${esc(l)}</a>`).join(', ')}`)
    }
    return groups.join(' · ')
  }
  return r.status === 'done' && r.tracksMemory ? 'No changes' : ''
}

/** The datetime-local value for an instant, in the zone. */
function localValue(t: number, zone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/** An interval as a count and one of UNITS, the largest that divides it. */
function everyOf(seconds: number | undefined): { k: number; unit: string } {
  if (seconds === undefined) return { k: 1, unit: 'days' }
  for (const [unit, size] of Object.entries(UNITS).reverse()) if (seconds % size === 0) return { k: seconds / size, unit }
  return { k: Math.max(1, Math.round(seconds / 60)), unit: 'minutes' }
}

/** Label/value rows for a form: the label is a real <label> when it names one field. */
const fields = (rows: [string, string, string?][]) =>
  `<dl class="k-kv">${rows.map(([k, v, id]) => `<div><dt>${id ? `<label for="${id}">${esc(k)}</label>` : esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`

/** The fields of a Machine, new or to edit, as label/value rows. Posts to `action`. */
function machineForm(v: { agentModel: string; models: ModelOption[]; zone: string; now: number }, action: string, m: Partial<Machine>, submit: string): string {
  const own = m.trigger
  const t = own ?? MEMORY_MACHINE.trigger
  const keep = own?.type === 'recordWritten' ? own : undefined
  const none = !!m.createdAt && !own
  const may = mayOf(m)
  const model = m.model ? `${m.model.provider}/${m.model.id}` : ''
  const known = new Set(v.models.map((o) => o.value))
  const modelOptions =
    `<option value=""${model ? '' : ' selected'}>Your agent’s model (${esc(v.agentModel)})</option>` +
    (model && !known.has(model) ? `<option value="${esc(model)}" selected>${esc(m.model!.id)}</option>` : '') +
    v.models.map((o) => `<option value="${esc(o.value)}"${o.value === model ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
  const start = t.type === 'schedule' ? Date.parse(t.startsAt) : v.now + 3600000 - (v.now % 3600000)
  const every = everyOf(t.type === 'schedule' ? t.intervalSeconds : undefined)
  const repeats = t.type === 'schedule' && t.intervalSeconds !== undefined
  const zoneOptions = zones().map((z) => `<option${z === v.zone ? ' selected' : ''}>${esc(z)}</option>`).join('')
  const unitOptions = Object.keys(UNITS).map((u) => `<option${u === every.unit ? ' selected' : ''}>${u}</option>`).join('')
  const radio = (value: string, checked: boolean) => `<input type="radio" name="when" value="${value}"${checked ? ' checked' : ''}>`
  const box = (name: string, checked: boolean) => `<input type="checkbox" name="${name}"${checked ? ' checked' : ''}>`
  const whenRows =
    `<div class="m-choices" role="radiogroup" aria-label="When">` +
    (keep ? `<label>${radio('keep', true)}${esc(watchedWords(keep))}</label>` : '') +
    `<label>${radio('quiet', !none && !keep && t.type === 'threadSettled')}After a conversation goes quiet for <span class="inline"><input type="number" name="quiet" min="1" max="10080" value="${t.type === 'threadSettled' ? t.quietMinutes : DEFAULT_QUIET_MINUTES}" aria-label="Minutes"> minutes</span></label>` +
    `<label>${radio('schedule', !none && t.type === 'schedule')}On a schedule</label>` +
    `<div class="sub"><input type="datetime-local" name="at" value="${localValue(start, v.zone)}" aria-label="Starts">` +
    `<select name="zone" aria-label="Time zone">${zoneOptions}</select>` +
    `<select name="repeat" aria-label="Repeats"><option value="once"${repeats ? '' : ' selected'}>Once</option><option value="every"${repeats ? ' selected' : ''}>Every</option></select>` +
    `<input type="number" name="every" min="1" value="${every.k}" aria-label="How many"><select name="unit" aria-label="Unit">${unitOptions}</select></div>` +
    `<label>${radio('job', !none && t.type === 'jobEnd')}When a job finishes</label>` +
    `<label>${radio('none', none)}${TEMPLATE_WHEN}</label>` +
    `</div>`
  const mayRows =
    `<div class="m-choices">` +
    `<label>${box('editMemory', may.editMemory)}Edit memory</label>` +
    `<div class="sub"><label class="inline">${box('askMemory', may.askMemory)}Ask me first</label></div>` +
    `<label>${box('readRecords', may.readRecords)}Read what your agent can read</label>` +
    `<label>${box('searchWeb', may.searchWeb)}Search the web</label>` +
    `<label>${box('notify', may.notify)}Notify me</label>` +
    (may.other ? `<p class="k-note">This Machine also has rules set outside this page. Saving here replaces them.</p>` : '') +
    `</div>`
  return (
    `<form class="m-form" method="post" action="${action}">${hidden('action', 'save')}` +
    fields([
      ['Name', `<input id="m-name" name="name" required maxlength="200" value="${esc(m.name ?? '')}">`, 'm-name'],
      ['Goal', `<textarea id="m-goal" name="goal" required maxlength="8000">${esc(m.goal ?? '')}</textarea>`, 'm-goal'],
      ['When', whenRows],
      ['Model', `<select id="m-model" name="model">${modelOptions}</select>`, 'm-model'],
      ['May', mayRows],
      ['Daily limit', `<span class="inline"><input id="m-daily" type="number" name="dailyRuns" min="1" max="1000" value="${m.dailyRuns ?? DEFAULT_DAILY_RUNS}"> runs a day</span>`, 'm-daily'],
    ]) +
    `<p class="m-acts"><button class="k-primary">${esc(submit)}</button></p>` +
    `</form>`
  )
}

/** The Machine's switch: a one-button form that turns it on or off. */
function onOff(at: string, m: Row<Machine>): string {
  const on = m.value.enabled === true
  return (
    `<form method="post" action="${at}">${hidden('action', on ? 'off' : 'on')}${hidden('back', 'machine')}` +
    `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(m.value.name)} on"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  )
}

export function machinesPage(v: MachinesView): Page {
  const b = base(v.agent)
  const sorted = [...v.machines].sort((x, y) => Number(y.value.enabled === true) - Number(x.value.enabled === true) || y.rkey.localeCompare(x.rkey))
  // Each Machine sits under the one it inherits from, when that one is here too.
  const byUri = new Map<string, Row<Machine>>(sorted.map((m) => [m.uri, m]))
  const parentOf = (m: MachineSummary) => (m.value.extends && m.value.extends.uri !== m.uri && byUri.has(m.value.extends.uri) ? m.value.extends.uri : undefined)
  const drawn = new Set<string>()
  const ordered: MachineSummary[] = []
  const walk = (m: MachineSummary, depth = 0) => {
    drawn.add(m.uri)
    ordered.push(m)
    if (depth < 4) for (const c of sorted.filter((c) => parentOf(c) === m.uri && !drawn.has(c.uri))) walk(c, depth + 1)
  }
  for (const m of sorted.filter((m) => !parentOf(m))) walk(m)
  // Machines in a loop have no root; list them anyway so none goes missing.
  for (const m of sorted) if (!drawn.has(m.uri)) walk(m)

  const row = (m: MachineSummary) => {
    const parent = m.value.extends ? byUri.get(m.value.extends.uri) : undefined
    const sub = [
      ...(m.value.extends ? [parent ? `Inherits from ${parent.value.name}` : 'Inherits from a shared template'] : []),
      firesWhen(m.value.trigger, v.zone),
      ...(m.value.trigger ? [modelName(m.value.model, v)] : []),
    ].join(' · ')
    const broken = resolveMachine(m, sorted).error
    const state = broken ? tag('Broken', 'bad') : m.value.trigger && m.value.enabled !== true ? tag('Off') : m.last?.status === 'waiting' ? tag('Waiting on you') : ''
    const meta = m.last ? shortWhen(m.last.wakeup.value.createdAt, v.zone, v.now) : m.value.trigger ? 'No runs yet' : ''
    return (
      `<li id="m-${esc(m.rkey)}"><a class="k-row" href="${machineHref(b, m.rkey)}"><span class="k-main"><span class="k-title">${esc(m.value.name)}</span><span class="k-sub">${esc(sub)}</span></span>` +
      `${meta ? `<span class="k-meta">${esc(meta)}</span>` : ''}${state}${CHEVRON}</a></li>`
    )
  }

  const start = v.start ?? (v.blank ? 'blank' : 'memory')
  const template: Partial<Machine> = v.template ??
    (start === 'blank'
      ? { trigger: MEMORY_MACHINE.trigger, dailyRuns: DEFAULT_DAILY_RUNS }
      : start === 'consolidator'
        ? memoryConsolidator(v.now)
        : { ...MEMORY_MACHINE, dailyRuns: DEFAULT_DAILY_RUNS })
  const starts =
    `<p class="starts">` +
    `<a href="${b}/machines#new"${start === 'memory' ? ' aria-current="true"' : ''}>Memory</a>` +
    `<a href="${b}/machines?start=consolidator#new"${start === 'consolidator' ? ' aria-current="true"' : ''}>Memory consolidator</a>` +
    `<a href="${b}/machines?start=blank#new"${start === 'blank' ? ' aria-current="true"' : ''}>Blank</a>` +
    `</p>`
  return page(
    200,
    `Machines · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('machines') +
      notice(v.notice) +
      `<div id="list">` +
      section(
        'Machines',
        (ordered.length ? `<ul class="k-list">${ordered.map(row).join('')}</ul>` : `<p class="k-empty">None yet.</p>`) +
          `<p class="k-tip">Each run works in a thread of its own while you’re away.</p>`,
        `<a href="#new">New Machine</a>`,
      ) +
      `</div><div id="new">` +
      section('New Machine', starts + machineForm(v, `${b}/machines`, template, 'Add Machine')) +
      `</div>`,
    { path: `${b}/machines`, app: true },
  )
}

export function machinePage(v: MachineView): Page {
  const b = base(v.agent)
  const m = v.machine
  const at = machineHref(b, m.rkey)
  const family = v.family ?? []
  const parent = m.value.extends ? family.find((x) => x.uri === m.value.extends!.uri) : undefined
  const kids = family.filter((x) => x.value.extends?.uri === m.uri && x.uri !== m.uri)
  const link = (x: Row<Machine>) => `<a href="${machineHref(b, x.rkey)}">${esc(x.value.name)}</a>`

  const state = v.broken ? tag('Broken', 'bad') : ''
  const head =
    `<p class="sub-crumbs"><a href="${b}/machines">Machines</a> /</p>` +
    `<div class="k-head m-head"><div><h2 class="sub-title">${esc(m.value.name)}</h2><p>${esc(firesWhen(m.value.trigger, v.zone))} ${state}</p></div>` +
    (m.value.trigger ? `<div class="k-acts">${onOff(at, m)}</div>` : '') +
    `</div>`

  const about: [string, string][] = []
  if (m.value.trigger) about.push(['Runs', `<span>${n(m.runsToday)} of ${n(m.value.dailyRuns)} today</span>`])
  if (m.charged !== undefined) about.push(['Last 30 days', `<span>$${m.charged.toFixed(2)}</span>`])
  if (m.value.extends) about.push(['Inherits from', parent ? link(parent) : '<span>A shared template</span>'])
  if (kids.length) about.push(['Inherited by', `<span>${kids.map(link).join(', ')}</span>`])
  if (m.value.madeBy === 'agent') about.push(['Set up by', `<span>${esc(v.agent)}</span>`])

  const run = (r: MachineRun) => {
    const parts: string[] = []
    if (r.status !== 'done') parts.push(r.status === 'waiting' ? tag('Waiting on you') : '<span>Running</span>')
    if (r.sourceThread) parts.push(`<span>Reviewed <a href="${b}?thread=${encodeURIComponent(r.sourceThread.rkey)}">${esc(r.sourceThread.title)}</a></span>`)
    const changes = renderChanges(r, v.agent)
    if (changes) parts.push(`<span>${changes}</span>`)
    parts.push(`<a class="m-open" href="${b}?thread=${encodeURIComponent(r.wakeup.value.thread)}">Open</a>`)
    return (
      `<li><time datetime="${esc(r.wakeup.value.createdAt)}">${esc(shortWhen(r.wakeup.value.createdAt, v.zone, v.now))}</time>` +
      `<div class="m-run"><p class="m-line">${parts.join('')}</p>${r.note ? `<p class="m-note">${esc(r.note)}</p>` : ''}</div></li>`
    )
  }

  const danger = v.confirm
    ? `<div class="m-ask"><span>Delete ${esc(m.value.name)} for good?</span><form method="post" action="${at}">${hidden('action', 'delete')}<button class="k-quiet">Delete</button></form><a class="k-quiet" href="${at}">Keep</a></div>`
    : `<a class="k-quiet" href="${at}?delete=1#delete">Delete ${esc(m.value.name)}</a>`

  return page(
    200,
    `${m.value.name} · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('machines') +
      head +
      notice(v.broken ? { text: `${m.value.name} doesn't run: ${v.broken}.`, error: true } : undefined) +
      notice(v.notice) +
      (about.length
        ? section('Details', kv(about) + (kids.length ? `<p class="k-tip">Machines that inherit from ${esc(m.value.name)} get this goal first and may do only what ${esc(m.value.name)} allows.</p>` : ''))
        : '') +
      (v.inheritedGoal ? section('Inherited goal', `<p class="goal">${esc(v.inheritedGoal)}</p><p class="k-tip">Each run starts with this goal.</p>`) : '') +
      // A template never runs; it has no runs to list.
      (m.value.trigger || v.runs.length
        ? `<div id="runs">${section('Recent runs', v.runs.length ? `<ul class="k-log">${v.runs.map(run).join('')}</ul>` : `<p class="k-empty">None yet.</p>`)}</div>`
        : '') +
      `<div id="edit">${section('Settings', machineForm(v, at, m.value, 'Save'))}</div>` +
      `<div class="k-danger" id="delete">${danger}</div>`,
    { path: at, app: true },
  )
}
