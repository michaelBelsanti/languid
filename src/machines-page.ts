// An agent's Machines tab (`/agents/<name>/machines`): its Machines, each with when it fires, its
// last run and runs today, an on/off switch, and a form for a new one (from "Memory" or
// blank). A Machine's own page (`/agents/<name>/machines/<rkey>`) edits it and lists its recent
// runs, each linking to its thread. Plain forms, no script, like the schedules page before it.

import { DEFAULT_DAILY_RUNS, DEFAULT_QUIET_MINUTES, mayOf, MEMORY_MACHINE, memoryConsolidator, watchedWords, type BlockChange } from './machines.ts'
import type { Machine, MachineTrigger, Wakeup } from './records.ts'
import { cadence, UNITS, when, zones } from './schedules-page.ts'
import { agentBase, esc, page, type Page } from './web.ts'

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
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '.lede{font-size:1.05rem;color:var(--ink2);max-width:40rem;margin:0 0 .5rem}' +
  '.notice{border-left:2px solid var(--fg);padding:.25rem .75rem;margin:1.5rem 0}.notice.error{border-color:var(--red)}' +
  '.mc h2{margin-bottom:.25rem}' +
  '.rows{margin:1.5rem 0 0;padding:0;list-style:none;max-width:46rem}' +
  '.rows>li{display:flex;gap:.5rem 1rem;align-items:flex-start;padding:1.1rem 0;border-top:1px solid var(--hair);text-indent:0}.rows>li::before{content:none}' +
  '.rows .body{flex:1 1 auto;min-width:0}' +
  '.rows .name{font-size:1.02rem;margin:0}.rows .name a{color:var(--fg);text-decoration:none}.rows .name a:hover{text-decoration:underline}' +
  '.off .name a{color:var(--muted)}' +
  '.rows.kids{margin:.75rem 0 0;padding:0 0 0 1rem;border-left:1px solid var(--hair)}.rows.kids>li{padding:.75rem 0}.rows.kids>li:first-child{border-top:0;padding-top:.25rem}' +
  '#family .hint{font-size:.88rem;color:var(--muted);margin:.5rem 0 0;max-width:46rem}#family .goal{margin-top:.25rem}' +
  '.meta{display:flex;align-items:center;gap:.35rem 1rem;flex-wrap:wrap;margin:.35rem 0 0;font-size:.82rem;color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.tag{display:inline-block;font-size:.72rem;padding:0 .5rem;border:1px solid var(--line);border-radius:999px;color:var(--muted);white-space:nowrap}' +
  '.switch{margin:0;flex:none}.switch button{padding:.25rem .8rem;font-size:.82rem;line-height:1.3;min-width:3.5rem}' +
  '.switch button[aria-pressed=false]{background:transparent;color:var(--muted);border:1px solid var(--line)}' +
  '.acts{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;margin:.75rem 0 0}.acts form{margin:0}' +
  '.acts button,.acts .ghost{display:inline-flex;align-items:center;gap:.4rem;padding:.3rem .85rem;font-size:.85rem;line-height:1.3}' +
  '.acts .ghost{border:1px solid var(--muted);border-radius:999px;color:var(--fg);text-decoration:none}.acts .ghost:hover{border-color:var(--fg);background:var(--tint2)}' +
  '.acts .ask{font-size:.85rem;color:var(--fg)}' +
  '.acts .danger{border-color:var(--red);color:var(--red)}.acts .danger:hover{background:var(--red);color:var(--bg)}' +
  '.form{max-width:46rem;display:grid;gap:1rem;margin:.5rem 0 0}' +
  '.form label{display:grid;gap:.35rem;font-size:.88rem;color:var(--muted)}' +
  '.form textarea{min-height:7rem;resize:vertical}' +
  '.form .line{display:flex;gap:.75rem 1rem;flex-wrap:wrap;align-items:start}.form .line label{flex:1 1 12rem}' +
  '.form .inline{display:inline-flex;gap:.5rem;align-items:center}.form .inline input[type=number]{width:5rem}' +
  '.form fieldset{border:0;margin:0;padding:0;display:grid;gap:.5rem;font-size:.9rem}' +
  '.form fieldset legend{font-size:.88rem;color:var(--muted);padding:0;margin:0 0 .35rem}' +
  '.form fieldset>label{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem .6rem;color:var(--fg);font-size:.92rem}' +
  '.form input,.form select,.form textarea{min-width:0;max-width:100%}' +
  '.form input[type=radio],.form input[type=checkbox]{flex:none;width:auto;margin:0}' +
  '.form .sub{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;padding-left:1.4rem}' +
  '.form .sub>select,.form .sub>input{width:auto;flex:none}' +
  '.form .hint{font-size:.82rem;color:var(--muted);margin:0}' +
  '.starts{display:flex;flex-wrap:wrap;gap:.5rem;font-size:.9rem;margin:.25rem 0 0}.starts a{text-decoration:none;padding:.2rem .7rem;border:1px solid var(--line);border-radius:999px;color:var(--muted)}' +
  '.starts a[aria-current]{border-color:var(--fg);color:var(--fg)}' +
  '.none{color:var(--muted);font-size:.92rem;margin:.25rem 0 0}' +
  '.wk{margin:0;padding:0;list-style:none;max-width:46rem}' +
  '.wk li{display:grid;gap:.25rem;padding:.75rem 0;border-top:1px solid var(--hair);font-size:.9rem;text-indent:0}.wk li::before{content:none}' +
  '.wk-head{display:flex;gap:.25rem 1rem;flex-wrap:wrap;align-items:baseline}' +
  '.wk time{font-variant-numeric:tabular-nums;color:var(--fg);white-space:nowrap;flex:1 1 auto}' +
  '.wk-meta{display:flex;gap:.25rem .9rem;flex-wrap:wrap;font-size:.82rem;color:var(--muted)}' +
  '.wk-meta a{color:var(--fg)}' +
  '.wk-note{margin:0;font-size:.84rem;color:var(--ink2);line-height:1.45}' +
  '.goal{margin:.5rem 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.95rem;line-height:1.55;color:var(--ink2);max-width:46rem}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const n = (x: number) => x.toLocaleString('en-US')
const base = (agent: string) => agentBase(agent)

/** When a Machine fires, in words. */
export function firesWhen(t: MachineTrigger | undefined, zone: string): string {
  if (!t) return 'Only through the Machines that inherit from it'
  if (t.type === 'recordWritten') return watchedWords(t)
  if (t.type === 'threadSettled') return `After a conversation goes quiet for ${n(t.quietMinutes)} minute${t.quietMinutes === 1 ? '' : 's'}`
  if (t.type === 'jobEnd') return 'When a job finishes'
  return t.intervalSeconds === undefined ? `Once, ${when(t.startsAt, zone)}` : `${cadence(t.intervalSeconds)} from ${when(t.startsAt, zone)}`
}

/** "Inherits from <name>", linked when the parent is one of the agent's own Machines. */
function inherits(m: Row<Machine>, byUri: Map<string, Row<Machine>>, b: string): string {
  const e = m.value.extends
  if (!e) return ''
  const p = byUri.get(e.uri)
  return p ? `<span>Inherits from <a href="${b}/machines/${encodeURIComponent(p.rkey)}">${esc(p.value.name)}</a></span>` : '<span>Inherits from a shared template</span>'
}

/** Who set a Machine up, when it wasn't the owner. */
const madeBy = (m: Machine, agent: string) => (m.madeBy === 'agent' ? `<span>Set up by ${esc(agent)}</span>` : '')

const runStatus = (r: MachineRun) => (r.status === 'done' ? 'Done' : r.status === 'waiting' ? 'Waiting on you' : 'Running')

const CHANGE_VERB: Record<BlockChange['action'], string> = { created: 'Created', updated: 'Updated', pinned: 'Pinned', unpinned: 'Unpinned' }
const CHANGE_ORDER: BlockChange['action'][] = ['created', 'updated', 'pinned', 'unpinned']

function renderChanges(r: MachineRun, agent?: string): string {
  const changes = r.changes ?? []
  if (changes.length) {
    const groups: string[] = []
    for (const action of CHANGE_ORDER) {
      const labels = changes.filter((c) => c.action === action).map((c) => c.label)
      if (!labels.length) continue
      const items = labels.map((l) => (agent ? `<a href="${base(agent)}/memory#block-${encodeURIComponent(l)}">${esc(l)}</a>` : esc(l))).join(', ')
      groups.push(`${CHANGE_VERB[action]} ${items}`)
    }
    return groups.join(' · ')
  }
  return r.status === 'done' && r.tracksMemory ? 'No changes' : ''
}

function lastRun(m: MachineSummary, zone: string, agent: string): string {
  if (!m.last) return '<span>No runs yet</span>'
  const changes = m.last.status === 'done' ? renderChanges(m.last) : ''
  return (
    `<span>Last run <a href="${base(agent)}?thread=${encodeURIComponent(m.last.wakeup.value.thread)}">${esc(when(m.last.wakeup.value.createdAt, zone))}</a></span>` +
    (m.last.status === 'done' ? (changes ? `<span>${changes}</span>` : '') : `<span class="tag">${runStatus(m.last)}</span>`)
  )
}

function onOff(agent: string, m: Row<Machine>, back: string): string {
  const on = m.value.enabled === true
  return (
    `<form class="switch" method="post" action="${base(agent)}/machines/${encodeURIComponent(m.rkey)}">${hidden('action', on ? 'off' : 'on')}${hidden('back', back)}` +
    `<button aria-pressed="${on}" title="${on ? 'Turn off' : 'Turn on'}">${on ? 'On' : 'Off'}</button></form>`
  )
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

/** The fields of a Machine, new or to edit. Posts to `action`. */
function machineForm(v: { agent: string; agentModel: string; models: ModelOption[]; zone: string; now: number }, action: string, m: Partial<Machine>, submit: string): string {
  const own = m.trigger
  const t = own ?? MEMORY_MACHINE.trigger
  const keep = own?.type === 'recordWritten' ? own : undefined
  const none = !!m.createdAt && !own
  const may = mayOf(m)
  const model = m.model ? `${m.model.provider}/${m.model.id}` : ''
  const known = new Set(v.models.map((o) => o.value))
  const modelOptions =
    `<option value=""${model ? '' : ' selected'}>Agent's model (${esc(v.agentModel)})</option>` +
    (model && !known.has(model) ? `<option value="${esc(model)}" selected>${esc(model)}</option>` : '') +
    v.models.map((o) => `<option value="${esc(o.value)}"${o.value === model ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
  const start = t.type === 'schedule' ? Date.parse(t.startsAt) : v.now + 3600000 - (v.now % 3600000)
  const every = everyOf(t.type === 'schedule' ? t.intervalSeconds : undefined)
  const repeats = t.type === 'schedule' && t.intervalSeconds !== undefined
  const zoneOptions = zones().map((z) => `<option${z === v.zone ? ' selected' : ''}>${esc(z)}</option>`).join('')
  const unitOptions = Object.keys(UNITS).map((u) => `<option${u === every.unit ? ' selected' : ''}>${u}</option>`).join('')
  const radio = (value: string, checked: boolean) => `<input type="radio" name="when" value="${value}"${checked ? ' checked' : ''}>`
  const box = (name: string, checked: boolean) => `<input type="checkbox" name="${name}"${checked ? ' checked' : ''}>`
  return (
    `<form class="form" method="post" action="${action}">${hidden('action', 'save')}` +
    `<label>Name<input name="name" required maxlength="200" value="${esc(m.name ?? '')}"></label>` +
    `<label>Goal<textarea name="goal" required maxlength="8000">${esc(m.goal ?? '')}</textarea></label>` +
    `<fieldset><legend>When</legend>` +
    (keep ? `<label>${radio('keep', true)}${esc(watchedWords(keep))}</label>` : '') +
    `<label>${radio('quiet', !none && !keep && t.type === 'threadSettled')}After a conversation goes quiet for <span class="inline"><input type="number" name="quiet" min="1" max="10080" value="${t.type === 'threadSettled' ? t.quietMinutes : DEFAULT_QUIET_MINUTES}" aria-label="Minutes"> minutes</span></label>` +
    `<label>${radio('schedule', !none && t.type === 'schedule')}On a schedule</label>` +
    `<div class="sub"><input type="datetime-local" name="at" value="${localValue(start, v.zone)}" aria-label="Starts">` +
    `<select name="zone" aria-label="Time zone">${zoneOptions}</select>` +
    `<select name="repeat" aria-label="Repeats"><option value="once"${repeats ? '' : ' selected'}>Once</option><option value="every"${repeats ? ' selected' : ''}>Every</option></select>` +
    `<input type="number" name="every" min="1" value="${every.k}" aria-label="How many" style="width:5rem"><select name="unit" aria-label="Unit">${unitOptions}</select></div>` +
    `<label>${radio('job', !none && t.type === 'jobEnd')}When a job finishes</label>` +
    `<label>${radio('none', none)}Only through the Machines that inherit from it</label>` +
    `</fieldset>` +
    `<label>Model<select name="model">${modelOptions}</select></label>` +
    `<fieldset><legend>May</legend>` +
    `<label>${box('editMemory', may.editMemory)}Edit memory</label>` +
    `<div class="sub"><label style="display:inline-flex;gap:.4rem;align-items:center;color:var(--fg)">${box('askMemory', may.askMemory)}Ask me first</label></div>` +
    `<label>${box('readRecords', may.readRecords)}Read records</label>` +
    `<label>${box('searchWeb', may.searchWeb)}Search the web</label>` +
    `<label>${box('notify', may.notify)}Notify me</label>` +
    (may.other ? `<p class="hint">It also has rules set over XRPC; saving here replaces them.</p>` : '') +
    `</fieldset>` +
    `<label>Daily limit<span class="inline"><input type="number" name="dailyRuns" min="1" max="1000" value="${m.dailyRuns ?? DEFAULT_DAILY_RUNS}"> runs a day</span></label>` +
    `<p class="acts" style="margin:0"><button>${esc(submit)}</button></p>` +
    `</form>`
  )
}

/** On a Machine's page: what it inherits, whether that chain is broken, and the Machines that inherit from it. */
function familyHtml(v: MachineView, b: string): string {
  const kids = (v.family ?? []).filter((x) => x.value.extends?.uri === v.machine.uri && x.uri !== v.machine.uri)
  const link = (x: Row<Machine>) => `<a href="${b}/machines/${encodeURIComponent(x.rkey)}">${esc(x.value.name)}</a>`
  const parts: string[] = []
  if (v.broken) parts.push(`<p class="notice error" role="alert">This Machine doesn't run: ${esc(v.broken)}.</p>`)
  if (v.inheritedGoal) parts.push(`<p class="hint">Each run starts with the goal it inherits:</p><p class="goal">${esc(v.inheritedGoal)}</p>`)
  if (kids.length) parts.push(`<p class="hint">Inherited by ${kids.map(link).join(', ')}. Each gets this goal first, and may do only what this Machine allows.</p>`)
  return parts.length ? `<section class="mc" id="family">${parts.join('')}</section>` : ''
}

const noticeHtml = (notice?: Notice) => (notice ? `<p class="notice${notice.error ? ' error' : ''}" role="${notice.error ? 'alert' : 'status'}">${esc(notice.text)}</p>` : '')
const footer = (agent: string) => {
  const b = base(agent)
  return `<p style="margin-top:3rem"><a href="${b}">Back to the chat</a> · <a href="${b}/settings">Settings</a> · <a href="${b}/memory">Memory</a> · <a href="${b}/records">Records</a> · <a href="${b}/standards">Standards</a></p>`
}

export function machinesPage(v: MachinesView): Page {
  const b = base(v.agent)
  const sorted = [...v.machines].sort((x, y) => Number(y.value.enabled === true) - Number(x.value.enabled === true) || y.rkey.localeCompare(x.rkey))
  // A family tree: each Machine under the one it inherits from, when that one is here too.
  const byUri = new Map<string, Row<Machine>>(sorted.map((m) => [m.uri, m]))
  const parentOf = (m: MachineSummary) => (m.value.extends && m.value.extends.uri !== m.uri && byUri.has(m.value.extends.uri) ? m.value.extends.uri : undefined)
  const drawn = new Set<string>()
  const row = (m: MachineSummary, depth = 0): string => {
    drawn.add(m.uri)
    const kids = depth < 4 ? sorted.filter((c) => parentOf(c) === m.uri && !drawn.has(c.uri)) : []
    return (
      `<li id="m-${esc(m.rkey)}"${m.value.enabled === true || !m.value.trigger ? '' : ' class="off"'}><div class="body">` +
      `<p class="name"><a href="${b}/machines/${encodeURIComponent(m.rkey)}">${esc(m.value.name)}</a></p>` +
      `<p class="meta"><span>${esc(firesWhen(m.value.trigger, v.zone))}</span>${inherits(m, byUri, b)}${m.value.trigger ? `${lastRun(m, v.zone, v.agent)}<span>${n(m.runsToday)} of ${n(m.value.dailyRuns)} today</span>` : ''}${madeBy(m.value, v.agent)}</p>` +
      (kids.length ? `<ul class="rows kids">${kids.map((c) => row(c, depth + 1)).join('')}</ul>` : '') +
      `</div>${m.value.trigger ? onOff(v.agent, m, 'list') : ''}</li>`
    )
  }
  const listed = sorted.filter((m) => !parentOf(m)).map((m) => row(m)).join('')
  // Machines in a loop have no root; draw them flat so none goes missing.
  const loose = sorted.filter((m) => !drawn.has(m.uri)).map((m) => row(m)).join('')
  const start = v.start ?? (v.blank ? 'blank' : 'memory')
  const template: Partial<Machine> =
    start === 'blank'
      ? { trigger: MEMORY_MACHINE.trigger, dailyRuns: DEFAULT_DAILY_RUNS }
      : start === 'consolidator'
        ? memoryConsolidator(v.now)
        : { ...MEMORY_MACHINE, dailyRuns: DEFAULT_DAILY_RUNS }
  return page(
    200,
    `Machines · ${v.handle} · Languid`,
    CSS +
      `<p class="crumbs"><a href="${b}">${esc(v.handle)}</a> /</p>` +
      `<h1>Machines</h1>` +
      `<p class="lede">Background work ${esc(v.agent)} does on their own, each run in a thread of its own. ${esc(v.agent)} can set one up too when you ask, after you approve.</p>` +
      noticeHtml(v.notice) +
      `<section class="mc" id="list">` +
      (sorted.length ? `<ul class="rows">${listed}${loose}</ul>` : `<p class="none">None yet.</p>`) +
      `</section>` +
      `<section class="mc" id="new"><h2>New Machine</h2>` +
      `<p class="starts">` +
      `<a href="${b}/machines#new"${start === 'memory' ? ' aria-current="true"' : ''}>Memory</a>` +
      `<a href="${b}/machines?start=consolidator#new"${start === 'consolidator' ? ' aria-current="true"' : ''}>Memory consolidator</a>` +
      `<a href="${b}/machines?start=blank#new"${start === 'blank' ? ' aria-current="true"' : ''}>Blank</a>` +
      `</p>` +
      machineForm(v, `${b}/machines`, template, 'Add Machine') +
      `</section>` +
      footer(v.agent),
    { path: `${b}/machines`, app: true },
  )
}

export function machinePage(v: MachineView): Page {
  const b = base(v.agent)
  const m = v.machine
  const at = `${b}/machines/${encodeURIComponent(m.rkey)}`
  const run = (r: MachineRun) => {
    const meta: string[] = []
    if (r.sourceThread) meta.push(`<span>Reviewed <a href="${b}?thread=${encodeURIComponent(r.sourceThread.rkey)}">${esc(r.sourceThread.title)}</a></span>`)
    const changes = renderChanges(r, v.agent)
    if (changes) meta.push(`<span>${changes}</span>`)
    return (
      `<li><div class="wk-head"><time datetime="${esc(r.wakeup.value.createdAt)}">${esc(when(r.wakeup.value.createdAt, v.zone))}</time>` +
      (r.status === 'done' ? '' : `<span class="tag">${runStatus(r)}</span>`) +
      `<a href="${b}?thread=${encodeURIComponent(r.wakeup.value.thread)}">Open</a></div>` +
      (meta.length ? `<div class="wk-meta">${meta.join('')}</div>` : '') +
      (r.note ? `<p class="wk-note">${esc(r.note)}</p>` : '') +
      `</li>`
    )
  }
  return page(
    200,
    `${m.value.name} · Machines · ${v.handle} · Languid`,
    CSS +
      `<p class="crumbs"><a href="${b}">${esc(v.handle)}</a> / <a href="${b}/machines">Machines</a> /</p>` +
      `<h1>${esc(m.value.name)}</h1>` +
      `<p class="meta"><span>${esc(firesWhen(m.value.trigger, v.zone))}</span>${inherits(m, new Map((v.family ?? []).map((x) => [x.uri, x])), b)}${m.value.trigger ? `<span>${n(m.runsToday)} of ${n(m.value.dailyRuns)} today</span>` : ''}${madeBy(m.value, v.agent)}` +
      (m.charged !== undefined ? `<span>$${m.charged.toFixed(2)} in 30 days</span>` : '') +
      `${m.value.trigger ? onOff(v.agent, m, 'machine') : ''}</p>` +
      familyHtml(v, b) +
      noticeHtml(v.notice) +
      // A template never runs; it has no runs to list.
      (m.value.trigger || v.runs.length
        ? `<section class="mc" id="runs"><h2>Recent runs</h2>` +
          (v.runs.length ? `<ul class="wk">${v.runs.map(run).join('')}</ul>` : `<p class="none">None yet.</p>`) +
          `</section>`
        : '') +
      `<section class="mc" id="edit"><h2>Edit</h2>${machineForm(v, at, m.value, 'Save')}</section>` +
      `<section class="mc" id="delete"><div class="acts">` +
      (v.confirm
        ? `<span class="ask">Delete ${esc(m.value.name)} for good?</span><form method="post" action="${at}">${hidden('action', 'delete')}<button class="danger">Delete</button></form><a class="ghost" href="${at}">Keep</a>`
        : `<a class="ghost" href="${at}?delete=1#delete">Delete</a>`) +
      `</div></section>` +
      footer(v.agent),
    { path: at, app: true },
  )
}
