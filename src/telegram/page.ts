// The Telegram pages. `/telegram` links the owner's Telegram account to an agent through Languid's
// bot, lists their links and own bots, and adds an own bot from BotFather; `/telegram/<key>` is one
// bot or link: the agent that answers, health, chats and recent activity. Plain forms and links.

import { dmControl, pairingSection } from '../inbound/pairing-ui.ts'
import { quietControl } from '../inbound/debounce.ts'
import type { DmPolicy, PairedSender, PairingRow } from '../inbound/pairing.ts'
import { agentBase, ago, esc, toast, page, type Page } from '../web.ts'
import { CHEVRON, KIT_CSS, kv, section, tag } from '../ui-kit.ts'
import { shortWhen } from '../activity-page.ts'
import type { Activity, PlaceRow, TelegramRow } from './bots.ts'

export interface Agent {
  name: string
  handle: string
  /** What the owner calls it, when it has a display name. */
  displayName?: string
}

type Notice = { text: string; error?: boolean }

export interface TelegramView {
  rows: TelegramRow[]
  agents: Agent[]
  /** The owner's current agent (the last one opened): what Languid's bot links. */
  current?: string
  /** Languid's own bot, when this service has one. */
  shared?: { username: string }
  notice?: Notice
}

export interface TelegramBotView {
  bot: TelegramRow
  agents: Agent[]
  /** The owner's current agent: the bot can switch to it. */
  current?: string
  places: PlaceRow[]
  activity: Activity[]
  /** Who may DM an own bot, requests waiting, and paired senders (src/inbound/pairing.ts). */
  dm?: DmPolicy
  /** Wait for quiet, in seconds (src/inbound/debounce.ts). */
  quiet?: number
  pairing?: PairingRow[]
  paired?: PairedSender[]
  /** The viewer's time zone, for the activity times. */
  zone?: string
  notice?: Notice
}

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

/** An agent by what its owner calls it, else its handle: never the slug, which means nothing for an own-account agent. */
const shownName = (a: Agent) => a.displayName ?? a.handle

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

/** A row's key in a URL: own bots by id, links to Languid's bot as languid-<Telegram user id>. */
export const keyPath = (key: string) => `/telegram/${encodeURIComponent(key.replace(':', '-'))}`
export const keyFromPath = (seg: string) => (/^languid-\d{1,20}$/.test(seg) ? seg.replace('-', ':') : /^\d{5,15}$/.test(seg) ? seg : undefined)

const statusTag = (b: TelegramRow) => (b.error ? tag('Not reachable', 'bad') : b.linked ? tag('Linked', 'on') : tag('Not linked'))
/** In a list, only what needs the owner: a linked, working bot shows no tag. */
const rowTag = (b: TelegramRow) => (b.error || !b.linked ? statusTag(b) : '')

/**
 * Link Telegram: a plain link (a GET that mints a one-time code and redirects to t.me), since the page's
 * CSP won't let a form redirect off-site. It opens in a new tab so this page stays put, and the page
 * reloads when the owner comes back to it (FORMS_JS data-reload-on-return), showing the link.
 */
const linkButton = (href: string, label: string, primary = false) =>
  `<a class="k-btn${primary ? ' k-primary' : ''}" href="${esc(href)}" target="_blank" rel="noopener noreferrer" data-reload-on-return>${esc(label)}</a>`

/** Adding an own bot, start to finish. Steps before `at` show as done; `act` goes in the current step. */
const SETUP = [
  `Open <a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a> in Telegram and send <code>/newbot</code>.`,
  'Pick a name and a username for the bot.',
  'Paste the token BotFather sends you.',
  'Link your Telegram account, then press <b>Start</b>.',
]
const setupSteps = (at: number, act = '') =>
  `<ol class="k-steps tg-steps">${SETUP.map(
    (html, i) => `<li${i < at ? ' class="done"' : i === at ? ' class="now" aria-current="step"' : ''}><span>${html}${i === at && act ? `<span class="tg-act">${act}</span>` : ''}</span></li>`,
  ).join('')}</ol>`
const SETUP_CSS =
  `<style>.tg-steps{margin:0 0 var(--s-5)}.tg-steps>li{font-size:var(--t-md)}.tg-steps>li.done{color:var(--muted)}.tg-steps>li.done::before{content:'✓'}` +
  `.tg-steps>li.now::before{border-color:var(--fg);color:var(--fg)}.tg-act{display:flex;flex-wrap:wrap;gap:var(--s-2);margin-top:var(--s-3)}.tg-add{max-width:24rem}.tg-add select{max-width:none}</style>`

const at = (username: string) => `@${username}`

// ---- the list ----------------------------------------------------------

export function telegramPage(v: TelegramView): Page {
  const rows = v.rows.length
    ? `<ul class="k-list">` +
      v.rows
        .map(
          (b) =>
            `<li><a class="k-row" href="${keyPath(b.key)}"><span class="k-main"><span class="k-title">${esc(nameOf(v.agents, b.agent))}</span>` +
            `<span class="k-sub">${esc(b.name || b.username)}${b.userName ? ` · ${esc(b.userName)}` : ''}</span></span>` +
            `${b.lastActivityAt ? `<span class="k-meta">${esc(since(b.lastActivityAt))}</span>` : ''}${rowTag(b)}${CHEVRON}</a></li>`,
        )
        .join('') +
      `</ul>`
    : ''
  const shared = v.shared
    ? section(
        'Languid’s bot',
        v.agents.length
          ? `<form method="get" action="/telegram/link" target="_blank" class="k-inline"><span>For ${oneAgent(v.agents, v.current, 'link-agent')}</span><button class="k-primary" data-reload-on-return>Open Telegram</button></form>`
          : `<p class="k-empty">Make an agent first.</p>`,
      )
    : ''
  // One filled button per page: Languid's bot's Open Telegram when there is one, else Add a bot.
  const add = `<a class="k-btn${v.shared ? '' : ' k-primary'}" href="/telegram/new">Add a bot</a>`
  return page(
    200,
    'Telegram · Languid',
    KIT_CSS +
      `<div class="k-head"><div><h1>Telegram</h1></div><div class="k-acts">${add}</div></div>` +
      toast(v.notice) +
      section('Connected', rows || `<p class="k-empty">Nothing connected yet.</p>`, rows && v.shared ? '<span>Send /agent in Telegram to switch</span>' : '') +
      shared,
    { path: '/settings/apps/telegram', app: true, settings: true, formAction: "'self' https://t.me" },
  )
}

// ---- add a bot -------------------------------------------------------------

export interface TelegramNewView {
  agents: Agent[]
  /** The agent to pick first. */
  agent?: string
  notice?: Notice
}

/** /telegram/new: make a bot with BotFather, paste its token, pick the agent. */
export function telegramNewPage(v: TelegramNewView): Page {
  const body = v.agents.length
    ? setupSteps(0) +
      `<form method="post" action="/telegram/new" class="k-form tg-add">` +
      `<label for="token">Bot token</label><input id="token" name="token" type="password" autocomplete="off" placeholder="123456:ABC…" required autofocus>` +
      `<p class="tg-for">For ${oneAgent(v.agents, v.agent)}</p>` +
      `<button class="k-primary">Add bot</button></form>`
    : `<p class="k-empty">Make an agent first.</p>`
  return page(
    200,
    'Add a bot · Telegram · Languid',
    KIT_CSS +
      SETUP_CSS +
      `<p class="k-crumb"><a href="/telegram">Telegram</a> /</p>` +
      `<div class="k-head"><div><h1>Add a bot</h1></div></div>` +
      toast(v.notice) +
      body,
    { path: '/settings/apps/telegram', app: true, settings: true },
  )
}

// ---- one bot -------------------------------------------------------------

export function telegramBotPage(v: TelegramBotView): Page {
  const b = v.bot
  const action = keyPath(b.key)
  // The bot by its Telegram name; @username only where it's typed, as a mention.
  const bot = b.name || b.username
  const mention = at(b.username)
  const agent = nameOf(v.agents, b.agent)

  // Not linked yet: the setup's last step is the one thing left to do, so it comes first.
  const next = !b.shared && !b.linked ? SETUP_CSS + setupSteps(3, linkButton(`${action}/link`, 'Link Telegram', true)) : ''

  const account = b.linked
    ? `<span>${esc(b.userName ?? 'Your account')}</span>` + (b.shared ? '' : linkButton(`${action}/link`, 'Link another'))
    : `<span class="k-note">Not linked</span>`
  const delivery = b.error ? `<span class="k-note" style="color:var(--red)">${esc(b.error)}</span>${b.shared ? '' : '<span class="k-note">Paste a new token below.</span>'}` : `<span>Arriving</span>`

  // Threads as topics: a switch, and what it means for this bot's direct messages.
  const topics =
    `<form method="post" action="${action}">${hidden('action', 'topics')}${hidden('on', b.topics ? 'off' : 'on')}` +
    `<button class="k-sw" role="switch" aria-checked="${b.topics}" aria-label="Threads as topics"><span class="lbl">${b.topics ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>` +
    `<span class="k-note">${
      b.topics ? 'Each thread is its own topic in your direct messages. /new opens one.' : 'Your direct messages are one thread. /new starts a fresh one.'
    }${b.shared && !b.topics ? ' Telegram may still show the topic sidebar.' : ''}</span>`

  // Who it answers in groups: only you, or anyone (own bots only; approvals stay yours either way).
  const groups =
    `<form method="post" action="${action}">${hidden('action', 'groups')}${hidden('on', b.groupsAnyone ? 'off' : 'on')}` +
    `<button class="k-sw" role="switch" aria-checked="${b.groupsAnyone}" aria-label="Anyone in groups"><span class="lbl">${b.groupsAnyone ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>` +
    (b.groupsAnyone ? `<span class="k-note">Anyone in a group can use ${esc(agent)}. Only you approve its actions.</span>` : '')

  // Approval questions: in the linked account's DM (never a group), or off and only in the Inbox.
  const approvals =
    `<form method="post" action="${action}">${hidden('action', 'approvals')}${hidden('on', b.approvals ? 'off' : 'on')}` +
    `<button class="k-sw" role="switch" aria-checked="${b.approvals}" aria-label="Approvals in Telegram"><span class="lbl">${b.approvals ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>` +
    `<span class="k-note">${b.approvals ? 'In your direct messages, never in groups.' : 'In your <a href="/inbox">Inbox</a> only.'}</span>`

  const about = kv([
    ['Agent', botAgent(v.agents, action, b.agent, v.current)],
    ['Your Telegram', account],
    ['Messages', delivery],
    ['Threads as topics', topics],
    ...(b.shared ? [] : [['Anyone in groups', groups] as [string, string], ['DMs', dmControl(action, v.dm ?? 'owner')] as [string, string], ['Wait for quiet', quietControl(action, v.quiet)] as [string, string]]),
    ['Approvals', approvals],
    ['Added', `<span>${esc(since(b.addedAt))}</span>`],
  ])

  const places = v.places.length
    ? `<ul class="k-list">${v.places
        .map((r) => `<li><a class="k-row" href="${agentBase(b.agent)}?thread=${encodeURIComponent(r.thread)}"><span class="k-main"><span class="k-title">${esc(r.name)}</span></span><span class="k-meta">Open thread</span>${CHEVRON}</a></li>`)
        .join('')}</ul>`
    : `<p class="k-empty">No chats yet. Message ${esc(bot)} to start one.</p>`

  const zone = v.zone ?? 'UTC'
  const log = v.activity.length
    ? `<ul class="k-log">${v.activity
        .map((a) => `<li><time datetime="${esc(a.at)}">${esc(shortWhen(a.at, zone))}</time><span${a.error ? ' class="err"' : ''}>${esc(a.text)}</span></li>`)
        .join('')}</ul>`
    : `<p class="k-empty">Nothing since Languid last restarted.</p>`

  const token = b.shared
    ? ''
    : section(
        'Bot token',
        `<form method="post" action="${action}" class="k-inline">${hidden('action', 'token')}` +
          `<input name="token" type="password" autocomplete="off" placeholder="New token from BotFather" aria-label="New bot token" required><button class="small">Replace</button></form>`,
      )

  return page(
    200,
    `${bot} · Telegram · Languid`,
    KIT_CSS +
      `<p class="k-crumb"><a href="/telegram">Telegram</a> /</p>` +
      `<div class="k-head"><div><h1>${esc(b.shared ? agent : bot)}</h1><p>${b.shared ? `Through Languid’s bot, ${esc(bot)}` : `${esc(agent)} on Telegram`} ${statusTag(b)}</p></div>` +
      `<div class="k-acts"><a class="k-btn" href="https://t.me/${esc(b.username)}" target="_blank" rel="noopener">Open in Telegram</a></div></div>` +
      toast(v.notice) +
      next +
      section('Details', about) +
      (b.shared ? '' : pairingSection(action, { pairing: v.pairing ?? [], paired: v.paired ?? [] })) +
      section(
        'Chats',
        places + `<p class="k-tip">In groups, mention ${esc(mention)} or reply to ${esc(bot)}.</p>`,
        `<a class="k-btn small" href="https://t.me/${esc(b.username)}?startgroup=1" target="_blank" rel="noopener">Add to a group</a>`,
      ) +
      section('Recent activity', log) +
      token +
      `<div class="k-danger"><form method="post" action="${action}">${hidden('action', 'remove')}<button class="k-quiet" title="${esc(`${agent} keeps the threads.`)}">${b.shared ? 'Unlink Telegram' : `Remove ${esc(bot)}`}</button></form></div>`,
    { path: '/settings/apps/telegram', app: true, settings: true },
  )
}
