// The Telegram pages. `/telegram` links the owner's Telegram account to an agent through Languid's
// bot, lists their links and own bots, and adds an own bot from BotFather; `/telegram/<key>` is one
// bot or link: the agent that answers, health, chats and recent activity. Plain forms and links.

import { agentBase, ago, esc, page, type Page } from '../web.ts'
import { CHEVRON, KIT_CSS, kv, notice, section, tag } from '../ui-kit.ts'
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
  /** Languid's own bot, when this service has one. */
  shared?: { username: string }
  notice?: Notice
}

export interface TelegramBotView {
  bot: TelegramRow
  agents: Agent[]
  places: PlaceRow[]
  activity: Activity[]
  /** The viewer's time zone, for the activity times. */
  zone?: string
  notice?: Notice
}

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

/** A row's key in a URL: own bots by id, links to Languid's bot as languid-<Telegram user id>. */
export const keyPath = (key: string) => `/telegram/${encodeURIComponent(key.replace(':', '-'))}`
export const keyFromPath = (seg: string) => (/^languid-\d{1,20}$/.test(seg) ? seg.replace('-', ':') : /^\d{5,15}$/.test(seg) ? seg : undefined)

const statusTag = (b: TelegramRow) => (b.error ? tag('Not reachable', 'bad') : b.linked ? tag('Linked', 'on') : tag('Not linked'))
/** In a list, only what needs the owner: a linked, working bot shows no tag. */
const rowTag = (b: TelegramRow) => (b.error || !b.linked ? statusTag(b) : '')

/** Link Telegram: a plain link (a GET that mints a one-time code and redirects to t.me), since the page's CSP won't let a form redirect off-site. */
const linkButton = (href: string, label: string, primary = false) => `<a class="k-btn${primary ? ' k-primary' : ''}" href="${esc(href)}" rel="noreferrer">${esc(label)}</a>`

const at = (username: string) => `@${username}`

// ---- the list ----------------------------------------------------------

export function telegramPage(v: TelegramView): Page {
  const rows = v.rows.length
    ? `<ul class="k-list">` +
      v.rows
        .map(
          (b) =>
            `<li><a class="k-row" href="${keyPath(b.key)}"><span class="k-main"><span class="k-title">${esc(nameOf(v.agents, b.agent))}</span>` +
            `<span class="k-sub">${esc(at(b.username))}${b.userName ? ` · ${esc(b.userName)}` : ''}</span></span>` +
            `${b.lastActivityAt ? `<span class="k-meta">${esc(since(b.lastActivityAt))}</span>` : ''}${rowTag(b)}${CHEVRON}</a></li>`,
        )
        .join('') +
      `</ul>`
    : ''
  const none = `<p>Make an agent first.</p>`
  const shared = v.shared
    ? `<div class="k-opt"><h3>Languid’s bot</h3><p>Ready now. Pick an agent, then press Start in Telegram.</p>` +
      (v.agents.length
        ? `<form method="get" action="/telegram/link">${agentSelect(v.agents, undefined, 'link-agent')}<button class="k-primary">Open Telegram</button></form>`
        : none) +
      `</div>`
    : ''
  const own =
    `<div class="k-opt"><h3>Your own bot</h3><p>Shows your agent’s name and picture. Takes two minutes.</p>` +
    (v.agents.length
      ? `<details${v.shared ? '' : ' open'}><summary>Set up</summary>` +
        `<ol class="k-steps">` +
        `<li><span>Send <code>/newbot</code> to <a href="https://t.me/BotFather" target="_blank" rel="noopener">BotFather</a>.</span></li>` +
        `<li><span>Paste the token BotFather sends.</span></li>` +
        `<li><span>Tap Link Telegram on the next page.</span></li>` +
        `</ol>` +
        `<form method="post" action="/telegram" class="k-form">${hidden('action', 'add')}` +
        `<label for="token">Bot token</label><input id="token" name="token" type="password" autocomplete="off" placeholder="123456:ABC…" required>` +
        `<label for="agent">Agent</label>${agentSelect(v.agents)}` +
        `<button${v.shared ? '' : ' class="k-primary"'}>Add bot</button></form></details>`
      : none) +
    `</div>`
  return page(
    200,
    'Telegram · Languid',
    KIT_CSS +
      `<div class="k-head"><div><h1>Telegram</h1><p>Chat with your agents from Telegram. Only you can talk to them there.</p></div></div>` +
      notice(v.notice) +
      (rows ? section('Connected', rows, v.shared ? '<span>Send /agent in Telegram to switch</span>' : '') : '') +
      section('Connect', `<div class="k-opts">${shared}${own}</div>`),
    { path: '/telegram', app: true, settings: true, formAction: "'self' https://t.me" },
  )
}

// ---- one bot -------------------------------------------------------------

export function telegramBotPage(v: TelegramBotView): Page {
  const b = v.bot
  const action = keyPath(b.key)
  const bot = at(b.username)
  const agent = nameOf(v.agents, b.agent)

  // Not linked yet: that's the one thing left to do, so it comes first.
  const next =
    !b.shared && !b.linked
      ? `<div class="k-next"><p><b>Link your Telegram account</b><span>Then press Start in Telegram. ${esc(bot)} answers only you.</span></p>${linkButton(`${action}/link`, 'Link Telegram', true)}</div>`
      : ''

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

  const about = kv([
    ['Agent', `<form method="post" action="${action}">${hidden('action', 'agent')}${agentSelect(v.agents, b.agent)}<button class="small">Save</button></form>`],
    ['Your Telegram', account],
    ['Messages', delivery],
    ['Threads as topics', topics],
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
      notice(v.notice) +
      next +
      section('Details', about) +
      section('Chats', places + `<p class="k-tip">In groups, mention ${esc(bot)} or reply to ${esc(bot)}.</p>`) +
      section('Recent activity', log) +
      token +
      `<div class="k-danger"><form method="post" action="${action}">${hidden('action', 'remove')}<button class="k-quiet" title="${esc(`${agent} keeps the threads.`)}">${b.shared ? 'Unlink Telegram' : `Remove ${esc(bot)}`}</button></form></div>`,
    { path: '/telegram', app: true, settings: true },
  )
}
