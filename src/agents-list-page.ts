// Settings → Agents → All agents (`/settings/agents`): every agent of the owner's, one row each to its Settings, with a
// search box (NAV_JS filters the rows). The Settings nav lists a few; this page is the rest (Cameron, 2026-12-16: menus
// that list every agent don't scale to hundreds).

import { CHEVRON, KIT_CSS } from './ui-kit.ts'
import { agentBase, esc, page, type Page } from './web.ts'

const CSS = '<style>.ag-find{display:block;max-width:44rem;margin:0 0 var(--s-4)}.ag-find input{width:100%}.ag-list{max-width:44rem}</style>'

export function agentsListPage(v: { agents: { name: string; label: string; handle: string }[] }): Page {
  const row = (a: { name: string; label: string; handle: string }) =>
    `<li data-name="${esc(`${a.label} ${a.handle}`.toLowerCase())}"><a class="k-row" href="${esc(agentBase(a.name))}/settings"><span class="k-main"><span class="k-title">${esc(a.label)}</span>${a.handle !== a.label ? `<span class="k-sub">${esc(a.handle)}</span>` : ''}</span>${CHEVRON}</a></li>`
  return page(
    200,
    'Agents · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Agents</h1></div><div class="k-acts"><a class="k-btn" href="/agents/new">New agent</a></div></div>` +
      `<label class="ag-find"><input type="search" placeholder="Search" aria-label="Search agents" autocomplete="off" spellcheck="false"></label>` +
      (v.agents.length ? `<ul class="k-list ag-list">${v.agents.map(row).join('')}</ul>` : '<p class="k-empty">No agents yet</p>'),
    { path: '/settings/agents', app: true, settings: true },
  )
}
