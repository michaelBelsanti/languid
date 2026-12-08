// Settings → Bluesky (Cameron, 2026-12-08: "have a separate blue sky tab here"): beside Discord and
// Telegram, each of the signed-in account's agents with its Bluesky rows: Wake on mentions (src/bsky-listen.ts)
// and Post, reply, like and follow (the same policy row as the agent's Settings → Permissions).

import type { Choice } from './abilities.ts'
import { esc, page, type Page } from './web.ts'

export interface BlueskyAgentView {
  name: string
  handle: string
  wake: boolean
  post: Choice
}

const CSS =
  '<style>' +
  '.bsky-agent{margin:var(--s-5) 0 var(--s-6)}' +
  '.set-pane .bsky-agent h2,.bsky-agent h2{font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 var(--s-2)}' +
  '.bsky-rows{list-style:none;padding:0;margin:0 0 var(--s-3);border-top:var(--hairline) solid var(--line)}' +
  '.bsky-rows li{display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-3);align-items:center;justify-content:space-between;min-height:var(--control);padding:var(--s-2) 0;border-bottom:var(--hairline) solid var(--line);text-indent:0;padding-left:0}' +
  '.bsky-rows li::before{content:none}' +
  '.bsky-rows .what{flex:1 1 14rem;min-width:0}' +
  '.seg{display:inline-flex;flex:none;border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);height:var(--control);box-sizing:border-box;overflow:hidden}' +
  '.seg label{display:flex;align-items:center;padding:0 var(--s-3);font-size:var(--t-sm);cursor:pointer;color:var(--muted)}' +
  '.seg label+label{border-left:var(--hairline) solid var(--muted)}' +
  '.seg input{position:absolute;opacity:0;width:1px;height:1px}' +
  '.seg label:has(input:checked){background:var(--fg);color:var(--bg)}' +
  '.seg label:has(input:focus-visible){outline:var(--stroke) solid var(--fg);outline-offset:-4px}' +
  '</style>'

const seg = (name: string, label: string, current: string, options: [string, string][]) =>
  `<span class="seg" role="radiogroup" aria-label="${esc(label)}">` +
  options.map(([value, word]) => `<label><input type="radio" name="${esc(name)}" value="${value}"${value === current ? ' checked' : ''}>${word}</label>`).join('') +
  `</span>`

export function blueskyPage(v: { agents: BlueskyAgentView[]; notice?: { text: string; error?: boolean } }): Page {
  const notice = v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : ''
  const one = (a: BlueskyAgentView) =>
    `<section class="bsky-agent" id="agent-${esc(a.name)}"><h2>${esc(a.handle)}</h2>` +
    `<form method="post" action="/settings/apps/bluesky"><input type="hidden" name="agent" value="${esc(a.name)}">` +
    `<ul class="bsky-rows">` +
    `<li><span class="what">Wake on mentions</span>${seg('wake', `Wake ${a.handle} on mentions`, a.wake ? 'on' : 'off', [['off', 'Off'], ['on', 'On']])}</li>` +
    `<li><span class="what">Post, reply, like and follow</span>${seg('post', `${a.handle} posts, replies, likes and follows`, a.post, [['always', 'Always'], ['ask', 'Ask'], ['never', 'Never']])}</li>` +
    `</ul><button class="small">Save</button></form></section>`
  const body = v.agents.length ? v.agents.map(one).join('') : `<p class="muted">No agents yet. <a href="/agents/new">New agent</a></p>`
  return page(200, 'Bluesky · Languid', `${CSS}<h1>Bluesky</h1>${notice}${body}`, { app: true, settings: true })
}
