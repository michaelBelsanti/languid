// Settings → Apps: what an agent is connected to (Cameron, 2026-12-08: "apps is just MCP, we can do far better here";
// direction A, "Three lists"). The first list is where the owner talks to the agent from (first since 2026-12-11: at the
// bottom it was hard to find), then Apps, the Atmosphere apps the agent uses as its own account, and Tools, its MCP servers. Bluesky and Tangled open their own pages (src/bluesky-page.ts, src/tangled-page.ts).
// Forms post to the agent's own settings handlers with `to`, which sends the owner back here.

import type { Choice } from './abilities.ts'
import { CONNECTION_MARKS } from './connection-icons.ts'
import { CHEVRON, KIT_CSS, section, tag } from './ui-kit.ts'
import { esc, toast, page, type Page } from './web.ts'

export interface AppsAgent {
  name: string
  /** As the owner knows it: the display name, else the name. */
  label: string
}

export interface AppsServer {
  slug: string
  host: string
  tools?: number
  /** Tools the agent may call without asking. */
  always?: number
  status: 'ok' | 'auth' | 'error'
}

export interface AppsConnection {
  id: string
  name: string
  what: string
  /** How it signs in, in a word or two. */
  auth: string
  kind: 'mcp' | 'atproto'
  connected: boolean
  slug?: string
  status?: AppsServer['status']
  tools?: number
  always?: number
}

export interface AppsView {
  agents: AppsAgent[]
  /** The agent shown; undefined when the owner has none. */
  agent?: AppsAgent & {
    handle: string
    /** The agent's own pages: `/agent/<name>` or the like (agentBase). */
    base: string
    /** What wakes the agent on Bluesky, in order: mention, reply, quote. */
    bluesky: { wake: ('mention' | 'reply' | 'quote')[]; post: Choice }
    /** What wakes the agent on Delvetown and whether it posts there, once it joined (src/connections.ts). */
    delve?: { wake: ('mention' | 'reply' | 'quote')[]; post: Choice; /** In Delvetown already (joined in the browser), not connected here. */ member?: boolean }
    /** Tangled wakes (src/tangled-page.ts): on, and how many repositories or accounts it watches. */
    tangled?: { on: boolean; watching: number }
    /** Colibri is on for this service; `spaces` whether the agent has joined one; `listening` false for an agent on its owner's unlabelled account. */
    colibri?: { spaces: boolean; listening?: boolean }
    /** Apps the agent signs in to as its own account (CONNECT_APPS): connected once added. */
    connect: { id: string; name: string; what: string; connected: boolean; status?: AppsServer['status'] }[]
    /** Connections (src/connections.ts): MCP ones are in Tools once connected, atproto ones in Apps. */
    connections?: AppsConnection[]
    servers: AppsServer[]
  }
  mcpUrl: string
  /** The agent's Discord and Telegram bots by name (every agent's, with no agent). */
  chat: { discord: string[]; telegram: string[] }
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.ap-agents{display:flex;flex-wrap:wrap;gap:var(--s-1);margin:var(--s-3) 0 0 calc(-1 * var(--s-3))}' +
  '.app-body>main .ap-agents a{display:inline-flex;align-items:center;height:var(--control-sm);padding:0 var(--s-3);border-radius:var(--r-pill);font-size:var(--t-sm);color:var(--fg);text-decoration:none}' +
  '.app-body>main .ap-agents a:hover{background:var(--tint)}.app-body>main .ap-agents a[aria-current]{background:var(--tint2)}' +
  // Every row's circle in ink: the row's tag or button says its state, not the circle.
  '.k-row .k-av{border-color:var(--fg);color:var(--fg)}' +
  '.k-row .k-sub code{font-size:var(--t-xs);background:none;padding:0}' +
  '.k-row .k-do button.k-quiet{color:var(--muted)}.app-body>main .k-row .k-do button.k-quiet:hover{color:var(--fg)}' +
  '.ap-add{margin-top:var(--s-3)}' +
  '.k-row .k-av svg{width:1rem;height:1rem;fill:currentColor}' +
  '.ap-join{display:flex;gap:var(--s-2);align-items:center}.ap-join input{flex:0 1 9rem;width:9rem;min-width:0}.ap-join button{flex:none;white-space:nowrap}' +
  '@media (max-width:560px){.ap-join input{flex-basis:6.5rem;width:6.5rem}}' +
  '</style>'

/** A row's circle: the service's mark when there is one, else its letter. */
const av = (letter: string, on: boolean, mark?: string) =>
  `<span class="k-av${on ? ' on' : ''}" aria-hidden="true">${mark && CONNECTION_MARKS[mark] ? `<svg viewBox="0 0 24 24"><path d="${CONNECTION_MARKS[mark]}"/></svg>` : esc(letter)}</span>`
const sub = (parts: string[]) => parts.filter(Boolean).map(esc).join(' · ')
const linkRow = (href: string, letter: string, on: boolean, title: string, line: string, right = '', mark?: string) =>
  `<li><a class="k-row" href="${esc(href)}">${av(letter, on, mark)}<span class="k-main"><span class="k-title">${esc(title)}</span>${line ? `<span class="k-sub">${line}</span>` : ''}</span>${right}${CHEVRON}</a></li>`
const plainRow = (letter: string, on: boolean, title: string, line: string, right: string, mark?: string) =>
  `<li><div class="k-row">${av(letter, on, mark)}<span class="k-main"><span class="k-title">${esc(title)}</span>${line ? `<span class="k-sub">${line}</span>` : ''}</span><span class="k-do">${right}</span></div></li>`
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const copy = (text: string, label = 'Copy') => `<button type="button" class="k-quiet" data-copy-text="${esc(text)}">${esc(label)}</button>`

/** "Posts ask first", "Posts on its own", "Can't post": the post row in a few words. */
const postWords = (c: Choice) => (c === 'always' ? 'Posts without asking' : c === 'ask' ? 'Posts ask first' : 'Doesn’t post')

/** "Wakes on mentions and replies": what wakes the agent, in a few words. */
const WAKE_WORD = { mention: 'mentions', reply: 'replies', quote: 'quotes' } as const
const wakeWords = (w: ('mention' | 'reply' | 'quote')[]) => {
  const words = w.map((x) => WAKE_WORD[x])
  return words.length ? `Wakes on ${words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]}` : ''
}

/** The agents as pills under the title, when there's more than one; each opens this page for that agent. */
function agentPills(v: AppsView, path: string): string {
  if (v.agents.length < 2 || !v.agent) return ''
  const cur = v.agent.name
  return `<nav class="ap-agents" aria-label="Agent">${v.agents.map((a) => `<a href="${esc(path)}?agent=${encodeURIComponent(a.name)}"${a.name === cur ? ' aria-current="page"' : ''}>${esc(a.label)}</a>`).join('')}</nav>`
}

export function appsHubPage(v: AppsView): Page {
  const a = v.agent
  const head = `<div class="k-head"><div><h1>Apps</h1>${agentPills(v, '/settings/apps')}</div></div>`
  let apps = ''
  let tools = ''
  let connect = ''
  if (a) {
    const conns = a.connections ?? []
    // Delvetown has its own page (src/bluesky-page.ts): joining, its wakes and what the agent may do there.
    const delve = conns.find((c) => c.id === 'delve')
    const b = a.bluesky
    const appRows =
      linkRow(`/settings/apps/bluesky?agent=${encodeURIComponent(a.name)}`, 'B', true, 'Bluesky', sub([a.handle, wakeWords(b.wake), postWords(b.post)]), '', 'bluesky') +
      (a.tangled
        ? linkRow(
            `/settings/apps/tangled#agent-${encodeURIComponent(a.name)}`,
            'T',
            a.tangled.on,
            'Tangled',
            a.tangled.on ? sub(['Wakes on mentions', a.tangled.watching ? `Watching ${a.tangled.watching}` : '']) : 'Off',
          )
        : '') +
      (a.colibri ? linkRow(`${a.base}/settings/colibri`, 'C', a.colibri.spaces, 'Colibri', a.colibri.spaces ? (a.colibri.listening === false ? 'In a Space · Not listening' : 'In a Space') : 'Join a Space') : '') +
      a.connect
        .map((c) =>
          c.connected
            ? linkRow(`${a.base}/settings?tab=tools#mcp`, c.name.slice(0, 1).toUpperCase(), c.status === 'ok', c.name, esc(c.what), c.status === 'auth' || c.status === 'error' ? tag('Needs sign-in', 'bad') : '')
            : plainRow(
                c.name.slice(0, 1).toUpperCase(),
                false,
                c.name,
                esc(c.what),
                `<form method="post" action="${esc(a.base)}/settings">${hidden('action', 'connect-app')}${hidden('app', c.id)}${hidden('to', '/settings/apps')}<button class="small">Connect</button></form>`,
              ),
        )
        .join('') +
      (delve
        ? linkRow(
            `/settings/apps/delvetown?agent=${encodeURIComponent(a.name)}`,
            'D',
            delve.connected,
            delve.name,
            delve.connected && a.delve ? sub([a.handle, wakeWords(a.delve.wake), postWords(a.delve.post)]) : a.delve?.member ? sub([a.handle, 'Joined', 'Not connected']) : 'Join with an invite',
            '',
            'delve',
          )
        : '') +
      conns
        .filter((c) => c.kind === 'atproto' && c.connected && c.id !== 'delve')
        .map((c) =>
          plainRow(
            c.name.slice(0, 1),
            true,
            c.name,
            esc(sub([c.what, 'Wakes on mentions and replies', 'Posts ask first'])),
            `<form method="post" action="${esc(a.base)}/settings">${hidden('action', 'mcp-connection-remove')}${hidden('id', c.id)}${hidden('to', '/settings/apps')}<button class="small k-quiet">Disconnect</button></form>`,
          ),
        )
        .join('')
    apps = section('Apps', `<ul class="k-list">${appRows}</ul>`)
    const connRows = conns
      .filter((c) => c.kind === 'mcp' && c.connected)
      .map((c) =>
        linkRow(
          `${a.base}/settings?tab=tools#mcp`,
          c.name.slice(0, 1),
          c.status === 'ok',
          c.name,
          sub([c.what, c.tools !== undefined ? `${c.tools} tool${c.tools === 1 ? '' : 's'}` : '', c.always ? `${c.always} without asking` : '']),
          c.status === 'auth' ? tag('Needs sign-in', 'bad') : c.status === 'error' ? tag('Unreachable', 'bad') : '',
          c.id,
        ),
      )
      .join('')
    const serverRows = connRows + a.servers
      .map((s) =>
        linkRow(
          `${a.base}/settings?tab=tools#mcp`,
          s.slug.match(/[a-z0-9]/i)?.[0]?.toUpperCase() ?? '?',
          s.status === 'ok',
          s.slug,
          sub([s.host, s.tools !== undefined ? `${s.tools} tool${s.tools === 1 ? '' : 's'}` : '', s.always ? `${s.always} without asking` : '']),
          s.status === 'auth' ? tag('Needs sign-in', 'bad') : s.status === 'error' ? tag('Unreachable', 'bad') : '',
        ),
      )
      .join('')
    tools = section(
      'Tools',
      (serverRows ? `<ul class="k-list">${serverRows}</ul>` : '') +
        `<form method="post" action="${esc(a.base)}/settings" class="k-inline${serverRows ? ' ap-add' : ''}">${hidden('action', 'mcp-add')}${hidden('to', '/settings/apps')}` +
        `<input name="url" type="url" placeholder="https://mcp.example.com/mcp" aria-label="MCP server address" spellcheck="false" autocapitalize="off" required><button>Add server</button></form>`,
    )
    const form = (c: AppsConnection, inner: string) =>
      `<form method="post" action="${esc(a.base)}/settings"${c.kind === 'atproto' ? ' class="ap-join"' : ''}>${hidden('action', 'mcp-connection')}${hidden('id', c.id)}${hidden('to', '/settings/apps')}${inner}</form>`
    const rows = conns
      .filter((c) => !c.connected && c.id !== 'delve')
      .map((c) =>
        plainRow(
          c.name.slice(0, 1),
          false,
          c.name,
          esc(sub([c.what, c.auth])),
          c.kind === 'atproto'
            ? form(c, `<input name="invite" placeholder="Invite" aria-label="${esc(c.name)} invite" spellcheck="false" autocapitalize="off" autocomplete="off"><button class="small">Join</button>`)
            : form(c, '<button class="small">Connect</button>'),
          c.id,
        ),
      )
      .join('')
    if (rows) connect = section('Connect', `<ul class="k-list">${rows}</ul>`)
  }
  const from = section(
    a ? `Talk to ${a.label} from` : 'Talk to your agents from',
    `<ul class="k-list">` +
      linkRow('/settings/apps/discord', 'D', true, 'Discord', v.chat.discord.length ? esc(v.chat.discord.join(', ')) : 'Add a bot') +
      linkRow('/settings/apps/telegram', 'T', true, 'Telegram', v.chat.telegram.length ? esc(v.chat.telegram.join(', ')) : 'Link Telegram') +
      plainRow('C', true, 'Claude and ChatGPT', `Custom connector · <code>${esc(v.mcpUrl)}</code>`, copy(v.mcpUrl, 'Copy address')) +
      plainRow('›', true, 'Claude Code', `<code>${esc(`claude mcp add --transport http languid ${v.mcpUrl}`)}</code>`, copy(`claude mcp add --transport http languid ${v.mcpUrl}`)) +
      (a ? plainRow('π', true, 'pi, Zed and other ACP apps', `<code>${esc(`languid acp ${a.handle}`)}</code>`, copy(`languid acp ${a.handle}`)) : '') +
      `</ul>`,
    `<a href="/docs/mcp" target="_blank" rel="noopener">How it works</a>`,
  )
  // Connect for an agent on its owner's own account redirects to the app's sign-in page on another site: form-action must allow it.
  return page(200, 'Apps · Languid', KIT_CSS + CSS + head + toast(v.notice) + from + apps + tools + connect, { path: '/settings/apps', app: true, settings: true, formAction: "'self' https:" })
}
