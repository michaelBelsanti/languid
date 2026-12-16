// Settings → Apps → Bluesky (Cameron, 2026-12-08: "have a separate blue sky tab here"; then "They're all collapsed
// into one and not broken out into different things"): each of the signed-in account's agents, with what wakes it
// (src/bsky-listen.ts: mentions, replies, quotes, each a switch) and what it may do on Bluesky (the Bluesky rows of
// abilities.ts, each Always / Ask / Never, the same rules as the agent's Settings → Permissions). Built like the
// Colibri page: kit rows, switches that save on press, quiet menus that save on change.

import type { Choice } from './abilities.ts'
import type { BskyReason } from './bsky-listen.ts'
import { KIT_CSS, section } from './ui-kit.ts'
import { esc, toast, page, type Page } from './web.ts'

export const BLUESKY_PATH = '/settings/apps/bluesky'
/** Settings → Apps → Delvetown: the same page for agents that joined Delvetown (src/connections.ts). */
export const DELVE_PATH = '/settings/apps/delvetown'

/** Which app the page is for: where it posts, its title, and (Delvetown) where Disconnect posts for an agent. */
export interface SocialPageApp {
  path: string
  title: string
  disconnect?: (agent: string) => string
}
export const BLUESKY_APP: SocialPageApp = { path: BLUESKY_PATH, title: 'Bluesky' }

export interface BlueskyAgentView {
  name: string
  handle: string
  wake: Record<BskyReason, boolean>
  /** The Bluesky rows of abilities.ts, in order. */
  abilities: { id: string; label: string; choice: Choice }[]
  /** Delvetown: whether the agent is connected here. Not yet, the page offers Connect (a member already) or the invite form instead of its settings. */
  joined?: boolean
  /** Delvetown: in the town already (joined in the browser), so connecting needs no invite. */
  member?: boolean
}

const WAKE_ROWS: [BskyReason, string][] = [
  ['mention', 'Mentions'],
  ['reply', 'Replies'],
  ['quote', 'Quotes'],
]
const CHOICES: [Choice, string][] = [
  ['always', 'Always'],
  ['ask', 'Ask'],
  ['never', 'Never'],
]

const CSS =
  '<style>' +
  '.b-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-2) var(--s-3);min-height:3.5rem;padding:var(--s-2)}' +
  '.b-row .k-title{flex:1 1 10rem;min-width:0;font-size:var(--t-md);overflow-wrap:anywhere}' +
  '.b-row form{margin:0;flex:none}' +
  // The Colibri page's quiet menu: text until hovered, a small chevron.
  '.app-body>main select.b-menu{appearance:none;-webkit-appearance:none;width:auto;min-width:0;max-width:none;flex:none;field-sizing:content;height:var(--control-sm);margin:0;padding:0 1.6rem 0 var(--s-2);border:var(--hairline) solid transparent;border-radius:var(--r-sm,.5rem);background:transparent;color:var(--fg);font:inherit;font-size:var(--t-sm);cursor:pointer;' +
  'background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - .8rem) 55%,calc(100% - .5rem) 55%;background-size:.3rem .3rem;background-repeat:no-repeat}' +
  '.app-body>main select.b-menu:hover{border-color:var(--line)}.app-body>main select.b-menu:focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:1px}' +
  '.b-menu-form noscript button{margin-left:var(--s-2)}' +
  '.b-agent{margin:var(--s-6) 0 var(--s-3);font-size:var(--t-lg)}' +
  '.b-leave{margin:var(--s-4) 0 0}' +
  '.b-who{margin:var(--s-1) 0 0;color:var(--muted);font-size:var(--t-sm)}' +
  '.b-join{display:flex;gap:var(--s-2);align-items:center;margin:0}.app-body>main .b-join input{flex:1 1 auto;min-width:0;max-width:20rem;margin:0}.b-join button{flex:none}' +
  '@media(max-width:47.99rem){.b-row{padding-left:var(--s-1);padding-right:var(--s-1)}}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const row = (title: string, control: string) => `<li><div class="b-row"><span class="k-title">${esc(title)}</span>${control}</div></li>`

function toggle(path: string, agent: string, reason: BskyReason, on: boolean, label: string): string {
  return (
    `<form method="post" action="${path}">${hidden('agent', agent)}${hidden('wake', reason)}${hidden('value', on ? 'off' : 'on')}` +
    `<button type="submit" class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  )
}

function menu(path: string, agent: string, ability: string, current: Choice, label: string): string {
  return (
    `<form class="b-menu-form" method="post" action="${path}">${hidden('agent', agent)}${hidden('ability', ability)}` +
    `<select class="b-menu" name="choice" data-submit aria-label="${esc(label)}">` +
    CHOICES.map(([c, word]) => `<option value="${c}"${c === current ? ' selected' : ''}>${word}</option>`).join('') +
    `</select><noscript><button type="submit">Save</button></noscript></form>`
  )
}

export function blueskyPage(v: { agents: BlueskyAgentView[]; notice?: { text: string; error?: boolean } }, app: SocialPageApp = BLUESKY_APP): Page {
  const many = v.agents.length > 1
  const join = (a: BlueskyAgentView) =>
    a.member
      ? section(
          'Joined',
          `<form class="b-join" method="post" action="${esc(app.disconnect!(a.name))}">${hidden('action', 'mcp-connection')}${hidden('id', 'delve')}${hidden('to', app.path)}<button>Connect</button></form>`,
        )
      : section(
      'Join',
      `<form class="b-join" method="post" action="${esc(app.disconnect!(a.name))}">${hidden('action', 'mcp-connection')}${hidden('id', 'delve')}${hidden('to', app.path)}` +
        `<input name="invite" placeholder="Invite code" aria-label="${esc(a.handle)}: ${esc(app.title)} invite code" required spellcheck="false" autocapitalize="off" autocomplete="off"><button>Join</button></form>`,
    )
  const one = (a: BlueskyAgentView) =>
    // Settings → Apps links each agent's row here by #agent-<name>.
    `<div id="agent-${esc(a.name)}">` +
    (many ? `<h2 class="b-agent">${esc(a.handle)}</h2>` : '') +
    (a.joined === false ? join(a) + `</div>` : settings(a))
  const settings = (a: BlueskyAgentView) =>
    section('Wakes on', `<ul class="k-list">${WAKE_ROWS.map(([r, word]) => row(word, toggle(app.path, a.name, r, a.wake[r], `${a.handle} wakes on ${word.toLowerCase()}`))).join('')}</ul>`) +
    section('Can', `<ul class="k-list">${a.abilities.map((x) => row(x.label, menu(app.path, a.name, x.id, x.choice, `${a.handle}: ${x.label}`))).join('')}</ul>`) +
    (app.disconnect
      ? `<form class="b-leave" method="post" action="${esc(app.disconnect(a.name))}">${hidden('action', 'mcp-connection-remove')}${hidden('id', 'delve')}${hidden('to', app.path)}<button class="small k-quiet">Disconnect</button></form>`
      : '') +
    `</div>`
  const body = v.agents.length ? v.agents.map(one).join('') : `<p class="muted">No agents yet. <a href="/agents/new">New agent</a></p>`
  return page(200, `${app.title} · Languid`, `${KIT_CSS}${CSS}<p class="k-crumb"><a href="/settings/apps">Apps</a></p><div class="k-head"><div><h1>${esc(app.title)}</h1>${v.agents.length === 1 ? `<p class="b-who">${esc(v.agents[0].handle)}</p>` : ''}</div></div>${toast(v.notice)}${body}`, {
    app: true,
    settings: true,
  })
}
