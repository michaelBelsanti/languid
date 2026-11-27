// The docs Overview (docs/site/index.md, where its Markdown says <!-- overview -->): how the pieces
// fit, as three linked columns (where you talk, your agent, where your agent works), then a card for
// each docs section with its icon, one line on what it covers, and its pages.

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** Icons in Languid's hand (docs/design-system.md, Icons): 24px grid, 1.5px round strokes. */
const icon = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS: Record<string, string> = {
  'Get started': icon('<path d="M5 12h13M13 7l5 5-5 5"/>'),
  // Memory is the shell itself.
  'Your agent': icon('<path d="M12.6 12.2a.9.9 0 1 1-1.2-.9 2.3 2.3 0 0 1 2.9 2.2 3.6 3.6 0 0 1-3.7 3.5A5 5 0 0 1 5.5 12 6.4 6.4 0 0 1 12 5.5a7 7 0 0 1 7 7"/>'),
  'Computers and tools': icon('<rect x="4.5" y="5.5" width="15" height="10" rx="1.5"/><path d="M2.5 19h19"/>'),
  'Talk to your agent': icon('<path d="M5 6.5c0-1.1.9-2 2-2h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H10l-4 3.5v-3.5H7a2 2 0 0 1-2-2z"/>'),
  'Accounts and services': icon('<circle cx="8.5" cy="15.5" r="3.5"/><path d="M11 13l7.5-7.5M15.5 8.5 17.5 10.5"/>'),
  Services: icon('<path d="M12 4.5c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6z"/><path d="M18 16.5c.2 1.1.8 1.7 1.9 1.9-1.1.2-1.7.8-1.9 1.9-.2-1.1-.8-1.7-1.9-1.9 1.1-.2 1.7-.8 1.9-1.9z"/>'),
  Developers: icon('<path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5"/>'),
}

/** One line per section: what a reader finds there. */
const BLURBS: Record<string, string> = {
  'Get started': 'Install Languid, sign in, and talk to your first agent.',
  'Your agent': 'What your agent remembers, the model they think with, and the work they do on their own.',
  'Computers and tools': 'Let your agent work on your computers, use tools from other services, and publish sites.',
  'Talk to your agent': 'Reach your agent from Discord, Telegram, or an MCP app such as Claude.',
  'Accounts and services': 'Sign in to other apps as your agent, and every command in the terminal.',
  Services: 'Speech to text, model calls, web search and page reading, on their own from your code.',
  Developers: 'Build on Languid: the API, approvals in your own app, and how it all works.',
}

const ARROW = icon('<path d="M5 12h14M14 7l5 5-5 5"/>')

export const OVERVIEW_STYLE = [
  '.ov-map{display:grid;grid-template-columns:1fr auto 1.1fr auto 1fr;align-items:center;gap:.75rem;margin:1.75rem 0 2.25rem}',
  '.ov-col{display:grid;gap:.5rem}',
  '.ov-head{margin:0 0 .15rem;font-size:.72rem;font-weight:500;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}',
  'article.docs .ov-map a.ov-node{display:flex;align-items:center;gap:.6rem;padding:.6rem .75rem;border:1px solid var(--line);border-radius:12px;color:var(--fg);text-decoration:none;font-size:.9rem;line-height:1.3;background:var(--bg)}',
  'article.docs .ov-map a.ov-node:hover{background:var(--tint)}',
  '.ov-node svg{width:18px;height:18px;flex:none;color:var(--muted)}',
  '.ov-node small{display:block;color:var(--muted);font-size:.78rem}',
  '.ov-agent{padding:1rem;border:1px solid var(--fg);border-radius:18px;display:grid;gap:.5rem}',
  '.ov-agent .ov-name{margin:0;font-family:Comfortaa,inherit;font-size:1.05rem;text-align:center}',
  '.ov-arrow{color:var(--faint)}.ov-arrow svg{width:22px;height:22px;display:block}',
  '.ov-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(16rem,1fr));gap:1rem;margin:1.25rem 0 2rem}',
  '.ov-card{padding:1.1rem 1.15rem 1rem;border:1px solid var(--line);border-radius:18px}',
  // The last card, alone on its row, spans it.
  '@media(min-width:68rem){.ov-cards{grid-template-columns:repeat(3,minmax(0,1fr))}.ov-card:last-child:nth-child(3n+1){grid-column:1/-1}}',
  '.ov-card h2{display:flex;align-items:center;gap:.55rem;margin:0 0 .4rem!important;font-size:1.02rem!important}',
  '.ov-card h2 svg{width:20px;height:20px;flex:none}',
  '.ov-card p{margin:0 0 .7rem;color:var(--muted);font-size:.88rem;line-height:1.5}',
  '.ov-card ul{display:flex;flex-wrap:wrap;gap:.35rem;margin:0;padding:0;list-style:none}',
  'article.docs .ov-card li{margin:0!important;padding:0!important;text-indent:0}article.docs .ov-card li::before{content:none!important}',
  'article.docs .ov-card h2 a{color:var(--fg);text-decoration:none}article.docs .ov-card h2 a:hover{text-decoration:underline}',
  'article.docs .ov-card li a{display:inline-flex;align-items:center;min-height:1.75rem;padding:0 .65rem;border:1px solid var(--line);border-radius:999px;font-size:.82rem;color:var(--fg);text-decoration:none}',
  'article.docs .ov-card li a:hover{background:var(--tint)}',
  '@media(max-width:760px){.ov-map{grid-template-columns:1fr;gap:.5rem}.ov-arrow{justify-self:center;transform:rotate(90deg)}}',
].join('')

interface Page { slug: string; title: string; section: string; description: string }

const href = (slug: string) => (slug ? `/docs/${slug}` : '/docs')

const node = (slug: string, iconSection: string, title: string, note: string) =>
  `<a class="ov-node" href="${href(slug)}">${ICONS[iconSection]}<span>${esc(title)}<small>${esc(note)}</small></span></a>`

/** The Overview's map and section cards, for the pages listed in the docs. */
export function overviewHtml(pages: Page[]): string {
  const map =
    `<div class="ov-map" role="group" aria-label="How Languid fits together">` +
    `<div class="ov-col"><p class="ov-head">Where you talk</p>` +
    node('quickstart', 'Get started', 'Browser and terminal', 'The chat on Languid, or pi') +
    node('discord', 'Talk to your agent', 'Discord and Telegram', 'DMs, servers and groups') +
    node('mcp', 'Developers', 'MCP apps', 'Claude, ChatGPT, Claude Code') +
    `</div><div class="ov-arrow">${ARROW}</div>` +
    `<div class="ov-agent"><p class="ov-name">Your agent</p>` +
    node('agents', 'Your agent', 'Memory', 'What they keep across threads') +
    node('models', 'Services', 'Model', 'What they think with') +
    node('machines', 'Get started', 'Machines', 'Work they do on their own') +
    `</div><div class="ov-arrow">${ARROW}</div>` +
    `<div class="ov-col"><p class="ov-head">Where your agent works</p>` +
    node('computers', 'Computers and tools', 'Your computers', 'Commands and files, with your OK') +
    node('tools', 'Accounts and services', 'Tools from other services', 'Linear, Notion, GitHub and more') +
    node('sites', 'Developers', 'Sites', 'Small websites your agent publishes') +
    `</div></div>`
  const sections = [...new Set(pages.filter((p) => p.slug).map((p) => p.section))]
  const cards =
    `<div class="ov-cards">` +
    sections
      .map((s) => {
        const list = pages.filter((p) => p.slug && p.section === s)
        return (
          `<section class="ov-card"><h2>${ICONS[s] ?? ''}<a href="${href(list[0].slug)}">${esc(s)}</a></h2>` +
          `<p>${esc(BLURBS[s] ?? '')}</p>` +
          `<ul>${list.map((p) => `<li><a href="${href(p.slug)}" title="${esc(p.description)}">${esc(p.title)}</a></li>`).join('')}</ul></section>`
        )
      })
      .join('') +
    `</div>`
  return map + cards
}
