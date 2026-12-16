// The Inbox (`/inbox`): every call the owner's agents wait on their yes for, from every thread,
// newest first, with Allow and Deny on each. Plain forms, no script, like the schedules page.
// `approvalsList` draws the list alone, so other pages (an agent's settings, a computer) can embed it.
// Messages from Languid live on Notifications (src/notifications-page.ts).

import type { PairingRow } from './inbound/pairing.ts'
import { CHANGE_CARD_CSS, changeEvidenceHtml, isFixProposal } from './change-card.ts'
import { agentFilter, dots, DOTS_CSS, emptyState, KIT_CSS } from './ui-kit.ts'
import { inboxViews } from './notifications-page.ts'
import { allowedTag, suggestsAlways } from './always-suggest.ts'
import { inviteCards, type InviteCard } from './groups-page.ts'
import { formFields, formHtml } from './mcp-elicit.ts'
import { agentBase, argsHtml, callIntention, esc, ICON_INBOX, lowerFirst, mcpSub, page, scopeQuestionHtml, toast, xrpcQuestionHtml, type Page } from './web.ts'
import { REQUEST_SCOPES } from './scope-change.ts'
import type { RoutinePauseCard } from './routine-pause.ts'
import { OPENROUTER_CREDITS } from './run-error.ts'
import { type SpendCapCard, usd } from './spend-caps.ts'
import { toHtml, type CardNode } from './machine-card.ts'
import { MESSAGE_METHOD } from './messaging.ts'
import { XRPC_CALL, xrpcCallView } from './xrpc-view.ts'
import { dropped } from './dropped.ts'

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
  /** The owner's earlier yeses to the same rule: from a few, Always allow comes first (src/always-suggest.ts). */
  allowedBefore?: number
  /** An MCP tool's call: its server, tool, and where it acts. */
  mcp?: { server: string; tool: string; where: string; local?: boolean }
  /** A Machine's ask: the Machine (its record key and name) whose run waits on it, with no time limit. */
  machine?: { rkey: string; name?: string }
  /** An MCP server's question about the call (src/mcp-elicit.ts): a form to fill, or a link to open. */
  elicitation?: { mode: 'form' | 'url'; message: string; schema?: string; url?: string }
  /** A record write's card body (src/record-card.ts), when the service drew one. */
  record?: CardNode
  createdAt: string
}

/** Access the owner allowed for an agent on their account that no sign-in has granted yet (server.ts pendingSignIns). */
export interface PendingSignIn {
  agent: string
  /** Who the card reads as: the account's handle. */
  askName: string
  /** What the sign-in grants, in plain words ("Delete its spaces"), each with its scopes for a title. */
  permissions: { label: string; scope: string }[]
}

/** An MCP server that refused the sign-in Languid holds (src/mcp-signin-cards.ts): Sign in again goes through the agent's Tools settings. */
export interface McpSignInCardView {
  agent: string
  slug: string
  /** The server as the owner knows it (linear.app). */
  name: string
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
  // What a sign-in grants: a short list in words under the question, each with a small dot, before Sign in.
  '.inbox .grants{list-style:none;margin:var(--s-2) 0 0;padding:0;display:flex;flex-direction:column;gap:var(--s-1)}' +
  '.inbox .grants li{display:flex;align-items:baseline;gap:var(--s-2);font-size:var(--t-sm);color:var(--ink2,var(--fg))}' +
  '.inbox .grants li::before{content:"";flex:none;width:5px;height:5px;border-radius:50%;background:var(--muted);transform:translateY(-1px)}' +
  '.notice.toast button.link{all:unset;cursor:pointer;text-decoration:underline;text-underline-offset:3px;color:inherit}' +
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
      `<li><div class="approval"><p class="need">${ICON_INBOX}Approval request</p>` +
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
      } catch (e) {
        dropped('Not JSON: the card says Someone', e)
      }
      const who = m.handle && m.handle !== m.from ? `@${m.handle}` : (m.from ?? 'Someone')
      const text = typeof m.text === 'string' ? (m.text.length > 600 ? `${m.text.slice(0, 599)}…` : m.text) : ''
      return (
        `<li><div class="approval"><p class="need">${ICON_INBOX}Approval request</p>` +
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
        `<li><div class="approval ccard cfix"><p class="need">${ICON_INBOX}<span>${dots([esc(a.agentName), `<time datetime="${esc(a.createdAt)}">${esc(ago(a.createdAt, o.now))}</time>`])}</span></p>` +
        evidence +
        `<div class="buttons">${form(a, 'allow', 'Approve', 'yes')}${form(a, 'deny', 'Skip', 'no')}</div></div></li>`
      )
    }
    if (evidence) {
      return (
        `<li><div class="approval ccard"><p class="need">${ICON_INBOX}Proposed change${many}</p>` +
        whereLine(where, a.createdAt) +
        evidence +
        `<div class="buttons">${form(a, 'allow', 'Apply change', 'yes')}${form(a, 'deny', 'Decline', 'no')}</div></div></li>`
      )
    }
    const xrpc = a.tool === XRPC_CALL ? xrpcCallView(a.arguments) : undefined
    // A computer tool's rule (a bash command, or the tool on that computer) is saved for a run that waits; a routine's run has none.
    const label = a.always?.xrpc ? `Always allow <code>${esc(a.always.xrpc)}</code>` : a.always?.service ? `Always allow <code>${esc(serviceDisplay(a.always.service))}</code>` : a.always?.domain ? `Always allow <code>${esc(a.always.domain)}</code>` : a.always?.mcp ? 'Always allow' : a.always && a.computer && !a.machine ? (a.always.command ? `Always allow <code>${esc(a.always.command)}</code>` : 'Always allow') : ''
    // Said yes to this rule a few times already: Always allow comes first (src/always-suggest.ts).
    const suggest = suggestsAlways(a, !!label)
    const buttons = suggest
      ? `${form(a, 'always', label, 'yes')}${form(a, 'allow', 'Allow')}${form(a, 'deny', 'Deny', 'no')}`
      : `${form(a, 'allow', 'Allow', 'yes')}${label ? form(a, 'always', label) : ''}${form(a, 'deny', 'Deny', 'no')}`
    return (
      `<li><div class="approval"><p class="need">${ICON_INBOX}Approval request${many}${suggest ? `<span class="k-tag">${esc(allowedTag(a.allowedBefore!))}</span>` : ''}</p>` +
      whereLine(where, a.createdAt) +
      ((a.record ? toHtml(a.record) : undefined) ??
      (a.tool === REQUEST_SCOPES ? scopeQuestionHtml(a.askName ?? a.agentName, a.arguments) : undefined) ??
      (xrpc
        ? xrpcQuestionHtml(a.askName ?? a.agentName, xrpc)
        : `<p class="q">${esc(a.askName ?? a.agentName)} would like to ${intention ? esc(lowerFirst(intention)) : `run ${esc(a.tool)}`}</p>` +
          `<p class="sub">${a.mcp ? mcpSub(a.mcp) : `${esc(a.tool)}${a.computer ? ` on ${esc(a.computer)}` : ''}`}</p>` +
          argsHtml(a.tool, a.arguments))) +
      `<div class="buttons">${buttons}</div></div></li>`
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

/**
 * A card per agent waiting on its owner's sign-in, as the other approval cards: the head, who would like more access,
 * what the sign-in grants in plain words (the scope only in a title), and Sign in.
 */
function signInCards(list: PendingSignIn[]): string {
  if (!list.length) return ''
  return (
    `<ul class="inbox">` +
    list
      .map(
        (p) =>
          `<li><div class="approval signin"><p class="need">${ICON_INBOX}Approval request</p>` +
          `<p class="q">${esc(p.askName)} would like more access</p>` +
          `<ul class="grants">${p.permissions.map((x) => `<li title="${esc(x.scope)}">${esc(x.label)}</li>`).join('')}</ul>` +
          `<div class="buttons"><form method="post" action="${esc(agentBase(p.agent))}/access/sign-in"><button class="yes">Sign in</button></form></div></div></li>`,
      )
      .join('') +
    `</ul>`
  )
}

/** One card per MCP server whose sign-in stopped working: its name, and Sign in again. */
function mcpCards(list: McpSignInCardView[], names: Record<string, string>): string {
  if (!list.length) return ''
  return (
    `<ul class="inbox">` +
    list
      .map(
        (c) =>
          `<li><div class="approval mcp-signin"><p class="need">${ICON_INBOX}Tools</p>` +
          `<p class="where">${esc(names[c.agent] ?? c.agent)}</p>` +
          `<p class="q">${esc(c.name)}</p>` +
          `<div class="buttons"><form method="post" action="${esc(agentBase(c.agent))}/settings"><input type="hidden" name="action" value="mcp-signin"><input type="hidden" name="slug" value="${esc(c.slug)}"><button class="yes">Sign in again</button></form></div></div></li>`,
      )
      .join('') +
    `</ul>`
  )
}

/** Pairing requests on the owner's Discord and Telegram bots: who, which bot, the code; Approve or Deny. */
function pairingCards(list: PairingRow[], names: Record<string, string>): string {
  if (!list.length) return ''
  const app = (a: string) => (a === 'discord' ? 'Discord' : 'Telegram')
  return (
    `<ul class="inbox">` +
    list
      .map((p) => {
        const fields = `<input type="hidden" name="app" value="${esc(p.app)}"><input type="hidden" name="bot" value="${esc(p.bot)}"><input type="hidden" name="code" value="${esc(p.code)}">`
        return (
          `<li class="approval"><p class="need">${ICON_INBOX}Approval request</p>` +
          `<p class="where">${esc(names[p.agent] ?? p.agent)}</p>` +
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

/**
 * A card per agent, provider and reason whose routines were turned off: the model's sign-in is gone (Reconnect goes to
 * Model connections), or the owner's key has no credit (Resume turns them back on once it has).
 */
function pauseCards(list: RoutinePauseCard[]): string {
  if (!list.length) return ''
  return (
    `<ul class="inbox">` +
    list
      .map(
        (p) =>
          `<li><div class="approval paused"><p class="need">${ICON_INBOX}Routines</p>` +
          (p.reason === 'credit'
            ? `<p class="q">${esc(p.agentName)}’s routines are paused · ${esc(p.connection)} key has no credit</p>` +
              `<div class="buttons">` +
              (p.provider === 'openrouter' ? `<a class="k-btn" href="${OPENROUTER_CREDITS}" target="_blank" rel="noopener noreferrer">OpenRouter credits</a>` : '') +
              `<form method="post" action="/inbox"><input type="hidden" name="agent" value="${esc(p.agent)}"><input type="hidden" name="provider" value="${esc(p.provider)}"><button name="action" value="resume-routines" class="yes">Resume</button></form></div></div></li>`
            : `<p class="q">${esc(p.agentName)}’s routines are paused</p>` +
              `<div class="buttons"><a class="yes k-btn" href="/settings/models">Reconnect ${esc(p.connection)}</a></div></div></li>`),
      )
      .join('') +
    `</ul>`
  )
}

/** A card per agent paused for today by its daily credit cap: what it spent, its cap, and Usage. It runs again at 00:00 UTC. */
function capCardsHtml(list: SpendCapCard[]): string {
  if (!list.length) return ''
  return (
    `<ul class="inbox">` +
    list
      .map(
        (c) =>
          `<li><div class="approval paused"><p class="need">${ICON_INBOX}Credit cap</p>` +
          `<p class="q">${esc(c.agentName)} is paused until 00:00 UTC · spent ${esc(usd(c.spentUsd))} of a ${esc(usd(c.dailyUsd))} daily cap</p>` +
          `<div class="buttons"><a class="yes k-btn" href="/usage?days=1">See usage</a></div></div></li>`,
      )
      .join('') +
    `</ul>`
  )
}

/** A card per agent with replies to review in Training: how many, and Review. */
function reviewCards(list: { agent: string; label: string; count: number }[]): string {
  if (!list.length) return ''
  return (
    `<ul class="inbox">` +
    list.map((r) => `<li><div class="approval"><p class="need">${ICON_INBOX}Training</p><p class="q">${esc(r.label)} · ${r.count} repl${r.count === 1 ? 'y' : 'ies'} to review</p><div class="buttons"><a class="yes k-btn" href="/training#review">Review</a></div></div></li>`).join('') +
    `</ul>`
  )
}

export function inboxPage(v: { items: PendingApproval[]; invites?: InviteCard[]; signIns?: PendingSignIn[]; paused?: RoutinePauseCard[]; capped?: SpendCapCard[]; mcp?: McpSignInCardView[]; pairings?: PairingRow[]; reviews?: { agent: string; label: string; count: number }[]; now: number; notice?: Notice; undo?: string; /** Unread Updates, beside the view switch. */ unread?: number; /** Agent name → what the page calls it, for cards that don't name their agent in their own words. */ agentNames?: Record<string, string>; /** The agent filter (`?agent=`) and how many agents it picked out. */ filter?: { text: string; matched: number }; /** The `view` parameter, kept by the filter. */ view?: string }): Page {
  const invites = v.invites ?? []
  const signIns = v.signIns ?? []
  const paused = v.paused ?? []
  const capped = v.capped ?? []
  const mcp = v.mcp ?? []
  const pairs = v.pairings ?? []
  const reviews = v.reviews ?? []
  const names = v.agentNames ?? {}
  const any = v.items.length || invites.length || signIns.length || paused.length || capped.length || mcp.length || pairs.length || reviews.length
  const none = v.filter
    ? `<p class="k-empty">${v.filter.matched ? `Nothing waiting for “${esc(v.filter.text)}”.` : `No agent matches “${esc(v.filter.text)}”.`}</p>`
    : emptyState({ icon: '', art: INBOX_ZERO, title: 'Inbox zero', line: 'Time to touch some grass', fill: true })
  return page(
    200,
    'Inbox · Languid',
    KIT_CSS + `<h1>Inbox</h1><div class="k-views">${inboxViews('waiting', v.unread)}${agentFilter({ action: '/inbox', value: v.filter?.text, keep: { view: v.view } })}</div>` +
      // Undo's form sits outside the toast (a form can't go inside a <p>); its button points at it.
      (v.notice && v.undo && !v.notice.error
        ? `<form id="inbox-undo" method="post" action="/inbox" hidden><input type="hidden" name="agent" value="${esc(v.undo)}"></form>` +
          toast(v.notice, ` · <button form="inbox-undo" name="action" value="undo-instructions" class="link">Undo</button>`)
        : toast(v.notice)) +
      inviteCards(invites, { now: v.now }) +
      signInCards(signIns) +
      pauseCards(paused) +
      capCardsHtml(capped) +
      mcpCards(mcp, names) +
      pairingCards(pairs, names) +
      reviewCards(reviews) +
      (v.items.length ? approvalsList(v.items, { action: '/inbox', now: v.now }) : any ? CSS : none),
    // Allow on more access goes on to the agent's account's sign-in at its host: the form may lead there.
    { path: '/inbox', app: true, formAction: "'self' https:" },
  )
}

/**
 * The empty Inbox's drawing (Cameron, 2026-12-08: "Inbox zero / Time to touch some grass"): the snail out on the grass
 * between two daisies, looking up at the sun (rayed, so it reads as a sun). The sun and the snail sit on the drawing's centre line, x=100, the axis of the heading
 * (the viewBox runs 30 to 170). The grass and daisy on the left are drawn once and mirrored about x=100 for the right, so the drawing balances
 * (Cameron, 2026-12-10: "off center"). The ground line breaks on both sides of the snail so it never touches a line.
 */
const INBOX_ZERO =
  '<svg viewBox="30 66 140 90" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="2.80" stroke-linecap="round" stroke-linejoin="round"><path stroke-width="1.55" d="M34 150 H72 M128 150 H166"/><g id="iz-side"><path d="M51 150 Q50.2 138.0 47 130"/><path d="M59 150 Q59.4 133.2 61 122"/><path stroke-width="1.55" d="M40 150 Q38 128 42 112"/><g transform="translate(42 106) scale(0.28) translate(-97 -61.5)"><path stroke-width="6.72" d="M102.00 55.12 C110.49 49.34 115.35 64.32 105.08 64.63 C113.21 70.91 100.47 80.17 97.00 70.50 C93.53 80.17 80.79 70.91 88.92 64.63 C78.65 64.32 83.51 49.34 92.00 55.12 C89.12 45.26 104.88 45.26 102.00 55.12 Z"/></g></g><use href="#iz-side" transform="matrix(-1 0 0 1 200 0)"/><g stroke-width="1.55"><circle cx="100" cy="86" r="6.5"/><path d="M110.5 86 L114 86 M107.4 93.4 L109.9 95.9 M100 96.5 L100 100 M92.6 93.4 L90.1 95.9 M89.5 86 L86 86 M92.6 78.6 L90.1 76.1 M100 75.5 L100 72 M107.4 78.6 L109.9 76.1"/></g><g transform="translate(105 148.60) scale(0.9) translate(-39 -54)" stroke-width="3.11"><path d="M24.12 32.05 L23.90 32.08 L23.68 32.12 L23.46 32.18 L23.24 32.26 L23.02 32.35 L22.80 32.46 L22.59 32.59 L22.38 32.73 L22.17 32.89 L21.98 33.06 L21.78 33.25 L21.60 33.45 L21.43 33.67 L21.27 33.90 L21.12 34.15 L20.98 34.41 L20.86 34.68 L20.76 34.96 L20.67 35.26 L20.59 35.56 L20.54 35.88 L20.50 36.20 L20.48 36.53 L20.48 36.86 L20.50 37.20 L20.54 37.54 L20.61 37.89 L20.69 38.23 L20.80 38.57 L20.93 38.92 L21.08 39.25 L21.25 39.59 L21.45 39.91 L21.67 40.23 L21.90 40.54 L22.16 40.84 L22.44 41.13 L22.75 41.40 L23.07 41.66 L23.40 41.90 L23.76 42.13 L24.14 42.34 L24.53 42.52 L24.93 42.69 L25.35 42.83 L25.78 42.95 L26.22 43.05 L26.68 43.12 L27.14 43.17 L27.61 43.19 L28.08 43.18 L28.56 43.14 L29.04 43.08 L29.52 42.99 L30.00 42.87 L30.48 42.72 L30.95 42.54 L31.42 42.33 L31.88 42.10 L32.33 41.83 L32.77 41.54 L33.19 41.22 L33.60 40.87 L34.00 40.49 L34.37 40.09 L34.72 39.67 L35.06 39.22 L35.37 38.75 L35.65 38.25 L35.91 37.74 L36.14 37.21 L36.34 36.66 L36.52 36.09 L36.66 35.52 L36.77 34.92 L36.84 34.32 L36.88 33.71 L36.89 33.10 L36.86 32.47 L36.80 31.85 L36.70 31.22 L36.56 30.60 L36.39 29.98 L36.18 29.37 L35.94 28.76 L35.66 28.16 L35.34 27.58 L34.99 27.01 L34.60 26.46 L34.18 25.92 L33.73 25.41 L33.24 24.92 L32.72 24.45 L32.18 24.01 L31.60 23.60 L31.00 23.22 L30.37 22.87 L29.72 22.55 L29.05 22.27 L28.36 22.03 L27.65 21.82 L26.92 21.65 L26.19 21.52 L25.44 21.44 L24.68 21.39 L23.91 21.39 L23.14 21.43 L22.37 21.52 L21.60 21.65 L20.83 21.82 L20.07 22.04 L19.32 22.30 L18.57 22.61 L17.85 22.96 L17.13 23.35 L16.44 23.78 L15.77 24.26 L15.12 24.78 L14.49 25.33 L13.90 25.93 L13.34 26.55 L12.80 27.22 L12.31 27.92 L11.85 28.65 L11.43 29.40 L11.05 30.19 L10.71 31.00 L10.42 31.83 L10.17 32.68 L9.97 33.55 L9.82 34.44 L9.72 35.34 L9.66 36.25 L9.66 37.16 L9.71 38.08 L9.81 39.00 L9.97 39.92 L10.17 40.83 L10.43 41.74 L10.74 42.63 L11.10 43.51 L11.51 44.38 L11.98 45.22 L12.49 46.04 L13.05 46.84 L13.65 47.61 L14.31 48.34 L15.00 49.04 L15.74 49.71 L16.52 50.34 L17.34 50.92 L18.19 51.47 L19.08 51.96 L19.99 52.41 L20.94 52.81 L21.91 53.16 L22.91 53.45 L23.92 53.69 L24.95 53.87 L26.00 54.00"/><path d="M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"/><path d="M53 45 C53 39 56 35 57 31"/></g></g></svg>'
