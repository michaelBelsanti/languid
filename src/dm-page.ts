// An agent's Direct messages (`/agents/<name>/settings/messages`, Cameron 2026-12-16: "We also need a direct messaging
// management page"): whose inbox messages wake the agent (Mutuals, Follows, accounts, handles and domains), everyone who
// wrote, held or let in, with Allow and Remove in place, and the inbox's address. The service decides every value
// (src/inbox.ts admits); the page only draws them. The add-account field suggests accounts as you type (DM_JS, from the
// page's /suggest), marking those with an inbox here. No helper sentences: labels, tags and empty states.

import crypto from 'node:crypto'
import { copyButton, dots, KIT_CSS, section, segLinks, switchRow, tag } from './ui-kit.ts'
import { esc, page, toast, type Page } from './web.ts'

/** Senders a page shows. */
export const SENDERS_PER_PAGE = 50

export interface DmSender {
  did: string
  /** Their verified handle, when they have one. */
  handle?: string
  /** Newest message, ms. */
  lastAt?: number
  /** Why they wake the agent (listed, domain, follows, mutuals), or held / blocked. */
  state: 'listed' | 'domain' | 'follows' | 'mutuals' | 'held' | 'blocked'
}

export interface DmPageView {
  /** The agent's name as shown. */
  agent: string
  /** The agent's base path (/agents/<handle>). */
  base: string
  inbox: string
  follows: boolean
  mutuals: boolean
  /** Listed accounts as the owner wrote them (handles or DIDs), with a handle for a DID when known. */
  allow: { value: string; handle?: string }[]
  domains: string[]
  /** This page of senders, newest first. */
  senders: DmSender[]
  /** All senders, and how many are held. */
  total: number
  held: number
  show: 'all' | 'held'
  /** 1-based. */
  pageNo: number
  pages: number
  notice?: { text: string; error?: boolean }
}

const STATE_WORD: Record<DmSender['state'], string> = { listed: 'Listed', domain: 'Handle', follows: 'Follows', mutuals: 'Mutual', held: 'Held', blocked: 'Blocked' }

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

/** A time as the chat's posts show it, in UTC. */
const when = (ms: number) => {
  const iso = new Date(ms).toISOString()
  return `<time datetime="${esc(iso)}">${esc(iso.slice(0, 16).replace('T', ' '))} UTC</time>`
}

const n = (x: number) => x.toLocaleString('en-US')

export function dmPage(v: DmPageView): Page {
  const action = `${v.base}/settings/messages`
  const post = (fields: Record<string, string>, label: string, cls = '') =>
    `<form method="post" action="${esc(action)}">${Object.entries(fields).map(([k, val]) => hidden(k, val)).join('')}<button type="submit"${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`
  const rowOf = (title: string, sub: string, meta: string, act: string) =>
    `<li><div class="k-row"><span class="k-main"><span class="k-title">${title}</span>${sub ? `<span class="k-sub">${sub}</span>` : ''}</span>${meta ? `<span class="k-meta">${meta}</span>` : ''}<span class="k-do">${act}</span></div></li>`

  const wakes = section(
    `Who wakes ${v.agent}`,
    `<ul class="k-list">` +
      switchRow({ title: 'Bluesky mutuals', on: v.mutuals, action, name: 'mutuals', id: 'mutuals' }) +
      switchRow({ title: `Accounts ${v.agent} follows`, on: v.follows, action, name: 'follows', id: 'follows' }) +
      `</ul>`,
  )

  const accounts = section(
    'Accounts',
    `<ul class="k-list">` +
      v.allow.map((a) => rowOf(esc(a.handle ?? a.value), '', '', post({ action: 'remove-account', value: a.value }, 'Remove', 'k-quiet'))).join('') +
      `<li><div class="k-row"><form class="k-inline dm-add" method="post" action="${esc(action)}">${hidden('action', 'add-account')}` +
      `<input name="value" required placeholder="Handle or DID" aria-label="Account" autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="253" list="dm-suggest" data-suggest="${esc(action)}/suggest">` +
      `<datalist id="dm-suggest"></datalist><button type="submit">Add</button></form></div></li>` +
      `</ul>`,
    v.allow.length ? `<span>${n(v.allow.length)}</span>` : '',
  )

  const handles = section(
    'Handles and domains',
    `<ul class="k-list">` +
      v.domains.map((d) => rowOf(esc(d), '', '', post({ action: 'remove-domain', value: d }, 'Remove', 'k-quiet'))).join('') +
      `<li><div class="k-row"><form class="k-inline" method="post" action="${esc(action)}">${hidden('action', 'add-domain')}` +
      `<input name="value" required placeholder="*.example.com" aria-label="Handle or domain" autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="253">` +
      `<button type="submit">Add</button></form></div></li>` +
      `</ul>`,
    v.domains.length ? `<span>${n(v.domains.length)}</span>` : '',
  )

  const pageHref = (show: string, p: number) => `${action}?${new URLSearchParams({ ...(show === 'held' ? { show } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`.replace(/\?$/, '')
  const views = segLinks('Senders', [
    [pageHref('all', 1), `All ${n(v.total)}`, v.show === 'all'],
    [pageHref('held', 1), `Held ${n(v.held)}`, v.show === 'held'],
  ])
  const senderRows = v.senders
    .map((s) => {
      const name = s.handle ?? s.did
      const act =
        s.state === 'held'
          ? post({ action: 'add-account', value: s.did }, 'Allow')
          : s.state === 'listed'
            ? post({ action: 'remove-account', value: s.did, handle: s.handle ?? '' }, 'Remove', 'k-quiet')
            : ''
      const state = s.state === 'held' || s.state === 'blocked' ? tag(STATE_WORD[s.state]) : tag(STATE_WORD[s.state], 'on')
      return rowOf(esc(name), s.lastAt ? when(s.lastAt) : '', state, act)
    })
    .join('')
  const empty = v.show === 'held' ? 'No held messages' : 'No messages yet'
  const pager =
    v.pages > 1
      ? `<p class="k-tip dm-pager">${v.pageNo > 1 ? `<a href="${esc(pageHref(v.show, v.pageNo - 1))}">Newer</a>` : ''}<span>${n(v.pageNo)} of ${n(v.pages)}</span>${v.pageNo < v.pages ? `<a href="${esc(pageHref(v.show, v.pageNo + 1))}">Older</a>` : ''}</p>`
      : ''
  const senders = section('Senders', `<div class="k-views">${views}</div>` + (senderRows ? `<ul class="k-list">${senderRows}</ul>` : `<p class="k-empty">${empty}</p>`) + pager)

  const inbox = section('Inbox', `<ul class="k-list">${rowOf(`<code class="dm-uri">${esc(v.inbox)}</code>`, '', '', copyButton({ text: v.inbox, label: 'Copy the inbox address' }))}</ul>`)

  return page(
    200,
    `Direct messages · ${v.agent} · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="${esc(v.base)}/settings">Settings</a></p>` +
      `<div class="k-head"><div><h1>Direct messages</h1><p>${dots([`${n(v.total)} sender${v.total === 1 ? '' : 's'}`, v.held ? `${n(v.held)} held` : ''])}</p></div></div>` +
      toast(v.notice) +
      wakes +
      accounts +
      handles +
      senders +
      inbox +
      `<script src="${DM_JS_HREF}" defer data-rerun></script>`,
    { path: action, app: true, script: true },
  )
}

const CSS =
  '<style>' +
  '.dm-add,.k-row>.k-inline{flex:1}.k-row>.k-inline input{height:var(--control)}' +
  // Every row's action sits in one column, so tags and actions line up down the list.
  '.k-row>.k-do{min-width:4.5rem;justify-content:flex-end}' +
  '.dm-uri{display:block;font-size:var(--t-sm);white-space:normal;overflow-wrap:anywhere}' +
  '.dm-pager{display:flex;align-items:center;gap:var(--s-4)}.dm-pager a{color:var(--fg)}' +
  '@media(max-width:47.99rem){.k-row>.k-do{min-width:3.5rem}}' +
  '</style>'

/**
 * The add-account field's suggestions: as the owner types, the page's /suggest answers accounts (those with an inbox
 * here first, marked), and the datalist shows them. A thin client: the service picks and labels them.
 */
export const DM_JS = `(()=>{if(window.__languidDm)window.__languidDm.abort();const life=new AbortController();window.__languidDm=life;
const input=document.querySelector('input[data-suggest]');const list=document.getElementById('dm-suggest');if(!input||!list)return;
let timer=0,asked='';const fill=a=>{list.replaceChildren(...a.map(x=>{const o=document.createElement('option');o.value=x.handle||x.did;o.label=x.label;return o}))};
input.addEventListener('input',()=>{clearTimeout(timer);const q=input.value.trim();if(q.length<2||q.startsWith('did:')){fill([]);return}
timer=setTimeout(async()=>{if(q===asked)return;asked=q;try{const r=await fetch(input.dataset.suggest+'?q='+encodeURIComponent(q),{credentials:'same-origin',signal:life.signal});if(!r.ok)return;const j=await r.json();if(input.value.trim()===q)fill(j.accounts||[])}catch{}},150)},{signal:life.signal});})();`
export const DM_JS_HREF = `/dm.js?v=${crypto.createHash('sha256').update(DM_JS).digest('hex').slice(0, 10)}`
