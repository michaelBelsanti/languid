// The Discord pages. `/discord` lists the owner's bots, one row each, with a form to add one;
// `/discord/<application id>` is one bot's settings: its agent, how it answers, where it talks,
// whether it's healthy, and what it did lately. Built on the page kit (src/ui-kit.ts), like the Telegram pages.

import { agentBase, ago, esc, toast, page, type Page } from '../web.ts'
import { CHEVRON, KIT_CSS, kv, section, tag } from '../ui-kit.ts'
import { shortWhen } from '../activity-page.ts'
import type { Activity, BotRow, RouteRow } from './bots.ts'
import { dmControl, pairingSection } from '../inbound/pairing-ui.ts'
import { quietControl } from '../inbound/debounce.ts'
import type { DmPolicy, PairedSender, PairingRow } from '../inbound/pairing.ts'

export interface Agent {
  name: string
  handle: string
  /** What the owner calls it, when it has a display name. */
  displayName?: string
}

type Notice = { text: string; error?: boolean }

export interface DiscordView {
  bots: BotRow[]
  agents: Agent[]
  /** The agent the owner is using now (as the sidebar shows it): the Add form picks it. */
  current?: string
  notice?: Notice
}

export interface BotView {
  bot: BotRow
  agents: Agent[]
  /** The owner's current agent: the bot can switch to it. */
  current?: string
  servers: { id: string; name: string }[]
  routes: RouteRow[]
  activity: Activity[]
  /** The owner's computers, and whether this bot's agent may use each. */
  computers: { name: string; online: boolean; allowed: boolean }[]
  /** The viewer's time zone, for the activity times. */
  zone?: string
  notice?: Notice
  /** Who may DM the bot, requests waiting, and paired senders (src/inbound/pairing.ts). */
  dm?: DmPolicy
  /** Wait for quiet, in seconds (src/inbound/debounce.ts). */
  quiet?: number
  pairing?: PairingRow[]
  paired?: PairedSender[]
}

// Computer choices: a row each, a checkbox, the name and an Offline tag when it's offline.
const CSS =
  '<style>' +
  '.k-list label.k-row{cursor:pointer;margin:0}.k-row input[type=checkbox]{flex:none;margin:0}.k-row .k-tag{flex:none}' +
  '.dc-save{margin:var(--s-3) 0 0}' +
  // Token and agent fields: control height, block corners; the token in monospace.
  '.app-body>main input.dc-token{width:100%;max-width:28rem;height:var(--control);padding:0 var(--s-3);border-radius:var(--r-pill);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--t-sm)}' +
  '.app-body>main select.dc-agent{height:var(--control);padding-top:0;padding-bottom:0;border-radius:var(--r-pill);font-size:var(--t-sm)}' +
  '.app-body>main .k-inline input.dc-token{flex:1 1 14rem}.k-inline button,.k-kv dd form button{height:var(--control)}' +
  // Setup: a card of three numbered steps joined by a line.
  '.dc-card{max-width:46rem;margin:0 0 var(--s-6)}' +
  '.app-body>main .dc-card h2{margin:0 0 var(--s-5);font-size:var(--d-sm)}' +
  '.dc-steps{list-style:none;counter-reset:d;margin:0;padding:0}' +
  '.dc-steps>li{counter-increment:d;position:relative;display:grid;justify-items:start;gap:var(--s-1);margin:0;padding:0 0 var(--s-5) 2.75rem;text-indent:0}.dc-steps>li:last-child{padding-bottom:0}' +
  '.dc-steps>li::before{content:counter(d);position:absolute;left:0;top:0;width:1.75rem;height:1.75rem;display:grid;place-items:center;box-sizing:border-box;border:var(--hairline) solid var(--fg);border-radius:50%;font-size:var(--t-xs);color:var(--fg);background:var(--bg)}' +
  '.dc-steps>li::after{content:"";position:absolute;left:calc(.875rem - .5px);top:2.1rem;bottom:.35rem;border-left:var(--hairline) solid var(--line)}.dc-steps>li:last-child::after{content:none}' +
  '.dc-steps>li>b{font-weight:var(--w-medium);line-height:1.75rem}.dc-steps>li>span{font-size:var(--t-sm);color:var(--muted)}.dc-steps>li>a.k-btn{margin-top:var(--s-2)}' +
  '.dc-connect{display:grid;gap:var(--s-3);width:100%;margin:var(--s-2) 0 0}' +
  '.dc-fields{display:grid;grid-template-columns:minmax(0,1fr) minmax(9rem,13rem);gap:var(--s-3);max-width:40rem}.dc-fields label{display:grid;gap:var(--s-1);margin:0;font-size:var(--t-sm);color:var(--muted)}.dc-fields select{width:100%;max-width:none}' +
  '.dc-connect button{justify-self:start;height:var(--control);padding:0 var(--s-4)}' +
  // Add another: one outline button that opens the same steps.
  '.dc-more{max-width:46rem;margin:0 0 var(--s-6)}.dc-more>summary{list-style:none;display:inline-flex;align-items:center;gap:var(--s-2);height:var(--control);padding:0 var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);font-size:var(--t-sm);cursor:pointer;user-select:none}' +
  '.dc-more>summary::-webkit-details-marker{display:none}.dc-more>summary:hover{border-color:var(--fg);background:var(--tint2)}.dc-more>summary:focus-visible{outline:1.5px solid var(--fg);outline-offset:3px}' +
  '.dc-more[open]>summary{margin:0 0 var(--s-4)}.dc-more>.dc-card{margin:0}' +
  '@media(max-width:47.99rem){.dc-fields{grid-template-columns:1fr}.dc-card{padding:var(--s-4)}.dc-steps>li{padding-left:2.5rem}}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

const shownName = (a: Agent) => a.displayName ?? a.name

/**
 * The agent a form is for: one agent, never a list of every agent (Cameron, 2026-12-16: menus that list every agent don't
 * scale to hundreds). The chosen one, else the current agent (the last one opened), else the first; switch agents with
 * the header's switcher.
 */
const oneAgent = (agents: Agent[], chosen?: string, id = 'agent') => {
  const a = agents.find((x) => x.name === chosen) ?? agents[0]
  return a ? `${hidden('agent', a.name)}<b class="one-agent" id="${esc(id)}">${esc(shownName(a))}</b>` : ''
}

/** A bot's agent: its name, and Switch to the current agent when that's another one. */
const botAgent = (agents: Agent[], action: string, agent: string, current?: string, note = '') => {
  const to = current && current !== agent ? agents.find((x) => x.name === current) : undefined
  return `<span>${esc(nameOf(agents, agent))}</span>` + (to ? `<form method="post" action="${action}">${hidden('action', 'agent')}${hidden('agent', to.name)}<button class="small">Switch to ${esc(shownName(to))}</button></form>${note}` : '')
}

const nameOf = (agents: Agent[], name: string) => {
  const a = agents.find((x) => x.name === name)
  return a ? shownName(a) : name
}

const since = (iso: string) => {
  const a = ago(iso)
  return a === 'now' ? 'just now' : /\d$/.test(a) ? a : `${a} ago`
}

const PORTAL = 'https://discord.com/developers/applications'
const ext = (href: string, text: string) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`

const statusTag = (b: BotRow) => (b.error ? tag('Disconnected', 'bad') : b.online ? tag('Connected', 'on') : tag('Connecting'))
/** In a list, only what needs the owner: a connected bot shows no tag. */
const rowTag = (b: BotRow) => (b.online && !b.error ? '' : statusTag(b))

const answers = (b: BotRow) => (b.listen ? 'Joins in when there’s something to add' : b.threads ? 'Answers mentions in a thread' : 'Answers mentions in the channel')

// ---- the list ----------------------------------------------------------

export function discordPage(v: DiscordView): Page {
  const avatar = (b: BotRow) =>
    b.avatar ? `<img class="k-av" src="${esc(b.avatar)}" alt="" width="32" height="32" loading="lazy">` : `<span class="k-av" aria-hidden="true">${esc([...b.name][0]?.toUpperCase() ?? '?')}</span>`
  const list =
    `<ul class="k-list">` +
    v.bots
      .map(
        (b) =>
          `<li><a class="k-row" href="/discord/${esc(b.appId)}">${avatar(b)}<span class="k-main"><span class="k-title">${esc(b.name)}</span>` +
          `<span class="k-sub">${esc(nameOf(v.agents, b.agent))} · ${esc(answers(b))}</span></span>` +
          `${b.lastActivityAt ? `<span class="k-meta">${esc(since(b.lastActivityAt))}</span>` : ''}${rowTag(b)}${CHEVRON}</a></li>`,
      )
      .join('') +
    `</ul>`
  const chosen = v.agents.some((a) => a.name === v.current) ? v.current : v.agents[0]?.name
  const steps =
    `<ol class="dc-steps">` +
    `<li><b>Create the app</b><span>Make a New Application with your agent’s name and picture.</span><a class="k-btn" href="${PORTAL}" target="_blank" rel="noopener">Open Discord developer portal</a></li>` +
    `<li><b>Copy the token</b><span>On the Bot tab, press Reset Token and copy it.</span><span>Turn on Message Content Intent there too, so your agent can read the channel.</span></li>` +
    `<li><b>Connect</b><form method="post" action="/discord" class="dc-connect">${hidden('action', 'add')}<div class="dc-fields">` +
    `<label for="token">Bot token<input id="token" name="token" class="dc-token" type="password" autocomplete="off" spellcheck="false" placeholder="Paste bot token" required></label>` +
    `<p class="dc-for">For ${oneAgent(v.agents, chosen)}</p></div>` +
    `<button class="k-primary">Add bot</button></form></li>` +
    `</ol>`
  const add = !v.agents.length
    ? section('Add a bot', `<p class="k-empty">Make an agent first.</p>`)
    : v.bots.length
      ? `<details class="dc-more"><summary>Add another bot</summary><div class="dc-card">${steps}</div></details>`
      : `<div class="dc-card"><h2>Add your first bot</h2>${steps}</div>`
  return page(
    200,
    'Discord · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Discord</h1></div></div>` +
      toast(v.notice) +
      (v.bots.length ? section('Bots', list) : '') +
      add,
    { path: '/settings/apps/discord', app: true, settings: true },
  )
}

// ---- one bot -------------------------------------------------------------

export function discordBotPage(v: BotView): Page {
  const b = v.bot
  const action = `/discord/${esc(b.appId)}`
  const agent = nameOf(v.agents, b.agent)
  const invite = (text: string, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${esc(b.invite)}" target="_blank" rel="noopener">${text}</a>`

  // The one thing to fix first, if anything: a dead token, then no server, then the missing intent.
  const tokenForm = (primary: boolean) =>
    `<form method="post" action="${action}" class="k-inline">${hidden('action', 'token')}` +
    `<input name="token" class="dc-token" type="password" autocomplete="off" spellcheck="false" placeholder="Paste bot token" aria-label="New bot token" required><button${primary ? ' class="k-primary"' : ' class="small"'}>Save</button></form>`
  const next = b.error
    ? `<div class="k-next"><p><b>Reconnect ${esc(b.name)}</b><span>${esc(b.error)}. Reset the token in the ${ext(PORTAL, 'developer portal')} and paste it here.</span></p>${tokenForm(true)}</div>`
    : b.online && !v.servers.length
      ? `<div class="k-next"><p><b>Add ${esc(b.name)} to a server</b><span>Then mention ${esc(b.name)} in a channel. DMs work already.</span></p>${invite('Add to a server', 'k-btn k-primary')}</div>`
      : b.online && b.noContent
        ? `<div class="k-next"><p><b>Turn on Message Content Intent</b><span>Until then ${esc(agent)} sees only DMs and mentions. It’s on the Bot tab; save the token again after.</span></p><a class="k-btn k-primary" href="${PORTAL}" target="_blank" rel="noopener">Open the portal</a></div>`
        : ''

  // How the bot answers: switches; each form sends every setting, since the server saves them together.
  const sw = (field: 'listen' | 'threads' | 'anyone' | 'approvals', on: boolean, label: string) =>
    `<form method="post" action="${action}">${hidden('action', 'options')}` +
    (['listen', 'threads', 'anyone', 'approvals'] as const).map((f) => hidden(f, f === field ? (on ? 'off' : 'on') : b[f] ? 'on' : 'off')).join('') +
    `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  const about = kv([
    ['Agent', botAgent(v.agents, action, b.agent, v.current, '<span class="k-note">Switching starts new threads.</span>')],
    ['Servers', v.servers.length ? `<span>${v.servers.map((s) => esc(s.name)).join(', ')}</span>${invite('Add to another', 'k-note')}` : `<span class="k-note">None yet</span>`],
    ['Reads messages', b.noContent ? `<span class="k-note">Only DMs and mentions</span>` : `<span>${b.online ? 'Yes' : '—'}</span>`],
    ['Added', `<span>${esc(since(b.addedAt))}</span>`],
  ])
  const answering = kv([
    [
      'Joins in',
      sw('listen', b.listen, 'Joins in') +
        `<span class="k-note">${b.listen ? `${esc(agent)} reads the channels ${esc(b.name)} is in and answers when there’s something to add.` : `${esc(agent)} answers only when mentioned, in DMs, and in threads ${esc(b.name)} opened.`}</span>`,
    ],
    ['Mentions open a thread', sw('threads', b.threads, 'Mentions open a thread') + `<span class="k-note">${b.threads ? 'Each mention gets a new thread, with a one-line result in the channel.' : 'Replies stay in the channel, as one long thread.'}</span>`],
    ['Anyone in servers', sw('anyone', b.anyone, 'Anyone in servers') + (b.anyone ? `<span class="k-note">Anyone who mentions ${esc(b.name)} can use ${esc(agent)}. Only you approve its actions.</span>` : '')],
    ['DMs', dmControl(action, v.dm ?? 'owner')],
    ['Wait for quiet', quietControl(action, v.quiet)],
    ['Approvals', sw('approvals', b.approvals, 'Approvals in Discord') + `<span class="k-note">${b.approvals ? 'In your DMs, never in a server.' : 'In your <a href="/inbox">Inbox</a> only.'}</span>`],
  ])

  const computers = v.computers.length
    ? `<form method="post" action="${action}">${hidden('action', 'computers')}<ul class="k-list">` +
      v.computers
        .map(
          (c) =>
            `<li><label class="k-row"><input type="checkbox" name="computer" value="${esc(c.name)}"${c.allowed ? ' checked' : ''}>` +
            `<span class="k-main"><span class="k-title">${esc(c.name)}</span></span>${c.online ? '' : tag('Offline')}</label></li>`,
        )
        .join('') +
      `</ul><p class="dc-save"><button class="small">Save</button></p></form>`
    : `<p class="k-empty">No computers yet. <a href="/computers">Add one</a>.</p>`

  const routes = v.routes.length
    ? `<ul class="k-list">${v.routes
        .map(
          (r) =>
            `<li><a class="k-row" href="${agentBase(b.agent)}?thread=${encodeURIComponent(r.thread)}"><span class="k-main"><span class="k-title">${esc(r.name)}</span>${r.guild ? `<span class="k-sub">${esc(r.guild)}</span>` : ''}</span><span class="k-meta">Open thread</span>${CHEVRON}</a></li>`,
        )
        .join('')}</ul>`
    : `<p class="k-empty">No chats yet. Mention ${esc(b.name)} in a channel or send a DM.</p>`

  const zone = v.zone ?? 'UTC'
  const log = v.activity.length
    ? `<ul class="k-log">${v.activity
        .map((a) => `<li><time datetime="${esc(a.at)}">${esc(shortWhen(a.at, zone))}</time><span${a.error ? ' class="err"' : ''}>${esc(a.text)}</span></li>`)
        .join('')}</ul>`
    : `<p class="k-empty">Nothing since Languid last restarted.</p>`

  return page(
    200,
    `${b.name} · Discord · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="/discord">Discord</a> /</p>` +
      `<div class="k-head"><div><h1>${esc(b.name)}</h1><p>${esc(agent)} on Discord ${statusTag(b)}</p></div>` +
      (next.includes(esc(b.invite)) ? '' : `<div class="k-acts">${invite('Add to a server', 'k-btn')}</div>`) +
      `</div>` +
      toast(v.notice) +
      next +
      section('Details', about) +
      section('Answering', answering) +
      pairingSection(action, { pairing: v.pairing ?? [], paired: v.paired ?? [] }) +
      section('Computers', computers) +
      section('Chats', routes + `<p class="k-tip">For a private channel, add ${esc(b.name)} under the channel’s Permissions.</p>`) +
      section('Recent activity', log) +
      (b.error ? '' : section('Bot token', tokenForm(false) + `<p class="k-tip">Paste a new token after you reset it or turn on an intent.</p>`)) +
      `<div class="k-danger"><form method="post" action="${action}">${hidden('action', 'remove')}<button class="k-quiet" title="${esc(`${agent} keeps every thread.`)}">Remove ${esc(b.name)}</button></form></div>`,
    { path: '/settings/apps/discord', app: true, settings: true },
  )
}
