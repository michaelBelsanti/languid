// The Telegram pages. `/telegram` links the owner's Telegram account to an agent through Languid's
// bot, lists their links and own bots, and adds an own bot from BotFather; `/telegram/<key>` is one
// bot or link: its agent, its health, where it talks and what it did lately. Plain forms, no script.

import { agentBase, ago, esc, page, type Page } from '../web.ts'
import type { Activity, PlaceRow, TelegramRow } from './bots.ts'

export interface Agent {
  name: string
  handle: string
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
  notice?: Notice
}

const CSS =
  '<style>' +
  '.bots{width:100%;border-collapse:collapse;margin:1rem 0;font-size:.92rem}' +
  '.bots th{text-align:left;font-weight:500;font-size:.8rem;color:var(--muted);padding:.4rem .5rem;border-bottom:2px solid var(--line)}' +
  '.bots td{padding:.6rem .5rem;border-bottom:1px solid var(--line);vertical-align:middle}.bots td.nw{white-space:nowrap}' +
  '.bots tr:hover td{background:color-mix(in srgb,var(--green) 6%,transparent)}' +
  '.bots a.name{font-weight:600;text-decoration:none}' +
  '.status{font-size:.85rem;color:var(--muted);white-space:nowrap}' +
  '.status.up{color:var(--green)}.status.bad{color:#dc2626}' +
  '.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;background:var(--muted);margin-right:.35rem;vertical-align:.05rem}' +
  '.up .dot{background:var(--green)}.bad .dot{background:#dc2626}' +
  '.muted{color:var(--muted)}' +
  '.card{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.card h2{margin:0 0 .6rem;font-size:1rem}' +
  '.field{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.4rem 0}' +
  'select{font:inherit;padding:.25rem .5rem;border:2px solid var(--line);border-radius:8px;background:transparent;color:inherit}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  'button.danger:hover{background:#dc2626;color:#fff}' +
  '.notice{border-left:3px solid var(--green);padding:.25rem .75rem;margin:1rem 0}' +
  '.notice.error{border-color:#dc2626}' +
  '.checks li,.places li,.log li{padding-left:0;text-indent:0;margin:.35rem 0}' +
  '.checks li::before,.places li::before,.log li::before{content:none}' +
  '.ok{color:var(--green)}.no{color:#dc2626}.maybe{color:var(--muted)}' +
  '.log li{font-size:.88rem}.log time{color:var(--muted);margin-right:.5rem;font-variant-numeric:tabular-nums}.log .err{color:#dc2626}' +
  'ol.steps{padding-left:1.25rem}ol.steps li{margin:.35rem 0;padding-left:0;text-indent:0}ol.steps li::before{content:none}' +
  '.add label{display:block;margin:.6rem 0 .25rem;font-size:.9rem}' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

const agentSelect = (agents: Agent[], chosen?: string, id = 'agent') =>
  `<select name="agent" id="${esc(id)}" required>${agents.map((a) => `<option value="${esc(a.name)}"${a.name === chosen ? ' selected' : ''}>${esc(a.handle)}</option>`).join('')}</select>`

const handleOf = (agents: Agent[], name: string) => agents.find((a) => a.name === name)?.handle ?? name

const since = (iso: string) => {
  const a = ago(iso)
  return a === 'now' ? 'just now' : /\d$/.test(a) ? `on ${a}` : `${a} ago`
}

const noticeHtml = (n?: Notice) => (n ? `<p class="notice${n.error ? ' error' : ''}" role="${n.error ? 'alert' : 'status'}">${esc(n.text)}</p>` : '')

/** A row's key in a URL: own bots by id, links to Languid's bot as languid-<Telegram user id>. */
export const keyPath = (key: string) => `/telegram/${encodeURIComponent(key.replace(':', '-'))}`
export const keyFromPath = (seg: string) => (/^languid-\d{1,20}$/.test(seg) ? seg.replace('-', ':') : /^\d{5,15}$/.test(seg) ? seg : undefined)

function statusHtml(b: TelegramRow): string {
  if (b.error) return `<span class="status bad"><span class="dot"></span>${esc(b.error)}</span>`
  if (!b.linked) return `<span class="status"><span class="dot"></span>not linked yet</span>`
  return `<span class="status up"><span class="dot"></span>linked</span>`
}

/** Link Telegram: a plain link (a GET that mints a one-time code and redirects to t.me), since the page's CSP won't let a form redirect off-site. */
const linkButton = (href: string, label: string) => `<a class="btn" href="${esc(href)}" rel="noreferrer">${esc(label)}</a>`

/** Open Telegram through Languid's bot: a GET form to /telegram/link, so the agent picker goes along. */
const sharedLinkForm = (agents: Agent[]) =>
  `<form method="get" action="/telegram/link" class="field">${agentSelect(agents, undefined, 'link-agent')}<button class="small">Open Telegram</button></form>`

// ---- the list ----------------------------------------------------------

export function telegramPage(v: TelegramView): Page {
  const rows = v.rows.length
    ? `<table class="bots"><thead><tr><th>Bot</th><th>Agent</th><th>Telegram account</th><th>Status</th><th>Last active</th></tr></thead><tbody>` +
      v.rows
        .map(
          (b) =>
            `<tr><td><a class="name" href="${keyPath(b.key)}">${esc(b.username)}</a></td>` +
            `<td>${esc(handleOf(v.agents, b.agent))}</td><td class="muted">${esc(b.userName ?? '—')}</td><td>${statusHtml(b)}</td>` +
            `<td class="muted nw">${b.lastActivityAt ? esc(since(b.lastActivityAt)) : '—'}</td></tr>`,
        )
        .join('') +
      `</tbody></table>`
    : ''
  const shared = v.shared
    ? `<section class="card"><h2>Talk through Languid’s bot</h2>` +
      (v.agents.length
        ? `<p>Pick an agent and open Telegram. Press <b>Start</b> there, and your Telegram account talks to that agent through <b>${esc(v.shared.username)}</b>.</p>` +
          sharedLinkForm(v.agents)
        : `<p class="muted">You need an agent first.</p>`) +
      `<p class="muted">The link works once, for 15 minutes. Send /agent in Telegram to switch agents.</p></section>`
    : ''
  const add = v.agents.length
    ? `<form method="post" action="/telegram" class="add">${hidden('action', 'add')}` +
      `<label for="token">Bot token</label><input id="token" name="token" type="password" autocomplete="off" required>` +
      `<label for="agent">Agent</label>${agentSelect(v.agents)}` +
      `<p><button>Add bot</button></p></form>`
    : `<p class="muted">You need an agent first.</p>`
  return page(
    200,
    'Telegram · Languid',
    CSS +
      `<h1>Telegram</h1>` +
      `<p class="muted">Talk to your agents in Telegram DMs and groups. They answer only you.</p>` +
      noticeHtml(v.notice) +
      rows +
      shared +
      `<section class="card"><h2>${v.shared ? 'Or give an agent its own bot' : 'Give an agent its own bot'}</h2>` +
      `<p class="muted">Your agent gets its own name and picture on Telegram.</p>` +
      `<ol class="steps">` +
      `<li>In Telegram, open <a href="https://t.me/BotFather" target="_blank" rel="noopener">BotFather</a> and send <code>/newbot</code>. Give it your agent’s name.</li>` +
      `<li>Copy the token BotFather sends back.</li>` +
      `<li>Paste it here and pick the agent. Then link your Telegram account on the bot’s page.</li>` +
      `</ol>` +
      add +
      `</section>`,
    { path: '/telegram', app: true, formAction: "'self' https://t.me" },
  )
}

// ---- one bot -------------------------------------------------------------

export function telegramBotPage(v: TelegramBotView): Page {
  const b = v.bot
  const action = keyPath(b.key)
  const check = (state: 'ok' | 'no' | 'maybe', text: string) => `<li><span class="${state}">${state === 'ok' ? '✓' : state === 'no' ? '✗' : '?'}</span> ${text}</li>`
  const health =
    `<section class="card"><h2>Health</h2><ul class="checks">` +
    (b.error ? check('no', `Telegram can’t reach Languid: ${esc(b.error)}.${b.shared ? '' : ' Paste the token again below.'}`) : check('ok', 'Telegram delivers messages here')) +
    (b.linked ? check('ok', `Answers ${esc(b.userName ?? 'your Telegram account')}`) : check('no', 'Not linked to your Telegram account yet. Use <b>Link Telegram</b> below.')) +
    check('maybe', `In a group, it answers when you mention ${esc(b.username)} or reply to it.`) +
    `</ul></section>`

  const link =
    `<section class="card"><h2>Your Telegram account</h2>` +
    (b.shared
      ? `<p class="muted">To link another Telegram account, open Telegram from the <a href="/telegram">Telegram</a> page while signed in to it.</p>`
      : `<p>${b.linked ? `Linked to <b>${esc(b.userName ?? 'your account')}</b>. Link again to move it to another Telegram account.` : 'Open Telegram and press <b>Start</b> to link your account.'}</p>${linkButton(`${action}/link`, b.linked ? 'Link again' : 'Link Telegram')}`) +
    `</section>`

  const agentForm =
    `<section class="card"><h2>Agent</h2>` +
    `<form method="post" action="${action}" class="field">${hidden('action', 'agent')}${agentSelect(v.agents, b.agent)}<button class="small">Save</button></form>` +
    `<p class="muted">Changing it starts new threads.</p></section>`

  const places = v.places.length
    ? `<ul class="places">${v.places.map((r) => `<li><b>${esc(r.name)}</b> · <a href="${agentBase(b.agent)}?thread=${encodeURIComponent(r.thread)}">open the thread</a></li>`).join('')}</ul>`
    : `<p class="muted">Nowhere yet. Send it a message.</p>`

  const log = v.activity.length
    ? `<ul class="log">${v.activity
        .map((a) => `<li><time datetime="${esc(a.at)}">${esc(new Date(a.at).toISOString().slice(11, 16))}</time><span${a.error ? ' class="err"' : ''}>${esc(a.text)}</span></li>`)
        .join('')}</ul>`
    : `<p class="muted">Nothing since the service started.</p>`

  const token = b.shared
    ? ''
    : `<section class="card"><h2>Token</h2><form method="post" action="${action}" class="field">${hidden('action', 'token')}` +
      `<input name="token" type="password" autocomplete="off" placeholder="Paste a new token" aria-label="New bot token" required><button class="small">Save</button></form>` +
      `<p class="muted">After you send /revoke to BotFather.</p></section>`

  return page(
    200,
    `${b.username} · Telegram · Languid`,
    CSS +
      `<p class="crumbs"><a href="/telegram">Telegram</a> /</p>` +
      `<h1>${esc(b.username)} ${statusHtml(b)}</h1>` +
      `<p class="muted">${esc(handleOf(v.agents, b.agent))} on Telegram, added ${esc(since(b.addedAt))}. <a href="https://t.me/${esc(b.username)}" target="_blank" rel="noopener">Open in Telegram</a></p>` +
      noticeHtml(v.notice) +
      health +
      link +
      agentForm +
      `<section class="card"><h2>Where it talks</h2>${places}</section>` +
      `<section class="card"><h2>Recent activity <span class="muted" style="font-weight:400;font-size:.8rem">(UTC)</span></h2>${log}</section>` +
      token +
      `<form method="post" action="${action}">${hidden('action', 'remove')}<button class="small danger" title="Disconnect it. The agent keeps its threads.">${b.shared ? 'Unlink' : `Remove ${esc(b.username)}`}</button></form>`,
    { path: '/telegram', app: true },
  )
}
