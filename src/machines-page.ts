// An agent's Routines page (`/agents/<name>/routines`): a row per routine (name, when it fires and its
// model, its next or last run or "Off", an on/off switch) and New routine, a form of its own: Name,
// When, Message, Model and On. A routine's own page (`/agents/<name>/routines/<rkey>`) has its switch,
// details, recent runs (each linking to its thread), its settings, and delete last. Memory after
// conversations is a setting on the agent's Settings page, and old templates aren't listed (listedWakeup).
// Built on the page kit (src/ui-kit.ts). Plain forms, no script.

import { CHANGE_OPTIONS, changeOptionOf, listedWakeup, networkWords, type BlockChange } from './machines.ts'
import { machineWhen } from './machine-card.ts'
import type { Machine, MachineTrigger, Wakeup } from './records.ts'
import { canonicalModelId } from './model-aliases.ts'
import { cadence, UNITS, when, zones } from './schedules-page.ts'
import { shortWhen } from './activity-page.ts'
import { CHEVRON, emptyState, KIT_CSS, kv, section, tag } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, toast, page, type Page } from './web.ts'
import { dropped } from './dropped.ts'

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
  /** Whether the routine can edit memory (so empty `changes` reads as "No changes"). */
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
  /** The ops agent's: When something changes also offers the ops space and shared feedback. */
  maintainer?: boolean
  /** What New routine starts from, such as a routine Home suggested. */
  template?: Partial<Machine>
  /** Show New routine (its own page) instead of the list. */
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
  maintainer?: boolean
  /** Its link, when it runs when its link is called (src/webhooks.ts). */
  hookUrl?: string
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
  '.m-new-head{margin:0 0 var(--s-5);align-items:center;max-width:42rem}.app-body>main .m-new-head h2{margin:0;font-size:var(--d-sm)}' +
  '.m-row a.m-open-row:focus-visible{outline:none}.m-row:has(a.m-open-row:focus-visible){outline:1.5px solid var(--fg);outline-offset:-1.5px}' +
  '.m-row .m-sw{position:relative;z-index:1;flex:none;display:flex;margin:0}.m-row .m-sw-gap{flex:none;width:2.25rem}' +
  '.m-off a.m-open-row{color:var(--muted)}' +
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
  '.m-note{margin:var(--s-1) 0 0;color:var(--muted);line-height:1.45;overflow-wrap:anywhere}' +
  '.goal{margin:0;padding:var(--s-3) var(--s-2);border-top:var(--hairline) solid var(--hair);border-bottom:var(--hairline) solid var(--hair);white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-sm);line-height:1.55;max-width:46rem}' +
  // The form: each label over its field, the fields a calm column apart.
  '.m-form{max-width:42rem;margin:0;display:grid;gap:var(--s-5)}.m-form .m-f{display:grid;gap:var(--s-2);margin:0;min-width:0}' +
  '.m-form .m-f>.m-l{margin:0;font-size:var(--t-sm);color:var(--muted);line-height:1.2}' +
  '.app-body>main .m-form :is(input#m-name,select#m-model){width:100%;max-width:none}' +
  '.app-body>main .m-form textarea{width:100%;min-height:8.5rem;margin:0;resize:vertical;border-radius:var(--r-panel);line-height:1.55}' +
  // When: a segmented pill (the kit's .k-seg, across the form), one segment per kind, and only the chosen one's controls under it.
  '.m-form .m-pane{display:none;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  '.m-form:has(input[name=when][value=keep]:checked) .m-pane[data-when=keep],.m-form:has(input[name=when][value=schedule]:checked) .m-pane[data-when=schedule],.m-form:has(input[name=when][value=change]:checked) .m-pane[data-when=change],.m-form:has(input[name=when][value=network]:checked) .m-pane[data-when=network]{display:flex}' +
  '.m-form .m-pane>*{flex:none;margin:0}.m-form .m-pane .m-w{color:var(--muted)}.m-form .m-pane .m-g{display:inline-flex;align-items:center;gap:var(--s-2)}' +
  // The schedule as one line: Every [1] [days] at [08:00] from [date] [zone]. Once hides the count and says "on".
  '.app-body>main .m-form .m-pane :is(select,input){min-width:0;max-width:100%;margin:0}' +
  '.app-body>main .m-form .m-pane select[name=repeat]{width:5.75rem}.app-body>main .m-form .m-pane select[name=unit]{width:6.75rem}' +
  '.app-body>main .m-form .m-pane input[name=every]{width:3.75rem;text-align:center;padding-inline:var(--s-2)}' +
  '.app-body>main .m-form .m-pane input[name=time]{width:8.5rem}.app-body>main .m-form .m-pane input[name=date]{width:9.5rem}' +
  '.app-body>main .m-form .m-pane select[name=zone]{width:auto;flex:1 1 12rem;max-width:18rem}.app-body>main .m-form .m-pane select[name=change]{width:auto;flex:0 1 auto;min-width:14rem}' +
  '.app-body>main .m-form .m-pane input[name=collection]{flex:1 1 14rem;max-width:20rem}.app-body>main .m-form .m-pane input[name=from]{flex:1 1 12rem;max-width:18rem}' +
  '.m-form .m-pane .m-once,.m-form .m-pane:has(select[name=repeat] option[value=once]:checked) :is(.m-every,.m-from){display:none}' +
  '.m-form .m-pane:has(select[name=repeat] option[value=once]:checked) .m-once{display:inline}' +
  // The new routine's switch, in the head: On, or Off in muted.
  '.app-body>main label.m-on{display:inline-flex;align-items:center;gap:var(--s-2);margin:0;font-size:var(--t-sm);color:var(--fg);cursor:pointer;position:relative}' +
  '.m-on input{position:absolute;opacity:0;width:1px;height:1px;margin:0}' +
  '.m-on .lbl-off,.m-on:has(input:not(:checked)) .lbl-on{display:none}.m-on:has(input:not(:checked)) .lbl-off{display:inline;color:var(--muted)}' +
  '.m-on:has(input:checked) .track{background:var(--fg)}.m-on:has(input:checked) .track::after{left:calc(100% - 1rem);background:var(--bg)}' +
  '.m-on:has(input:focus-visible) .track{outline:1.5px solid var(--fg);outline-offset:3px}' +
  '.m-form .m-acts{display:flex;align-items:center;gap:var(--s-4);margin:var(--s-1) 0 0}.m-form .m-err{margin:0;color:var(--red);font-size:var(--t-sm)}' +
  '@media(max-width:47.99rem){.m-form{gap:var(--s-4)}.m-form .k-seg{--seg-px:var(--s-2)}.m-form .k-seg svg{display:none}' +
  '.app-body>main .m-form .m-pane select[name=zone]{flex-basis:100%;max-width:none}.app-body>main .m-form .m-pane select[name=change]{flex:1 1 100%;min-width:0}.app-body>main .m-form .m-pane :is(input[name=collection],select[name=naming],.m-g:has(input[name=from])){flex:1 1 100%;max-width:none}.app-body>main .m-form .m-pane input[name=from]{flex:1 1 auto;max-width:none}}' +
  '.app-body>main a.k-quiet{color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em;font-size:var(--t-sm)}.app-body>main a.k-quiet:hover{color:var(--red)}' +
  '.m-hook{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2)}.m-hook code{font-size:var(--t-sm);overflow-wrap:anywhere;min-width:0;max-width:100%}.m-hook form{margin:0}' +
  '.k-danger .m-ask{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2) var(--s-4);font-size:var(--t-sm)}.k-danger .m-ask button.k-quiet{color:var(--red)}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const n = (x: number) => x.toLocaleString('en-US')
const base = (agent: string) => agentBase(agent)

/** When a routine fires, in words. */
export function firesWhen(t: MachineTrigger | undefined, zone: string): string {
  if (!t || t.type === 'recordWritten') return machineWhen(t, zone)
  if (t.type === 'threadSettled') return `After a conversation goes quiet for ${n(t.quietMinutes)} minute${t.quietMinutes === 1 ? '' : 's'}`
  if (t.type === 'jobEnd') return 'When a job finishes'
  if (t.type === 'webhook') return 'When its link is called'
  if (t.type === 'networkRecord') return networkWords(t).replace(/^w/, 'W')
  return t.intervalSeconds === undefined ? `Once, ${when(t.startsAt, zone)}` : `${cadence(t.intervalSeconds)} from ${when(t.startsAt, zone)}`
}

/** A model's name for people: its label when the owner can pick it, else the id without the provider. */
function modelName(m: Machine['model'], v: { agentModel: string; models: ModelOption[] }): string {
  if (!m) return v.agentModel
  const value = `${m.provider}/${m.id}`
  return v.models.find((o) => o.value === value)?.label ?? m.id
}

const machineHref = (b: string, rkey: string) => `${b}/routines/${encodeURIComponent(rkey)}`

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
  } catch (e) {
    dropped("a timezone Intl can't name: no offset shown", e)
  }
  const parts = z.split('/').map((p) => p.replace(/_/g, ' '))
  const place = parts[parts.length - 1]
  const name = z === 'UTC' ? 'UTC' : off && off !== 'GMT' ? `${place} (${off})` : `${place} (GMT)`
  zoneNames.names.set(z, name)
  return name
}

const SEG_ICONS: Record<string, string> = {
  keep: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7.5"/>',
  schedule: '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v4l2.5 2.5"/>',
  change: '<path d="M5 12a7 7 0 0 1 12.2-4.7M19 12a7 7 0 0 1-12.2 4.7"/><path d="M17.5 4v3.5H14M6.5 20v-3.5H10"/>',
  network: '<circle cx="12" cy="12" r="7.5"/><path d="M4.5 12h15M12 4.5c2 2.2 3 4.7 3 7.5s-1 5.3-3 7.5c-2-2.2-3-4.7-3-7.5s1-5.3 3-7.5"/>',
  webhook: '<path d="M10.5 13.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1"/><path d="M13.5 10.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1"/>',
}

/** The new routine's switch, for the head: a checkbox of the form `form`, drawn as the kit's switch. */
export function newSwitch(form: string, on: boolean): string {
  return `<label class="k-sw m-on"><input type="checkbox" role="switch" name="enabled" id="m-on" form="${form}"${on ? ' checked' : ''}><span class="lbl lbl-on">On</span><span class="lbl lbl-off">Off</span><span class="track" aria-hidden="true"></span></label>`
}

/**
 * The fields of a routine, new or to edit, each label over its field: Name, When, Message and Model (a
 * new one's switch is in the head, newSwitch). When is a segmented control, and only the chosen kind's
 * controls show: the schedule as one line, what changes, or nothing for a link. Posts to `action`. A
 * trigger the form can't make (memory after conversations, a job finishing, a filter set over XRPC) shows
 * as it is and stays.
 */
function machineForm(v: { agentModel: string; models: ModelOption[]; zone: string; zoneKnown?: boolean; now: number; maintainer?: boolean }, action: string, m: Partial<Machine>, submit: string, error?: string, id = 'm-form'): string {
  const own = m.trigger
  const change = changeOptionOf(own)
  const keep = own && own.type !== 'schedule' && own.type !== 'webhook' && own.type !== 'networkRecord' && !change ? own : undefined
  const network = own?.type === 'networkRecord' ? own : undefined
  const changes = CHANGE_OPTIONS.filter((o) => !o.maintainer || v.maintainer || o === change)
  // A Machine saved with an old id (model-aliases.ts) shows, and saves again, as the id it is now.
  const model = m.model ? canonicalModelId(`${m.model.provider}/${m.model.id}`) : ''
  const known = new Set(v.models.map((o) => o.value))
  const modelOptions =
    `<option value=""${model ? '' : ' selected'}>Your agent’s model (${esc(v.agentModel)})</option>` +
    (model && !known.has(model) ? `<option value="${esc(model)}" selected>${esc(model.slice(model.indexOf('/') + 1))}</option>` : '') +
    v.models.map((o) => `<option value="${esc(o.value)}"${o.value === model ? ' selected' : ''}>${esc(o.label)}</option>`).join('')
  const scheduled = own?.type === 'schedule'
  const start = scheduled ? Date.parse(own.startsAt) : v.now + 3600000 - (v.now % 3600000)
  const every = everyOf(scheduled ? own.intervalSeconds : undefined)
  const repeats = !scheduled || own.intervalSeconds !== undefined
  // A saved routine keeps its zone. Otherwise, with no zone saved or only UTC, the browser's own zone
  // replaces it (forms.js), keeping the time as written; a start nobody picked moves to that zone's next hour.
  const guess = !(m.createdAt && scheduled) && (!v.zoneKnown || v.zone === 'UTC')
  const [date, time] = localValue(start, v.zone).split('T')
  const zoneOptions = zones().map((z) => `<option value="${esc(z)}"${z === v.zone ? ' selected' : ''}>${esc(zoneName(z, v.now))}</option>`).join('')
  const unitOptions = Object.keys(UNITS).map((u) => `<option${u === every.unit ? ' selected' : ''}>${u}</option>`).join('')
  const picked = keep ? 'keep' : change ? 'change' : own?.type === 'webhook' ? 'webhook' : network ? 'network' : 'schedule'
  const seg = (value: string, label: string) =>
    `<label><input type="radio" name="when" value="${value}"${picked === value ? ' checked' : ''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SEG_ICONS[value]}</svg><span>${label}</span></label>`
  const w = (text: string, cls = '') => `<span class="m-w${cls ? ` ${cls}` : ''}">${text}</span>`
  const when =
    `<div class="k-seg fill" role="radiogroup" aria-labelledby="m-when">` +
    (keep ? seg('keep', 'Current') : '') +
    seg('schedule', 'Schedule') +
    seg('change', 'Change') +
    seg('network', 'Network') +
    seg('webhook', 'Link') +
    `</div>` +
    (keep ? `<div class="m-pane" data-when="keep">${w(esc(firesWhen(keep, v.zone)))}</div>` : '') +
    `<div class="m-pane" data-when="schedule">` +
    `<select name="repeat" aria-label="Repeats"><option value="every"${repeats ? ' selected' : ''}>Every</option><option value="once"${repeats ? '' : ' selected'}>Once</option></select>` +
    `<input class="m-every" type="number" name="every" min="1" value="${every.k}" aria-label="How many"><select class="m-every" name="unit" aria-label="Unit">${unitOptions}</select>` +
    `<span class="m-g">${w('at')}<input type="time" name="time" value="${time}" aria-label="Time"></span>` +
    `<span class="m-g">${w('from', 'm-from')}${w('on', 'm-once')}<input type="date" name="date" value="${date}" aria-label="Date"${guess && !scheduled ? ' data-next-hour' : ''}></span>` +
    `<select name="zone" aria-label="Time zone"${guess ? ' data-zone-guess' : ''}>${zoneOptions}</select>` +
    `</div>` +
    `<div class="m-pane" data-when="change"><select name="change" aria-label="What changes">${changes.map((o) => `<option value="${esc(o.key)}"${o === change ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>` +
    `<div class="m-pane" data-when="network">` +
    `<input name="collection" maxlength="200" value="${esc(network?.collection ?? '')}" placeholder="town.delve.feed.post" aria-label="Record type" spellcheck="false" autocapitalize="off">` +
    `<select name="naming" aria-label="Which records"><option value="mentions"${!network || network.mentions ? ' selected' : ''}>Naming your agent</option><option value="any"${network && !network.mentions ? ' selected' : ''}>Any</option></select>` +
    `<span class="m-g">${w('from')}<input name="from" maxlength="4000" value="${esc((network?.from ?? []).join(', '))}" placeholder="anyone" aria-label="From accounts" spellcheck="false" autocapitalize="off"></span>` +
    `</div>`
  const field = (label: string, control: string, forId?: string) =>
    `<div class="m-f">${forId ? `<label class="m-l" for="${forId}">${label}</label>` : `<span class="m-l" id="m-when">${label}</span>`}${control}</div>`
  return (
    `<form class="m-form" id="${id}" method="post" action="${action}">${hidden('action', 'save')}` +
    field('Name', `<input id="m-name" name="name" required maxlength="200" value="${esc(m.name ?? '')}">`, 'm-name') +
    field('When', when) +
    field('Message', `<textarea id="m-goal" name="goal" required maxlength="8000" placeholder="Write me a short brief for the day ahead.">${esc(m.goal ?? '')}</textarea>`, 'm-goal') +
    field('Model', `<select id="m-model" name="model">${modelOptions}</select>`, 'm-model') +
    `<p class="m-acts"><button class="k-primary">${esc(submit)}</button>${error ? `<span class="m-err" role="alert">${esc(error)}</span>` : ''}</p>` +
    `</form>`
  )
}

/** A schedule routine's next run, as a time, when it has one. */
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

/** The routine's switch: a one-button form that turns it on or off. */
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
  const list = `${b}/routines`
  const shown = v.machines.filter((m) => listedWakeup(m.value)).sort((x, y) => Number(y.value.enabled === true) - Number(x.value.enabled === true) || y.rkey.localeCompare(x.rkey))

  // Times in the list are short and in the owner's zone; with none known yet, they say UTC.
  const at = (t: string | number) => listWhen(t, v.zone, v.zoneKnown, v.now)
  const row = (m: MachineSummary) => {
    const t = m.value.trigger
    const on = m.value.enabled === true
    // A repeating schedule that already started reads as its cadence; the next run goes on the right.
    const next = nextScheduledRun(t, v.now)
    const fires = t?.type === 'schedule' && t.intervalSeconds && Date.parse(t.startsAt) <= v.now ? cadence(t.intervalSeconds) : firesWhen(t, v.zone)
    const sub = [fires, modelName(m.value.model, v)].join(' · ')
    const waiting = m.waiting ?? (m.last?.status === 'waiting' ? 1 : 0)
    const state = waiting ? tag(waiting === 1 ? '1 run waiting on you' : `${waiting} runs waiting on you`) : ''
    // What the row says while on; data-on keeps it for a switch flipped back on in the page.
    const onMeta = next !== undefined ? `Next run ${at(next)}` : m.last ? `Last run ${at(m.last.wakeup.value.createdAt)}` : 'No runs yet'
    const meta = on ? onMeta : 'Off'
    // The whole row opens the routine (its link covers the row); the switch sits above that link, in a
    // form of its own, so turning one on or off never opens it.
    return (
      `<li id="m-${esc(m.rkey)}"><div class="k-row m-row${on ? '' : ' m-off'}" data-on="${esc(onMeta)}"><span class="k-main"><a class="k-title m-open-row" href="${machineHref(b, m.rkey)}">${esc(m.value.name)}</a><span class="k-sub">${esc(sub)}</span></span>` +
      `<span class="k-meta">${esc(meta)}</span>${state}${rowSwitch(machineHref(b, m.rkey), m)}${CHEVRON}</div></li>`
    )
  }

  const template: Partial<Machine> = v.template ?? {}
  return page(
    200,
    `Routines · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('routines') +
      toast(v.notice) +
      (v.creating
        ? `<section class="k-sec" id="new"><p class="k-crumb"><a href="${list}">Routines</a></p><div class="k-head m-new-head"><div><h2>New routine</h2></div><div class="k-acts">${newSwitch('m-form', template.enabled !== false)}</div></div>` +
          machineForm(v, list, template, 'Add routine', v.formError) +
          `</section>`
        : `<div id="list">` +
          (shown.length
            ? section('Routines', `<ul class="k-list">${shown.map(row).join('')}</ul>` + `<p class="m-new"><a class="k-btn k-primary" href="${list}?new">New routine</a></p>`)
            : emptyState({
                icon: '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v4l2.5 2.5"/>',
                title: 'No routines yet',
                line: 'Like a brief every morning at 8.',
                action: { href: `${list}?new`, label: 'New routine' },
                fill: true,
              })) +
          `</div>`),
    { path: list, app: true, script: true },
  )
}

/**
 * A problem saving the form, in the form's words. Validation speaks in field names for the API
 * ("dailyRuns must be …"); the page names what the owner sees.
 */
export function formProblem(message: string): string {
  const m = message.replace(/^InvalidRequest:\s*/, '')
  if (/^name must/.test(m)) return 'Give the routine a name of up to 200 characters.'
  if (/^goal must/.test(m)) return 'Write a message of up to 8,000 characters.'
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

  const head =
    `<p class="sub-crumbs"><a href="${b}/routines">Routines</a> /</p>` +
    `<div class="k-head m-head"><div><h2 class="sub-title">${esc(m.value.name)}</h2><p>${esc(firesWhen(m.value.trigger, v.zone))}</p></div>` +
    (m.value.trigger ? `<div class="k-acts">${onOff(at, m)}</div>` : '') +
    `</div>`

  const about: [string, string][] = []
  if (m.value.trigger) about.push(['Runs', `<span>${n(m.runsToday)} of ${n(m.value.dailyRuns)} today</span>`])
  if (m.charged !== undefined) about.push(['Last 30 days', `<span>$${m.charged.toFixed(2)}</span>`])
  if (m.value.madeBy === 'agent') about.push(['Set up by', `<span>${esc(v.agent)}</span>`])
  // The link that starts it: Copy, and New link to stop the old one working.
  if (m.value.trigger?.type === 'webhook') {
    about.push([
      'Link',
      v.hookUrl
        ? `<span class="m-hook"><code id="m-hook">${esc(v.hookUrl)}</code><button type="button" class="small" data-copy-text="${esc(v.hookUrl)}">Copy</button>` +
          `<form method="post" action="${at}">${hidden('action', 'new-link')}<button class="small k-quiet">New link</button></form></span>`
        : `<span class="m-hook"><span>No link yet.</span><form method="post" action="${at}">${hidden('action', 'new-link')}<button class="small">Make a link</button></form></span>`,
    ])
  }

  const run = (r: MachineRun) => {
    const parts: string[] = []
    if (r.status !== 'done') parts.push(r.status === 'waiting' ? tag('Waiting on you') : '<span>Running</span>')
    if (r.sourceThread) parts.push(`<span>Reviewed <a href="${b}?thread=${encodeURIComponent(r.sourceThread.rkey)}">${esc(r.sourceThread.title)}</a></span>`)
    const changes = renderChanges(r, v.agent)
    if (changes) parts.push(`<span>${changes}</span>`)
    parts.push(`<a class="m-open" href="${b}?thread=${encodeURIComponent(r.wakeup.value.thread)}">Open thread</a>`)
    return (
      `<li><time datetime="${esc(r.wakeup.value.createdAt)}">${esc(shortWhen(r.wakeup.value.createdAt, v.zone, v.now))}</time>` +
      `<div class="m-run"><p class="m-line">${parts.join('')}</p>${r.note ? `<p class="m-note">${esc(r.note)}</p>` : ''}</div></li>`
    )
  }

  const danger = v.confirm
    ? `<div class="m-ask"><span>Delete ${esc(m.value.name)} for good?</span><a class="k-quiet" href="${at}">Keep</a><form method="post" action="${at}">${hidden('action', 'delete')}<button class="small k-danger-go">Delete</button></form></div>`
    : `<a class="k-quiet" href="${at}?delete=1#delete">Delete ${esc(m.value.name)}</a>`

  return page(
    200,
    `${m.value.name} · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('routines') +
      head +
      toast(v.notice) +
      (about.length
        ? section('Details', kv(about))
        : '') +
      // An old template never runs; it has no runs to list.
      (m.value.trigger || v.runs.length
        ? `<div id="runs">${section('Recent runs', v.runs.length ? `<ul class="k-log">${v.runs.map(run).join('')}</ul>` : `<p class="k-empty">None yet.</p>`)}</div>`
        : '') +
      `<div id="edit">${section('Settings', machineForm(v, at, v.draft ?? m.value, 'Save', v.formError))}</div>` +
      `<div class="k-danger" id="delete">${danger}</div>`,
    { path: at, app: true, script: true },
  )
}
