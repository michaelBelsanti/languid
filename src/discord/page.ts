// The Discord pages. `/discord` lists the owner's bots, one row each, with a form to add one;
// `/discord/<application id>` is one bot's settings: its agent, how it answers, where it talks,
// whether it's healthy, and what it did lately. Plain forms, no script, like the computers page.

import { ago, esc, page, type Page } from '../web.ts'
import type { Activity, BotRow, RouteRow } from './bots.ts'

export interface Agent {
  name: string
  handle: string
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
  '.choice{display:flex;gap:.6rem;align-items:flex-start;margin:.5rem 0;cursor:pointer}' +
  '.choice input{flex:none;width:auto;margin:.3rem 0 0;accent-color:var(--green)}' +
  '.choice small{display:block;color:var(--muted)}' +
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
  `<select name="agent" id="${esc(id)}" required>${agents.map((a) => `<option value="${esc(a.name)}"${a.name === chosen ? ' selected' : ''}>@${esc(a.handle)}</option>`).join('')}</select>`

const handleOf = (agents: Agent[], name: string) => agents.find((a) => a.name === name)?.handle ?? name

const since = (iso: string) => {
  const a = ago(iso)
  return a === 'now' ? 'just now' : /\d$/.test(a) ? `on ${a}` : `${a} ago`
}

const noticeHtml = (n?: Notice) => (n ? `<p class="notice${n.error ? ' error' : ''}" role="${n.error ? 'alert' : 'status'}">${esc(n.text)}</p>` : '')

function statusHtml(b: BotRow): string {
  return b.error
    ? `<span class="status bad"><span class="dot"></span>${esc(b.error)}</span>`
    : b.online
      ? `<span class="status up"><span class="dot"></span>online</span>`
      : `<span class="status"><span class="dot"></span>connecting</span>`
}

const answers = (b: BotRow) => (b.listen ? 'decides for itself' : b.threads ? 'when mentioned, in a thread' : 'when mentioned')

// ---- the list ----------------------------------------------------------

export function discordPage(v: DiscordView): Page {
  const list = v.bots.length
    ? `<table class="bots"><thead><tr><th>Bot</th><th>Agent</th><th>Status</th><th>Answers</th><th>Last active</th></tr></thead><tbody>` +
      v.bots
        .map(
          (b) =>
            `<tr><td><a class="name" href="/discord/${esc(b.appId)}">${esc(b.name)}</a></td>` +
            `<td>@${esc(handleOf(v.agents, b.agent))}</td><td>${statusHtml(b)}</td>` +
            `<td class="muted">${esc(answers(b))}</td>` +
            `<td class="muted nw">${b.lastActivityAt ? esc(since(b.lastActivityAt)) : '—'}</td></tr>`,
        )
        .join('') +
      `</tbody></table>`
    : `<p class="muted">No bots yet. Add one below and talk to your agent from Discord.</p>`
  const add = v.agents.length
    ? `<form method="post" action="/discord" class="add">${hidden('action', 'add')}` +
      `<label for="token">Bot token</label><input id="token" name="token" type="password" autocomplete="off" required>` +
      `<label for="agent">Agent</label>${agentSelect(v.agents)}` +
      `<p><button>Add bot</button></p></form>`
    : `<p class="muted">You need an agent first.</p>`
  return page(
    200,
    'Discord · Languid',
    CSS +
      `<h1>Discord</h1>` +
      `<p class="muted">Talk to your agents from Discord. Each bot is one of your agents there, and answers only you. Open one to change how it answers and see where it talks.</p>` +
      noticeHtml(v.notice) +
      list +
      `<h2>Add a bot</h2>` +
      `<ol class="steps">` +
      `<li>Open the <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">Discord developer portal</a> and make a New Application. Give it your agent's name and picture: that's how it shows up on Discord.</li>` +
      `<li>On its <b>Bot</b> tab, press <b>Reset Token</b> and copy the token. Turn on <b>Message Content Intent</b> there too.</li>` +
      `<li>Paste the token here and pick the agent. Then invite it to a server from its page.</li>` +
      `</ol>` +
      add +
      `<p><a href="/">Back to your account</a></p>`,
    { path: '/discord' },
  )
}

// ---- one bot -------------------------------------------------------------

export function discordBotPage(v: BotView): Page {
  const b = v.bot
  const action = `/discord/${esc(b.appId)}`
  const agentForm =
    `<section class="card"><h2>Agent</h2>` +
    `<form method="post" action="${action}" class="field">${hidden('action', 'agent')}${agentSelect(v.agents, b.agent)}<button class="small">Save</button></form>` +
    `<p class="muted">Changing it starts new threads everywhere: the old ones belong to the old agent.</p></section>`

  const computersCard =
    `<section class="card"><h2>Computers</h2>` +
    (v.computers.length
      ? `<form method="post" action="${action}">${hidden('action', 'computers')}` +
        v.computers
          .map(
            (c) =>
              `<label class="choice"><input type="checkbox" name="computer" value="${esc(c.name)}"${c.allowed ? ' checked' : ''}>` +
              `<span>${esc(c.name)} <span class="status${c.online ? ' up' : ''}"><span class="dot"></span>${c.online ? 'online' : 'offline'}</span></span></label>`,
          )
          .join('') +
        `<p><button class="small">Save</button></p></form>` +
        `<p class="muted">Where @${esc(handleOf(v.agents, b.agent))} may read files and run commands, from Discord and everywhere else. The same as on <a href="/computers">Computers</a>.</p>`
      : `<p class="muted">You have no computers yet. <a href="/computers">Add one</a>.</p>`) +
    `</section>`

  const choice = (name: string, value: string, checked: boolean, label: string, help: string) =>
    `<label class="choice"><input type="radio" name="${name}" value="${value}"${checked ? ' checked' : ''}><span>${label}<small>${help}</small></span></label>`
  const answering =
    `<section class="card"><h2>When it answers</h2><form method="post" action="${action}">${hidden('action', 'options')}` +
    choice('listen', 'off', !b.listen, 'Only when you mention it', 'In a server channel it answers @mentions. DMs and its threads always get an answer.') +
    choice('listen', 'on', b.listen, 'When it decides to', 'It reads all your messages in its channels and answers only when it has something to add. Needs Message Content Intent.') +
    `<h2 style="margin-top:1rem">Where it answers a mention</h2>` +
    choice('threads', 'on', b.threads, 'In a new thread', 'Each request gets its own Discord thread and Languid thread, with a one-line result back in the channel, like a project.') +
    choice('threads', 'off', !b.threads, 'In the channel', 'It replies to your message, and the channel is one long thread.') +
    `<h2 style="margin-top:1rem">How it replies</h2>` +
    choice('replies', 'tool', b.replies === 'tool', 'With send_message', "Only what the agent sends with its send_message tool is posted, so it can send several messages or none. If it's spoken to and writes a reply without sending it, the reply is posted anyway and noted below.") +
    choice('replies', 'text', b.replies === 'text', 'Its plain text', 'Whatever the agent writes is posted. For models that handle the tool badly.') +
    `<p><button class="small">Save</button></p></form></section>`

  const check = (state: 'ok' | 'no' | 'maybe', text: string) => `<li><span class="${state}">${state === 'ok' ? '✓' : state === 'no' ? '✗' : '?'}</span> ${text}</li>`
  const health =
    `<section class="card"><h2>Health</h2><ul class="checks">` +
    (b.error ? check('no', `Disconnected: ${esc(b.error)}. Paste a new token below if it was reset.`) : b.online ? check('ok', 'Connected to Discord') : check('maybe', 'Connecting to Discord')) +
    (b.online ? (b.noContent ? check('no', 'Message Content Intent is off, so it hears only DMs and mentions. Turn it on in the <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">developer portal</a> (Bot tab), then save its token again below.') : check('ok', 'Reads message text (Message Content Intent)')) : '') +
    (b.online ? (v.servers.length ? check('ok', `In ${v.servers.map((s) => esc(s.name)).join(', ')}`) : check('no', `Not in any server yet: <a href="${esc(b.invite)}" target="_blank" rel="noopener">invite it</a>`)) : '') +
    check('maybe', `Private channels need it added to the channel (channel settings, Permissions, add ${esc(b.name)}). To open threads it needs Create Public Threads: <a href="${esc(b.invite)}" target="_blank" rel="noopener">invite it again</a> to grant it.`) +
    `</ul></section>`

  const routes = v.routes.length
    ? `<ul class="places">${v.routes
        .map(
          (r) =>
            `<li><b>${esc(r.name)}</b>${r.guild ? ` <span class="muted">in ${esc(r.guild)}</span>` : ''} · ` +
            `<a href="/agents/${encodeURIComponent(b.agent)}?thread=${encodeURIComponent(r.thread)}">open the thread</a></li>`,
        )
        .join('')}</ul>`
    : `<p class="muted">Nowhere yet. Mention it in a channel or DM it.</p>`

  const log = v.activity.length
    ? `<ul class="log">${v.activity
        .map((a) => `<li><time datetime="${esc(a.at)}">${esc(new Date(a.at).toISOString().slice(11, 16))}</time><span${a.error ? ' class="err"' : ''}>${esc(a.text)}</span></li>`)
        .join('')}</ul>`
    : `<p class="muted">Nothing since the service started.</p>`

  return page(
    200,
    `${b.name} · Discord · Languid`,
    CSS +
      `<p class="crumbs"><a href="/discord">Discord</a> /</p>` +
      `<h1>${esc(b.name)} ${statusHtml(b)}</h1>` +
      `<p class="muted">@${esc(handleOf(v.agents, b.agent))} on Discord, added ${esc(since(b.addedAt))}. <a href="${esc(b.invite)}" target="_blank" rel="noopener">Add to a server</a></p>` +
      noticeHtml(v.notice) +
      health +
      agentForm +
      computersCard +
      answering +
      `<section class="card"><h2>Where it talks</h2>${routes}</section>` +
      `<section class="card"><h2>Recent activity <span class="muted" style="font-weight:400;font-size:.8rem">(UTC)</span></h2>${log}</section>` +
      `<section class="card"><h2>Token</h2><form method="post" action="${action}" class="field">${hidden('action', 'token')}` +
      `<input name="token" type="password" autocomplete="off" placeholder="Paste a new token" aria-label="New bot token" required><button class="small">Save</button></form>` +
      `<p class="muted">After resetting it in the developer portal, or turning on an intent. It's kept encrypted.</p></section>` +
      `<form method="post" action="${action}">${hidden('action', 'remove')}<button class="small danger" title="Disconnect this bot. The agent keeps its threads.">Remove ${esc(b.name)}</button></form>`,
    { path: `/discord/${b.name}` },
  )
}
