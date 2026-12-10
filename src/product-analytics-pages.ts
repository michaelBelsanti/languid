// Settings → Languid Analytics: /analytics lists an owner's projects and makes new ones;
// /analytics/<id> is one project: its key and snippet, the latest events, counts per day, a funnel,
// and the events it accepts (src/analytics-projects.ts).

import type { EventType, PropType, Series } from './analytics/index.ts'
import type { Project, RecentEvent, SeenEvent } from './analytics-projects.ts'
import type { Page } from './oauth.ts'
import { CHEVRON, KIT_CSS, notice, section, tag } from './ui-kit.ts'
import { COPY_INNER, DOCS_JS_HREF, esc, toast, page } from './web.ts'

const STYLE =
  '<style>' +
  '.pa-pick{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center;margin:0 0 var(--s-3)}.pa-pick label{font-size:var(--t-sm);color:var(--muted)}' +
  '.pa-pick select{width:auto;min-width:6rem;max-width:12rem;margin:0}' +
  '.pa-tbl{overflow-x:auto;max-width:46rem}.pa-tbl table{border-collapse:collapse;width:100%;font-size:var(--t-sm)}' +
  '.pa-tbl th{text-align:left;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);padding:var(--s-2);border-bottom:var(--hairline) solid var(--hair);white-space:nowrap}' +
  '.pa-tbl td{padding:var(--s-2);border-bottom:var(--hairline) solid var(--hair);font-variant-numeric:tabular-nums;white-space:nowrap}.pa-tbl td.wrap{white-space:normal}' +
  '.pa-tbl .bar{display:block;height:4px;background:var(--fg);opacity:.55;border-radius:2px;margin-top:3px;min-width:1px}' +
  '.pa-tbl .pct{color:var(--muted);margin-left:var(--s-1)}' +
  '.pa-steps{display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4);margin:0 0 var(--s-3)}.pa-steps label{display:flex;gap:var(--s-1);align-items:center;font-size:var(--t-sm);white-space:nowrap}.pa-steps input{flex:none;width:auto;height:auto;padding:0;margin:0;accent-color:var(--fg)}' +
  '.pa-code{max-width:46rem}.pa-code pre{white-space:pre-wrap;word-break:break-all}' +
  '.pa-define textarea{width:100%;min-height:6rem;font-family:var(--mono,ui-monospace,monospace);font-size:var(--t-sm);border-radius:var(--r-block);padding:var(--s-2) var(--s-3)}' +
  '.pa-define .pa-check{display:flex;gap:var(--s-2);align-items:center}.pa-define .pa-check input{width:auto;height:auto;margin:0;accent-color:var(--fg)}' +
  '.k-log>li code{font-size:var(--t-xs)}.pa-types .k-title,.pa-types .k-sub{white-space:normal}' +
  '</style>'

const num = (n: number) => n.toLocaleString('en-US')
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–')
const block = (text: string, label = 'Copy') => `<div class="cmd pa-code"><pre><code>${esc(text)}</code></pre><button type="button" class="copy" aria-label="${esc(label)}" hidden>${COPY_INNER}</button></div>`

/** The snippet for a site's pages: a stub that queues calls until /static/analytics.js loads, then init. */
export function snippet(origin: string, key: string): string {
  return (
    `<script>\n` +
    `!function(w,d){if(w.languid)return;var q=[],l=w.languid={_q:q};['init','capture','identify','reset','opt_in_capturing','opt_out_capturing'].forEach(function(m){l[m]=function(){q.push([m].concat([].slice.call(arguments)))}});var s=d.createElement('script');s.async=1;s.src='${origin}/static/analytics.js';d.head.appendChild(s)}(window,document);\n` +
    `languid.init('${key}', { api_host: '${origin}' })\n` +
    `</script>`
  )
}

/** A test event with curl. */
export function curlExample(origin: string, key: string): string {
  return `curl -X POST ${origin}/i/v0/e/ \\\n  -H 'Content-Type: application/json' \\\n  -d '{"api_key":"${key}","event":"$pageview","distinct_id":"test-user","properties":{"$pathname":"/welcome","$consent":true}}'`
}

const head = (title: string, sub: string, crumb?: string) =>
  `${crumb ? `<p class="k-crumb">${crumb}</p>` : ''}<div class="k-head"><div><h1>${esc(title)}</h1><p>${sub}</p></div></div>`

/** `/analytics`: the owner's projects, and a form to make one. */
export function projectsPage(v: { projects: Project[]; notice?: { text: string; error?: boolean } }): Page {
  const list = v.projects.length
    ? `<ul class="k-list">${v.projects.map((p) => `<li><a class="k-row" href="/analytics/${esc(p.id)}"><span class="k-main"><span class="k-title">${esc(p.name)}</span><span class="k-sub">${esc(p.key)}</span></span><span class="k-meta">Made ${esc(p.createdAt.slice(0, 10))}</span>${CHEVRON}</a></li>`).join('')}</ul>`
    : '<p class="k-empty">No projects yet.</p>'
  const make =
    `<form class="k-inline" method="post" action="/analytics"><input type="hidden" name="action" value="create">` +
    `<input name="name" placeholder="For example, My app" aria-label="Project name" maxlength="60" autocomplete="off" required><button class="k-primary">Make project</button></form>`
  return page(
    200,
    'Languid Analytics · Languid',
    KIT_CSS + STYLE +
      head('Languid Analytics', 'Count what people do in your own app or site. <a href="/docs/analytics" target="_blank" rel="noopener">Docs</a> · <a href="/docs/analytics-quickstart" target="_blank" rel="noopener">Quick start</a>') +
      toast(v.notice) +
      section('Projects', list) +
      section('New project', make + '<p class="k-tip">Each project has its own key and its own private space for its events.</p>'),
    { app: true, settings: true, script: 'only' },
  )
}

export interface ProjectView {
  origin: string
  project: Project
  types: EventType[]
  recent: RecentEvent[]
  seen: SeenEvent[]
  trends: { event: string; days: number; split?: string; series: Series; totals: Record<string, number> }
  funnel: { steps: { event: string; count: number }[]; days: number }
  /** A name to fill the Define form with (from Seen but not defined). */
  define?: SeenEvent
  readError?: string
  notice?: { text: string; error?: boolean }
}

const RESULT: Record<RecentEvent['result'], string> = {
  saved: 'Saved',
  'no-consent': 'Not saved: no consent',
  once: 'Not saved: already counted once for this person',
  ignored: 'Not saved: a PostHog event Languid doesn’t keep',
  refused: 'Not saved',
}

const PROP_TEXT = (p: PropType) => (p.type === 'enum' ? `one of ${p.values.join(', ')}` : p.type === 'int' ? 'a whole number' : p.type === 'bool' ? 'true or false' : p.type === 'route' ? 'a page path' : p.type === 'duration' ? 'milliseconds' : 'a version')

/** `/analytics/<id>`: one project. */
export function projectPage(v: ProjectView): Page {
  const p = v.project
  const base = `/analytics/${encodeURIComponent(p.id)}`
  const option = (value: string, label: string, chosen: boolean) => `<option value="${esc(value)}"${chosen ? ' selected' : ''}>${esc(label)}</option>`

  const setup =
    `<p class="k-tip" style="margin:0 0 var(--s-2)">Paste this before <code>&lt;/head&gt;</code> on every page. <a href="/docs/analytics-quickstart" target="_blank" rel="noopener">Quick start</a></p>` +
    block(snippet(v.origin, p.key), 'Copy snippet') +
    `<p class="k-tip" style="margin:var(--s-4) 0 var(--s-2)">Or send a test event from a terminal:</p>` +
    block(curlExample(v.origin, p.key), 'Copy command')

  const recent = v.recent.length
    ? `<ul class="k-log">${v.recent.slice(0, 20).map((e) => `<li><time datetime="${esc(e.at)}">${esc(e.at.slice(11, 19))} UTC</time><span><code>${esc(e.event)}</code> · <span class="${e.result === 'refused' ? 'err' : ''}">${esc(RESULT[e.result])}${e.detail && e.result === 'refused' ? `: ${esc(e.detail)}` : ''}</span>${e.props && Object.keys(e.props).length ? `<br><span class="muted">${Object.entries(e.props).map(([k, x]) => `${esc(k)}=${esc(String(x))}`).join(' · ')}</span>` : ''}</span></li>`).join('')}</ul>`
    : '<p class="k-empty">No events yet. Paste the snippet, or send the test event above, then reload this page.</p>'

  const seen = v.seen.length
    ? section('Sent but not defined', `<ul class="k-list">${v.seen.map((s) => `<li><a class="k-row" href="${base}?define=${encodeURIComponent(s.name)}#define"><span class="k-main"><span class="k-title"><code>${esc(s.name)}</code></span><span class="k-sub">${Object.keys(s.props).length ? `Properties: ${Object.keys(s.props).map(esc).join(', ')}` : 'No properties'}</span></span><span class="k-meta">${num(s.count)} not saved</span>${CHEVRON}</a></li>`).join('')}</ul><p class="k-tip">Define an event to start saving it. Events sent before then aren’t kept.</p>`)
    : ''

  const t = v.trends
  const type = v.types.find((x) => x.name === t.event)
  const splits = type ? Object.entries(type.props).filter(([, x]) => x.type !== 'int' && x.type !== 'duration').map(([k]) => k) : []
  const values = t.series.values.slice(0, 5)
  const max = Math.max(1, ...t.series.rows.map((r) => r.total))
  const counts =
    `<form class="pa-pick" method="get" action="${base}">` +
    `<label for="pa-event">Event</label><select id="pa-event" name="event">${v.types.map((x) => option(x.name, x.name, x.name === t.event)).join('')}</select>` +
    `<label for="pa-split">Split by</label><select id="pa-split" name="split">${option('', 'nothing', !t.split)}${splits.map((s) => option(s, s, s === t.split)).join('')}</select>` +
    `<label for="pa-days">Days</label><select id="pa-days" name="days">${[7, 30, 90].map((d) => option(String(d), String(d), d === t.days)).join('')}</select>` +
    `<button type="submit">Show</button></form>` +
    `<div class="pa-tbl"><table><thead><tr><th>Day (UTC)</th><th>Events</th><th>People</th>${values.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>` +
    [...t.series.rows].reverse().map((r) => `<tr><td>${esc(r.day)}</td><td>${num(r.total)}<span class="bar" style="width:${Math.round((r.total / max) * 100)}%"></span></td><td>${num(r.unique)}</td>${values.map((x) => `<td>${num(r.split[x] ?? 0)}</td>`).join('')}</tr>`).join('') +
    `</tbody></table></div>`

  const f = v.funnel
  const chosen = new Set(f.steps.map((s) => s.event))
  const funnel =
    `<form method="get" action="${base}#funnel"><input type="hidden" name="event" value="${esc(t.event)}"><div class="pa-steps">` +
    v.types.map((x) => `<label><input type="checkbox" name="step" value="${esc(x.name)}"${chosen.has(x.name) ? ' checked' : ''}>${esc(x.name)}</label>`).join('') +
    `</div><div class="pa-pick"><label for="pa-fdays">Days</label><select id="pa-fdays" name="fdays">${[7, 30, 90].map((d) => option(String(d), String(d), d === f.days)).join('')}</select><button type="submit">Show</button></div></form>` +
    (f.steps.length < 2
      ? '<p class="k-tip">Pick two events or more, in the order people do them.</p>'
      : `<div class="pa-tbl"><table><thead><tr><th>Step</th><th>People</th><th>Of the step before</th></tr></thead><tbody>` +
        f.steps.map((s, i) => `<tr><td><code>${esc(s.event)}</code></td><td>${num(s.count)}</td><td>${i ? pct(s.count, f.steps[i - 1].count) : '–'}</td></tr>`).join('') +
        `</tbody></table></div><p class="k-tip">A person counts at a step after doing every step before it, in order, within the last ${f.days} days.</p>`)

  const typeRows =
    `<ul class="k-list pa-types">` +
    v.types.map((x) => {
      const props = Object.entries(x.props).map(([k, pt]) => `${esc(k)} (${esc(PROP_TEXT(pt))})`).join('; ')
      const remove = x.name.startsWith('$')
        ? '<span class="k-meta">Built in</span>'
        : `<div class="k-do"><form method="post" action="${base}"><input type="hidden" name="action" value="undefine"><input type="hidden" name="name" value="${esc(x.name)}"><button class="k-quiet">Stop saving</button></form></div>`
      return `<li><div class="k-row"><span class="k-main"><span class="k-title"><code>${esc(x.name)}</code> ${x.class === 'usage' ? tag('Needs consent') : tag('Always saved', 'on')}</span><span class="k-sub" title="${esc(x.description)}">${esc(x.description)}${props ? ` Properties: ${props}.` : ''} Kept ${x.retentionDays} days.</span></span><span class="k-meta">${num(t.totals[x.name] ?? 0)} in ${t.days} days</span>${remove}</div></li>`
    }).join('') +
    `</ul>`

  const d = v.define
  const propLines = d ? Object.entries(d.props).map(([k, kind]) => `${k}: ${kind === 'enum' ? 'enum value-one, value-two' : kind}`).join('\n') : ''
  const define =
    `<details class="pa-define" id="define"${d ? ' open' : ''}><summary>Define an event</summary>` +
    `<form class="k-form" method="post" action="${base}"><input type="hidden" name="action" value="define">` +
    `<label for="pa-name">Name</label><input id="pa-name" name="name" required maxlength="64" placeholder="signed_up" value="${esc(d?.name ?? '')}" autocomplete="off" spellcheck="false">` +
    `<label for="pa-desc">What it means</label><input id="pa-desc" name="description" required maxlength="300" placeholder="Made an account." autocomplete="off">` +
    `<label for="pa-class">When to save it</label><select id="pa-class" name="class">${option('usage', 'Only for people who agreed (usage)', true)}${option('essential', 'Always (essential)', false)}</select>` +
    `<label for="pa-subject">Who it’s about</label><select id="pa-subject" name="subject">${option('pseudonym', 'A code for each person, made from their ID', true)}${option('none', 'Nobody: count only', false)}</select>` +
    `<label for="pa-props">Properties, one per line</label><textarea id="pa-props" name="props" placeholder="plan: enum free, pro, team&#10;seats: int&#10;trial: bool&#10;page: route" spellcheck="false">${esc(propLines)}</textarea>` +
    `<label for="pa-days-keep">Days to keep each event</label><input id="pa-days-keep" name="retention" type="number" min="1" max="400" value="90">` +
    `<label class="pa-check"><input type="checkbox" name="once" value="1"> Once per person (later ones aren’t saved)</label>` +
    `<button class="k-primary">Save event</button></form>` +
    `<p class="k-tip">Property types: <code>enum</code> (a word from your list), <code>int</code>, <code>bool</code>, <code>route</code> (a page path), <code>duration</code> (milliseconds), <code>version</code>. There’s no free-text type, so nothing a person types can be saved.</p></details>`

  const danger =
    `<div class="k-danger"><details><summary>Delete this project</summary><p class="k-tip">Deletes every event and count in it, and the key stops working.</p>` +
    `<form method="post" action="${base}"><input type="hidden" name="action" value="delete"><button class="k-danger-go">Delete ${esc(p.name)}</button></form></details></div>`

  return page(
    200,
    `${p.name} · Languid`,
    KIT_CSS + STYLE +
      head(p.name, `Project key <code>${esc(p.key)}</code> · <a href="/docs/analytics-project" target="_blank" rel="noopener">Guide</a>`, '<a href="/analytics">Languid Analytics</a>') +
      (v.readError ? notice({ text: v.readError, error: true }) : '') + toast(v.notice) +
      section('Add to your site', setup) +
      section('Latest events', recent, `<a href="${base}">Reload</a>`) +
      seen +
      `<div id="counts"></div>` + section('Counts per day', counts) +
      `<div id="funnel"></div>` + section('Funnel', funnel) +
      section('Events this project saves', typeRows + define) +
      danger +
      `<script src="${DOCS_JS_HREF}" defer></script>`,
    { app: true, settings: true, script: 'only' },
  )
}

/** The Define form's props text ("plan: enum free, pro") as prop types; throws with the line that's wrong. */
export function parseProps(text: string): Record<string, PropType> {
  const out: Record<string, PropType> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const m = /^([A-Za-z][A-Za-z0-9_]*)\s*:\s*(enum|int|bool|route|duration|version)\b\s*(.*)$/.exec(line)
    if (!m) throw new Error(`“${line}” should look like plan: enum free, pro or seats: int`)
    const [, name, type, rest] = m
    if (type === 'enum') {
      const values = rest.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
      if (!values.length) throw new Error(`${name}: list the values after enum, like plan: enum free, pro`)
      out[name] = { type: 'enum', values }
    } else out[name] = { type } as PropType
  }
  return out
}
