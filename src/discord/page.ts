// The Discord page (`/discord`): the owner's bots, which agent each speaks for, and adding one by
// pasting its token. Plain forms, no script, like the computers page.

import { ago, esc, page, type Page } from '../web.ts'
import type { BotRow } from './bots.ts'

export interface DiscordView {
  bots: BotRow[]
  /** The owner's agents: name (the form value) and full handle (what's shown). */
  agents: { name: string; handle: string }[]
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.bot{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.bot h3{display:flex;align-items:baseline;gap:.6rem;margin:0;font-size:1rem}' +
  '.bot h3 .status{font-size:.8rem;font-weight:400;color:var(--muted)}' +
  '.bot h3 .status.up{color:var(--green)}' +
  '.bot h3 .status.bad{color:#dc2626}' +
  '.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;background:var(--muted);margin-right:.35rem;vertical-align:.05rem}' +
  '.up .dot{background:var(--green)}.bad .dot{background:#dc2626}' +
  '.bot .meta{font-size:.82rem;color:var(--muted);margin:.2rem 0 .7rem}' +
  '.row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}' +
  '.row form{margin:0;display:flex;gap:.5rem;align-items:center}' +
  'select{font:inherit;padding:.25rem .5rem;border:2px solid var(--line);border-radius:8px;background:transparent;color:inherit}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  'button.danger:hover{background:#dc2626;color:#fff}' +
  '.notice{border-left:3px solid var(--green);padding:.25rem .75rem;margin:1rem 0}' +
  '.notice.error{border-color:#dc2626}' +
  'ol.steps li{margin:.35rem 0}' +
  '.add label{display:block;margin:.6rem 0 .25rem;font-size:.9rem}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

const agentSelect = (agents: DiscordView['agents'], chosen?: string) =>
  `<select name="agent" required>${agents.map((a) => `<option value="${esc(a.name)}"${a.name === chosen ? ' selected' : ''}>@${esc(a.handle)}</option>`).join('')}</select>`

const since = (iso: string) => {
  const a = ago(iso)
  return a === 'now' ? 'just now' : /\d$/.test(a) ? `on ${a}` : `${a} ago`
}

function botHtml(b: BotRow, agents: DiscordView['agents']): string {
  const status = b.error
    ? `<span class="status bad"><span class="dot"></span>${esc(b.error)}</span>`
    : b.online
      ? `<span class="status up"><span class="dot"></span>online</span>`
      : `<span class="status"><span class="dot"></span>connecting</span>`
  const meta = [
    `added ${since(b.addedAt)}`,
    b.routes ? `talking in ${b.routes} ${b.routes === 1 ? 'place' : 'places'}` : 'not talking anywhere yet',
    b.noContent ? 'hears only DMs and mentions (turn on Message Content Intent to follow threads)' : undefined,
  ].filter(Boolean)
  return (
    `<section class="bot"><h3>${esc(b.name)} ${status}</h3>` +
    `<p class="meta">${esc(meta.join(' · '))}</p>` +
    `<div class="row">` +
    `<form method="post" action="/discord">${hidden('action', 'agent')}${hidden('app', b.appId)}<label class="muted" for="agent-${esc(b.appId)}">Agent</label>${agentSelect(agents, b.agent).replace('<select', `<select id="agent-${esc(b.appId)}"`)}<button class="small">Save</button></form>` +
    `<form method="post" action="/discord">${hidden('action', 'listen')}${hidden('app', b.appId)}${hidden('listen', b.listen ? '' : 'on')}` +
    `<button class="small" title="${b.listen ? 'Answer only when mentioned' : 'Let the agent read your messages in its channels and decide whether to answer'}">${b.listen ? 'Answering without a mention: on' : 'Answer without a mention: off'}</button></form>` +
    `<a href="${esc(b.invite)}" target="_blank" rel="noopener">Add to a server</a>` +
    `<form method="post" action="/discord" style="margin-left:auto">${hidden('action', 'remove')}${hidden('app', b.appId)}` +
    `<button class="small danger" title="Disconnect this bot. The agent keeps its threads.">Remove</button></form>` +
    `</div></section>`
  )
}

export function discordPage(v: DiscordView): Page {
  const notice = v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : ''
  const list = v.bots.length ? v.bots.map((b) => botHtml(b, v.agents)).join('') : `<p class="muted">No bots yet. Add one below and talk to your agent from Discord.</p>`
  const add = v.agents.length
    ? `<form method="post" action="/discord" class="add">${hidden('action', 'add')}` +
      `<label for="token">Bot token</label><input id="token" name="token" type="password" autocomplete="off" required>` +
      `<label for="agent">Agent</label>${agentSelect(v.agents).replace('<select', '<select id="agent"')}` +
      `<p><button>Add bot</button></p></form>`
    : `<p class="muted">You need an agent first.</p>`
  return page(
    200,
    'Discord · Languid',
    CSS +
      `<h1>Discord</h1>` +
      `<p class="muted">Talk to your agents from Discord. Each bot is one of your agents on Discord, and answers only you. Every DM, channel or Discord thread it talks in is a thread of that agent, with the same memory. Changes it wants to make on your computers come with Allow and Deny buttons.</p>` +
      notice +
      list +
      `<h2>Add a bot</h2>` +
      `<ol class="steps">` +
      `<li>Open the <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">Discord developer portal</a> and make a New Application. Give it your agent's name and picture: that's how it shows up on Discord.</li>` +
      `<li>On its <b>Bot</b> tab, press <b>Reset Token</b> and copy the token. Turn on <b>Message Content Intent</b> there too, so it can follow a thread without being mentioned every time.</li>` +
      `<li>Paste the token here and pick the agent.</li>` +
      `<li>Use <b>Add to a server</b> to invite it. Mention it in a channel, or DM it once you share a server.</li>` +
      `</ol>` +
      add +
      `<p><a href="/">Back to your account</a></p>`,
    { path: '/discord' },
  )
}
