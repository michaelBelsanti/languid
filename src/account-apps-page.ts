// An agent's Apps tab (`/agents/<name>/apps`): the apps on the account it operates, one row each with how many items it
// holds and what the agent may do there (Read, Write, Delete: Always, Ask or Never), opening to each kind of item (its name,
// and its NSID in small mono) with its own gates, linked to the Records navigator. A gate the owner didn't set shows what it
// inherits, faint; pressing one cycles Always, Ask, Never, then back to inheriting. Turning on Bluesky writes goes through
// its own page first, which labels the account as automated. Under the apps, the agent's recent changes, each with Undo
// (a run of several with Undo run). Standard rows, no sentences.

import { appOf, countLabel, kindOne, kindPlural, type AccountApp } from './account-apps.ts'
import { gateAt, nextGate, type AccountGates, type Gate, type GateAction, type Resolved } from './account-gates.ts'
import type { AccountChange } from './account-writes.ts'
import { navHref } from './records-page.ts'
import { CHEVRON, KIT_CSS, notice } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, page, toast, type Page } from './web.ts'

export interface AccountAppsView {
  agent: string
  /** The account's DID: kinds link to its public repo in the Records navigator. */
  did: string
  apps: AccountApp[]
  /** The owner's gates (AgentConfig.accountGates). */
  gates?: AccountGates
  /** The change log, newest first. */
  changes?: { rkey: string; value: AccountChange }[]
  /** Why the listing couldn't be read, when it couldn't. */
  error?: string
  /** What the last action did (a toast). */
  done?: { text: string; error?: boolean }
  /** The owner's time zone, for dates. */
  zone?: string
  /** The app whose row starts open (its namespace), after a gate on it changed. */
  open?: string
}

const CSS =
  '<style>' +
  '.aa{max-width:52rem;margin:var(--s-5) 0 var(--s-6)}' +
  '.aa-row{display:grid;grid-template-columns:minmax(0,1fr) 5rem 4.25rem 4.25rem 4.25rem 1rem;align-items:center;gap:var(--s-2);min-height:3.5rem;padding:var(--s-2);color:var(--fg);text-decoration:none}' +
  '.aa-head{min-height:0;padding-top:0;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);border-bottom:var(--hairline) solid var(--hair)}' +
  '.aa-head span{color:var(--muted);font-size:var(--t-xs)}' +
  '.aa details{border-bottom:var(--hairline) solid var(--hair)}' +
  '.aa summary{list-style:none;cursor:pointer}.aa summary::-webkit-details-marker{display:none}' +
  '.aa summary:hover,.aa .aa-kind:hover{background:var(--tint)}' +
  '.aa .k-chev{width:1rem;height:1rem;color:var(--faint)}' +
  '.aa summary .k-chev{transition:transform var(--fast) ease-out}.aa details[open]>summary .k-chev{transform:rotate(90deg)}' +
  '.aa-name{min-width:0}.aa-name b,.aa-name a{display:block;font-weight:var(--w-regular);font-size:var(--t-md);color:var(--fg);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.aa-name a:hover{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}' +
  '.aa-name small{display:block;font-size:var(--t-sm);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.aa-name code{display:block;margin:0;padding:0;background:none;font-size:var(--t-xs);color:var(--muted);overflow-wrap:anywhere}' +
  '.aa-n,.aa-r{font-size:var(--t-sm);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.aa-n{color:var(--muted)}' +
  '.aa-g{justify-self:end;font-size:var(--t-sm);white-space:nowrap}.aa-g.inh{color:var(--faint)}' +
  '.app-body>main .aa button.aa-g{height:auto;padding:var(--s-1) 0;border:0;border-radius:0;background:none;color:var(--fg);font-size:var(--t-sm);line-height:1.3;cursor:pointer}' +
  '.app-body>main .aa button.aa-g.inh{color:var(--faint)}.app-body>main .aa button.aa-g:hover{background:none;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}' +
  '.aa ul{list-style:none;margin:0;padding:0 0 var(--s-2)}.aa li{margin:0;padding:0;text-indent:0}.aa li::before{content:none}' +
  '.aa-kind{min-height:3rem}.aa-kind .aa-name{padding-left:var(--s-4)}.aa-kind .aa-name a{font-size:var(--t-sm)}' +
  '.aa-cnt{display:none}' +
  '.aa .k-empty{margin:0}' +
  '.aa-ch{max-width:52rem}.aa-ch .k-do button{height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}' +
  '@media(max-width:47.99rem){.aa-row{grid-template-columns:minmax(0,1fr) 3.5rem 3.5rem 3.5rem 1rem;gap:var(--s-2);padding-left:var(--s-1);padding-right:var(--s-1)}' +
  '.aa-row>.aa-n{display:none}.aa-cnt{display:inline}.aa-kind .aa-name{padding-left:var(--s-3)}}' +
  '</style>'

const GATE_WORD: Record<Gate, string> = { always: 'Always', ask: 'Ask', never: 'Never' }
const ACTION_WORD: Record<GateAction, string> = { read: 'Read', write: 'Write', delete: 'Delete' }

/** A date as a row shows it: 3 Dec 2026, in the owner's zone. */
function day(iso: string, zone?: string, time = false): string {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  const o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', ...(time ? { hour: '2-digit', minute: '2-digit', hour12: false } : { year: 'numeric' }) }
  try {
    return d.toLocaleString('en-GB', { ...o, ...(zone ? { timeZone: zone } : {}) })
  } catch {
    return d.toLocaleString('en-GB', { ...o, timeZone: 'UTC' })
  }
}

/** One gate cell: plain text where nothing can change it (Languid's own records), else a button that sets the next value. */
function gateCell(key: string, label: string, action: GateAction, r: Resolved, canInherit: boolean): string {
  const word = GATE_WORD[r.gate]
  const faint = !r.owner
  if (r.from === 'floor' || action === 'read') return `<span class="aa-g${faint ? ' inh' : ''}">${word}</span>`
  // Bluesky while read only: its Never is the label's, not the owner's; pressing it goes to the label's page.
  // The owner's own value cycles on to inheriting again; an inherited one to the value after what it shows.
  const next = r.from === 'bluesky' ? 'always' : r.owner ? (nextGate(r.gate, canInherit) ?? 'inherit') : nextGate(r.gate, false)!
  const nextWord = next === 'inherit' ? 'inherit' : GATE_WORD[next as Gate]
  return (
    `<button class="aa-g${faint ? ' inh' : ''}" form="aa-gate" name="set" value="${esc(`${key}|${action}|${next}`)}" ` +
    `aria-label="${esc(`${ACTION_WORD[action]} for ${label}: ${word}${faint ? ' (inherited)' : ''}. Change to ${nextWord}`)}">${word}</button>`
  )
}

/** What a change did, in words: "Added a post", "Deleted 6 likes", "Undid: Added a post". */
function changeWords(list: AccountChange[]): string {
  const past = (a: AccountChange['action']) => (a === 'create' ? 'Added' : a === 'update' ? 'Changed' : 'Deleted')
  const nsid = (uri: string) => uri.split('/')[3] ?? ''
  const first = list[0]
  const undo = first.undoes ? 'Undid: ' : ''
  if (list.length === 1) return `${undo}${past(first.action)} ${kindOne(nsid(first.uri))}`
  const same = list.every((c) => c.action === first.action && c.uri.split('/')[3] === first.uri.split('/')[3])
  return same ? `${undo}${past(first.action)} ${list.length} ${kindPlural(nsid(first.uri))}` : `${undo}${list.length} changes`
}

/** The change log as rows: a run's changes together, newest first, at most `max` rows. */
export function changeRows(changes: { rkey: string; value: AccountChange }[], base: string, zone?: string, max = 20): string {
  const groups: { run?: string; list: { rkey: string; value: AccountChange }[] }[] = []
  for (const c of changes) {
    if (c.value.status === 'planned') continue
    const last = groups[groups.length - 1]
    if (last && c.value.run && last.run === c.value.run && !!last.list[0].value.undoes === !!c.value.undoes) last.list.push(c)
    else groups.push({ run: c.value.run, list: [c] })
  }
  if (!groups.length) return '<p class="k-empty">No changes yet</p>'
  const rows = groups.slice(0, max).map((g) => {
    const values = g.list.map((c) => c.value)
    const apps = [...new Set(values.map((v) => appOf(v.uri.split('/')[3] ?? '').name))].join(', ')
    const failed = values.every((v) => v.status === 'failed')
    const open = g.list.filter((c) => c.value.status === 'applied' && !c.value.undoneBy && !c.value.undoes)
    const undone = !failed && !open.length && values.some((v) => v.undoneBy)
    const facts = [apps, day(values[0].createdAt, zone, true), failed ? 'Failed' : '', undone ? 'Undone' : ''].filter(Boolean).join(' · ')
    const action = !open.length
      ? ''
      : g.list.length === 1 || !g.run
        ? `<form method="post" action="${esc(`${base}/apps`)}"><input type="hidden" name="action" value="undo"><input type="hidden" name="change" value="${esc(open[0].rkey)}"><button>Undo</button></form>`
        : `<form method="post" action="${esc(`${base}/apps`)}"><input type="hidden" name="action" value="undo-run"><input type="hidden" name="run" value="${esc(g.run)}"><button>Undo run</button></form>`
    return `<li><div class="k-row"><div class="k-main"><span class="k-title">${esc(changeWords(values))}</span><span class="k-sub">${esc(facts)}</span></div>${action ? `<div class="k-do">${action}</div>` : ''}</div></li>`
  })
  return `<ul class="k-list">${rows.join('')}</ul>`
}

export function accountAppsPage(v: AccountAppsView): Page {
  const base = agentBase(v.agent)
  const repo = { where: 'repo' as const, did: v.did }
  const g = v.gates
  const cells = (key: string, label: string, canInherit: boolean) =>
    (['read', 'write', 'delete'] as const)
      .map((a) => gateCell(key, label, a, gateAt(g, key, a), canInherit))
      .join('')
  const app = (a: AccountApp) => {
    const updated = a.latest ? day(a.latest, v.zone) : ''
    const count = countLabel(a.count, a.capped)
    const kinds = a.collections
      .map(
        (c) =>
          `<li><div class="aa-row aa-kind"><span class="aa-name"><a href="${esc(navHref(v.agent, repo, c.nsid))}">${esc(c.name)}</a><code>${esc(c.nsid)}</code></span>` +
          `<span class="aa-n">${esc(countLabel(c.count, c.capped))}</span>${cells(c.nsid, `${a.name} ${c.name}`, true)}<span></span></div></li>`,
      )
      .join('')
    const small = [`<span class="aa-cnt">${esc(count)}${updated ? ' · ' : ''}</span>`, updated ? `Updated ${esc(updated)}` : ''].join('')
    return (
      `<details${a.id === v.open ? ' open' : ''}><summary class="aa-row"><span class="aa-name"><b>${esc(a.name)}</b>${count || updated ? `<small>${small}</small>` : ''}</span>` +
      `<span class="aa-n">${esc(count)}</span>${cells(`${a.id}.*`, a.name, true)}${CHEVRON}</summary><ul>${kinds}</ul></details>`
    )
  }
  const body = v.error ? notice({ text: v.error, error: true }) : v.apps.length ? v.apps.map(app).join('') : '<p class="k-empty">No apps yet</p>'
  return page(
    200,
    'Apps · Languid',
    KIT_CSS +
      CSS +
      AGENT_HEAD('apps') +
      `<form id="aa-gate" method="post" action="${esc(`${base}/apps`)}"><input type="hidden" name="action" value="gate"></form>` +
      `<div class="aa"><div class="aa-row aa-head"><span>App</span><span class="aa-n">Items</span><span class="aa-g">Read</span><span class="aa-g">Write</span><span class="aa-g">Delete</span><span></span></div>${body}</div>` +
      `<section class="k-sec aa-ch"><header><h2>Recent changes</h2></header>${changeRows(v.changes ?? [], base, v.zone)}</section>` +
      toast(v.done),
    { path: `${base}/apps`, app: true },
  )
}

/** The page that turns on Bluesky writes: the label first. Carries the gate the owner pressed, set once they confirm. */
export function blueskyLabelPage(v: { agent: string; key: string; action: GateAction; gate: Gate; error?: string }): Page {
  const base = agentBase(v.agent)
  return page(
    200,
    'Apps · Languid',
    KIT_CSS +
      '<style>.app-body>main h2.aa-confirm{margin:var(--s-1) 0 var(--s-5);font-size:var(--d-sm)}.aa-confirm-do{display:flex;flex-wrap:wrap;gap:var(--s-3);align-items:center}</style>' +
      AGENT_HEAD('apps') +
      `<div class="k-sec aa-confirm-page"><p class="k-crumb"><a href="${esc(`${base}/apps`)}">Apps</a></p>` +
      `<h2 class="aa-confirm">Label this account as automated?</h2>` +
      (v.error ? notice({ text: v.error, error: true }) : '') +
      `<form method="post" action="${esc(`${base}/apps`)}" class="aa-confirm-do">` +
      `<input type="hidden" name="action" value="label-bluesky"><input type="hidden" name="key" value="${esc(v.key)}"><input type="hidden" name="act" value="${esc(v.action)}"><input type="hidden" name="gate" value="${esc(v.gate)}">` +
      `<a class="k-btn" href="${esc(`${base}/apps`)}">Cancel</a><button class="k-primary">Label and turn on</button></form></div>`,
    { path: `${base}/apps`, app: true },
  )
}

