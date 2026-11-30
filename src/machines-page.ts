// An agent's Machines tab (`/agents/<name>/machines`): a row per Machine (name, when it fires and
// its model, its next or last run or "Off", an on/off switch, a tag when it's broken) and a form for
// a new one (from "Memory", "Memory consolidator" or blank). A Machine's own page (`/agents/<name>/machines/<rkey>`) has its
// switch, details, recent runs (each linking to its thread), its settings, and delete last.
// Built on the page kit (src/ui-kit.ts). Plain forms, no script.

import { DEFAULT_DAILY_RUNS, DEFAULT_QUIET_MINUTES, improvementTemplate, stopsOnDelete, mayOf, MEMORY_MACHINE, memoryConsolidator, resolveMachine, TEMPLATE_WHEN, watchedWords, type BlockChange } from './machines.ts'
import type { Machine, MachineTrigger, Wakeup } from './records.ts'
import { canonicalModelId } from './model-aliases.ts'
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
  /** How many of its runs wait on the owner's answer in the Inbox. */
  waiting?: number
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
  /** The zone came from the owner (a cookie), not the UTC fallback. */
  zoneKnown?: boolean
  now: number
  /** Which template the new-Machine form starts from. Defaults to 'memory'. */
  start?: 'memory' | 'consolidator' | 'case-writer' | 'fixer' | 'gatekeeper' | 'model-scout' | 'blank'
  /** Legacy alias for start: 'blank'. */
  blank?: boolean
  /** What New Machine starts from instead of a template, such as a Machine Home suggested. */
  template?: Partial<Machine>
  /** Show New Machine (its own page) instead of the list. */
  creating?: boolean
  notice?: Notice
  /** Why the form didn't save, shown beside its button; `template` then holds what the owner typed. */
  formError?: string
}

export interface MachineView {
  agent: string
  handle: string
  machine: MachineSummary
  runs: MachineRun[]
  agentModel: string
  models: ModelOption[]
  zone: string
  zoneKnown?: boolean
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
  /** What the owner typed into Settings when it didn't save, and why. */
  draft?: Partial<Machine>
  formError?: string
}

const CSS =
  '<style>' +
  '.sub-crumbs{margin:0;font-size:var(--t-xs);color:var(--muted)}.sub-crumbs a{color:inherit}.app-body>main h2.sub-title{margin:var(--s-1) 0 0;font-size:var(--d-sm)}' +
  '.m-head{margin-top:0;max-width:46rem}.m-head>div:first-child{min-width:0}' +
  '.k-row .k-tag{flex:none}' +
  // A Machine row: its name's link covers the row; the switch is above it. Off rows are muted.
  '.m-row{position:relative}.m-row:hover{background:var(--tint)}' +
  '.m-row a.m-open-row{color:inherit;text-decoration:none}.m-row a.m-open-row::after{content:"";position:absolute;inset:0}' +
  '.m-row a.m-open-row:focus-visible{outline:none}.m-row:has(a.m-open-row:focus-visible){outline:1.5px solid var(--fg);outline-offset:-1.5px}' +
  '.m-row .m-sw{position:relative;z-index:1;flex:none;display:flex;margin:0}.m-row .m-sw-gap{flex:none;width:2.25rem}' +
  '.m-off a.m-open-row{color:var(--muted)}' +
  // A Machine that inherits sits under its parent, indented, with an elbow from the parent's line;
  // the line runs on past it to the next sibling, and stops at the last one.
  '.m-kid>.m-row{padding-left:calc(var(--s-2) + var(--d) * 1.75rem)}' +
  '.m-kid>.m-row::before{content:"";position:absolute;left:calc(var(--s-2) + (var(--d) - 1) * 1.75rem + .55rem);top:calc(-1 * var(--hairline));bottom:calc(-1 * var(--hairline));border-left:var(--hairline) solid var(--line)}' +
  '.m-kid.m-last>.m-row::before{bottom:50%}' +
  '.m-kid>.m-row::after{content:"";position:absolute;left:calc(var(--s-2) + (var(--d) - 1) * 1.75rem + .55rem);top:50%;width:.8rem;border-top:var(--hairline) solid var(--line)}' +
  // A switch that couldn't save says so beside it, briefly (FORMS_JS).
  '.m-sw-err{flex:none;font-size:var(--t-sm);color:var(--red)}' +
  // On a phone the name wraps instead of being cut short beside the next run and switch.
  // On a phone the name and what it does get the row's width: when it runs next and any tag go on a
  // line under them, and the switch and chevron sit at the right of both lines.
  '@media(max-width:47.99rem){.m-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;column-gap:var(--s-2);row-gap:var(--s-1)}' +
  '.m-row>.k-main{grid-column:1/3;grid-row:1}.m-row .k-title,.m-row .k-sub{white-space:normal;overflow-wrap:anywhere}' +
  '.m-row>.k-meta{grid-column:1;grid-row:2}.m-row>.k-tag{grid-column:2;grid-row:2;justify-self:start}' +
  '.m-row>:is(.m-sw,.m-sw-gap){grid-column:3;grid-row:1/3}.m-row>.k-chev{grid-column:4;grid-row:1/3}.m-row>.m-sw-err{grid-column:1/3;grid-row:3}' +
  '.m-row>.k-meta:empty{display:none}}' +
  // Recent runs: the time, then a line of what the run did, and the closing note under it.
  '.m-run{min-width:0}.m-line{margin:0;display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-1) var(--s-3)}.m-line .m-open{margin-left:auto}' +
  '.k-log time{white-space:nowrap}@media(max-width:47.99rem){.k-log>li{grid-template-columns:7.25rem minmax(0,1fr)}}' +
  // A problem with the form, beside its button.
  '.m-form .m-err{margin:var(--s-4) 0 0;color:var(--red);font-size:var(--t-sm)}' +
  '.m-note{margin:var(--s-1) 0 0;color:var(--muted);line-height:1.45;overflow-wrap:anywhere}' +
  '.goal{margin:0;padding:var(--s-3) var(--s-2);border-top:var(--hairline) solid var(--hair);border-bottom:var(--hairline) solid var(--hair);white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-sm);line-height:1.55;max-width:46rem}' +
  // Starting points for a new Machine: small option chips, the chosen one in ink.
  '.m-new-head{margin:0 0 var(--s-3)}.app-body>main .m-new-head h2{margin:0;font-size:var(--d-sm)}.m-new-head p{margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  '.starts{display:flex;flex-wrap:wrap;gap:var(--s-2);margin:0 0 var(--s-4);font-size:var(--t-sm)}' +
  '.starts a{display:inline-flex;align-items:center;gap:var(--s-1);height:var(--control-sm);padding:0 var(--s-3);text-decoration:none;border:var(--hairline) solid var(--line);border-radius:var(--r-pill);color:var(--muted);white-space:nowrap}.starts a:hover{border-color:var(--fg);color:var(--fg)}' +
  '.m-about{margin:calc(-1 * var(--s-2)) 0 var(--s-4);font-size:var(--t-sm);color:var(--muted);max-width:46rem}' +
  '.starts a[aria-current]{border-color:var(--fg);color:var(--fg);background:var(--tint2)}.starts a[aria-current]::before{content:"";width:.4rem;height:.4rem;border-radius:50%;background:currentColor}' +
  // The form: label and value rows, a field to each.
  '.m-form{max-width:46rem;margin:0}.m-form .k-kv>div{align-items:start}.m-form .k-kv dt{padding-top:.6rem}' +
  '.m-form input#m-name{width:100%;max-width:28rem}.m-form select#m-model{width:auto;max-width:100%}' +
  '.app-body>main .m-form textarea{width:100%;min-height:8rem;resize:vertical;border-radius:var(--r-block)}' +
  '.m-form input[type=radio],.m-form input[type=checkbox]{flex:none;margin:0}' +
  '.app-body>main .m-form input[type=number]{width:4.5rem;flex:none}' +
  // When and Can: a list of options, each a row; sub-options and the chosen trigger's controls indent under it.
  '.m-form .m-choices{display:grid;gap:var(--s-1);width:100%;padding:.4rem 0}' +
  '.m-form .m-opt>label{display:flex;align-items:center;gap:var(--s-2);min-height:1.9rem;margin:0;font-size:var(--t-sm);color:var(--fg);cursor:pointer}' +
  '.m-form .m-sub{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:var(--s-1) 0 var(--s-2);padding-left:1.5rem;font-size:var(--t-sm);color:var(--muted)}' +
  '.m-form .m-sub>:is(select,input){flex:none;max-width:100%}.m-form .m-sub>label{display:flex;align-items:center;gap:var(--s-2);margin:0;color:var(--fg);cursor:pointer}' +
  '.app-body>main .m-form .m-sub select{min-width:0}.app-body>main .m-form .m-sub select[name=repeat]{width:6.5rem}.app-body>main .m-form .m-sub select[name=unit]{width:7.5rem}.app-body>main .m-form .m-sub select[name=zone]{width:16rem;max-width:100%}' +
  '.m-form .m-when .m-opt:not(:has(>label>input:checked))>.m-sub{display:none}' +
  '.m-form .m-sub:has(select[name=repeat] option[value=once]:checked)>.m-every{display:none}' +
  '.m-form .inline{display:inline-flex;gap:var(--s-2);align-items:center;font-size:var(--t-sm)}' +
  '.m-form .m-acts{margin:var(--s-5) 0 0}' +
  '@media(max-width:47.99rem){.m-form .m-sub{padding-left:1.5rem}.m-form .m-sub select[name=zone]{max-width:100%}.m-form input[type=datetime-local]{flex:1 1 12rem}}' +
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

/** A zone's name for people: "Los Angeles (GMT-8)". The value stays the IANA name. */
let zoneNames: { day: string; names: Map<string, string> } | undefined
export function zoneName(z: string, now = Date.now()): string {
  const day = new Date(now).toISOString().slice(0, 10)
  if (zoneNames?.day !== day) zoneNames = { day, names: new Map() }
  const had = zoneNames.names.get(z)
  if (had) return had
  let off = ''
  try {
    off = new Intl.DateTimeFormat('en-US', { timeZone: z, timeZoneName: 'shortOffset' }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value ?? ''
  } catch {}
  const parts = z.split('/').map((p) => p.replace(/_/g, ' '))
  const place = parts[parts.length - 1]
  const name = z === 'UTC' ? 'UTC' : off && off !== 'GMT' ? `${place} (${off})` : `${place} (GMT)`
  zoneNames.names.set(z, name)
  return name
}

/** The fields of a Machine, new or to edit, as label/value rows. Posts to `action`. */
function machineForm(v: { agentModel: string; models: ModelOption[]; zone: string; zoneKnown?: boolean; now: number }, action: string, m: Partial<Machine>, submit: string, error?: string): string {
  const own = m.trigger
  const t = own ?? MEMORY_MACHINE.trigger
  const keep = own?.type === 'recordWritten' ? own : undefined
  const none = !!m.createdAt && !own
  const may = mayOf(m)
  // A Machine saved with an old id (model-aliases.ts) shows, and saves again, as the id it is now.
  const model = m.model ? canonicalModelId(`${m.model.provider}/${m.model.id}`) : ''
  const known = new Set(v.models.map((o) => o.value))
  const modelOptions =
    `<option value=""${model ? '' : ' selected'}>Your agent’s model (${esc(v.agentModel)})</option>` +
    (model && !known.has(model) ? `<option value="${esc(model)}" selected>${esc(model.slice(model.indexOf('/') + 1))}</option>` : '') +
    v.models.map((o) => `<option value="${esc(o.value)}"${o.value === model ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
  const scheduled = t.type === 'schedule'
  const start = scheduled ? Date.parse(t.startsAt) : v.now + 3600000 - (v.now % 3600000)
  const every = everyOf(scheduled ? t.intervalSeconds : undefined)
  const repeats = !scheduled || t.intervalSeconds !== undefined
  // With no zone saved, the browser's own zone replaces UTC (forms.js), and an unsaved start moves to its next hour.
  const guess = !v.zoneKnown && !(m.createdAt && scheduled)
  const zoneOptions = zones().map((z) => `<option value="${esc(z)}"${z === v.zone ? ' selected' : ''}>${esc(zoneName(z, v.now))}</option>`).join('')
  const unitOptions = Object.keys(UNITS).map((u) => `<option${u === every.unit ? ' selected' : ''}>${u}</option>`).join('')
  const radio = (value: string, checked: boolean) => `<input type="radio" name="when" value="${value}"${checked ? ' checked' : ''}>`
  const box = (name: string, checked: boolean) => `<input type="checkbox" name="${name}"${checked ? ' checked' : ''}>`
  const opt = (label: string, sub = '') => `<div class="m-opt"><label>${label}</label>${sub}</div>`
  const whenRows =
    `<div class="m-choices m-when" role="radiogroup" aria-label="When">` +
    (keep
      ? opt(
          `${radio('keep', true)}${esc(watchedWords(keep))}`,
          hidden('recordCollection', keep.collection) + (keep.match ? hidden('recordMatch', JSON.stringify(keep.match)) : ''),
        )
      : '') +
    opt(
      `${radio('quiet', !none && !keep && t.type === 'threadSettled')}After a conversation goes quiet`,
      `<div class="m-sub">for <input type="number" name="quiet" min="1" max="10080" value="${t.type === 'threadSettled' ? t.quietMinutes : DEFAULT_QUIET_MINUTES}" aria-label="Minutes"> minutes</div>`,
    ) +
    opt(
      `${radio('schedule', !none && scheduled)}On a schedule`,
      `<div class="m-sub">` +
        `<select name="repeat" aria-label="Repeats"><option value="every"${repeats ? ' selected' : ''}>Every</option><option value="once"${repeats ? '' : ' selected'}>Once</option></select>` +
        `<input class="m-every" type="number" name="every" min="1" value="${every.k}" aria-label="How many"><select class="m-every" name="unit" aria-label="Unit">${unitOptions}</select>` +
        `<span>starting</span><input type="datetime-local" name="at" value="${localValue(start, v.zone)}" aria-label="Starts"${guess ? ' data-next-hour' : ''}>` +
        `<select name="zone" aria-label="Time zone"${guess ? ' data-zone-guess' : ''}>${zoneOptions}</select>` +
        `</div>`,
    ) +
    opt(`${radio('job', !none && t.type === 'jobEnd')}When a job finishes`) +
    opt(`${radio('none', none)}${TEMPLATE_WHEN}`) +
    `</div>`
  const canRows =
    `<div class="m-choices">` +
    opt(`${box('editMemory', may.editMemory)}Edit memory`, `<div class="m-sub"><label>${box('askMemory', may.askMemory)}Ask me first</label></div>`) +
    opt(`${box('readRecords', may.readRecords)}Read what your agent can read`) +
    opt(`${box('searchWeb', may.searchWeb)}Search the web`) +
    opt(`${box('notify', may.notify)}Notify me`) +
    opt(`${box('runEvals', may.runEvals)}Run and write Standards (tests of how your agent behaves)`) +
    opt(`${box('proposeChanges', may.proposeChanges)}Propose verified changes (asks you first)`) +
    (may.other ? `<p class="k-note">This Machine also has rules set outside this page. Saving here replaces them.</p>` : '') +
    `</div>`
  return (
    `<form class="m-form" method="post" action="${action}">${hidden('action', 'save')}` +
    fields([
      ['Name', `<input id="m-name" name="name" required maxlength="200" value="${esc(m.name ?? '')}">`, 'm-name'],
      ['Goal', `<textarea id="m-goal" name="goal" required maxlength="8000">${esc(m.goal ?? '')}</textarea>`, 'm-goal'],
      ['When', whenRows],
      ['Model', `<select id="m-model" name="model">${modelOptions}</select>`, 'm-model'],
      ['Can', canRows],
      ['Daily limit', `<span class="inline"><input id="m-daily" type="number" name="dailyRuns" min="1" max="1000" value="${m.dailyRuns ?? DEFAULT_DAILY_RUNS}"> runs a day</span>`, 'm-daily'],
    ]) +
    (error ? `<p class="m-err">${esc(error)}</p>` : '') +
    `<p class="m-acts"><button class="k-primary">${esc(submit)}</button></p>` +
    `</form>`
  )
}

/** A schedule Machine's next run, as a time, when it has one. */
export function nextScheduledRun(t: MachineTrigger | undefined, now: number): number | undefined {
  if (t?.type !== 'schedule') return undefined
  const start = Date.parse(t.startsAt)
  if (t.intervalSeconds && start <= now) {
    const step = t.intervalSeconds * 1000
    return start + Math.ceil((now - start) / step) * step
  }
  return start > now ? start : undefined
}

/** A short time in the owner's zone, saying UTC when no zone is known yet. */
export function listWhen(t: string | number, zone: string, zoneKnown: boolean | undefined, now: number): string {
  return `${shortWhen(new Date(t).toISOString(), zone, now)}${zoneKnown || zone !== 'UTC' ? '' : ' UTC'}`
}

/**
 * The switch's form. With scripts (FORMS_JS), it saves in the background and the page doesn't
 * reload; without them it's a plain form post. data-name labels it again after a flip.
 */
const switchForm = (at: string, m: Row<Machine>, extra: string, cls = '') =>
  `<form${cls ? ` class="${cls}"` : ''} method="post" action="${at}" data-switch data-no-busy data-name="${esc(m.value.name)}">${hidden('action', m.value.enabled === true ? 'off' : 'on')}${extra}`

/** The Machine's switch: a one-button form that turns it on or off. */
function onOff(at: string, m: Row<Machine>): string {
  const on = m.value.enabled === true
  return (
    switchForm(at, m, hidden('back', 'machine')) +
    `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(m.value.name)} on"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  )
}

/** A list row's switch: the track alone, since the row says "Off" or when it runs next. */
function rowSwitch(at: string, m: Row<Machine>): string {
  const on = m.value.enabled === true
  const what = `${on ? 'Turn off' : 'Turn on'} ${m.value.name}`
  return (
    switchForm(at, m, '', 'm-sw') +
    `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(what)}" title="${esc(what)}"><span class="track" aria-hidden="true"></span></button></form>`
  )
}

export function machinesPage(v: MachinesView): Page {
  const b = base(v.agent)
  const sorted = [...v.machines].sort((x, y) => Number(y.value.enabled === true) - Number(x.value.enabled === true) || y.rkey.localeCompare(x.rkey))
  // Each Machine sits under the one it inherits from, when that one is here too.
  const byUri = new Map<string, Row<Machine>>(sorted.map((m) => [m.uri, m]))
  const parentOf = (m: MachineSummary) => (m.value.extends && m.value.extends.uri !== m.uri && byUri.has(m.value.extends.uri) ? m.value.extends.uri : undefined)
  const drawn = new Set<string>()
  const ordered: { m: MachineSummary; depth: number; last: boolean }[] = []
  const walk = (m: MachineSummary, depth = 0, last = true) => {
    drawn.add(m.uri)
    ordered.push({ m, depth, last })
    const kids = depth < 4 ? sorted.filter((c) => parentOf(c) === m.uri && !drawn.has(c.uri)) : []
    kids.forEach((c, i) => walk(c, depth + 1, i === kids.length - 1))
  }
  for (const m of sorted.filter((m) => !parentOf(m))) walk(m)
  // Machines in a loop have no root; list them anyway so none goes missing.
  for (const m of sorted) if (!drawn.has(m.uri)) walk(m)

  // Times in the list are short and in the owner's zone; with none known yet, they say UTC.
  const at = (t: string | number) => listWhen(t, v.zone, v.zoneKnown, v.now)
  const row = ({ m, depth, last }: { m: MachineSummary; depth: number; last: boolean }) => {
    const parent = m.value.extends ? byUri.get(m.value.extends.uri) : undefined
    const kids = sorted.filter((c) => parentOf(c) === m.uri).length
    const t = m.value.trigger
    const on = !!t && m.value.enabled === true
    // A repeating schedule that already started reads as its cadence; the next run goes on the right.
    const next = nextScheduledRun(t, v.now)
    const fires = t?.type === 'schedule' && t.intervalSeconds && Date.parse(t.startsAt) <= v.now ? cadence(t.intervalSeconds) : firesWhen(t, v.zone)
    // A child drawn under its parent needs no "Inherits from"; one whose parent lives elsewhere says so.
    // A Machine with no trigger runs only through the Machines below.
    const sub = [
      ...(m.value.extends && !parent ? ['Inherits from a shared Machine'] : []),
      !t && kids ? `Runs through the ${kids === 1 ? 'Machine' : `${n(kids)} Machines`} below` : fires,
      ...(m.value.trigger ? [modelName(m.value.model, v)] : []),
    ].join(' · ')
    const broken = resolveMachine(m, sorted).error
    const waiting = m.waiting ?? (m.last?.status === 'waiting' ? 1 : 0)
    const off = !!t && m.value.enabled !== true
    const state = broken ? tag('Broken', 'bad') : waiting ? tag(waiting === 1 ? '1 run waiting on you' : `${waiting} runs waiting on you`) : ''
    // What the row says while on; data-on keeps it for a switch flipped back on in the page.
    const onMeta = next !== undefined ? `Next run ${at(next)}` : m.last ? `Last run ${at(m.last.wakeup.value.createdAt)}` : t ? 'No runs yet' : ''
    const meta = off ? 'Off' : on ? onMeta : m.last ? `Last run ${at(m.last.wakeup.value.createdAt)}` : ''
    // The whole row opens the Machine (its link covers the row); the switch sits above that link, in a
    // form of its own, so turning a Machine on or off never opens it. One without a trigger has no switch.
    return (
      `<li id="m-${esc(m.rkey)}"${depth ? ` class="m-kid${last ? ' m-last' : ''}" style="--d:${depth}"` : ''}><div class="k-row m-row${off ? ' m-off' : ''}"${t ? ` data-on="${esc(onMeta)}"` : ''}><span class="k-main"><a class="k-title m-open-row" href="${machineHref(b, m.rkey)}">${esc(m.value.name)}</a><span class="k-sub">${esc(sub)}</span></span>` +
      `${meta || t ? `<span class="k-meta">${esc(meta)}</span>` : ''}${state}${t ? rowSwitch(machineHref(b, m.rkey), m) : '<span class="m-sw-gap" aria-hidden="true"></span>'}${CHEVRON}</div></li>`
    )
  }

  const start = v.start ?? (v.blank ? 'blank' : 'memory')
  const template: Partial<Machine> = v.template ??
    (start === 'blank'
      ? { trigger: MEMORY_MACHINE.trigger, dailyRuns: DEFAULT_DAILY_RUNS }
      : start === 'consolidator'
        ? memoryConsolidator(v.now)
        : start === 'case-writer' || start === 'fixer' || start === 'gatekeeper' || start === 'model-scout'
          ? improvementTemplate(start, v.now)
          : { ...MEMORY_MACHINE, dailyRuns: DEFAULT_DAILY_RUNS })
  /** The templates, each with one line saying what it does, shown under the chips for the chosen one. */
  const TEMPLATES: [key: NonNullable<MachinesView['start']>, label: string, about: string][] = [
    ['memory', 'Memory', 'After each conversation, saves what is worth remembering to memory.'],
    ['consolidator', 'Memory consolidator', 'Tidies memory: merges repeated facts, fixes ones that are out of date and unpins what isn’t needed every time.'],
    ['case-writer', 'Case writer', 'When you save a Standard, checks it and runs it.'],
    ['fixer', 'Fixer', 'When a Standard fails, finds the cause and suggests a fix for you to approve.'],
    ['gatekeeper', 'Gatekeeper', 'Every day, runs all your Standards and tells you if anything got worse.'],
    ['model-scout', 'Model scout', 'Every week, tries another model on your Standards and suggests it if it does better.'],
    ['blank', 'Blank', 'Starts from an empty form.'],
  ]
  const chosen = v.template ? undefined : TEMPLATES.find(([k]) => k === start)
  const starts =
    `<p class="starts" aria-label="Start from">` +
    TEMPLATES.map(([k, label, about]) => `<a href="${b}/machines?new${k === 'memory' ? '' : `&#38;start=${k}`}" title="${esc(about)}"${chosen?.[0] === k ? ' aria-current="true"' : ''}>${esc(label)}</a>`).join('') +
    `</p>` +
    (chosen ? `<p class="m-about">${esc(chosen[2])}</p>` : '')
  return page(
    200,
    `Machines · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('machines') +
      notice(v.notice) +
      (v.creating
        ? `<section class="k-sec" id="new"><p class="k-crumb"><a href="${b}/machines">Machines</a></p><div class="k-head m-new-head"><div><h2>New Machine</h2><p>Start from a template, then change anything.</p></div></div>` +
          starts +
          machineForm(v, `${b}/machines`, template, 'Add Machine', v.formError) +
          `</section>`
        : `<div id="list">` +
          section(
            'Machines',
            (ordered.length ? `<ul class="k-list">${ordered.map(row).join('')}</ul>` : `<p class="k-empty">None yet. A Machine runs on a schedule or when something happens, in a thread of its own.</p>`) +
              (ordered.length ? `<p class="k-tip">Each run works in a thread of its own while you’re away.</p>` : '') +
              `<p class="m-new"><a class="k-btn k-primary" href="${b}/machines?new">New Machine</a></p>`,
          ) +
          `</div>`),
    { path: `${b}/machines`, app: true, script: true },
  )
}

/**
 * A problem saving the form, in the form's words. Validation speaks in field names for the API
 * ("dailyRuns must be …"); the page names what the owner sees.
 */
export function formProblem(message: string): string {
  const m = message.replace(/^InvalidRequest:\s*/, '')
  if (/^name must/.test(m)) return 'Give the Machine a name of up to 200 characters.'
  if (/^goal must/.test(m)) return 'Write a goal of up to 8,000 characters.'
  if (/^quietMinutes must/.test(m)) return 'Pick a quiet time from 1 minute to 10,080 minutes (a week).'
  if (/^startsAt must/.test(m)) return 'Pick a start date and time.'
  if (/^intervalSeconds must/.test(m)) return 'Repeat from every minute to every 366 days.'
  if (/^dailyRuns must/.test(m)) return 'Set a daily limit from 1 to 1,000 runs.'
  if (/isn't a model you can run here$/.test(m)) return 'That model isn’t one you can run here. Pick another.'
  return m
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
  // A parent that isn't here is shared from elsewhere, or gone when the chain is broken.
  if (m.value.extends) about.push(['Inherits from', parent ? link(parent) : `<span>${v.broken ? 'A Machine that’s gone' : 'A shared Machine'}</span>`])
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
    ? `<div class="m-ask"><span>Delete ${esc(m.value.name)} for good?${kids.length ? ` ${esc(stopsOnDelete(kids.map((k) => k.value.name)) ?? '')}` : ''}</span><a class="k-quiet" href="${at}">Keep</a><form method="post" action="${at}">${hidden('action', 'delete')}<button class="small k-danger-go">Delete</button></form></div>`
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
      `<div id="edit">${section('Settings', machineForm(v, at, v.draft ?? m.value, 'Save', v.formError))}</div>` +
      `<div class="k-danger" id="delete">${danger}</div>`,
    { path: at, app: true, script: true },
  )
}
