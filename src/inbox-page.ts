// The Inbox (`/inbox`): every call the owner's agents wait on their yes for, from every thread,
// newest first, with Allow and Deny on each. Plain forms, no script, like the schedules page.
// `approvalsList` draws the list alone, so other pages (an agent's settings, a computer) can embed it.
// Messages from Languid live on Notifications (src/notifications-page.ts).

import type { PairingRow } from './inbound/pairing.ts'
import { CHANGE_CARD_CSS, changeEvidenceHtml, isFixProposal } from './change-card.ts'
import { dots, DOTS_CSS, emptyState } from './ui-kit.ts'
import { inviteCards, type InviteCard } from './groups-page.ts'
import { formFields, formHtml } from './mcp-elicit.ts'
import { agentBase, argsHtml, callIntention, esc, ICON_NEEDS_YOU, lowerFirst, mcpSub, page, scopeQuestionHtml, xrpcQuestionHtml, type Page } from './web.ts'
import { REQUEST_SCOPES } from './scope-change.ts'
import { MESSAGE_METHOD } from './messaging.ts'
import { XRPC_CALL, xrpcCallView } from './xrpc-view.ts'

/** One waiting call, as the Inbox shows it. */
export interface PendingApproval {
  /** The request's URI: what Allow and Deny answer. */
  uri: string
  agent: string
  /** The agent's name as the owner sees it. */
  agentName: string
  /** Who the ask reads as (agentAskLabel): the handle for the owner's own account. Unset: agentName. */
  askName?: string
  thread: string
  threadTitle?: string
  tool: string
  arguments: string
  computer?: string
  /** The rule "Always allow" would save, when one fits (e.g. approving an ATProto service once). */
  always?: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }
  /** An MCP tool's call: its server, tool, and where it acts. */
  mcp?: { server: string; tool: string; where: string; local?: boolean }
  /** A Machine's ask: the Machine (its record key and name) whose run waits on it, with no time limit. */
  machine?: { rkey: string; name?: string }
  /** An MCP server's question about the call (src/mcp-elicit.ts): a form to fill, or a link to open. */
  elicitation?: { mode: 'form' | 'url'; message: string; schema?: string; url?: string }
  createdAt: string
}

/** Access the owner allowed for an agent on their account that no sign-in has granted yet (server.ts pendingSignIns). */
export interface PendingSignIn {
  agent: string
  /** Who the card reads as: the account's handle. */
  askName: string
  /** What it waits for, in words: "Join, read and post in Colibri Spaces". */
  lines: string[]
}

type Notice = { text: string; error?: boolean }

const CSS =
  '<style>' +
  '.inbox{list-style:none;margin:var(--s-4) 0 0;padding:0;display:flex;flex-direction:column;gap:var(--s-4)}' +
  DOTS_CSS +
  '.inbox .approval .where{margin:0 0 .45rem;font-size:var(--t-xs);color:var(--muted)}.inbox .approval .where a{color:inherit}' +
  '.inbox .approval .buttons form{margin:0}' +
  // Deny is quiet text beside Allow, as in the chat.
  'body .approval .buttons button.no:not([data-control]):not([data-control]){border-color:transparent;background:none;color:var(--muted)}body .approval .buttons button.no:hover{color:var(--fg)}' +
    '.inbox li{padding:0;text-indent:0}.inbox li::before{content:none}' +
  '.inbox .said{margin:.5rem 0;padding:.5rem .75rem;border-left:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere}' +
  '.inbox .ask-form{display:flex;flex-direction:column;gap:.4rem;max-width:32rem;margin:.75rem 0 0}' +
  '.inbox .ask-form label:not(.check),.inbox .ask-form legend{font-size:var(--t-xs);font-weight:var(--w-medium);text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-top:.35rem}' +
  '.inbox .ask-form .hint{font-size:var(--t-xs);color:var(--muted)}' +
  '.inbox .ask-form fieldset{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:.25rem}' +
  '.inbox .ask-form input:not([type=checkbox]),.inbox .ask-form select{flex:none;width:100%;max-width:24rem;height:var(--control)}' +
  '.inbox .ask-form .check{display:flex;align-items:center;justify-content:flex-start;gap:.5rem;font-size:var(--t-sm);margin:0}' +
  '.inbox .ask-form .check input{flex:none;width:auto;height:auto;margin:0}' +
  '.inbox .ask-form input[type=number]{max-width:10rem}' +
  '.inbox .ask-form .buttons{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.5rem}' +
  '.inbox .link-out{overflow-wrap:anywhere}' +
  '.notice .inline-undo{display:inline;margin:0}.notice .inline-undo button.link{all:unset;cursor:pointer;text-decoration:underline;text-underline-offset:3px;color:inherit}' +
  CHANGE_CARD_CSS +
  '.inbox .approval.cfix .need{font-size:var(--t-xs);font-weight:var(--w-regular);letter-spacing:0;text-transform:none;color:var(--muted);margin:0 0 var(--s-1)}.inbox .approval.cfix .need svg{color:var(--fg)}' +
  '.inbox .approval.cfix .ccard-inbox{margin:0 0 var(--s-4)}' +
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
 * Waiting calls that ask the same thing (one agent, one tool, the same arguments, computer, server and Machine),
 * newest first, each with the URIs of every request it stands for. A Machine that runs every hour and waits on the
 * same call each time shows as one card, and answering it answers them all. Questions from a tool are never merged.
 */
export function groupApprovals(items: PendingApproval[]): { item: PendingApproval; uris: string[] }[] {
  const groups = new Map<string, { item: PendingApproval; uris: string[] }>()
  for (const a of items) {
    const key = a.elicitation
      ? `q\0${a.uri}`
      : JSON.stringify([a.agent, a.tool, a.arguments, a.computer ?? '', a.mcp?.server ?? '', a.mcp?.tool ?? '', a.machine?.rkey ?? '', a.machine ? '' : a.thread])
    const g = groups.get(key)
    if (g) g.uris.push(a.uri)
    else groups.set(key, { item: a, uris: [a.uri] })
  }
  return [...groups.values()]
}

/**
 * The waiting calls, each with its agent and thread (linked), what it would do, and Allow and Deny,
 * which post `request` and `action` (allow or deny) to `action`.
 */
export function approvalsList(items: PendingApproval[], o: { action: string; now: number; back?: string }): string {
  if (!items.length) return CSS
  const hidden = (n: string, v: string) => `<input type="hidden" name="${n}" value="${esc(v)}">`
  const uris = new Map<string, string[]>()
  const form = (a: PendingApproval, act: 'allow' | 'always' | 'deny', inner: string, cls = '') =>
    `<form method="post" action="${esc(o.action)}">${(uris.get(a.uri) ?? [a.uri]).map((u) => hidden('request', u)).join('')}${hidden('agent', a.agent)}${hidden('action', act)}${o.back ? hidden('back', o.back) : ''}` +
    `<button${cls ? ` class="${cls}"` : ''}>${inner}</button></form>`
  /** Agent and thread as one link; the dot inside it is held to both words so it never ends a line. */
  const threadLink = (a: PendingApproval, href: string) => `<a href="${esc(href)}">${esc(a.askName ?? a.agentName)}&nbsp;·&nbsp;${esc(a.threadTitle || 'Untitled thread')}</a>`
  const whereLine = (items: string[], at: string) => `<p class="where">${dots([...items, `<time datetime="${esc(at)}">${esc(ago(at, o.now))}</time>`])}</p>`
  const serviceDisplay = (s: string) => (s === 'pds' ? 'your agent’s own account' : s.startsWith('did:web:') ? s.slice('did:web:'.length) : s)
  /** A server's question: its message (escaped, marked as the server's), then the form or the link. Answers go to /inbox. */
  const question = (a: PendingApproval) => {
    const e = a.elicitation!
    const server = a.mcp?.where ?? a.tool
    const id = `ask-${a.uri.slice(a.uri.lastIndexOf('/') + 1).replace(/[^\w-]/g, '')}`
    const head = `<input type="hidden" name="request" value="${esc(a.uri)}">${hidden('agent', a.agent)}${o.back ? hidden('back', o.back) : ''}`
    const answer = (act: string, label: string, cls = '', skip = false) => `<button name="action" value="${act}"${cls ? ` class="${cls}"` : ''}${skip ? ' formnovalidate' : ''}>${label}</button>`
    let body: string
    if (e.mode === 'url' && e.url) {
      const host = new URL(e.url).host
      body =
        `<p class="sub">Open <b>${esc(host)}</b> to go on. The full address:</p><p class="link-out"><a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">${esc(e.url)}</a></p>` +
        `<form class="ask-form" method="post" action="/inbox">${head}<div class="buttons">${answer('accept', 'I’m done', 'yes')}${answer('decline', 'Decline')}${answer('cancel', 'Dismiss')}</div></form>`
    } else {
      let fields: ReturnType<typeof formFields> = 'no form'
      try {
        fields = formFields(JSON.parse(e.schema ?? '{}'))
      } catch {
        fields = 'no form'
      }
      body =
        typeof fields === 'string'
          ? `<form class="ask-form" method="post" action="/inbox">${head}<p class="sub">Languid can’t show this form.</p><div class="buttons">${answer('decline', 'Decline')}</div></form>`
          : `<form class="ask-form" method="post" action="/inbox">${head}${formHtml(fields, id)}<div class="buttons">${answer('accept', 'Send', 'yes')}${answer('decline', 'Decline', '', true)}${answer('cancel', 'Dismiss', '', true)}</div></form>`
    }
    return (
      `<li><div class="approval"><p class="need">${ICON_NEEDS_YOU}Needs you</p>` +
      whereLine([threadLink(a, `${agentBase(a.agent)}?thread=${encodeURIComponent(a.thread)}`)], a.createdAt) +
      `<p class="q">${esc(server)} asks you, for ${esc(a.agentName)}’s call to ${esc(a.mcp?.tool ?? a.tool)}:</p>` +
      `<p class="said">${esc(e.message)}</p>` +
      body +
      `</div></li>`
    )
  }
  const row = (a: PendingApproval) => {
    if (a.elicitation) return question(a)
    const n = uris.get(a.uri)?.length ?? 1
    const many = n > 1 ? ` · ${a.machine ? `${n} runs are waiting on this` : `asked ${n} times`}` : ''
    const intention = callIntention(a.arguments)
    const base = agentBase(a.agent)
    const thread = `${base}?thread=${encodeURIComponent(a.thread)}`
    const where = a.machine
      ? [esc(a.agentName), `<a href="${esc(`${base}/routines/${encodeURIComponent(a.machine.rkey)}`)}">${esc(a.machine.name || 'Routine')}</a>`, `<a href="${esc(thread)}">Open the run</a>`]
      : [threadLink(a, thread)]
    if (a.tool === MESSAGE_METHOD) {
      // Someone the agent's list doesn't let in (src/messaging.ts): who, what they wrote, and the three answers.
      let m: { from?: string; handle?: string; text?: string } = {}
      try {
        m = JSON.parse(a.arguments)
      } catch {
        // Not JSON: the card says Someone.
      }
      const who = m.handle && m.handle !== m.from ? `@${m.handle}` : (m.from ?? 'Someone')
      const text = typeof m.text === 'string' ? (m.text.length > 600 ? `${m.text.slice(0, 599)}…` : m.text) : ''
      return (
        `<li><div class="approval"><p class="need">${ICON_NEEDS_YOU}Needs you</p>` +
        whereLine([esc(a.askName ?? a.agentName)], a.createdAt) +
        `<p class="q">${esc(who)} wants to talk to ${esc(a.askName ?? a.agentName)}</p>` +
        (text ? `<p class="said">${esc(text)}</p>` : '') +
        `<div class="buttons">${form(a, 'allow', 'Allow once', 'yes')}${form(a, 'always', 'Always')}${form(a, 'deny', 'Never', 'no')}</div></div></li>`
      )
    }
    const fix = isFixProposal(a.tool, a.arguments)
    const evidence = changeEvidenceHtml(a.tool, a.arguments, base, fix ? a.agentName : undefined)
    if (evidence && fix) {
      // An instruction fix the service tested: who and when, then the card (headline, habits, the figure, Details).
      return (
        `<li><div class="approval ccard cfix"><p class="need">${ICON_NEEDS_YOU}<span>${dots([esc(a.agentName), `<time datetime="${esc(a.createdAt)}">${esc(ago(a.createdAt, o.now))}</time>`])}</span></p>` +
        evidence +
        `<div class="buttons">${form(a, 'allow', 'Approve', 'yes')}${form(a, 'deny', 'Skip', 'no')}</div></div></li>`
      )
    }
    if (evidence) {
      return (
        `<li><div class="approval ccard"><p class="need">${ICON_NEEDS_YOU}Proposed change${many}</p>` +
        whereLine(where, a.createdAt) +
        evidence +
        `<div class="buttons">${form(a, 'allow', 'Apply change', 'yes')}${form(a, 'deny', 'Decline', 'no')}</div></div></li>`
      )
    }
    const xrpc = a.tool === XRPC_CALL ? xrpcCallView(a.arguments) : undefined
    const always = a.always?.xrpc ? form(a, 'always', `Always allow <code>${esc(a.always.xrpc)}</code>`) : a.always?.service ? form(a, 'always', `Always allow <code>${esc(serviceDisplay(a.always.service))}</code>`) : a.always?.domain ? form(a, 'always', `Always allow <code>${esc(a.always.domain)}</code>`) : a.always?.mcp ? form(a, 'always', 'Always allow') : ''
    return (
      `<li><div class="approval"><p class="need">${ICON_NEEDS_YOU}Needs you${many}</p>` +
      whereLine(where, a.createdAt) +
      ((a.tool === REQUEST_SCOPES ? scopeQuestionHtml(a.askName ?? a.agentName, a.arguments) : undefined) ??
      (xrpc
        ? xrpcQuestionHtml(a.askName ?? a.agentName, xrpc)
        : `<p class="q">${esc(a.askName ?? a.agentName)} would like to ${intention ? esc(lowerFirst(intention)) : `run ${esc(a.tool)}`}</p>` +
          `<p class="sub">${a.mcp ? mcpSub(a.mcp) : `${esc(a.tool)}${a.computer ? ` on ${esc(a.computer)}` : ''}`}</p>` +
          argsHtml(a.tool, a.arguments))) +
      `<div class="buttons">${form(a, 'allow', 'Allow', 'yes')}${always}${form(a, 'deny', 'Deny', 'no')}</div></div></li>`
    )
  }
  const groups = groupApprovals(items)
  for (const g of groups) uris.set(g.item.uri, g.uris)
  return CSS + `<ul class="inbox">${groups.map((g) => row(g.item)).join('')}</ul>`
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

/** A card per agent waiting on its owner's sign-in: what it would get, and one button that opens the sign-in. */
function signInCards(list: PendingSignIn[]): string {
  if (!list.length) return ''
  return (
    `<ul class="inbox">` +
    list
      .map(
        (p) =>
          `<li class="approval"><p class="need">${ICON_NEEDS_YOU}Needs you</p>` +
          `<p class="q">${esc(p.askName)} is waiting for you to sign in</p>` +
          `<pre>${esc(p.lines.join('\n'))}</pre>` +
          `<div class="buttons"><form method="post" action="${esc(agentBase(p.agent))}/access/sign-in"><button class="yes">Sign in to allow</button></form></div></li>`,
      )
      .join('') +
    `</ul>`
  )
}

/** Pairing requests on the owner's Discord and Telegram bots: who, which bot, the code; Approve or Deny. */
function pairingCards(list: PairingRow[]): string {
  if (!list.length) return ''
  const app = (a: string) => (a === 'discord' ? 'Discord' : 'Telegram')
  return (
    `<ul class="inbox">` +
    list
      .map((p) => {
        const fields = `<input type="hidden" name="app" value="${esc(p.app)}"><input type="hidden" name="bot" value="${esc(p.bot)}"><input type="hidden" name="code" value="${esc(p.code)}">`
        return (
          `<li class="approval"><p class="need">${ICON_NEEDS_YOU}Needs you</p>` +
          `<p class="q">${esc(p.name)}${p.handle ? ` (@${esc(p.handle)})` : ''} wants to message ${esc(p.botName)} on ${app(p.app)}</p>` +
          `<pre>Code ${esc(p.code)}</pre>` +
          `<div class="buttons"><form method="post" action="/inbox">${fields}<button name="action" value="pair-approve" class="yes">Approve</button></form>` +
          `<form method="post" action="/inbox">${fields}<button name="action" value="pair-deny" class="no">Deny</button></form></div></li>`
        )
      })
      .join('') +
    `</ul>`
  )
}

export function inboxPage(v: { items: PendingApproval[]; invites?: InviteCard[]; signIns?: PendingSignIn[]; pairings?: PairingRow[]; now: number; notice?: Notice; undo?: string }): Page {
  const invites = v.invites ?? []
  const signIns = v.signIns ?? []
  const pairs = v.pairings ?? []
  return page(
    200,
    'Inbox · Languid',
    `<h1>Inbox</h1>` +
      (v.notice
        ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}${
            v.undo && !v.notice.error ? ` · <form class="inline-undo" method="post" action="/inbox"><input type="hidden" name="agent" value="${esc(v.undo)}"><button name="action" value="undo-instructions" class="link">Undo</button></form>` : ''
          }</p>`
        : '') +
      inviteCards(invites, { now: v.now }) +
      signInCards(signIns) +
      pairingCards(pairs) +
      (v.items.length ? approvalsList(v.items, { action: '/inbox', now: v.now }) : invites.length || signIns.length || pairs.length ? CSS : emptyState({ icon: '<path d="M4 13.5 6.5 5h11l2.5 8.5V19H4z"/><path d="M4 13.5h4.5l1 2h5l1-2H20"/>', title: 'Nothing is waiting on you', line: 'Approvals and questions from your agents.', action: { href: '/', label: 'Go to Home' } })),
    // Allow on more access goes on to the agent's account's sign-in at its host: the form may lead there.
    { path: '/inbox', app: true, formAction: "'self' https:" },
  )
}
