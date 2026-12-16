// An agent's Direct messages (`/agents/<name>/settings/messages`, Cameron 2026-12-16: "We also need a direct messaging
// management page", then "they can message me and then their messages wake me up. Those are two different things").
// Two sets of rules: who can message (the rest are ignored, and the agent never sees them) and who wakes the agent (off
// by default; a subset of the first). Each has Bluesky mutuals, follows, the owner's other agents, accounts, and handles
// and domains. Then everyone who wrote, with Accept or Wake in place, and the inbox's address. The service decides every
// value (src/inbox.ts); the page only draws them. The add-account fields suggest accounts as you type (DM_JS).
// No helper sentences: labels, tags and empty states, and one short row where wakes go on.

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
  /** Accepted messages the agent hasn't read. */
  unread?: number
  state: 'wakes' | 'accepted' | 'not-accepted' | 'blocked'
}

export interface DmRulesView {
  follows: boolean
  mutuals: boolean
  colleagues: boolean
  /** Listed accounts as the owner wrote them (handles or DIDs), with a handle for a DID when known. */
  allow: { value: string; handle?: string }[]
  domains: string[]
}

export interface DmPageView {
  /** The agent's name as shown. */
  agent: string
  /** The agent's base path (/agents/<handle>). */
  base: string
  inbox: string
  accept: DmRulesView
  wake: DmRulesView & { on: boolean }
  /** This page of senders, newest first. */
  senders: DmSender[]
  total: number
  notAccepted: number
  show: 'all' | 'not-accepted'
  /** 1-based. */
  pageNo: number
  pages: number
  notice?: { text: string; error?: boolean }
}

const STATE_WORD: Record<DmSender['state'], string> = { wakes: 'Wakes', accepted: 'Accepted', 'not-accepted': 'Not accepted', blocked: 'Blocked' }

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

  // One set of rules: the switches, then accounts and handles, each list with its add field.
  const rules = (scope: 'accept' | 'wake', r: DmRulesView) => {
    const sw = (key: 'mutuals' | 'follows' | 'colleagues', title: string) => switchRow({ title, on: r[key], action, name: key, fields: { scope }, id: `${scope}-${key}` })
    const listRows = (kind: 'account' | 'domain', items: { value: string; handle?: string }[]) => items.map((x) => rowOf(esc(x.handle ?? x.value), '', '', post({ scope, action: `remove-${kind}`, value: x.value }, 'Remove', 'k-quiet'))).join('')
    const add = (kind: 'account' | 'domain', label: string, placeholder: string, suggest: boolean) =>
      `<li><div class="k-row"><form class="k-inline" method="post" action="${esc(action)}">${hidden('scope', scope)}${hidden('action', `add-${kind}`)}` +
      `<input name="value" required placeholder="${esc(placeholder)}" aria-label="${esc(label)}" autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="253"${suggest ? ` list="dm-suggest-${scope}" data-suggest="${esc(action)}/suggest"` : ''}>` +
      (suggest ? `<datalist id="dm-suggest-${scope}"></datalist>` : '') +
      `<button type="submit">Add</button></form></div></li>`
    return (
      `<ul class="k-list">${sw('mutuals', 'Bluesky mutuals')}${sw('follows', `Accounts ${v.agent} follows`)}${sw('colleagues', 'Your other agents')}</ul>` +
      `<h3 class="dm-sub">Accounts</h3><ul class="k-list">${listRows('account', r.allow)}${add('account', 'Account', 'Handle or DID', true)}</ul>` +
      `<h3 class="dm-sub">Handles and domains</h3><ul class="k-list">${listRows('domain', r.domains.map((d) => ({ value: d })))}${add('domain', 'Handle or domain', '*.example.com', false)}</ul>`
    )
  }

  const canMessage = section(`Who can message ${v.agent}`, rules('accept', v.accept))
  const wakeSwitch = `<ul class="k-list">${switchRow({ title: `Wake ${v.agent}`, on: v.wake.on, action, name: 'on', fields: { scope: 'wake' }, id: 'wake-on' })}${
    v.wake.on ? `<li><div class="k-row dm-warn"><span class="k-main"><span class="k-sub">When a message wakes ${esc(v.agent)}, ${esc(v.agent)} can read their memory and reply on their own.</span></span></div></li>` : ''
  }</ul>`
  const wakes = section(`Who wakes ${v.agent}`, wakeSwitch + (v.wake.on ? rules('wake', v.wake) : ''))

  const pageHref = (show: string, p: number) => `${action}?${new URLSearchParams({ ...(show === 'not-accepted' ? { show } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`.replace(/\?$/, '')
  const views = segLinks('Senders', [
    [pageHref('all', 1), `All ${n(v.total)}`, v.show === 'all'],
    [pageHref('not-accepted', 1), `Not accepted ${n(v.notAccepted)}`, v.show === 'not-accepted'],
  ])
  const senderRows = v.senders
    .map((s) => {
      const name = s.handle ?? s.did
      const act =
        s.state === 'not-accepted'
          ? post({ scope: 'accept', action: 'add-account', value: s.did }, 'Accept')
          : s.state === 'accepted' && v.wake.on
            ? post({ scope: 'wake', action: 'add-account', value: s.did }, 'Wake')
            : ''
      const sub = [s.lastAt ? when(s.lastAt) : '', s.unread ? `${n(s.unread)} unread` : ''].filter(Boolean).join(' · ')
      return rowOf(esc(name), sub, tag(STATE_WORD[s.state], s.state === 'wakes' || s.state === 'accepted' ? 'on' : 'off'), act)
    })
    .join('')
  const empty = v.show === 'not-accepted' ? 'Everyone who wrote is accepted' : 'No messages yet'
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
      `<div class="k-head"><div><h1>Direct messages</h1><p>${dots([`${n(v.total)} sender${v.total === 1 ? '' : 's'}`, v.notAccepted ? `${n(v.notAccepted)} not accepted` : '', v.wake.on ? 'Wakes on' : 'Wakes off'])}</p></div></div>` +
      toast(v.notice) +
      canMessage +
      wakes +
      senders +
      inbox +
      `<script src="${DM_JS_HREF}" defer data-rerun></script>`,
    { path: action, app: true, script: true },
  )
}

const CSS =
  '<style>' +
  '.k-row>.k-inline{flex:1}.k-row>.k-inline input{height:var(--control)}' +
  // Every row's action sits in one column, so tags and actions line up down the list.
  '.k-row>.k-do{min-width:4.5rem;justify-content:flex-end}' +
  '.app-body>main h3.dm-sub{margin:var(--s-4) 0 var(--s-1);padding:0 var(--s-2);font-family:inherit;font-size:var(--t-sm);font-weight:var(--w-medium);color:var(--fg)}' +
  '.dm-warn .k-sub{white-space:normal;color:var(--fg)}' +
  '.dm-uri{display:block;font-size:var(--t-sm);white-space:normal;overflow-wrap:anywhere}' +
  '.dm-pager{display:flex;align-items:center;gap:var(--s-4)}.dm-pager a{color:var(--fg)}' +
  '@media(max-width:47.99rem){.k-row>.k-do{min-width:3.5rem}}' +
  '</style>'

/**
 * The add-account fields' suggestions: as the owner types, the page's /suggest answers accounts (those with an inbox
 * here first, marked), and the field's datalist shows them. A thin client: the service picks and labels them.
 */
export const DM_JS = `(()=>{if(window.__languidDm)window.__languidDm.abort();const life=new AbortController();window.__languidDm=life;
for(const input of document.querySelectorAll('input[data-suggest]')){const list=document.getElementById(input.getAttribute('list'));if(!list)continue;
let timer=0,asked='';const fill=a=>{list.replaceChildren(...a.map(x=>{const o=document.createElement('option');o.value=x.handle||x.did;o.label=x.label;return o}))};
input.addEventListener('input',()=>{clearTimeout(timer);const q=input.value.trim();if(q.length<2||q.startsWith('did:')){fill([]);return}
timer=setTimeout(async()=>{if(q===asked)return;asked=q;try{const r=await fetch(input.dataset.suggest+'?q='+encodeURIComponent(q),{credentials:'same-origin',signal:life.signal});if(!r.ok)return;const j=await r.json();if(input.value.trim()===q)fill(j.accounts||[])}catch{}},150)},{signal:life.signal})}})();`
export const DM_JS_HREF = `/dm.js?v=${crypto.createHash('sha256').update(DM_JS).digest('hex').slice(0, 10)}`
