// The Inbox (`/inbox`): every call the owner's agents wait on their yes for, from every thread,
// newest first, with Allow and Deny on each. Plain forms, no script, like the schedules page.
// `approvalsList` draws the list alone, so other pages (an agent's settings, a computer) can embed it.
// Below them, messages from Languid (src/messages.ts), each with Dismiss.

import type { InboxMessage } from './messages.ts'
import { agentBase, argsHtml, callIntention, esc, ICON_NEEDS_YOU, lowerFirst, mcpSub, page, type Page } from './web.ts'

/** One waiting call, as the Inbox shows it. */
export interface PendingApproval {
  /** The request's URI: what Allow and Deny answer. */
  uri: string
  agent: string
  /** The agent's name as the owner sees it. */
  agentName: string
  thread: string
  threadTitle?: string
  tool: string
  arguments: string
  computer?: string
  /** The rule "Always allow" would save, when one fits (e.g. approving an ATProto service once). */
  always?: { command?: string; service?: string; mcp?: boolean }
  /** An MCP tool's call: its server, tool, and where it acts. */
  mcp?: { server: string; tool: string; where: string; local?: boolean }
  /** A Machine's ask: the Machine (its record key and name) whose run waits on it, with no time limit. */
  machine?: { rkey: string; name?: string }
  createdAt: string
}

type Notice = { text: string; error?: boolean }

const CSS =
  '<style>' +
  '.inbox{list-style:none;margin:var(--s-4) 0 0;padding:0;display:flex;flex-direction:column;gap:var(--s-4)}' +
  '.inbox .approval .where{margin:0 0 .45rem;font-size:var(--t-xs);color:var(--muted)}.inbox .approval .where a{color:inherit}' +
  '.inbox .approval .buttons form{margin:0}' +
  '.messages{list-style:none;margin:var(--s-4) 0 0;padding:0;display:flex;flex-direction:column;gap:var(--s-5)}' +
  '.inbox li,.messages li{padding:0;text-indent:0}.inbox li::before,.messages li::before{content:none}' +
  '.messages .from{margin:0 0 .3rem;font-size:var(--t-xs);color:var(--muted)}' +
  '.app-body>main .messages h3{margin:0 0 .35rem;font-size:1.1rem}.messages p{margin:0 0 .6rem;overflow-wrap:anywhere}' +
  '.messages form{margin:0}' +
  '</style>'

const ago = (iso: string, now: number) => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (!Number.isFinite(s)) return ''
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

/**
 * The waiting calls, each with its agent and thread (linked), what it would do, and Allow and Deny,
 * which post `request` and `action` (allow or deny) to `action`.
 */
export function approvalsList(items: PendingApproval[], o: { action: string; now: number; back?: string }): string {
  if (!items.length) return CSS
  const hidden = (n: string, v: string) => `<input type="hidden" name="${n}" value="${esc(v)}">`
  const form = (a: PendingApproval, act: 'allow' | 'always' | 'deny', inner: string, cls = '') =>
    `<form method="post" action="${esc(o.action)}">${hidden('request', a.uri)}${hidden('agent', a.agent)}${hidden('action', act)}${o.back ? hidden('back', o.back) : ''}` +
    `<button${cls ? ` class="${cls}"` : ''}>${inner}</button></form>`
  const serviceDisplay = (s: string) => (s === 'pds' ? 'your agent’s own account' : s.startsWith('did:web:') ? s.slice('did:web:'.length) : s)
  const row = (a: PendingApproval) => {
    const intention = callIntention(a.arguments)
    const base = agentBase(a.agent)
    const thread = `${base}?thread=${encodeURIComponent(a.thread)}`
    const where = a.machine
      ? `${esc(a.agentName)} · <a href="${esc(`${base}/machines/${encodeURIComponent(a.machine.rkey)}`)}">${esc(a.machine.name || 'Machine')}</a> · <a href="${esc(thread)}">Open the run</a>`
      : `<a href="${esc(thread)}">${esc(a.agentName)} · ${esc(a.threadTitle || 'Untitled thread')}</a>`
    const always = a.always?.service ? form(a, 'always', `Always allow <code>${esc(serviceDisplay(a.always.service))}</code>`) : a.always?.mcp ? form(a, 'always', 'Always allow') : ''
    return (
      `<li><div class="approval"><p class="need">${ICON_NEEDS_YOU}Needs you</p>` +
      `<p class="where">${where} · <time datetime="${esc(a.createdAt)}">${esc(ago(a.createdAt, o.now))}</time></p>` +
      `<p class="q">${esc(a.agentName)} would like to ${intention ? esc(lowerFirst(intention)) : `run ${esc(a.tool)}`}</p>` +
      `<p class="sub">${a.mcp ? mcpSub(a.mcp) : `${esc(a.tool)}${a.computer ? ` on ${esc(a.computer)}` : ''}`}</p>` +
      argsHtml(a.tool, a.arguments) +
      `<div class="buttons">${form(a, 'allow', 'Allow', 'yes')}${always}${form(a, 'deny', 'Deny')}</div></div></li>`
    )
  }
  return CSS + `<ul class="inbox">${items.map(row).join('')}</ul>`
}

/** A message's body: paragraphs at blank lines, line breaks kept, web addresses linked. */
export function messageBody(text: string): string {
  const link = (t: string) =>
    esc(t).replace(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`)
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${p.split('\n').map(link).join('<br>')}</p>`)
    .join('')
}

/**
 * The messages, each under the handle of the account that sent it (the ops account, `from`). Dismiss posts to the Inbox, which
 * sends them `back` (Home lists them too). Home leaves out the heading.
 */
export function messagesList(messages: InboxMessage[], now: number, from?: string, o: { back?: string; heading?: boolean } = {}): string {
  if (!messages.length) return ''
  const row = (m: InboxMessage) =>
    `<li><p class="from">${from ? `${esc(from)} · ` : ''}<time datetime="${esc(m.createdAt)}">${esc(ago(m.createdAt, now))}</time></p><h3>${esc(m.title)}</h3>${messageBody(m.body)}` +
    `<form method="post" action="/inbox"><input type="hidden" name="action" value="dismiss"><input type="hidden" name="message" value="${esc(m.rkey)}">${o.back ? `<input type="hidden" name="back" value="${esc(o.back)}">` : ''}<button class="small">Dismiss</button></form></li>`
  return CSS + `${o.heading === false ? '' : '<h2>Messages</h2>'}<ul class="messages">${messages.map(row).join('')}</ul>`
}

export function inboxPage(v: { items: PendingApproval[]; messages?: InboxMessage[]; from?: string; now: number; notice?: Notice }): Page {
  return page(
    200,
    'Inbox · Languid',
    `<h1>Inbox</h1>` +
      `<p class="lede">Allow or deny what your agents ask to do.</p>` +
      (v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : '') +
      approvalsList(v.items, { action: '/inbox', now: v.now }) +
      messagesList(v.messages ?? [], v.now, v.from),
    { path: '/inbox', app: true },
  )
}
