// The Discord pages. `/discord` lists the owner's bots, one row each, with a form to add one;
// `/discord/<application id>` is one bot's settings: its agent, how it answers, where it talks,
// whether it's healthy, and what it did lately. Built on the page kit (src/ui-kit.ts), like the Telegram pages.

import { agentBase, ago, esc, page, type Page } from '../web.ts'
import { CHEVRON, KIT_CSS, kv, notice, section, tag } from '../ui-kit.ts'
import { shortWhen } from '../activity-page.ts'
import type { Activity, BotRow, RouteRow } from './bots.ts'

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
  notice?: Notice
}

export interface BotView {
  bot: BotRow
  agents: Agent[]
  servers: { id: string; name: string }[]
  routes: RouteRow[]
  activity: Activity[]
  /** The owner's computers, and whether this bot's agent may use each. */
  computers: { name: string; online: boolean; allowed: boolean }[]
  /** The viewer's time zone, for the activity times. */
  zone?: string
  notice?: Notice
}

// Computer choices: a row each, a checkbox, the name and an Offline tag when it's offline.
const CSS =
  '<style>' +
  '.k-list label.k-row{cursor:pointer;margin:0}.k-row input[type=checkbox]{flex:none;margin:0}.k-row .k-tag{flex:none}' +
  '.dc-save{margin:var(--s-3) 0 0}.k-sec>.k-form{max-width:28rem}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

const shownName = (a: Agent) => a.displayName ?? a.name

const agentSelect = (agents: Agent[], chosen?: string, id = 'agent') =>
  `<select name="agent" id="${esc(id)}" aria-label="Agent" required>${agents.map((a) => `<option value="${esc(a.name)}"${a.name === chosen ? ' selected' : ''}>${esc(shownName(a))}</option>`).join('')}</select>`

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
  const list = v.bots.length
    ? `<ul class="k-list">` +
      v.bots
        .map(
          (b) =>
            `<li><a class="k-row" href="/discord/${esc(b.appId)}"><span class="k-main"><span class="k-title">${esc(b.name)}</span>` +
            `<span class="k-sub">${esc(nameOf(v.agents, b.agent))} · ${esc(answers(b))}</span></span>` +
            `${b.lastActivityAt ? `<span class="k-meta">${esc(since(b.lastActivityAt))}</span>` : ''}${rowTag(b)}${CHEVRON}</a></li>`,
        )
        .join('') +
      `</ul>`
    : `<p class="k-empty">No bots yet.</p>`
  const add = v.agents.length
    ? `<ol class="k-steps">` +
      `<li><span>In the ${ext(PORTAL, 'Discord developer portal')}, make a New Application with your agent’s name and picture.</span></li>` +
      `<li><span>On its Bot tab, press Reset Token and copy the token. Turn on Message Content Intent there too.</span></li>` +
      `<li><span>Paste the token here and pick the agent.</span></li>` +
      `</ol>` +
      `<form method="post" action="/discord" class="k-form">${hidden('action', 'add')}` +
      `<label for="token">Bot token</label><input id="token" name="token" type="password" autocomplete="off" required>` +
      `<label for="agent">Agent</label>${agentSelect(v.agents)}` +
      `<button class="k-primary">Add bot</button></form>`
    : `<p class="k-empty">Make an agent first.</p>`
  return page(
    200,
    'Discord · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Discord</h1><p>Your agents on Discord. Each bot answers only you.</p></div></div>` +
      notice(v.notice) +
      section('Bots', list) +
      section('Add a bot', add),
    { path: '/discord', app: true, settings: true },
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
    `<input name="token" type="password" autocomplete="off" placeholder="Paste a new token" aria-label="New bot token" required><button${primary ? ' class="k-primary"' : ' class="small"'}>Save</button></form>`
  const next = b.error
    ? `<div class="k-next"><p><b>Reconnect ${esc(b.name)}</b><span>${esc(b.error)}. Reset the token in the ${ext(PORTAL, 'developer portal')} and paste it here.</span></p>${tokenForm(true)}</div>`
    : b.online && !v.servers.length
      ? `<div class="k-next"><p><b>Add ${esc(b.name)} to a server</b><span>Then mention ${esc(b.name)} in a channel. DMs work already.</span></p>${invite('Add to a server', 'k-btn k-primary')}</div>`
      : b.online && b.noContent
        ? `<div class="k-next"><p><b>Turn on Message Content Intent</b><span>Until then ${esc(agent)} sees only DMs and mentions. It’s on the Bot tab; save the token again after.</span></p><a class="k-btn k-primary" href="${PORTAL}" target="_blank" rel="noopener">Open the portal</a></div>`
        : ''

  // How the bot answers: two switches; each form sends both settings, since the server saves them together.
  const sw = (field: 'listen' | 'threads', on: boolean, label: string) =>
    `<form method="post" action="${action}">${hidden('action', 'options')}` +
    hidden('listen', field === 'listen' ? (on ? 'off' : 'on') : b.listen ? 'on' : 'off') +
    hidden('threads', field === 'threads' ? (on ? 'off' : 'on') : b.threads ? 'on' : 'off') +
    `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  const about = kv([
    ['Agent', `<form method="post" action="${action}">${hidden('action', 'agent')}${agentSelect(v.agents, b.agent)}<button class="small">Save</button></form><span class="k-note">Switching starts new threads.</span>`],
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
      `</ul><p class="dc-save"><button class="small">Save</button></p></form><p class="k-tip">Where ${esc(agent)} may read files and run commands.</p>`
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
      notice(v.notice) +
      next +
      section('Details', about) +
      section('Answering', answering) +
      section('Computers', computers) +
      section('Chats', routes + `<p class="k-tip">For a private channel, add ${esc(b.name)} under the channel’s Permissions.</p>`) +
      section('Recent activity', log) +
      (b.error ? '' : section('Bot token', tokenForm(false) + `<p class="k-tip">Paste a new token after you reset it or turn on an intent.</p>`)) +
      `<div class="k-danger"><form method="post" action="${action}">${hidden('action', 'remove')}<button class="k-quiet" title="${esc(`${agent} keeps every thread.`)}">Remove ${esc(b.name)}</button></form></div>`,
    { path: '/discord', app: true, settings: true },
  )
}
