// The Inbox (`/inbox`): every call the owner's agents wait on their yes for, from every thread,
// newest first, with Allow and Deny on each. Plain forms, no script, like the schedules page.
// `approvalsList` draws the list alone, so other pages (an agent's settings, a computer) can embed it.

import { argsHtml, callIntention, esc, ICON_NEEDS_YOU, lowerFirst, page, type Page } from './web.ts'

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
  '.inbox-none{color:var(--muted)}' +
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
  if (!items.length) return CSS + '<p class="inbox-none">Nothing waits on you.</p>'
  const hidden = (n: string, v: string) => `<input type="hidden" name="${n}" value="${esc(v)}">`
  const form = (a: PendingApproval, act: 'allow' | 'deny', inner: string, cls = '') =>
    `<form method="post" action="${esc(o.action)}">${hidden('request', a.uri)}${hidden('agent', a.agent)}${hidden('action', act)}${o.back ? hidden('back', o.back) : ''}` +
    `<button${cls ? ` class="${cls}"` : ''}>${inner}</button></form>`
  const row = (a: PendingApproval) => {
    const intention = callIntention(a.arguments)
    const base = `/agents/${encodeURIComponent(a.agent)}`
    const thread = `${base}?thread=${encodeURIComponent(a.thread)}`
    const where = a.machine
      ? `${esc(a.agentName)} · <a href="${esc(`${base}/machines/${encodeURIComponent(a.machine.rkey)}`)}">${esc(a.machine.name || 'Machine')}</a> · <a href="${esc(thread)}">Open the run</a>`
      : `<a href="${esc(thread)}">${esc(a.agentName)} · ${esc(a.threadTitle || 'Untitled thread')}</a>`
    return (
      `<li><div class="approval"><p class="need">${ICON_NEEDS_YOU}Needs you</p>` +
      `<p class="where">${where} · <time datetime="${esc(a.createdAt)}">${esc(ago(a.createdAt, o.now))}</time></p>` +
      `<p class="q">${esc(a.agentName)} would like to ${intention ? esc(lowerFirst(intention)) : `run ${esc(a.tool)}`}</p>` +
      `<p class="sub">${esc(a.tool)}${a.computer ? ` on ${esc(a.computer)}` : ''}</p>` +
      argsHtml(a.tool, a.arguments) +
      `<div class="buttons">${form(a, 'allow', 'Allow', 'yes')}${form(a, 'deny', 'Deny')}</div></div></li>`
    )
  }
  return CSS + `<ul class="inbox">${items.map(row).join('')}</ul>`
}

export function inboxPage(v: { items: PendingApproval[]; now: number; notice?: Notice }): Page {
  return page(
    200,
    'Inbox · Languid',
    `<h1>Inbox</h1>` +
      `<p class="lede">Allow or deny what your agents ask to do.</p>` +
      (v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : '') +
      approvalsList(v.items, { action: '/inbox', now: v.now }),
    { path: '/inbox', app: true },
  )
}
