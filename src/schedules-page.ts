// An agent's schedules page (`/agents/<name>/schedules`): its wakeup schedules, to add, pause,
// resume and delete, and the wakeups they made. Plain forms, no script, like the memory page.
// Times show in the time zone the owner last picked (a cookie), UTC until they pick one.

import type { Schedule, Wakeup } from './records.ts'
import { esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }
type Row<T> = { rkey: string; uri: string; value: T }

export interface SchedulesView {
  agent: string
  handle: string
  schedules: Row<Schedule>[]
  /** Newest first, already cut to the few worth showing. */
  wakeups: (Row<Wakeup> & { done: boolean })[]
  /** Schedule URIs that have made at least one wakeup. */
  ran: Set<string>
  zone: string
  now: number
  /** The rkey a delete is waiting to be confirmed for. */
  confirm?: string
  notice?: Notice
}

export const UNITS = { minutes: 60, hours: 3600, days: 86400, weeks: 604800 } as const

/** IANA zones the runtime knows, UTC first. */
export function zones(): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return ['UTC', ...all.filter((z) => z !== 'UTC')]
}
export const validZone = (z: string | null | undefined): z is string => {
  if (!z || z.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z })
    return true
  } catch {
    return false
  }
}

/** Minutes the zone is ahead of UTC at that instant. */
function offsetAt(zone: string, t: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(t).map((x) => [x.type, x.value]))
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000) / 60000
}

/** A `datetime-local` value ("2026-11-19T09:00") read as wall time in `zone`, as an ISO instant. */
export function zonedToIso(local: string, zone: string): string | undefined {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(local)
  if (!m) return
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  if (!Number.isFinite(wall)) return
  let t = wall - offsetAt(zone, wall) * 60000
  t = wall - offsetAt(zone, t) * 60000
  return new Date(t).toISOString()
}

export function when(iso: string | number, zone: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short' })
}

export function cadence(seconds: number | undefined): string {
  if (seconds === undefined) return 'Once'
  for (const [unit, size] of Object.entries(UNITS).reverse()) {
    if (seconds % size === 0) {
      const k = seconds / size
      return k === 1 ? `Every ${unit.slice(0, -1)}` : `Every ${k} ${unit}`
    }
  }
  return `Every ${seconds} seconds`
}

/** The next time it will fire, if it will. */
export function nextRun(s: Schedule, ran: boolean, now: number): number | 'due' | undefined {
  if (s.enabled !== true) return
  const start = Date.parse(s.startsAt)
  if (!Number.isFinite(start)) return
  if (s.intervalSeconds === undefined) return start > now ? start : ran ? undefined : 'due'
  if (start > now) return start
  const step = s.intervalSeconds * 1000
  return start + (Math.floor((now - start) / step) + 1) * step
}

const CSS =
  '<style>' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '.lede{font-size:1.05rem;color:var(--ink2);max-width:40rem;margin:0 0 .5rem}' +
  '.tally{font-size:.85rem;color:var(--muted);margin:0;font-variant-numeric:tabular-nums}' +
  '.notice{border-left:2px solid var(--fg);padding:.25rem .75rem;margin:1.5rem 0}.notice.error{border-color:var(--red)}' +
  '.sch h2{margin-bottom:.25rem}' +
  '.why{color:var(--muted);font-size:.9rem;margin:0 0 .75rem}' +
  '.rows{margin:1.5rem 0 0;padding:0;list-style:none;max-width:46rem}' +
  '.rows>li{padding:1.25rem 0;border-top:1px solid var(--hair);text-indent:0}.rows>li::before{content:none}' +
  '.rows>li:target{background:var(--tint);margin:0 -1rem;padding-left:1rem;padding-right:1rem}' +
  '.prompt{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.98rem;line-height:1.55;color:var(--fg)}' +
  '.off .prompt{color:var(--muted)}' +
  '.meta{display:flex;align-items:center;gap:.35rem 1rem;flex-wrap:wrap;margin:.45rem 0 0;font-size:.82rem;color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.meta svg{width:14px;height:14px;flex:none;vertical-align:-2px;margin-right:.3rem}' +
  '.tag{display:inline-block;font-size:.72rem;padding:0 .5rem;border:1px solid var(--line);border-radius:999px;color:var(--muted);white-space:nowrap}' +
  '.acts{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;margin:.75rem 0 0}' +
  '.acts form{margin:0}' +
  '.acts button,.acts .ghost{display:inline-flex;align-items:center;gap:.4rem;padding:.3rem .85rem;font-size:.85rem;line-height:1.3}' +
  '.acts .ghost{border:1px solid var(--muted);border-radius:999px;color:var(--fg);text-decoration:none}.acts .ghost:hover{border-color:var(--fg);background:var(--tint2)}' +
  '.acts svg{width:14px;height:14px;flex:none}' +
  '.acts .ask{font-size:.85rem;color:var(--fg)}' +
  '.acts .danger{border-color:var(--red);color:var(--red)}.acts .danger:hover{background:var(--red);color:var(--bg)}' +
  '.add{max-width:46rem;display:grid;gap:1rem;margin:.5rem 0 0}' +
  '.add label{display:grid;gap:.35rem;font-size:.88rem;color:var(--muted)}' +
  '.add textarea{min-height:5.5rem;font:inherit;font-size:.95rem}' +
  '.add .line{display:flex;gap:.75rem 1rem;flex-wrap:wrap;align-items:start}' +
  '.add .line label{flex:1 1 12rem}' +
  '.add .every{display:flex;gap:.5rem}.add .every input{width:5rem}' +
  '.add fieldset{border:0;margin:0;padding:0;display:flex;gap:.5rem 1.25rem;flex-wrap:wrap;align-items:center;font-size:.9rem}' +
  '.add fieldset legend{font-size:.88rem;color:var(--muted);padding:0;margin:0 0 .35rem}' +
  '.add fieldset label{display:inline-flex;align-items:center;gap:.4rem;color:var(--fg);font-size:.92rem}' +
  '.add input,.add select,.add textarea{min-width:0;max-width:100%}' +
  '.add input[type=radio]{flex:none;width:auto;margin:0}' +
  '.none{color:var(--muted);font-size:.92rem;margin:.25rem 0 0}' +
  '.wk{margin:0;padding:0;list-style:none;max-width:46rem}' +
  '.wk li{display:flex;gap:.25rem 1rem;flex-wrap:wrap;align-items:baseline;padding:.6rem 0;border-top:1px solid var(--hair);font-size:.9rem;text-indent:0}.wk li::before{content:none}' +
  '.wk time{font-variant-numeric:tabular-nums;color:var(--fg);white-space:nowrap}' +
  '.wk .p{flex:1 1 14rem;min-width:0;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '</style>'

const ICON = (d: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON_CLOCK = ICON('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>')
const ICON_REPEAT = ICON('<path d="M4 11V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H5M8 21l-3-3 3-3"/>')
const ICON_PAUSE = ICON('<path d="M9 5.5v13M15 5.5v13"/>')
const ICON_PLAY = ICON('<path d="M8 5.5l11 6.5-11 6.5z"/>')
const ICON_TRASH = ICON('<path d="M4.5 7h15M10 4h4M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>')
const ICON_PLUS = ICON('<path d="M12 5v14M5 12h14"/>')

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const n = (x: number) => x.toLocaleString('en-US')

/** The datetime-local value for an instant, in the zone. */
function localValue(t: number, zone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/**
 * The schedules, add form and recent wakeups, without the page around them, so another page can
 * embed them. Forms post to `/agents/<name>/schedules`.
 */
export function schedulesBody(v: SchedulesView): string {
  const base = `/agents/${encodeURIComponent(v.agent)}`
  const action = `${base}/schedules`
  const sorted = [...v.schedules].sort((a, b) => Number(b.value.enabled === true) - Number(a.value.enabled === true) || b.rkey.localeCompare(a.rkey))
  const enabled = v.schedules.filter((s) => s.value.enabled === true).length

  const row = (s: Row<Schedule>) => {
    const on = s.value.enabled === true
    const next = nextRun(s.value, v.ran.has(s.uri), v.now)
    const repeat = s.value.intervalSeconds !== undefined
    const status = !on
      ? 'Paused'
      : next === 'due'
        ? 'Due now'
        : next === undefined
          ? 'Ran'
          : repeat
            ? `Next ${when(next, v.zone)}`
            : 'Upcoming'
    const asking = v.confirm === s.rkey
    return (
      `<li id="s-${esc(s.rkey)}"${on ? '' : ' class="off"'}>` +
      `<p class="prompt">${esc(s.value.prompt)}</p>` +
      `<p class="meta"><span>${repeat ? ICON_REPEAT : ICON_CLOCK}${esc(repeat ? `${cadence(s.value.intervalSeconds)} from ${when(s.value.startsAt, v.zone)}` : when(s.value.startsAt, v.zone))}</span>` +
      `<span class="tag">${esc(status)}</span></p>` +
      `<div class="acts">` +
      `<form method="post" action="${action}">${hidden('action', on ? 'pause' : 'resume')}${hidden('rkey', s.rkey)}` +
      (on ? `<button>${ICON_PAUSE}Pause</button>` : `<button>${ICON_PLAY}Resume</button>`) +
      `</form>` +
      (asking
        ? `<span class="ask">Delete for good?</span>` +
          `<form method="post" action="${action}">${hidden('action', 'delete')}${hidden('rkey', s.rkey)}<button class="danger">${ICON_TRASH}Delete</button></form>` +
          `<a class="ghost" href="${action}#s-${esc(s.rkey)}">Keep</a>`
        : `<a class="ghost" href="${action}?delete=${encodeURIComponent(s.rkey)}#s-${esc(s.rkey)}">${ICON_TRASH}Delete</a>`) +
      `</div></li>`
    )
  }

  const zoneOptions = zones().map((z) => `<option${z === v.zone ? ' selected' : ''}>${esc(z)}</option>`).join('')
  const unitOptions = Object.keys(UNITS).map((u) => `<option${u === 'days' ? ' selected' : ''}>${u}</option>`).join('')
  const addForm =
    `<form class="add" method="post" action="${action}">${hidden('action', 'add')}` +
    `<label>Prompt<textarea name="prompt" required maxlength="8000" placeholder="Review your pinned memory."></textarea></label>` +
    `<div class="line"><label>Starts<input type="datetime-local" name="at" required value="${localValue(v.now + 3600000 - (v.now % 3600000), v.zone)}"></label>` +
    `<label>Time zone<select name="zone">${zoneOptions}</select></label></div>` +
    `<fieldset><legend>Repeats</legend>` +
    `<label><input type="radio" name="repeat" value="once" checked>Once</label>` +
    `<label><input type="radio" name="repeat" value="every">Every</label>` +
    `<span class="every"><input type="number" name="every" min="1" value="1" aria-label="How many"><select name="unit" aria-label="Unit">${unitOptions}</select></span>` +
    `</fieldset>` +
    `<p class="acts" style="margin:0"><button>${ICON_PLUS}Add schedule</button></p>` +
    `</form>`

  const wakeRow = (w: View['wakeups'][number]) =>
    `<li><time datetime="${esc(w.value.scheduledFor)}">${esc(when(w.value.scheduledFor, v.zone))}</time>` +
    `<span class="tag">${w.value.kind === 'job' ? 'Job' : 'Schedule'}</span>` +
    `<span class="p" title="${esc(w.value.prompt)}">${esc(w.value.kind === 'job' ? w.value.prompt.split('\n')[0] : w.value.prompt)}</span>` +
    `<a href="${base}?thread=${encodeURIComponent(w.value.thread)}">${w.done ? 'Read reply' : 'Waiting'}</a></li>`

  return (
    CSS +
      (v.schedules.length ? `<p class="tally">${n(enabled)} of 100 active · ${n(v.schedules.length - enabled)} paused</p>` : '') +
      (v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : '') +
      `<section class="sch" id="list">` +
      (sorted.length ? `<ul class="rows">${sorted.map(row).join('')}</ul>` : `<p class="none">None yet.</p>`) +
      `</section>` +
      `<section class="sch" id="add"><h2>Add a schedule</h2>${addForm}</section>` +
      `<section class="sch" id="recent"><h2>Recent wakeups</h2>` +
      (v.wakeups.length ? `<ul class="wk">${v.wakeups.map(wakeRow).join('')}</ul>` : `<p class="none">None yet.</p>`) +
      `</section>`
  )
}

/** The whole page: the agent's crumbs and heading around `schedulesBody`. */
export function schedulesPage(v: SchedulesView): Page {
  const base = `/agents/${encodeURIComponent(v.agent)}`
  return page(
    200,
    `Schedules · ${v.handle} · Languid`,
    `<p class="crumbs"><a href="${base}">${esc(v.handle)}</a> /</p>` +
      `<h1>Schedules</h1>` +
      `<p class="lede">Times ${esc(v.agent)} wakes up on its own for one short turn, without tools.</p>` +
      schedulesBody(v) +
      `<p style="margin-top:3rem"><a href="${base}">Back to the chat</a> · <a href="${base}/settings">Settings</a> · <a href="${base}/memory">Memory</a> · <a href="${base}/records">Records</a> · <a href="${base}/evals">Evals</a></p>`,
    { path: `${base}/schedules`, app: true },
  )
}
type View = SchedulesView
