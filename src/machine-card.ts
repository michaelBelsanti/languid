// A Machine in the chat (docs/machines.md#agents-setting-up-machines): the card an agent's
// ai.languid.machine.create or update asks with, in place of the generic approval, and the line the
// thread keeps for a Machine set up from it. The server draws both, and the live chat (chat.js)
// draws the card from the same markup, so they always match.

import type { MachineCardFields, MachineMay } from './machines.ts'
import type { MachineTrigger } from './records.ts'
import { TEMPLATE_WHEN, watchedWords } from './machines.ts'

/** The methods whose approval is a Machine card. */
export const MACHINE_CARD_TOOLS = new Set(['ai.languid.machine.create', 'ai.languid.machine.update'])

/**
 * A typical Machine run's tokens, for the card's cost before there are runs: a goal, the pinned
 * blocks and a quiet conversation in, a few short steps, and a closing note out.
 */
export const TYPICAL_RUN = { input: 16_000, output: 800 }

/** What a typical run costs at a model's price ($ per million tokens), before any markup. */
export const typicalRunCost = (cost: { input: number; output: number }) => (TYPICAL_RUN.input * cost.input + TYPICAL_RUN.output * cost.output) / 1e6

export interface MachineCardContext {
  /** The owner's time zone (IANA). */
  zone: string
  now: number
  /** The agent's own model as provider/id, for a Machine with none of its own. */
  agentModel: string
  /** A model's name, and what a typical run of it costs the owner in Languid credit (none on their own key, or when unknown). */
  model(value: string): { name: string; runUsd?: number }
}

/** A Machine set up from this thread, as its line shows it. */
export interface MachineLine {
  rkey: string
  /** The xrpc call it was set up from. */
  call: string
  name: string
  enabled: boolean
  trigger?: MachineTrigger
  runs: number
  /** What its runs have cost the owner in credit; absent on their own key. */
  chargedUsd?: number
  /** The latest runs, newest first. */
  recent: { at: string; thread: string; note?: string; usd?: number }[]
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

/** The whole shell: work that keeps being done. */
export const ICON_SHELL = svg('<path d="M12 12.4c.6 0 .9-.6.6-1-.5-.7-1.7-.5-1.9.4-.3 1.2.9 2.2 2.1 2 1.7-.3 2.5-2.2 1.9-3.7-.8-2-3.3-2.7-5.1-1.7-2.3 1.2-2.8 4.3-1.4 6.3 1.7 2.4 5.3 2.8 7.6 1.1 2.6-1.9 3.1-5.8 1.1-8.4"/>')

/** Dollars as the card shows them: two significant figures under a dollar, cents above. */
export function usd(n: number): string {
  if (!(n > 0)) return '$0'
  if (n < 0.001) return 'under $0.001'
  if (n < 1) return `$${Number(n.toPrecision(2))}`
  return `$${n.toFixed(2)}`
}

const parts = (t: number, zone: string) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      .formatToParts(t)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>
const clock = (p: Record<string, string>) => `${Number(p.hour)}:${p.minute}`

/** When a Machine runs, in the owner's time: "Mondays at 9:00", "Every day at 8:00", "When a conversation goes quiet for 30 minutes". */
export function machineWhen(t: MachineTrigger | undefined, zone: string): string {
  if (!t) return TEMPLATE_WHEN
  if (t.type === 'recordWritten') return watchedWords(t)
  if (t.type === 'threadSettled') return `When a conversation goes quiet for ${t.quietMinutes} minute${t.quietMinutes === 1 ? '' : 's'}`
  if (t.type === 'jobEnd') return 'When a background job finishes'
  const start = Date.parse(t.startsAt)
  const p = parts(start, zone)
  const s = t.intervalSeconds
  if (s === undefined) return `Once, ${p.weekday.slice(0, 3)} ${p.month} ${p.day} at ${clock(p)}`
  if (s % 604800 === 0) return s === 604800 ? `${p.weekday}s at ${clock(p)}` : `Every ${s / 604800} weeks on ${p.weekday} at ${clock(p)}`
  if (s % 86400 === 0) return s === 86400 ? `Every day at ${clock(p)}` : `Every ${s / 86400} days at ${clock(p)}`
  if (s % 3600 === 0) return s === 3600 ? 'Every hour' : `Every ${s / 3600} hours`
  const m = Math.max(1, Math.round(s / 60))
  return m === 1 ? 'Every minute' : `Every ${m} minutes`
}

/** A schedule's next run after `now`, if it has one. */
export function nextRunAt(t: MachineTrigger | undefined, now: number): number | undefined {
  if (t?.type !== 'schedule') return undefined
  const start = Date.parse(t.startsAt)
  if (start > now) return start
  if (t.intervalSeconds === undefined) return undefined
  const step = t.intervalSeconds * 1000
  return start + (Math.floor((now - start) / step) + 1) * step
}

/** A moment in the owner's time, short: "Mon 9:00" this week, "Nov 30 9:00" after. */
function shortWhen(at: number, zone: string, now: number): string {
  const p = parts(at, zone)
  return at - now < 6 * 86_400_000 ? `${p.weekday.slice(0, 3)} ${clock(p)}` : `${p.month} ${p.day} ${clock(p)}`
}
const day = (at: string, zone: string) => {
  const p = parts(Date.parse(at), zone)
  return `${p.month} ${p.day}`
}

/** The May badges, in the Machines form's words. */
function mayWords(may: MachineMay): string[] {
  return [
    ...(may.searchWeb ? ['Search the web'] : []),
    ...(may.notify ? ['Notify you'] : []),
    ...(may.editMemory ? [may.askMemory ? 'Edit memory, asking first' : 'Edit memory'] : []),
    ...(may.readRecords ? ['Read what your agent can read'] : []),
  ]
}

/** About what it costs: a run, and a month for a repeating schedule. Undefined when the price isn't known (the owner's own key). */
export function machineCost(f: Pick<MachineCardFields, 'trigger' | 'dailyRuns'>, runUsd: number | undefined): string | undefined {
  if (runUsd === undefined) return undefined
  const t = f.trigger
  const perDay = t?.type === 'schedule' && t.intervalSeconds ? Math.min(86400 / t.intervalSeconds, f.dailyRuns ?? 50) : undefined
  return `About ${usd(runUsd)} a run` + (perDay ? ` · ${usd(runUsd * perDay * 30)} a month` : '')
}

/** The datetime-local value for an instant, in the zone. */
function localValue(t: number, zone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

const UNITS: [string, number][] = [['minutes', 60], ['hours', 3600], ['days', 86400], ['weeks', 604800]]

/**
 * Markup as data: [tag, attributes, ...children], text as strings. The server writes it as HTML
 * (toHtml) and the live chat builds the same nodes from it (chat.js's build), with no HTML parsing.
 */
export type CardNode = string | [string, Record<string, string | true>, ...CardNode[]]
const VOID = new Set(['input', 'br', 'hr', 'img', 'meta', 'link'])
export function toHtml(n: CardNode): string {
  if (typeof n === 'string') return esc(n)
  const [tag, attrs, ...kids] = n
  const a = Object.entries(attrs).map(([k, v]) => (v === true ? ` ${k}` : ` ${k}="${esc(v)}"`)).join('')
  return VOID.has(tag) ? `<${tag}${a}>` : `<${tag}${a}>${kids.map(toHtml).join('')}</${tag}>`
}
const h = (tag: string, attrs: Record<string, string | true | false | undefined> = {}, ...kids: (CardNode | false | undefined | null)[]): CardNode => {
  const clean: Record<string, string | true> = {}
  for (const [k, v] of Object.entries(attrs)) if (v !== false && v !== undefined) clean[k] = v
  return [tag, clean, ...(kids.filter((k) => k !== false && k !== undefined && k !== null) as CardNode[])]
}
const SVG_ATTRS = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }
/** A Machine: a dial whose hand goes round on its own, with the arrow of the next turn. */
const MACHINE_GLYPH = h('svg', SVG_ATTRS, h('circle', { cx: '12', cy: '12', r: '7.5' }), h('path', { d: 'M12 7.5V12l3 2' }), h('path', { d: 'M19.5 4.5v3h-3' }))

/** The fields Edit opens inside the card: the Machines tab's, short. chat.js reads them back. */
function editForm(f: MachineCardFields, ctx: MachineCardContext): CardNode {
  const t = f.trigger
  const kind = t?.type === 'schedule' ? 'schedule' : t?.type === 'jobEnd' ? 'job' : 'quiet'
  const quiet = t?.type === 'threadSettled' ? t.quietMinutes : 30
  const start = t?.type === 'schedule' ? Date.parse(t.startsAt) : ctx.now + 3600000 - (ctx.now % 3600000)
  const interval = t?.type === 'schedule' ? t.intervalSeconds : 86400
  const [unit, size] = interval ? [...UNITS].reverse().find(([, n]) => interval % n === 0) ?? ['minutes', 60] : ['days', 86400]
  const opt = (v: string, label: string, on: boolean) => h('option', { value: v, selected: on }, label)
  const box = (name: keyof MachineMay, label: string) => h('label', {}, h('input', { type: 'checkbox', name, checked: !!f.may[name] }), label)
  return h('form', { class: 'mc-edit', hidden: true },
    h('label', { class: 'mc-field' }, h('span', {}, 'Name'), h('input', { type: 'text', name: 'name', maxlength: '200', required: true, value: f.name ?? '' })),
    h('label', { class: 'mc-field' }, h('span', {}, 'What it does'), h('textarea', { name: 'goal', rows: '4', maxlength: '8000', required: true }, f.goal ?? '')),
    h('div', { class: 'mc-field', role: 'group', 'aria-label': 'When' }, h('span', {}, 'When'), h('div', { class: 'mc-when' },
      h('select', { name: 'when', 'aria-label': 'When' }, opt('quiet', 'After a conversation goes quiet', kind === 'quiet'), opt('schedule', 'On a schedule', kind === 'schedule'), opt('job', 'When a job finishes', kind === 'job')),
      h('span', { class: 'mc-sub', 'data-when': 'quiet', hidden: kind !== 'quiet' }, 'for ', h('input', { type: 'number', name: 'quiet', min: '1', max: '10080', value: String(quiet), 'aria-label': 'Minutes of quiet' }), ' minutes'),
      h('span', { class: 'mc-sub', 'data-when': 'schedule', hidden: kind !== 'schedule' },
        h('input', { type: 'datetime-local', name: 'at', value: localValue(start, ctx.zone), 'aria-label': 'Starts' }),
        h('select', { name: 'repeat', 'aria-label': 'Repeats' }, opt('once', 'Once', !interval), opt('every', 'Every', !!interval)),
        h('input', { type: 'number', name: 'every', min: '1', value: String(interval ? interval / size : 1), 'aria-label': 'How many', hidden: !interval }),
        h('select', { name: 'unit', 'aria-label': 'Unit', hidden: !interval }, ...UNITS.map(([u]) => opt(u, u, u === unit)))),
    )),
    h('fieldset', { class: 'mc-field' }, h('legend', {}, 'May'), h('div', { class: 'mc-checks' },
      box('searchWeb', 'Search the web'), box('notify', 'Notify you'), box('editMemory', 'Edit memory'), box('readRecords', 'Read what your agent can read'),
      h('input', { type: 'hidden', name: 'askMemory', value: f.may.askMemory ? '1' : '' }))),
  )
}

/**
 * The card for an agent's Machine create or update, from its approval's arguments (machineQuestion
 * with `kind: 'machine'` and `fields`), as nodes. Undefined for any other approval, which keeps the generic question.
 */
export function machineCard(run: string, a: { id: string; tool: string; arguments: string }, ctx: MachineCardContext): CardNode | undefined {
  if (!MACHINE_CARD_TOOLS.has(a.tool)) return undefined
  let f: MachineCardFields | undefined
  try {
    const args = JSON.parse(a.arguments)
    if (args?.kind === 'machine' && args.fields && typeof args.fields === 'object') f = args.fields
  } catch {}
  if (!f) return undefined
  const update = a.tool === 'ai.languid.machine.update'
  const model = ctx.model(f.model ? `${f.model.provider}/${f.model.id}` : ctx.agentModel)
  const may = mayWords(f.may)
  const cost = machineCost(f, model.runUsd)
  const fact = (dt: string, ...dd: CardNode[]) => h('div', {}, h('dt', {}, dt), h('dd', {}, ...dd))
  return h('div', { class: 'approval mcard', 'data-id': a.id, 'data-run': run, 'data-machine': update ? 'update' : 'create' },
    h('p', { class: 'need' }, MACHINE_GLYPH, update ? 'Machine change' : 'Suggested Machine'),
    h('h3', { class: 'mc-name' }, f.name ?? f.of ?? 'Machine'),
    h('div', { class: 'mc-view' },
      update && f.of && f.name && f.of !== f.name && h('p', { class: 'mc-was' }, `Was ${f.of}`),
      f.goal && h('p', { class: 'mc-goal' }, f.goal),
      h('dl', { class: 'mc-facts' },
        f.trigger && fact('Runs', machineWhen(f.trigger, ctx.zone)),
        fact('May', ...(may.length ? may.map((w) => h('span', { class: 'badge' }, w)) : ['Only reply'])),
        fact('Model', model.name),
        cost && fact('Cost', cost))),
    editForm(f, ctx),
    h('p', { class: 'mc-error', role: 'alert', hidden: true }),
    h('div', { class: 'buttons' },
      h('button', { type: 'button', class: 'yes', 'data-approve': 'yes' }, update ? 'Save' : 'Set up'),
      h('button', { type: 'button', 'data-machine-edit': true }, 'Edit'),
      h('button', { type: 'button', 'data-machine-cancel': true, hidden: true }, 'Cancel'),
      h('button', { type: 'button', 'data-approve': 'no' }, 'Not now')),
  )
}

/** The card as HTML, for the server's page. */
export function machineCardHtml(run: string, a: { id: string; tool: string; arguments: string }, ctx: MachineCardContext): string | undefined {
  const card = machineCard(run, a, ctx)
  return card && toHtml(card)
}

/** A Machine set up from this thread, where its card was: when it runs next, its last runs, and what it has cost. */
export function machineLineHtml(m: MachineLine, base: string, zone: string, now: number): string {
  const next = m.enabled ? nextRunAt(m.trigger, now) : undefined
  const when = !m.enabled ? 'Off' : next ? `Next run ${shortWhen(next, zone, now)}` : m.trigger?.type === 'schedule' ? 'No more runs' : machineWhen(m.trigger, zone)
  const meta = [when, `${m.runs} run${m.runs === 1 ? '' : 's'}`, ...(m.chargedUsd !== undefined && m.runs ? [`${usd(m.chargedUsd)} so far`] : [])].map(esc).join(' · ')
  const runs = m.recent.slice(0, 2)
  return (
    `<div class="mline" data-machine="${esc(m.rkey)}" data-call="${esc(m.call)}">${ICON_SHELL}<div class="body">` +
    `<p class="t">${esc(m.name)}</p><p class="m">${meta}</p>` +
    (runs.length
      ? `<ul class="runs">${runs.map((r) => `<li><a class="when" href="${base}?thread=${encodeURIComponent(r.thread)}">${esc(day(r.at, zone))}</a><span class="note">${esc(r.note ?? 'Running')}</span>${r.usd !== undefined ? `<span class="cost">${esc(usd(r.usd))}</span>` : ''}</li>`).join('')}</ul>`
      : '') +
    `</div><a class="open" href="${base}/machines/${encodeURIComponent(m.rkey)}">Open</a></div>`
  )
}

/** The card's and the line's styles, on top of the approval's. */
export const MACHINE_CARD_CSS = [
  '.approval.mcard .need{color:var(--fg)}.approval.mcard .need svg{width:16px;height:16px;margin:0}',
  '.mcard .mc-name{margin:0;font-family:var(--display);font-size:var(--d-sm);font-weight:var(--w-regular);line-height:1.3;color:var(--fg);overflow-wrap:anywhere}',
  '.mcard .mc-was{margin:.15rem 0 0;font-size:var(--t-sm);color:var(--muted)}',
  '.mcard .mc-goal{margin:var(--s-1) 0 0;color:var(--ink2);white-space:pre-wrap;overflow-wrap:anywhere}',
  '.mcard .mc-facts{display:grid;grid-template-columns:auto 1fr;gap:var(--s-2) var(--s-4);margin:var(--s-3) 0 0;font-size:var(--t-sm);line-height:1.375rem}',
  '.mcard .mc-facts>div{display:contents}.mcard .mc-facts dt{color:var(--muted)}.mcard .mc-facts dd{margin:0;min-width:0;color:var(--fg);display:flex;flex-wrap:wrap;gap:var(--s-1)}',
  '.mcard .mc-facts .badge{color:var(--fg)}',
  '.mcard.editing :is(.mc-view,.mc-name){display:none}',
  '.mcard .mc-edit{display:grid;gap:var(--s-3);margin:var(--s-3) 0 0}',
  '.mcard .mc-field{display:grid;gap:var(--s-1);margin:0;padding:0;border:0;min-width:0}',
  '.mcard .mc-field>span,.mcard .mc-field>legend{padding:0;font-size:var(--t-xs);color:var(--muted)}',
  '.mcard .mc-field input[type=text],.mcard .mc-field textarea{width:100%;box-sizing:border-box}',
  '.mcard .mc-field textarea{min-height:5.5rem}',
  '.mcard .mc-when,.mcard .mc-sub{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);font-size:var(--t-sm);color:var(--fg)}',
  // Every control in the card is one height: --control-sm, and touch-sized on a phone.
  'body .approval.mcard :is(.buttons button[type],.mc-field input[type=text],.mc-when select,.mc-sub input,.mc-sub select){height:var(--control-sm);box-sizing:border-box}',
  'body .approval.mcard .buttons button[type]{padding:0 var(--s-3)}',
  'body .mcard :is(.mc-when select,.mc-sub input,.mc-sub select){min-width:0;width:auto;max-width:100%}',
  'body .mcard :is(.mc-when select,.mc-sub select){padding-left:var(--s-3);padding-right:2.4rem}',
  '.mcard .mc-sub input[type=number]{width:4.5rem}',
  '.mcard .mc-sub input[type=datetime-local]{font:inherit;font-size:var(--t-sm);color:var(--fg);padding:0 var(--s-3);border:1px solid var(--muted);border-radius:var(--r-pill);background:transparent}',
  '.mcard .mc-checks{display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4);font-size:var(--t-sm);color:var(--fg)}',
  '.mcard .mc-checks label{display:inline-flex;align-items:center;gap:var(--s-2);white-space:nowrap}body .mcard .mc-checks input{flex:none;width:auto;height:auto;min-width:0;margin:0;padding:0}',
  '.mcard .mc-error{margin:var(--s-3) 0 0;font-size:var(--t-sm);color:var(--red)}',
  '.mcard .buttons{margin-top:var(--s-4)}',
  'body .approval.mcard .buttons [data-machine-cancel]{border-color:transparent;color:var(--muted)}body .approval.mcard .buttons [data-machine-cancel]:hover{color:var(--fg)}',
  '.mcard .answer{color:var(--muted)}',
  '.mline{display:flex;gap:var(--s-3);align-items:flex-start;padding:var(--s-3) 0;border-top:1px solid var(--hair);border-bottom:1px solid var(--hair)}',
  '.mline>svg{width:24px;height:24px;flex:none;margin:-.1rem -.15rem 0;color:var(--fg)}',
  '.mline .body{flex:1 1 auto;min-width:0}',
  '.mline .t{margin:0;font-family:var(--display);font-size:var(--t-md);color:var(--fg);overflow-wrap:anywhere}',
  '.mline .m{margin:.15rem 0 0;font-size:var(--t-sm);color:var(--muted);font-variant-numeric:tabular-nums}',
  '.mline .open{flex:none;font-size:var(--t-sm);color:var(--fg);text-underline-offset:3px}',
  '.mline .runs{margin:var(--s-2) 0 0;padding:0;list-style:none;font-size:var(--t-sm)}',
  '.mline .runs li{display:flex;gap:var(--s-2);align-items:baseline;padding:var(--s-1) 0;border-top:1px solid var(--hair);color:var(--ink2);text-indent:0}.mline .runs li::before{content:none}',
  '.mline .runs .when{flex:none;width:3.75rem;color:var(--muted);text-decoration:none;font-variant-numeric:tabular-nums}.mline .runs .when:hover{color:var(--fg)}',
  '.mline .runs .note{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.mline .runs .cost{flex:none;color:var(--muted);font-variant-numeric:tabular-nums}',
  '@media(max-width:48rem){body .approval.mcard :is(.buttons button[type],.mc-field input[type=text],.mc-when select,.mc-sub input,.mc-sub select){height:2.25rem}body .approval.mcard .buttons button[type]{padding:0 var(--s-4)}.mcard .mc-sub input[type=datetime-local]{font-size:1rem}}',
].join('')
