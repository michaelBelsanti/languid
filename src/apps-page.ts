// Settings → Chat apps (`/settings/apps`): where the owner talks to their agents from (Cameron, 2026-12-08: "apps is just
// MCP, we can do far better here"). Discord and Telegram open their own pages; the MCP connector, Claude Code and ACP each
// have the line to copy. What an agent does in an app (Bluesky, Tangled, Colibri, Delvetown) is on that agent's Apps, and
// its MCP servers are in its Settings → Tools (2026-12-16: account Settings holds only what belongs to the owner).

import { CHEVRON, KIT_CSS, section } from './ui-kit.ts'
import { esc, toast, page, type Page } from './web.ts'

export interface ChatAppsView {
  /** The owner's agents: each has its own ACP line. */
  agents: { label: string; handle: string }[]
  mcpUrl: string
  /** The owner's Discord and Telegram bots by name. */
  chat: { discord: string[]; telegram: string[] }
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.k-row .k-av{border-color:var(--fg);color:var(--fg)}' +
  '.k-row .k-sub code{font-size:var(--t-xs);background:none;padding:0}' +
  '.k-row .k-do button.k-quiet{color:var(--muted)}.app-body>main .k-row .k-do button.k-quiet:hover{color:var(--fg)}' +
  '</style>'

const av = (letter: string) => `<span class="k-av" aria-hidden="true">${esc(letter)}</span>`
const linkRow = (href: string, letter: string, title: string, line: string) =>
  `<li><a class="k-row" href="${esc(href)}">${av(letter)}<span class="k-main"><span class="k-title">${esc(title)}</span>${line ? `<span class="k-sub">${line}</span>` : ''}</span>${CHEVRON}</a></li>`
const plainRow = (letter: string, title: string, line: string, right: string) =>
  `<li><div class="k-row">${av(letter)}<span class="k-main"><span class="k-title">${esc(title)}</span>${line ? `<span class="k-sub">${line}</span>` : ''}</span><span class="k-do">${right}</span></div></li>`
const copy = (text: string, label = 'Copy') => `<button type="button" class="k-quiet" data-copy-text="${esc(text)}">${esc(label)}</button>`

export function chatAppsPage(v: ChatAppsView): Page {
  const acp = (a: { label: string; handle: string }) => plainRow('π', v.agents.length > 1 ? `ACP · ${a.label}` : 'pi, Zed and other ACP apps', `<code>${esc(`languid acp ${a.handle}`)}</code>`, copy(`languid acp ${a.handle}`))
  const from = section(
    'Talk to your agents from',
    `<ul class="k-list">` +
      linkRow('/settings/apps/discord', 'D', 'Discord', v.chat.discord.length ? esc(v.chat.discord.join(', ')) : 'Add a bot') +
      linkRow('/settings/apps/telegram', 'T', 'Telegram', v.chat.telegram.length ? esc(v.chat.telegram.join(', ')) : 'Link Telegram') +
      plainRow('C', 'Claude and ChatGPT', `Custom connector · <code>${esc(v.mcpUrl)}</code>`, copy(v.mcpUrl, 'Copy address')) +
      plainRow('›', 'Claude Code', `<code>${esc(`claude mcp add --transport http languid ${v.mcpUrl}`)}</code>`, copy(`claude mcp add --transport http languid ${v.mcpUrl}`)) +
      v.agents.map(acp).join('') +
      `</ul>`,
    `<a href="/docs/mcp" target="_blank" rel="noopener">How it works</a>`,
  )
  return page(200, 'Chat apps · Languid', KIT_CSS + CSS + `<div class="k-head"><div><h1>Chat apps</h1></div></div>` + toast(v.notice) + from, { path: '/settings/apps', app: true, settings: true })
}
