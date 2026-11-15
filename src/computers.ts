// The computers page (`/computers`): every computer the owner has, whether its runner is connected,
// and which agents it works for. Plain forms, no script, like the ChatGPT settings page. Kept out of
// web.ts so the chat's design work there and this page don't step on each other.

import { ago, esc, page, sentence, type Page } from './web.ts'

export interface ComputerRow {
  name: string
  /** Its runner is connected now. */
  online: boolean
  lastSeenAt?: string
  registeredAt?: string
  /** It has a runner token. False: only agents' records name it (removed, or never joined). */
  registered: boolean
  /** Registered before runner tokens; needs to join again. */
  legacy?: boolean
  /** The owner's agents it works for. */
  agents: string[]
}

export interface ComputersView {
  computers: ComputerRow[]
  /** Every agent the owner has, for the assignment checkboxes. */
  agents: string[]
  /** Each agent's full handle, by name: what the page shows. */
  handles?: Record<string, string>
  /** A fresh join code, right after the owner asked for one. */
  invite?: { code: string; expiresAt: string; url: string; agents: string[] }
  /** What the last action did, or why it failed. */
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.computer{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.computer h3{display:flex;align-items:baseline;gap:.6rem;margin:0;font-size:1rem}' +
  '.computer h3 .status{font-size:.8rem;font-weight:400;color:var(--muted)}' +
  '.computer h3 .status.up{color:var(--green)}' +
  '.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;background:var(--muted);margin-right:.35rem;vertical-align:.05rem}' +
  '.up .dot{background:var(--green)}' +
  '.computer .meta{font-size:.82rem;color:var(--muted);margin:.2rem 0 .7rem}' +
  '.assign{display:flex;flex-wrap:wrap;gap:.35rem .9rem;margin:.4rem 0 .8rem}' +
  '.assign label{display:inline-flex;align-items:center;gap:.35rem;cursor:pointer}' +
  '.assign input{flex:none;width:auto;margin:0;accent-color:var(--green)}' +
  '.row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}' +
  '.row form{margin:0}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  'button.danger:hover{background:#dc2626;color:#fff}' +
  '.notice{border-left:3px solid var(--green);padding:.25rem .75rem;margin:1rem 0}' +
  '.notice.error{border-color:#dc2626}' +
  '.soon{color:var(--muted)}' +
  '</style>'

/** "5m ago", "3h ago", or "on Nov 2" for older dates; "just now" under a minute. */
const since = (iso: string) => {
  const a = ago(iso)
  return a === 'now' ? 'just now' : /\d$/.test(a) ? `on ${a}` : `${a} ago`
}

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

function computerHtml(c: ComputerRow, agents: string[], handles: Record<string, string> = {}): string {
  const status = c.legacy
    ? `<span class="status">needs to join again</span>`
    : !c.registered
      ? `<span class="status">not joined</span>`
      : c.online
        ? `<span class="status up"><span class="dot"></span>online</span>`
        : `<span class="status"><span class="dot"></span>offline</span>`
  const meta = [
    c.online ? undefined : c.lastSeenAt ? `last seen ${since(c.lastSeenAt)}` : c.registered ? 'not connected since the service started' : undefined,
    c.registeredAt ? `joined ${since(c.registeredAt)}` : undefined,
  ].filter(Boolean)
  const boxes = agents.length
    ? `<div class="assign">${agents
        .map((a) => `<label><input type="checkbox" name="agent" value="${esc(a)}"${c.agents.includes(a) ? ' checked' : ''}> @${esc(handles[a] ?? a)}</label>`)
        .join('')}</div>`
    : `<p class="muted">You have no agents to give it to yet.</p>`
  return (
    `<section class="computer" id="computer-${esc(c.name)}"><h3>${esc(c.name)} ${status}</h3>` +
    (meta.length ? `<p class="meta">${esc(sentence(meta.join(' · ')))}</p>` : '<p class="meta"></p>') +
    `<form method="post" action="/computers" id="assign-${esc(c.name)}">${hidden('action', 'assign')}${hidden('name', c.name)}` +
    `<div class="muted" style="font-size:.85rem">Works for</div>${boxes}</form>` +
    `<div class="row">` +
    (agents.length ? `<button class="small" form="assign-${esc(c.name)}">Save</button>` : '') +
    `<form method="post" action="/computers" style="margin-left:auto">${hidden('action', 'remove')}${hidden('name', c.name)}` +
    `<button class="small danger" title="Forget this computer: its runner is cut off and no agent can use it">Remove</button></form></div>` +
    `</section>`
  )
}

export function computersPage(v: ComputersView): Page {
  const notice = v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : ''
  const list = v.computers.length
    ? v.computers.map((c) => computerHtml(c, v.agents, v.handles)).join('')
    : `<p class="muted">No computers yet. Add one below, and your agents can read files and run commands on it, asking you before every change.</p>`
  const invite = v.invite
    ? `<p>On the new computer, with languid checked out, run this within ${Math.max(1, Math.round((Date.parse(v.invite.expiresAt) - Date.now()) / 60_000))} minutes:</p>` +
      `<pre><code>bun run languid computer join ${esc(v.invite.url)} ${esc(v.invite.code)}</code></pre>` +
      `<p class="muted">It joins as the computer's hostname (add <code>--name</code> to pick one), for ${esc(v.invite.agents.map((a) => `@${v.handles?.[a] ?? a}`).join(', ') || 'no agents')}. The code works once.</p>`
    : `<form method="post" action="/computers">${hidden('action', 'invite')}<button>Get a join code</button></form>`
  return page(
    200,
    'Computers · Languid',
    CSS +
      `<h1>Computers</h1>` +
      `<p class="muted">Where your agents' tools run. Each computer works for the agents ticked under it; a call goes to the one the chat picks, or any that's online.</p>` +
      notice +
      list +
      `<h2>Add a computer</h2>` +
      `<p>On a computer where you're signed in with <code>languid login</code>:</p><pre><code>languid computer setup</code></pre>` +
      `<p>Or, for one where you'd rather not sign in, a one-time code:</p>` +
      invite +
      `<h2>Cloud sandbox</h2>` +
      `<p class="soon">Coming soon: start a computer in the cloud from here, for agents that need somewhere to work when your own computers are off.</p>` +
      `<p><a href="/">Back to your account</a></p>`,
    { path: '/computers' },
  )
}
