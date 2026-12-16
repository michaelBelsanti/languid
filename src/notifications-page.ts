// The Inbox's Updates (`/inbox?view=updates`, Notifications until 2026-12-16): messages from Languid (src/messages.ts), kept apart from Home, which is for what needs a
// decision. One calm list, like an email inbox: who sent it, the subject, a line of the text and when, unread ones in medium
// weight with a dot. A row opens the message on its own (which marks it read); Archive hides it, and Archived lists those.
// Plain forms and links, no script.

import { renderDoc } from './docs.ts'
import type { InboxMessage } from './messages.ts'
import { plainText } from './plain-text.ts'
import { KIT_CSS, segLinks } from './ui-kit.ts'
import { ago, esc, toast, page, type Page } from './web.ts'

export const NOTIFICATIONS_PATH = '/notifications'
/** Where the feed is now: the Updates view of the Inbox (2026-12-16; /notifications moves here). */
export const UPDATES_PATH = '/inbox?view=updates'

const ICON = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
/** Archive: a box with its lid. */
const ICON_ARCHIVE = ICON('<rect x="3.5" y="5" width="17" height="4" rx="1"/><path d="M5 9v9.5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>')

/** Who sent it, as the list shows it: Languid, for messages from the ops account. */
const SENDER = 'Languid'

const STYLE =
  '<style>' +
  // Its buttons undo the app's pill buttons; the repeated :not lifts them over that rule's bare-button selector.
  '.nt{max-width:46rem;padding-top:var(--s-2)}' +
  '.nt-head{display:flex;justify-content:flex-end;gap:var(--s-4);margin:0 0 var(--s-2);font-size:var(--t-xs)}' +
  '.nt-head a{color:var(--muted);text-decoration:none}.nt-head a:hover{color:var(--fg)}.nt-head .back{margin-right:auto}.nt-head span.back{color:var(--muted)}' +
  '.nt-list{list-style:none;margin:0;padding:0;border-top:1px solid var(--hair)}' +
  '.nt-list li{position:relative;padding:0;text-indent:0;border-bottom:1px solid var(--hair)}.nt-list li::before{content:none}' +
  '.nt-list a.row{display:grid;grid-template-columns:.5rem 7rem minmax(0,1fr) auto;align-items:baseline;gap:var(--s-3);padding:var(--s-3) var(--s-2);color:var(--fg);text-decoration:none;font-size:var(--t-sm)}' +
  '.nt-list a.row:hover{background:var(--tint)}.nt-list a.row:focus-visible{outline:1.5px solid var(--fg);outline-offset:-1.5px}' +
  '.nt-list .dot{width:6px;height:6px;border-radius:50%;align-self:center}.nt-list .unread .dot{background:var(--fg)}' +
  '.nt-list .from,.nt-list .line{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.nt-list .from{color:var(--ink2)}.nt-list .from.agent{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif}' +
  '.nt-list .subj{font-weight:400}.nt-list .unread .subj,.nt-list .unread .from{font-weight:var(--w-medium);color:var(--fg)}' +
  '.nt-list .pv{color:var(--muted)}' +
  '.nt-list time{font-size:var(--t-xs);color:var(--faint);white-space:nowrap;font-variant-numeric:tabular-nums}' +
  '.nt-list form{position:absolute;right:var(--s-1);top:50%;transform:translateY(-50%);margin:0;display:none}' +
  '.nt-list li:is(:hover,:focus-within) form{display:block}.nt-list li:is(:hover,:focus-within) time{visibility:hidden}' +
  '.nt .nt-list form button:not([data-control]):not([data-control]){all:unset;box-sizing:border-box;display:grid;place-items:center;width:var(--control-sm);height:var(--control-sm);border-radius:var(--r-pill);color:var(--muted);cursor:pointer}' +
  '.nt .nt-list form button:not([data-control]):not([data-control]):hover{background:var(--tint2);color:var(--fg)}.nt .nt-list form button:not([data-control]):not([data-control]):focus-visible{outline:1.5px solid var(--fg)}.nt-list form svg{width:16px;height:16px}' +
  '.nt-clear{margin:0}' +
  '.nt .nt-clear button:not([data-control]):not([data-control]){all:unset;cursor:pointer;font-size:inherit;color:var(--muted)}.nt .nt-clear button:not([data-control]):not([data-control]):hover{color:var(--fg)}.nt .nt-clear button:not([data-control]):not([data-control]):focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}' +
  '.nt-empty{margin:var(--s-5) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  // One message.
  '.nt-msg .meta{margin:var(--s-4) 0 var(--s-1);font-size:var(--t-xs);color:var(--muted)}' +
  '.app-body>main .nt-msg h1{font-size:var(--d-md);line-height:1.25;margin:0 0 var(--s-4)}' +
  '.nt-msg .body{font-size:var(--t-md);color:var(--ink2);overflow-wrap:anywhere}.nt-msg .body>:first-child{margin-top:0}' +
  '.nt-msg .acts{display:flex;gap:var(--s-4);margin:var(--s-5) 0 0;padding-top:var(--s-3);border-top:1px solid var(--hair)}.nt-msg .acts form{margin:0}' +
  '.nt-msg .acts button:not([data-control]):not([data-control]){all:unset;cursor:pointer;font-size:var(--t-sm);color:var(--muted)}.nt-msg .acts button:not([data-control]):not([data-control]):hover{color:var(--fg)}.nt-msg .acts button:not([data-control]):not([data-control]):focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}' +
  '@media (max-width:40rem),(hover:none){' +
    '.nt-list a.row{grid-template-columns:.5rem minmax(0,1fr) auto;grid-template-rows:auto auto;row-gap:.1rem;padding-right:calc(var(--control-sm) + var(--s-3))}' +
    '.nt-list .dot{grid-row:1/3}.nt-list .from{grid-column:2}.nt-list time{grid-column:3;grid-row:1}.nt-list .line{grid-column:2/4;grid-row:2}' +
    '.nt-list form{display:block}.nt .nt-list form button:not([data-control]):not([data-control]){width:2.25rem;height:2.25rem}.nt-list li:is(:hover,:focus-within) time{visibility:visible}' +
  '}' +
  '</style>'

const hidden = (n: string, v: string) => `<input type="hidden" name="${n}" value="${esc(v)}">`

/** The list: the messages not archived, or (`archived`) those that are. */
/** Waiting | Updates at the head of the Inbox (2026-12-16: Notifications is the Inbox's Updates view); Updates' unread count beside it. */
export const inboxViews = (view: 'waiting' | 'updates', unread = 0) =>
  segLinks('View', [['/inbox', 'Waiting', view === 'waiting'], [UPDATES_PATH, unread ? `Updates ${unread}` : 'Updates', view === 'updates']])

export function notificationsPage(v: { messages: InboxMessage[]; read: (rkey: string) => boolean; archived?: boolean; archivedCount?: number; now: number; notice?: string; unread?: number }): Page {
  const row = (m: InboxMessage) => {
    const unread = !v.archived && !v.read(m.rkey)
    const preview = plainText(m.body)
    return (
      `<li${unread ? ' class="unread"' : ''}><a class="row" href="${NOTIFICATIONS_PATH}/${encodeURIComponent(m.rkey)}">` +
      `<span class="dot"${unread ? ' title="Unread"' : ''}></span><span class="from">${SENDER}</span>` +
      `<span class="line"><span class="subj">${esc(m.title)}</span>${preview ? `<span class="pv"> · ${esc(preview.slice(0, 200))}</span>` : ''}</span>` +
      `<time datetime="${esc(m.createdAt)}">${esc(ago(m.createdAt, v.now))}</time></a>` +
      (v.archived ? '' : `<form method="post" action="${NOTIFICATIONS_PATH}">${hidden('action', 'archive')}${hidden('message', m.rkey)}<button aria-label="Archive: ${esc(m.title)}" title="Archive">${ICON_ARCHIVE}</button></form>`) +
      `</li>`
    )
  }
  // Clear all: archives every notification in one go (approvals live on Home and stay). Only when there's something to clear.
  const clear =
    !v.archived && v.messages.length
      ? `<form class="nt-clear" method="post" action="${NOTIFICATIONS_PATH}">${hidden('action', 'clear')}<button title="Archive every notification">Clear all</button></form>`
      : ''
  const head = v.archived
    ? `<div class="nt-head"><a class="back" href="${UPDATES_PATH}">← Updates</a></div>`
    : `<div class="nt-head"><span class="back">Messages from Languid</span>${clear}<a href="${UPDATES_PATH}&archived">Archived${v.archivedCount ? ` (${v.archivedCount})` : ''}</a><a href="/settings/notifications">Settings</a></div>`
  const body = v.messages.length
    ? `<ul class="nt-list">${v.messages.map(row).join('')}</ul>`
    : `<p class="nt-empty">${v.archived ? 'Nothing archived.' : 'No notifications.'}</p>`
  return page(
    200,
    'Inbox · Languid',
    KIT_CSS + STYLE + `<h1>Inbox</h1><div class="k-views">${inboxViews('updates', v.unread)}</div><div class="nt">${head}${toast(v.notice ? { text: v.notice } : undefined)}${body}</div>`,
    { path: '/inbox', app: true },
  )
}

/** One message on its own: who sent it and when, the subject, the text as Markdown, and Archive (or, archived, Move back). */
export function notificationPage(m: InboxMessage, o: { archived: boolean; from?: string }): Page {
  const action = o.archived ? ['restore', 'Move back to Updates'] : ['archive', 'Archive']
  return page(
    200,
    `${m.title} · Languid`,
    STYLE +
      `<article class="nt nt-msg"><div class="nt-head"><a class="back" href="${UPDATES_PATH}${o.archived ? '&archived' : ''}">← ${o.archived ? 'Archived' : 'Updates'}</a></div>` +
      `<p class="meta">${SENDER}${o.from ? ` (${esc(o.from)})` : ''} · <time datetime="${esc(m.createdAt)}">${esc(new Date(m.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }))}</time></p>` +
      `<h1>${esc(m.title)}</h1><div class="body">${renderDoc(m.body).html}</div>` +
      `<div class="acts"><form method="post" action="${NOTIFICATIONS_PATH}">${hidden('action', action[0])}${hidden('message', m.rkey)}<button>${action[1]}</button></form></div>` +
      `</article>`,
    { path: NOTIFICATIONS_PATH, app: true },
  )
}
