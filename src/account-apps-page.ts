// An agent's Apps (`/agents/<name>/apps`): the one page for the apps on the account it operates (Cameron, 2026-12-16: one
// Apps page, not one in Settings and one on the agent). A row per app saying what wakes the agent there, whether it posts
// and what it may write, opening to the app's own page (`/agents/<name>/apps/<app>`): its Wakes on and Can (Bluesky,
// Tangled, Delvetown), then Read, Write and Delete for each kind of item it holds (Always, Ask or Never; a gate the owner
// didn't set shows what it inherits, faint; pressing one cycles on), linked to the Records navigator, and its recent
// changes with Undo. Turning on Bluesky writes goes through its own page first, which labels the account as automated.
// Colibri's page is src/colibri-page.ts. Standard rows, no sentences.

import { appOf, countLabel, kindOne, kindPlural, type AccountApp } from './account-apps.ts'
import { gateAt, nextGate, type AccountGates, type Gate, type GateAction, type Resolved } from './account-gates.ts'
import type { AccountChange } from './account-writes.ts'
import { navHref } from './records-page.ts'
import type { Choice } from './abilities.ts'
import { CONNECTION_MARKS } from './connection-icons.ts'
import { CHEVRON, KIT_CSS, notice, section, tag } from './ui-kit.ts'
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
  /** What wakes the agent and what it joined, app by app. */
  hub?: AppsHub
}

const CSS =
  '<style>' +
  '.aa{max-width:52rem}' +
  '.aa-row{display:grid;grid-template-columns:minmax(0,1fr) 5rem 4.25rem 4.25rem 4.25rem 1rem;align-items:center;gap:var(--s-2);min-height:3.5rem;padding:var(--s-2);color:var(--fg);text-decoration:none}' +
  '.aa-head{min-height:0;padding-top:0;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);border-bottom:var(--hairline) solid var(--hair)}' +
  '.aa-head span{color:var(--muted);font-size:var(--t-xs)}' +
  '.aa>.aa-app,.aa>.aa-kind{border-bottom:var(--hairline) solid var(--hair)}.aa .aa-kind:hover{background:var(--tint)}' +
  '.aa .k-chev{width:1rem;height:1rem;color:var(--faint)}' +
  '.aa-name{min-width:0}.aa-name b,.aa-name a{display:block;font-weight:var(--w-regular);font-size:var(--t-md);color:var(--fg);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.aa-name a:hover{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}' +
  '.aa-name small{display:block;font-size:var(--t-sm);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.aa-name code{display:block;margin:0;padding:0;background:none;font-size:var(--t-xs);color:var(--muted);overflow-wrap:anywhere}' +
  '.aa-n,.aa-r{font-size:var(--t-sm);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.aa-n{color:var(--muted)}' +
  '.aa-g{justify-self:end;font-size:var(--t-sm);white-space:nowrap}.aa-g.inh{color:var(--faint)}' +
  '.app-body>main .aa button.aa-g{height:auto;padding:var(--s-1) 0;border:0;border-radius:0;background:none;color:var(--fg);font-size:var(--t-sm);line-height:1.3;cursor:pointer}' +
  '.app-body>main .aa button.aa-g.inh{color:var(--faint)}.app-body>main .aa button.aa-g:hover{background:none;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}' +
  '.aa ul{list-style:none;margin:0;padding:0 0 var(--s-2)}.aa li{margin:0;padding:0;text-indent:0}.aa li::before{content:none}' +
  '.aa-app{min-height:3rem}.aa-kind{min-height:3rem}.aa-kind .aa-name{padding-left:var(--s-4)}.aa-kind .aa-name a{font-size:var(--t-sm)}' +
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
export function changeRows(changes: { rkey: string; value: AccountChange }[], base: string, zone?: string, max = 20, /** The app page to come back to after Undo. */ back?: string): string {
  const backField = back ? `<input type="hidden" name="back" value="${esc(back)}">` : ''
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
        ? `<form method="post" action="${esc(`${base}/apps`)}"><input type="hidden" name="action" value="undo">${backField}<input type="hidden" name="change" value="${esc(open[0].rkey)}"><button>Undo</button></form>`
        : `<form method="post" action="${esc(`${base}/apps`)}"><input type="hidden" name="action" value="undo-run">${backField}<input type="hidden" name="run" value="${esc(g.run)}"><button>Undo run</button></form>`
    return `<li><div class="k-row"><div class="k-main"><span class="k-title">${esc(changeWords(values))}</span><span class="k-sub">${esc(facts)}</span></div>${action ? `<div class="k-do">${action}</div>` : ''}</div></li>`
  })
  return `<ul class="k-list">${rows.join('')}</ul>`
}

/** The apps Languid knows by more than their records: each has its own page at /agents/<a>/apps/<slug>, and the namespace its records are under. */
export const APP_PAGES: readonly { slug: string; ns: string; name: string }[] = [
  { slug: 'bluesky', ns: 'app.bsky', name: 'Bluesky' },
  { slug: 'tangled', ns: 'sh.tangled', name: 'Tangled' },
  { slug: 'colibri', ns: 'social.colibri', name: 'Colibri' },
  { slug: 'delvetown', ns: 'town.delve', name: 'Delvetown' },
]
/** An app's page address segment: its slug when it has one, else its namespace (ai.languid). */
export const appSlug = (ns: string) => APP_PAGES.find((a) => a.ns === ns)?.slug ?? ns
/** The namespace an app page's slug names. */
export const appNamespace = (slug: string) => APP_PAGES.find((a) => a.slug === slug)?.ns ?? slug

type Wake = 'mention' | 'reply' | 'quote'
/** What the Apps page says about the apps that wake the agent or that it joins (the service fills it in). */
export interface AppsHub {
  bluesky: { wake: Wake[]; post: Choice }
  tangled?: { on: boolean; watching: number }
  delve?: { wake: Wake[]; post: Choice }
  /** Colibri is on for this service; `spaces` whether the agent has joined one; `listening` false for an agent on its owner's unlabelled account. */
  colibri?: { spaces: boolean; listening?: boolean }
  /** Apps the agent signs in to as its own account (CONNECT_APPS). */
  connect: { id: string; name: string; what: string; connected: boolean; status?: 'ok' | 'auth' | 'error' }[]
  /** The atproto Connections (src/connections.ts): joined ones are apps here, the rest Join rows. */
  join: { id: string; name: string; what: string; auth: string; connected: boolean }[]
  /** In Delvetown already (joined in the browser) though not connected here. */
  delveMember?: boolean
}

const WAKE_WORD = { mention: 'mentions', reply: 'replies', quote: 'quotes' } as const
const wakeWords = (w: Wake[]) => {
  const words = w.map((x) => WAKE_WORD[x])
  return words.length ? `Wakes on ${words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]}` : 'Doesn’t wake'
}
const postWords = (c: Choice) => (c === 'always' ? 'Posts without asking' : c === 'ask' ? 'Posts ask first' : 'Doesn’t post')
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const av = (letter: string, mark?: string) =>
  `<span class="k-av" aria-hidden="true">${mark && CONNECTION_MARKS[mark] ? `<svg viewBox="0 0 24 24"><path d="${CONNECTION_MARKS[mark]}"/></svg>` : esc(letter)}</span>`
const linkRow = (href: string, title: string, line: string, mark?: string, right = '') =>
  `<li><a class="k-row" href="${esc(href)}">${av(title.slice(0, 1).toUpperCase(), mark)}<span class="k-main"><span class="k-title">${esc(title)}</span>${line ? `<span class="k-sub">${esc(line)}</span>` : ''}</span>${right}${CHEVRON}</a></li>`
const plainRow = (title: string, line: string, right: string, mark?: string) =>
  `<li><div class="k-row">${av(title.slice(0, 1).toUpperCase(), mark)}<span class="k-main"><span class="k-title">${esc(title)}</span>${line ? `<span class="k-sub">${esc(line)}</span>` : ''}</span><span class="k-do">${right}</span></div></li>`

const HUB_CSS =
  '<style>' +
  '.k-row .k-av{border-color:var(--fg);color:var(--fg)}.k-row .k-av svg{width:1rem;height:1rem;fill:currentColor}' +
  '.k-row .k-do button.k-quiet{color:var(--muted)}.app-body>main .k-row .k-do button.k-quiet:hover{color:var(--fg)}' +
  '.ap-join{display:flex;gap:var(--s-2);align-items:center}.ap-join input{flex:0 1 9rem;width:9rem;min-width:0}.ap-join button{flex:none;white-space:nowrap}' +
  '@media (max-width:560px){.ap-join input{flex-basis:6.5rem;width:6.5rem}}' +
  '</style>'

/**
 * An agent's Apps (Cameron, 2026-12-16: "Why do we have two apps pages?"): the one page for the apps on the account it
 * operates. A row per app, each with what wakes it, whether it posts and what it may write, opening to the app's own page;
 * then the apps it can join or connect, and its recent changes.
 */
export function accountAppsPage(v: AccountAppsView): Page {
  const base = agentBase(v.agent)
  const g = v.gates
  const hub = v.hub
  const byNs = new Map(v.apps.map((a) => [a.id, a]))
  const gateLine = (ns: string) => `Write ${GATE_WORD[gateAt(g, `${ns}.*`, 'write').gate]}`
  const count = (ns: string) => {
    const a = byNs.get(ns)
    return a ? countLabel(a.count, a.capped) : ''
  }
  const facts = (...parts: string[]) => parts.filter(Boolean).join(' · ')
  const rows: string[] = []
  const b = hub?.bluesky
  rows.push(linkRow(`${base}/apps/bluesky`, 'Bluesky', facts(b ? wakeWords(b.wake) : '', b ? postWords(b.post) : gateLine('app.bsky')), 'bluesky'))
  if (hub?.tangled) rows.push(linkRow(`${base}/apps/tangled`, 'Tangled', facts(hub.tangled.on ? 'Wakes on mentions' : 'Doesn’t wake', hub.tangled.watching ? `Watching ${hub.tangled.watching}` : '', gateLine('sh.tangled'))))
  if (hub?.colibri) rows.push(linkRow(`${base}/apps/colibri`, 'Colibri', hub.colibri.spaces ? (hub.colibri.listening === false ? 'In a Space · Not listening' : 'In a Space') : 'Join a Space'))
  // Delvetown is always a row (2026-12-16): joining is on its page.
  const delve = hub?.join.find((j) => j.id === 'delve')
  if (hub?.delve && delve) rows.push(linkRow(`${base}/apps/delvetown`, 'Delvetown', delve.connected ? facts(wakeWords(hub.delve.wake), postWords(hub.delve.post)) : hub.delveMember ? 'Joined · Connect' : 'Join', 'delve'))
  for (const j of hub?.join ?? [])
    if (j.connected && j.id !== 'delve')
      rows.push(plainRow(j.name, facts(j.what, 'Wakes on mentions and replies'), `<form method="post" action="${esc(base)}/settings">${hidden('action', 'mcp-connection-remove')}${hidden('id', j.id)}${hidden('to', `${base}/apps`)}<button class="small k-quiet">Disconnect</button></form>`, j.id))
  for (const c of hub?.connect ?? []) if (c.connected) rows.push(linkRow(`${base}/settings?tab=tools#mcp`, c.name, c.what, undefined, c.status === 'auth' || c.status === 'error' ? tag('Needs sign-in', 'bad') : ''))
  // Every other app with records on the account: its gates, on its own page.
  const shown = new Set(APP_PAGES.map((a) => a.ns))
  for (const a of v.apps) if (!shown.has(a.id)) rows.push(linkRow(`${base}/apps/${encodeURIComponent(a.id)}`, a.name, facts(count(a.id), a.latest ? `Updated ${day(a.latest, v.zone)}` : '', gateLine(a.id))))
  const joinRows = [
    ...(hub?.join ?? [])
      .filter((j) => !j.connected && j.id !== 'delve')
      .map((j) =>
        plainRow(
          j.name,
          facts(j.what, j.auth),
          `<form method="post" action="${esc(base)}/settings" class="ap-join">${hidden('action', 'mcp-connection')}${hidden('id', j.id)}${hidden('to', `${base}/apps`)}<input name="invite" placeholder="Invite" aria-label="${esc(j.name)} invite" spellcheck="false" autocapitalize="off" autocomplete="off"><button class="small">Join</button></form>`,
          j.id,
        ),
      ),
    ...(hub?.connect ?? [])
      .filter((c) => !c.connected)
      .map((c) => plainRow(c.name, c.what, `<form method="post" action="${esc(base)}/settings">${hidden('action', 'connect-app')}${hidden('app', c.id)}${hidden('to', `${base}/apps`)}<button class="small">Connect</button></form>`)),
  ]
  return page(
    200,
    'Apps · Languid',
    KIT_CSS +
      HUB_CSS +
      AGENT_HEAD('apps') +
      `<p class="k-crumb"><a href="${esc(`${base}/settings`)}">Settings</a></p><div class="k-head"><div><h1>Apps</h1></div></div>` +
      (v.error ? notice({ text: v.error, error: true }) : '') +
      section('Apps', `<ul class="k-list">${rows.join('')}</ul>`) +
      (joinRows.length ? section('Join', `<ul class="k-list">${joinRows.join('')}</ul>`) : '') +
      `<section class="k-sec aa-ch"><header><h2>Recent changes</h2></header>${changeRows(v.changes ?? [], base, v.zone)}</section>` +
      toast(v.done),
    // Connect for an agent on its owner's own account goes on to the app's sign-in page on another site.
    { path: `${base}/apps`, app: true, formAction: "'self' https:" },
  )
}

export interface AccountAppView extends AccountAppsView {
  /** The page's slug (bluesky) or namespace (ai.languid). */
  slug: string
  title: string
  /** The app's own settings (Wakes on, Can), as HTML; none for an app known only by its records. */
  settings?: string
}

/** One app on the agent's account: its own settings, then Read, Write and Delete for each kind of item it holds, and its recent changes with Undo. */
export function accountAppPage(v: AccountAppView): Page {
  const base = agentBase(v.agent)
  const ns = appNamespace(v.slug)
  const repo = { where: 'repo' as const, did: v.did }
  const g = v.gates
  const cells = (key: string, label: string) =>
    (['read', 'write', 'delete'] as const).map((a) => gateCell(key, label, a, gateAt(g, key, a), true)).join('')
  const apps = v.apps.filter((a) => a.id === ns)
  const kinds = apps
    .flatMap((a) => [
      `<div class="aa-row aa-app"><span class="aa-name"><b>All ${esc(a.name)} items</b></span><span class="aa-n">${esc(countLabel(a.count, a.capped))}</span>${cells(`${a.id}.*`, a.name)}<span></span></div>`,
      ...a.collections.map(
        (c) =>
          `<div class="aa-row aa-kind"><span class="aa-name"><a href="${esc(navHref(v.agent, repo, c.nsid))}">${esc(c.name)}</a><code>${esc(c.nsid)}</code></span>` +
          `<span class="aa-n">${esc(countLabel(c.count, c.capped))}</span>${cells(c.nsid, `${a.name} ${c.name}`)}<span></span></div>`,
      ),
    ])
    .join('')
  const table = v.error
    ? notice({ text: v.error, error: true })
    : kinds
      ? `<div class="aa"><div class="aa-row aa-head"><span>Kind</span><span class="aa-n">Items</span><span class="aa-g">Read</span><span class="aa-g">Write</span><span class="aa-g">Delete</span><span></span></div>${kinds}</div>`
      : '<p class="k-empty">No items yet</p>'
  const mine = (v.changes ?? []).filter((c) => appOf(c.value.uri.split('/')[3] ?? '').id === ns)
  return page(
    200,
    `${v.title} · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('apps') +
      `<p class="k-crumb"><a href="${esc(`${base}/settings`)}">Settings</a> / <a href="${esc(`${base}/apps`)}">Apps</a></p><div class="k-head"><div><h1>${esc(v.title)}</h1></div></div>` +
      toast(v.done) +
      (v.settings ?? '') +
      `<form id="aa-gate" method="post" action="${esc(`${base}/apps`)}">${hidden('action', 'gate')}${hidden('back', v.slug)}</form>` +
      section('Items', table) +
      `<section class="k-sec aa-ch"><header><h2>Recent changes</h2></header>${changeRows(mine, base, v.zone, 20, v.slug)}</section>`,
    { path: `${base}/apps/${v.slug}`, app: true },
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

