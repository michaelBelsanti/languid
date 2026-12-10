// An agent's Apps tab (`/agents/<name>/apps`): the apps on the account it operates, one row each with how many items it
// holds there, opening to each kind of item (its name, and its NSID in small mono) linked to the Records navigator.
// Read is Always in phase 1 (2026-12-09); write and delete columns come with gated writes. Standard rows, no sentences.

import { countLabel, type AccountApp } from './account-apps.ts'
import { navHref } from './records-page.ts'
import { CHEVRON, KIT_CSS, notice } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, page, type Page } from './web.ts'

export interface AccountAppsView {
  agent: string
  /** The account's DID: kinds link to its public repo in the Records navigator. */
  did: string
  apps: AccountApp[]
  /** Why the listing couldn't be read, when it couldn't. */
  error?: string
  /** The owner's time zone, for the Updated dates. */
  zone?: string
}

const CSS =
  '<style>' +
  '.aa{max-width:46rem;margin:var(--s-5) 0 var(--s-6)}' +
  '.aa-row{display:grid;grid-template-columns:minmax(0,1fr) 5.5rem 4.5rem 1rem;align-items:center;gap:var(--s-3);min-height:3.5rem;padding:var(--s-2);color:var(--fg);text-decoration:none}' +
  '.aa-head{min-height:0;padding-top:0;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);border-bottom:var(--hairline) solid var(--hair)}' +
  '.aa-head .aa-n,.aa-head .aa-r{color:var(--muted);font-size:var(--t-xs)}' +
  '.aa details{border-bottom:var(--hairline) solid var(--hair)}' +
  '.aa summary{list-style:none;cursor:pointer}.aa summary::-webkit-details-marker{display:none}' +
  '.aa summary:hover,.aa a.aa-row:hover{background:var(--tint)}' +
  '.aa .k-chev{width:1rem;height:1rem;color:var(--faint)}' +
  '.aa summary .k-chev{transition:transform var(--fast) ease-out}.aa details[open]>summary .k-chev{transform:rotate(90deg)}' +
  '.aa-name{min-width:0}.aa-name b{display:block;font-weight:var(--w-regular);font-size:var(--t-md);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.aa-name small{display:block;font-size:var(--t-sm);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.aa-name code{display:block;margin:0;padding:0;background:none;font-size:var(--t-xs);color:var(--muted);overflow-wrap:anywhere}' +
  '.aa-n,.aa-r{font-size:var(--t-sm);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}' +
  '.aa-n{color:var(--muted)}.aa-r{color:var(--fg)}' +
  '.aa ul{list-style:none;margin:0;padding:0 0 var(--s-2)}.aa li{margin:0;padding:0;text-indent:0}.aa li::before{content:none}' +
  '.aa-kind{min-height:3rem}.aa-kind .aa-name{padding-left:var(--s-4)}.aa-kind .aa-name b{font-size:var(--t-sm)}.aa-kind .aa-r{color:var(--faint)}' +
  '.aa .k-empty{margin:0}' +
  '@media(max-width:47.99rem){.aa-row{grid-template-columns:minmax(0,1fr) 4.5rem 3.75rem 1rem;gap:var(--s-2);padding-left:var(--s-1);padding-right:var(--s-1)}.aa-kind .aa-name{padding-left:var(--s-3)}}' +
  '</style>'

/** A date as a row shows it: 3 Dec 2026, in the owner's zone. */
function day(iso: string, zone?: string): string {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  try {
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(zone ? { timeZone: zone } : {}) })
  } catch {
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  }
}

export function accountAppsPage(v: AccountAppsView): Page {
  const base = agentBase(v.agent)
  const repo = { where: 'repo' as const, did: v.did }
  const app = (a: AccountApp) => {
    const updated = a.latest ? day(a.latest, v.zone) : ''
    const kinds = a.collections
      .map(
        (c) =>
          `<li><a class="aa-row aa-kind" href="${esc(navHref(v.agent, repo, c.nsid))}"><span class="aa-name"><b>${esc(c.name)}</b><code>${esc(c.nsid)}</code></span>` +
          `<span class="aa-n">${esc(countLabel(c.count, c.capped))}</span><span class="aa-r">Always</span>${CHEVRON}</a></li>`,
      )
      .join('')
    return (
      `<details><summary class="aa-row"><span class="aa-name"><b>${esc(a.name)}</b>${updated ? `<small>Updated ${esc(updated)}</small>` : ''}</span>` +
      `<span class="aa-n">${esc(countLabel(a.count, a.capped))}</span><span class="aa-r">Always</span>${CHEVRON}</summary><ul>${kinds}</ul></details>`
    )
  }
  const body = v.error
    ? notice({ text: v.error, error: true })
    : v.apps.length
      ? v.apps.map(app).join('')
      : '<p class="k-empty">No apps yet</p>'
  return page(
    200,
    'Apps · Languid',
    KIT_CSS +
      CSS +
      AGENT_HEAD('apps') +
      `<div class="aa"><div class="aa-row aa-head"><span>App</span><span class="aa-n">Items</span><span class="aa-r">Read</span><span></span></div>${body}</div>`,
    { path: `${base}/apps`, app: true },
  )
}
