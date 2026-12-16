// An agent's threads (`/agents/<handle>/threads`): every thread, newest first, where the sidebar's Threads label leads
// (Cameron, 2026-12-03: "I should be able to click threads and go to like a thread list view"). A search box (a plain GET
// form, so it works without script), Active or Archived, and one row per thread that opens it.

import { KIT_CSS, segLinks } from './ui-kit.ts'
import { agentBase, ago, esc, ICON_ARCHIVE, page, toast, type Page } from './web.ts'

export interface ThreadsView {
  agent: string
  /** The rows to show. */
  threads: { rkey: string; name: string; updatedAt: string; archived?: boolean; excerpt?: string; source?: string }[]
  q: string
  archived: boolean
  /** Imported threads only from this tool (src/import/), and the tools the agent has threads from. */
  source?: string
  sources?: { id: string; name: string }[]
  now?: number
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.th-bar{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2) var(--s-3);max-width:46rem;margin:0 0 var(--s-4)}' +
  '.th-bar form{flex:1 1 16rem;display:flex;margin:0}.th-bar input[type=search]{flex:1;min-width:0}' +
  '.th-show{display:flex;gap:var(--s-2)}' +
  '.th-show a{display:inline-flex;align-items:center;height:var(--control);padding:0 var(--s-4);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-sm);color:var(--muted);text-decoration:none}' +
  '.th-show a:hover{color:var(--fg);border-color:var(--fg)}.th-show a[aria-current]{color:var(--fg);border-color:var(--fg)}' +
  // Restore on an archived row: a small pill at the row's end, where Archive sits on active ones.
  '.th-list li{position:relative}.th-list li:has(.th-restore) .k-row{padding-right:6.5rem}' +
  '.th-list .th-restore{position:absolute;right:8px;top:50%;transform:translateY(-50%);margin:0}' +
  '.th-list{max-width:46rem}.th-list .k-row{min-height:3rem}.th-list .k-sub b{color:var(--fg);font-weight:var(--w-medium)}' +
  '</style>'

/** text with every word of q in bold, escaped. */
function marked(text: string, q: string): string {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return esc(text)
  const lower = text.toLowerCase()
  const hit = new Array<boolean>(text.length).fill(false)
  for (const w of words) for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + w.length)) hit.fill(true, i, i + w.length)
  let out = ''
  for (let i = 0; i < text.length; ) {
    let j = i
    while (j < text.length && hit[j] === hit[i]) j++
    out += hit[i] ? `<b>${esc(text.slice(i, j))}</b>` : esc(text.slice(i, j))
    i = j
  }
  return out
}

/** Threads | Runs at the head of an agent's Threads page (2026-12-16: Activity is the Runs view of Threads). */
export const threadsViews = (at: string, view: 'threads' | 'runs') => segLinks('View', [[at, 'Threads', view === 'threads'], [`${at}?view=runs`, 'Runs', view === 'runs']])

export function threadsPage(v: ThreadsView): Page {
  const base = agentBase(v.agent)
  const at = `${base}/threads`
  const now = v.now ?? Date.now()
  const show = (archived: boolean, source = v.source) => {
    const q = new URLSearchParams()
    if (v.q) q.set('q', v.q)
    if (archived) q.set('show', 'archived')
    if (source) q.set('source', source)
    const s = q.toString()
    return s ? `${at}?${s}` : at
  }
  const row = (t: ThreadsView['threads'][number]) =>
    `<li><a class="k-row" href="${base}?thread=${encodeURIComponent(t.rkey)}"><span class="k-main"><span class="k-title">${marked(t.name, v.q)}</span>` +
    (t.excerpt ? `<span class="k-sub">${marked(t.excerpt, v.q)}</span>` : '') +
    `</span>${t.source ? `<span class="k-tag">${esc(t.source)}</span>` : ''}${t.archived && !v.archived ? '<span class="k-tag">Archived</span>' : ''}<time class="k-meta" datetime="${esc(t.updatedAt)}">${ago(t.updatedAt, now)}</time></a>` +
    // Archive, with Undo in its place after (nav.js); not on a thread that's archived already.
    // Restore on one that is.
    (t.archived
      ? `<form class="th-restore" method="post" action="${at}"><input type="hidden" name="action" value="restore"><input type="hidden" name="thread" value="${esc(t.rkey)}"><button class="small" aria-label="Restore thread: ${esc(t.name)}">Restore</button></form>`
      : '') +
    (t.archived ? '' : `<button type="button" class="th-archive" data-thread="${esc(t.rkey)}" data-name="${esc(t.name)}" aria-label="Archive thread: ${esc(t.name)}" title="Archive">${ICON_ARCHIVE}</button>`) +
    `</li>`
  const none = v.q ? 'No threads match.' : v.archived ? 'No archived threads.' : 'No threads yet.'
  return page(
    200,
    'Threads · Languid',
    KIT_CSS +
      CSS +
      `<h1>Threads</h1><div class="k-views">${threadsViews(at, 'threads')}</div>` +
      toast(v.notice) +
      `<div class="th-bar"><form method="get" action="${at}" role="search">` +
      (v.archived ? '<input type="hidden" name="show" value="archived">' : '') +
      (v.source ? `<input type="hidden" name="source" value="${esc(v.source)}">` : '') +
      `<input type="search" name="q" value="${esc(v.q)}" placeholder="Search threads" aria-label="Search threads" autocomplete="off" enterkeyhint="search"></form>` +
      `<nav class="th-show" aria-label="Show"><a href="${esc(show(false))}"${v.archived ? '' : ' aria-current="true"'}>Active</a><a href="${esc(show(true))}"${v.archived ? ' aria-current="true"' : ''}>Archived</a></nav>` +
      (v.sources?.length
        ? `<nav class="th-show" aria-label="From">${[{ id: '', name: 'All' }, ...v.sources].map((x) => `<a href="${esc(show(v.archived, x.id))}"${(v.source ?? '') === x.id ? ' aria-current="true"' : ''}>${esc(x.name)}</a>`).join('')}</nav>`
        : '') +
      `</div>` +
      (v.threads.length ? `<ul class="k-list th-list">${v.threads.map(row).join('')}</ul>` : `<p class="k-empty th-list">${none}</p>`),
    { path: at, app: true },
  )
}
