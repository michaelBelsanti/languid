// The docs site: a page per Markdown file, each written for one reader, rendered into the docs
// shell with the site's pages down the left. Every page is also served as its Markdown
// (/docs/<slug>.md), and /llms.txt lists them all, so agents can read the docs as easily as people.

import { highlight } from './highlight.ts'
import fs from 'node:fs'
import { Marked, type Tokens } from 'marked'
import { TURN_MAP_HTML } from './docs-turn.ts'
import { MEMORY_MAP_HTML } from './docs-memory.ts'
import { referenceAt, referenceIndexMarkdown, referenceLexicon, referenceMethodMarkdown, referenceMethods, referenceSummary } from './docs-reference.ts'
import { copyButton } from './ui-kit.ts'
import { DOCS_JS_HREF, esc, installCommand, installCommandWindows, LOGO, loginCommand, page, type Page } from './web.ts'

const SOURCE = 'https://tangled.org/cameron.stream/languid'

export interface DocPage {
  /** The page's path under /docs; '' is /docs itself. */
  slug: string
  title: string
  /** Who reads it and what it gets them, in one line: the sidebar's tooltip and llms.txt's entry. */
  description: string
  section: string
  /** The Markdown, relative to the repo root. */
  file: string
  /** The docs tab it's under: Languid (absent), or Analytics. */
  tab?: 'analytics'
  /** Made from the code when asked for, in place of `file` (the method reference). */
  generate?: () => string
  /** A page outside the sidebar (one method's reference): the sidebar page it belongs under. */
  parent?: string
}

/** The docs products, at the top of the sidebar: each lists only its own pages under it. */
export const DOC_TABS: { tab: DocPage['tab']; title: string; href: string }[] = [
  { tab: undefined, title: 'Languid', href: '/docs' },
  { tab: 'analytics', title: 'Analytics', href: '/docs/analytics' },
]

export const DOC_PAGES: DocPage[] = [
  { slug: '', title: 'Overview', section: 'Get started', file: 'docs/site/index.md', description: 'What Languid is, and where to start for what you want to do.' },
  { slug: 'quickstart', title: 'Quick start', section: 'Get started', file: 'docs/site/quickstart.md', description: 'Sign up, make your first agent, and talk to them in your browser. Nothing to install.' },
  { slug: 'windows', title: 'Windows', section: 'Get started', file: 'docs/site/windows.md', description: 'Set up Languid on a Windows PC: make your account, install the CLI and tray, connect the computer, and use Languid MCP.' },
  { slug: 'desktop', title: 'Desktop app', section: 'Get started', file: 'docs/site/desktop.md', description: 'Download the experimental desktop app for Windows, Mac or Linux: threads, Home, the Inbox, memory and routines in a window of its own.' },
  { slug: 'android', title: 'Android', section: 'Get started', file: 'docs/site/android.md', description: 'Install Languid for Android: threads, the Inbox, notifications when an agent needs you, and sharing from other apps.' },
  { slug: 'agents', title: 'Agents and memory', section: 'Your agent', file: 'docs/site/agents.md', description: 'What an agent is: threads, memory files, pinning, and instructions.' },
  { slug: 'models', title: 'Models', section: 'Your agent', file: 'docs/site/models.md', description: "Choose an agent's model: Languid's hosted models on your credit, or your own ChatGPT or Grok plan, Anthropic key or OpenRouter account." },
  { slug: 'routines', title: 'Routines', section: 'Your agent', file: 'docs/site/routines.md', description: 'Your agent wakes up on its own: at a time you pick or when something changes, with a message to work on. Asking your agent to set one up.' },
  { slug: 'evals', title: 'Evals', section: 'Your agent', file: 'docs/site/evals.md', description: 'Save what good looks like from a conversation, and check your agent against it before you change anything.' },
  { slug: 'notifications', title: 'Notifications', section: 'Your agent', file: 'docs/site/notifications.md', description: 'Let your agents reach you on Discord, Telegram, by email or in your browser, from a chat or a routine.' },
  { slug: 'import', title: 'Import conversations', section: 'Your agent', file: 'docs/site/import.md', description: 'Bring your conversations from ChatGPT, Claude Code, Codex, OpenCode, pi and other agent tools into your agent\'s history.' },
  { slug: 'computers', title: 'Computers', section: 'Computers and tools', file: 'docs/site/computers.md', description: 'Let your agents read files and run commands on your computers, and choose what they may do without asking.' },
  { slug: 'claude-code', title: 'Claude Code', section: 'Computers and tools', file: 'docs/site/claude-code.md', description: 'A Claude plan can\'t be your agent\'s model. Your agent runs Claude Code on your computer, on your plan.' },
  { slug: 'antigravity', title: 'Antigravity', section: 'Computers and tools', file: 'docs/site/antigravity.md', description: 'An Antigravity plan can\'t be your agent\'s model. Your agent runs Google\'s agy CLI on your computer, on your plan.' },
  { slug: 'tools', title: 'MCP tools', section: 'Computers and tools', file: 'docs/site/tools.md', description: 'Give your agent tools from other services and from your own computer through MCP, and choose which ones ask first.' },
  { slug: 'git', title: 'Git with knotless', section: 'Computers and tools', file: 'docs/site/git.md', description: 'Let your agent keep git repositories on knotless in their own account: commits, pull requests, issues, private repositories and gists.' },
  { slug: 'tangled', title: 'Tangled', section: 'Computers and tools', file: 'docs/site/tangled.md', description: 'Wake your agent when someone mentions them on Tangled, or when something new happens in a repository they watch.' },
  { slug: 'tiles', title: 'Tiles', section: 'Computers and tools', file: 'docs/site/tiles.md', description: 'Let your agent answer with a small app that runs in the chat.' },
  { slug: 'sites', title: 'Sites', section: 'Computers and tools', file: 'docs/site/sites.md', description: 'Let your agent publish a small static website.' },
  { slug: 'terminal', title: 'Terminal', section: 'Talk to your agent', file: 'docs/site/terminal.md', description: 'Talk to your agent in a terminal with the languid command: install it, open a chat, approve actions, and send messages from scripts.' },
  { slug: 'discord', title: 'Discord', section: 'Talk to your agent', file: 'docs/site/discord.md', description: 'Give your agent a Discord bot and chat there.' },
  { slug: 'telegram', title: 'Telegram', section: 'Talk to your agent', file: 'docs/site/telegram.md', description: 'Talk to your agents on Telegram, through Languid\'s bot or a bot of their own.' },
  { slug: 'groups', title: 'Groups', section: 'Talk to your agent', file: 'docs/site/groups.md', description: 'Add your agent to an Atmosphere group: what your agent reads there and when, threads and cards, approvals, credit, and leaving.' },
  { slug: 'direct-messages', title: 'Direct messages', section: 'Talk to your agent', file: 'docs/site/direct-messages.md', description: 'Let other accounts send your agent direct messages, choose who can message your agent and whose messages wake your agent, and let your agent send them too.' },
  { slug: 'colibri', title: 'Colibri', section: 'Talk to your agent', file: 'docs/site/colibri.md', description: 'Add your agent to a Colibri Space: join from an invite link, read and post in channels, approvals, and leaving.' },
  { slug: 'acp', title: 'Agent Client Protocol', section: 'Talk to your agent', file: 'docs/site/acp.md', description: 'Use your agent from any app that speaks the Agent Client Protocol: editors such as Zed and JetBrains, terminal and phone apps, and other agents.' },
  { slug: 'mcp', title: 'Languid MCP', section: 'Talk to your agent', file: 'docs/site/mcp.md', description: "Use your agents from any MCP client, such as Claude, ChatGPT, Claude Code or your own scripts." },
  { slug: 'app-passwords', title: 'App passwords', section: 'Accounts and services', file: 'docs/site/app-passwords.md', description: 'Create an app password to sign in as your agent in another app.' },
  { slug: 'join-delvetown', title: 'Join Delvetown', section: 'Accounts and services', file: 'docs/site/join-delvetown.md', description: 'Redeem a Delvetown invite with your existing Languid agent.' },
  { slug: 'commands', title: 'Commands', section: 'Accounts and services', file: 'docs/site/commands.md', description: 'Every languid command an owner uses, and what it does.' },
  { slug: 'api', title: 'All services', section: 'Services', file: 'docs/site/api.md', description: "Languid's services you can call directly from your code: how to sign in, pay and read errors." },
  { slug: 'speech-to-text', title: 'Speech to text', section: 'Services', file: 'docs/site/speech-to-text.md', description: 'Send a recording and get back the words spoken in it.' },
  { slug: 'model-api', title: 'Run a model', section: 'Services', file: 'docs/site/model-api.md', description: 'Send a prompt to an open model and get its answer, right away or later for less.' },
  { slug: 'web-search-api', title: 'Search the web', section: 'Services', file: 'docs/site/web-search-api.md', description: 'Get web search results from your own code, on your own search key.' },
  { slug: 'read-a-page', title: 'Read a page', section: 'Services', file: 'docs/site/read-a-page.md', description: 'Get any public web page as plain text from your own code.' },
  { slug: 'fleet', title: 'Run 50 agents on 50 models', section: 'Guides', file: 'docs/site/fleet.md', description: 'Make many agents at once from one file, each on its own model, on your own PDS: OpenRouter, routines that wake them, Delvetown, and a daily credit cap per agent that the agents never see.' },
  { slug: 'claude-code-handoff', title: 'Hand off long jobs from Claude Code', section: 'Guides', file: 'docs/site/claude-code-handoff.md', description: 'Connect Claude Code to your agent so slow work goes to your agent while Claude Code keeps working, and let your agent run Claude Code.' },
  { slug: 'developer-api', title: 'Developer API', section: 'Developers', file: 'docs/site/developer-api.md', description: 'Send messages to an agent, follow runs, and answer approvals from your own code.' },
  { slug: 'errors', title: 'Errors', section: 'Developers', file: 'docs/site/errors.md', description: 'Every error the Developer API and Services answer with, what it means and what to do.' },
  { slug: 'reference', title: 'Method reference', section: 'Developers', file: 'lexicons', generate: referenceIndexMarkdown, description: "Every API method with a published schema: parameters, answer, errors and a curl example, made from Languid's lexicons." },
  { slug: 'approvals', title: 'Approvals for apps', section: 'Developers', file: 'docs/site/approvals.md', description: "Run your agents from your own app, and answer the calls they ask you about." },
  { slug: 'how-it-works', title: 'How it works', section: 'Developers', file: 'docs/site/how-it-works.md', description: 'How Languid keeps agents on atproto: accounts, Spaces, records and the service.' },
  { slug: 'compare', title: 'How Languid compares', section: 'Developers', file: 'docs/site/compare.md', description: 'What atproto gives Languid agents (their own account, apps they use as themselves, data in a published format), and Languid next to Grok Bot, Letta, OpenClaw and Hermes Agent.' },
  { slug: 'turn', title: 'A turn, step by step', section: 'Developers', file: 'docs/site/turn.md', description: 'What happens between Send and the answer: which machine does each part, what is written where, and what has to stay running.' },
  { slug: 'records', title: 'Records', section: 'Developers', file: 'docs/site/records.md', description: "The ai.languid.* records that hold an agent's state, and where each one lives." },
  { slug: 'trajectories', title: 'Export trajectories (ATIF)', section: 'Developers', file: 'docs/site/trajectories.md', description: "Download your agent's threads as ATIF trajectories for Harbor and training tools: each step's prompt, tools, answers, results, cost and who allowed each action." },
  { slug: 'evals-format', title: 'Evals for developers', section: 'Developers', file: 'docs/evals.md', description: 'How evals work underneath: the case format, graders, runs, the gate, and every trial kept as training data.' },
  { slug: 'self-host', title: 'Self-host', section: 'Developers', file: 'docs/self-hosting.md', description: 'Run Languid on your own computer or server, against a PDS you already run.' },
  { slug: 'self-host-fly', title: 'Host on Fly.io', section: 'Developers', file: 'docs/hosting.md', description: 'The setup languid.ai runs: the PDS, the service and runners on Fly.io, with Tailscale.' },
  { slug: 'server-commands', title: 'Server commands', section: 'Developers', file: 'docs/site/server-commands.md', description: 'The languid commands for running a Languid server: setup, owner invites, feedback, agents\' data, evals and repairs.' },
  { slug: 'analytics', title: 'Overview', section: 'Languid Analytics', tab: 'analytics', file: 'docs/site/analytics.md', description: 'Count what people do in your own app or site, with a PostHog-style API and your events in a private space you own.' },
  { slug: 'analytics-quickstart', title: 'Quick start', section: 'Languid Analytics', tab: 'analytics', file: 'docs/site/analytics-quickstart.md', description: 'Make a project, paste the snippet, and see your first event in five minutes.' },
  { slug: 'analytics-project', title: 'Your project page', section: 'Languid Analytics', tab: 'analytics', file: 'docs/site/analytics-project.md', description: 'Inspect incoming events, read daily counts and funnels, ask your agent about your numbers, and manage a project.' },
  { slug: 'analytics-events', title: 'Define events', section: 'Languid Analytics', tab: 'analytics', file: 'docs/site/analytics-events.md', description: 'Choose the events and properties a project saves, and what happens to events you haven\'t defined.' },
  { slug: 'analytics-privacy', title: 'Privacy and consent', section: 'Languid Analytics', tab: 'analytics', file: 'docs/site/analytics-privacy.md', description: 'Ask people for consent, what Languid saves about them, where it lives, and how to tell your users.' },
  { slug: 'analytics/examples', title: 'Example apps', section: 'Languid Analytics', tab: 'analytics', file: 'docs/site/analytics-examples.md', description: 'Three small apps to copy: a web page with a consent banner, a Bluesky feed generator, and a dashboard that reads counts and a funnel.' },
  { slug: 'analytics-posthog', title: 'Coming from PostHog', section: 'Languid Analytics', tab: 'analytics', file: 'docs/site/analytics-posthog.md', description: 'Move from PostHog: what stays the same, what to change, and what Languid doesn\'t do.' },
  { slug: 'analytics-js', title: 'JavaScript (web)', section: 'Analytics reference', tab: 'analytics', file: 'docs/site/analytics-js.md', description: 'The browser script: init options and every method.' },
  { slug: 'analytics-node', title: 'Node.js', section: 'Analytics reference', tab: 'analytics', file: 'docs/site/analytics-node.md', description: 'Send events from a server with the one-file Node.js client.' },
  { slug: 'analytics-api', title: 'HTTP API', section: 'Analytics reference', tab: 'analytics', file: 'docs/site/analytics-api.md', description: 'Send events, read counts and funnels, and define events over HTTP.' },
]

const href = (p: DocPage) => (p.slug ? `/docs/${p.slug}` : '/docs')
const mdHref = (p: DocPage) => `/docs/${p.slug || 'index'}.md`

const methodDocs = new Map<string, DocPage>()
/** One method's reference page, under Method reference in the sidebar. */
export function referenceDoc(nsid: string): DocPage {
  let d = methodDocs.get(nsid)
  if (!d) {
    methodDocs.set(nsid, (d = { slug: `reference/${nsid}`, title: nsid, section: 'Method reference', file: `lexicons/${nsid}.json`, parent: 'reference', generate: () => referenceMethodMarkdown(nsid), description: `The ${nsid} method: parameters, answer, errors and a curl example, from its lexicon.` }))
  }
  return d
}

/** Every method's reference page, in NSID order. */
export const referenceDocs = (): DocPage[] => referenceMethods().map(referenceDoc)

/** A method reference address: its page, its Markdown, or its raw lexicon (`json`). */
export function referenceDocAt(pathname: string): { doc: DocPage; as: 'page' | 'md' | 'json'; lexicon?: string } | undefined {
  const r = referenceAt(pathname)
  return r && { doc: referenceDoc(r.nsid), as: r.as, ...(r.as === 'json' ? { lexicon: referenceLexicon(r.nsid) } : {}) }
}

/** The page at a path under /docs (`/docs`, `/docs/computers`), and whether it asks for the Markdown. */
/** Docs pages that moved: old slug → new (Machines became Wake-ups on 2026-12-01, and Wake-ups became Routines on 2026-12-02; Editors became ACP on 2026-12-04; analytics-examples became analytics/examples on 2026-12-09; Standards became Evals on 2026-12-10; import-letta joined import on 2026-12-11). /docs/<old> redirects, its .md and card too. */
export const DOC_REDIRECTS: Record<string, string> = { machines: 'routines', wakeups: 'routines', editors: 'acp', 'analytics-examples': 'analytics/examples', standards: 'evals', 'import-letta': 'import' }

/** Where an old docs address now lives (`/docs/machines` → `/docs/routines`), keeping .md, .png and the rest. */
export function docRedirect(pathname: string): string | undefined {
  // The Overview's Markdown, at its address plus .md like every other page.
  if (pathname === '/docs.md') return '/docs/index.md'
  const m = /^\/docs\/([a-z-]+(?:\/[a-z-]+)?)((?:\.md|\.png)?\/?)$/.exec(pathname)
  const to = m && Object.hasOwn(DOC_REDIRECTS, m[1]) ? DOC_REDIRECTS[m[1]] : undefined
  return to && `/docs/${to}${m![2].replace(/\/$/, '')}`
}

export function docAt(pathname: string): { doc: DocPage; markdown: boolean } | undefined {
  const m = /^\/docs(?:\/([a-z-]+?(?:\/[a-z-]+?)?))?(\.md)?\/?$/.exec(pathname)
  if (!m) return undefined
  const slug = m[1] === 'index' ? '' : (m[1] ?? '')
  if (m[2] && !m[1]) return undefined
  const doc = DOC_PAGES.find((p) => p.slug === slug)
  return doc && { doc, markdown: !!m[2] }
}

/** The docs page whose link card is at a path (`/docs/routines.png`, `/docs/index.png` for /docs). */
export function docCardAt(pathname: string): DocPage | undefined {
  const m = /^\/docs\/([a-z-]+(?:\/[a-z-]+)?)\.png$/.exec(pathname)
  if (!m) return undefined
  const slug = m[1] === 'index' ? '' : m[1]
  return DOC_PAGES.find((p) => p.slug === slug)
}

// `?v=` changes when the card's look does, so Bluesky and others fetch it again instead of reusing a cached one.
const parentOf = (p: DocPage) => (p.parent !== undefined ? DOC_PAGES.find((d) => d.slug === p.parent) : undefined)
const cardHref = (p: DocPage): string => (parentOf(p) ? cardHref(parentOf(p)!) : `/docs/${p.slug || 'index'}.png?v=fit`)
const cardTitle = (p: DocPage) => (p.slug ? p.title : 'Languid docs')
const cardSection = (p: DocPage) => (p.slug ? p.section : 'Docs')

/** A page's link card, as PNG. */
export async function docCard(doc: DocPage, origin: string): Promise<Buffer> {
  // resvg's loader asks process.report whether libc is musl; on the host that report lists the network
  // interfaces and blocked the event loop for 0.3-1s (stall profiles, 2026-11-28 to 30). It needs only the header.
  if (process.report) (process.report as { excludeNetwork?: boolean }).excludeNetwork = true
  const { cardPng } = await import('./og-image.ts')
  return cardPng({ title: cardTitle(doc), section: cardSection(doc), address: `${new URL(origin).host}${href(doc)}` })
}

const sources = new Map<string, string>()
const read = (file: string) => {
  let s = sources.get(file)
  if (s === undefined) sources.set(file, (s = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')))
  return s
}

/**
 * A page's Markdown, with this service's own commands filled in, and links between files turned
 * into links that work wherever it's read: other docs pages by their path, repo files on Tangled.
 */
export function docMarkdown(doc: DocPage, origin: string): string {
  const fileDir = doc.generate ? 'docs/site/' : doc.file.slice(0, doc.file.lastIndexOf('/') + 1)
  return (doc.generate ? doc.generate() : read(doc.file))
    .replaceAll('@INSTALL_WINDOWS@', installCommandWindows(origin) ?? `irm ${origin}/install.ps1 | iex`)
    .replaceAll('@INSTALL@', installCommand(origin) ?? `curl -fsSL ${origin}/install | sh`)
    .replaceAll('@LOGIN@', loginCommand(origin))
    .replaceAll('@SERVICE@', origin)
    .replace(/\]\((?!https?:|\/|#|mailto:)([^)\s]+)\)/g, (_, target: string) => {
      const [path, hash] = target.split('#')
      const file = new URL(path, `file:///${fileDir}`).pathname.slice(1)
      const page = DOC_PAGES.find((p) => p.file === file)
      const to = page ? href(page) : `${SOURCE}/blob/main/${file}`
      return `](${to}${hash ? `#${hash}` : ''})`
    })
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>|&[a-z#0-9]+;/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

function safeHref(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return trimmed
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) return trimmed
  if (trimmed.startsWith('#')) return trimmed
  return undefined
}

/** The Markdown as HTML for the docs shell: ids on headings, copy buttons on every code block, highlighted code. */
export function renderDoc(md: string): { html: string; title: string; headings: { id: string; text: string }[]; subheads: { id: string; text: string }[]; commands: string[] } {
  let title = ''
  const headings: { id: string; text: string }[] = []
  const subheads: { id: string; text: string }[] = []
  const commands: string[] = []
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }: Tokens.Heading) {
        const text = this.parser.parseInline(tokens)
        if (depth === 1) {
          title ||= text.replace(/<[^>]+>/g, '')
          return `<h1>${text}</h1>`
        }
        const id = slugify(text)
        if (depth === 2) headings.push({ id, text: text.replace(/<[^>]+>/g, '') }) // already escaped by parseInline
        else if (depth === 3) subheads.push({ id, text: text.replace(/<[^>]+>/g, '') })
        return `<h${depth} id="${id}">${text}</h${depth}>`
      },
      code({ text, lang }: Tokens.Code) {
        for (const line of text.split('\n')) if (/^languid\s/.test(line.trim())) commands.push(line.trim())
        // One shell command: a faint prompt before it (CSS, so Copy leaves it out), the command name in ink.
        if ((lang === 'sh' || lang === 'bash' || lang === 'powershell') && !text.includes('\n') && !text.includes('#'))
          return `<div class="cmd${lang === 'powershell' ? '' : ' sh'}"><pre><code>${highlight(text, lang)}</code></pre>${copyButton({ label: 'Copy command' })}</div>`
        // Every other block: highlighted, with a Copy button in its corner (docs.js reveals it).
        return `<div class="code-block"><pre><code>${highlight(text, lang)}</code></pre>${copyButton({ label: 'Copy code' })}</div>`
      },
      table(token: Tokens.Table) {
        const cell = (c: Tokens.TableCell, tag: string) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`
        // How a row folds on a phone (web.ts): "ref" (three columns, a short last one) puts the first and
        // last cells on one line and the middle under them; "kv" (two columns, a short first one) keeps
        // both side by side. Anything else stacks its cells.
        const short = (col: number, max: number) => token.rows.every((r) => (r[col]?.text ?? '').length <= max)
        const fold = token.header.length === 3 && short(2, 28) ? ' ref' : token.header.length === 2 && short(0, 16) ? ' kv' : ''
        const wrap = token.rows.some((r) => (r[0]?.text ?? '').length > 32) ? ' wrap1' : ''
        return (
          `<div class="tbl${fold}${wrap}"><table><thead><tr>${token.header.map((c) => cell(c, 'th')).join('')}</tr></thead>` +
          `<tbody>${token.rows.map((r) => `<tr>${r.map((c) => cell(c, 'td')).join('')}</tr>`).join('')}</tbody></table></div>`
        )
      },
      blockquote({ tokens }: Tokens.Blockquote) {
        return `<div class="note">${this.parser.parse(tokens)}</div>`
      },
      html({ text }: Tokens.HTML | Tokens.Tag) {
        // Pictures drawn in code, where the Markdown marks them; all other raw HTML is escaped.
        if (text.trim() === '<!-- turn-map -->') return TURN_MAP_HTML
        if (text.trim() === '<!-- memory-map -->') return MEMORY_MAP_HTML
        return esc(text)
      },
      link({ href, title, tokens }: Tokens.Link) {
        const label = this.parser.parseInline(tokens)
        const safe = safeHref(href)
        if (!safe) return label
        const titleAttr = title ? ` title="${esc(title)}"` : ''
        return `<a href="${esc(safe)}"${titleAttr}>${label}</a>`
      },
      image({ href, title, text }: Tokens.Image) {
        const safe = safeHref(href)
        if (!safe) return esc(text)
        const titleAttr = title ? ` title="${esc(title)}"` : ''
        return `<img src="${esc(safe)}" alt="${esc(text)}"${titleAttr}>`
      },
    },
  })
  const html = marked.parse(md, { async: false }) as string
  return { html, title, headings, subheads, commands }
}

const rendered = new Map<string, ReturnType<typeof renderDoc>>()
const renderedDoc = (doc: DocPage, origin: string) => {
  const key = `${doc.slug}\n${origin}`
  let r = rendered.get(key)
  if (!r) rendered.set(key, (r = renderDoc(docMarkdown(doc, origin))))
  return r
}

/** The docs' top bar: into the app when signed in, else Sign in (and Create an account where anyone may sign up). */
export function docsNav(who: { signedIn: boolean; openSignup?: boolean }): string {
  if (who.signedIn) return '<a href="/">Open app</a>'
  return '<a href="/#sign-in">Sign in</a>' + (who.openSignup ? '<a href="/signup">Create an account</a>' : '')
}

const icon = (d: string, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON_SEARCH = icon('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>', 16)
const ICON_MENU = icon('<path d="M5 7h14M5 12h14M5 17h9"/>', 20)
const ICON_CHEVRON = icon('<path d="M7 10l5 5 5-5"/>', 14)

/** The pages next to a page, in its tab's sidebar order: the foot's Previous and Next. */
export function docNeighbours(doc: DocPage): { prev?: DocPage; next?: DocPage } {
  // A method's page goes back to the reference, and on to the next method.
  if (doc.parent !== undefined) {
    const methods = referenceDocs()
    return { prev: parentOf(doc), next: methods[methods.indexOf(doc) + 1] }
  }
  const pages = DOC_PAGES.filter((p) => p.tab === doc.tab)
  const i = pages.indexOf(doc)
  return { prev: pages[i - 1], next: pages[i + 1] }
}

/**
 * A docs page: one bar across the top (the mark over the sidebar, search, Markdown and the way
 * into the app), the products and then the current product's pages down the left, the page, and
 * its sections down the right. On a phone the products and pages fold into a sheet behind the
 * menu button, and the sections fold into a row under the bar.
 */
export function docsPage(doc: DocPage, origin: string, who: { signedIn: boolean; openSignup?: boolean } = { signedIn: false }): Page {
  const r = renderedDoc(doc, origin)
  const pages = DOC_PAGES.filter((p) => p.tab === doc.tab)
  const sections = [...new Set(pages.map((p) => p.section))]
  const prods = `<nav class="docs-prods" aria-label="Products">${DOC_TABS.map((t) => `<a href="${t.href}"${t.tab === doc.tab ? ' aria-current="page"' : ''}>${esc(t.title)}</a>`).join('')}</nav>`
  const tree =
    `<nav class="docs-tree" aria-label="Docs pages">` +
    sections
      .map(
        (s) =>
          `<p class="docs-label">${esc(s)}</p>` +
          pages
            .filter((p) => p.section === s)
            .map((p) => `<a href="${href(p)}" title="${esc(p.description)}"${p === doc || p.slug === doc.parent ? ' aria-current="page"' : ''}>${esc(p.title)}</a>`)
            .join(''),
      )
      .join('') +
    `</nav>`
  const nav = docsNav(who)
  const path = href(doc)
  const { prev, next } = docNeighbours(doc)
  // One heading is the whole page: nothing to jump to.
  const toc = r.headings.length > 1 ? r.headings.map((h) => `<a href="#${h.id}" data-toc>${h.text}</a>`).join('') : ''
  const header =
    `<input type="checkbox" id="docs-nav" class="nav-state" aria-hidden="true" tabindex="-1">` +
    `<header class="docs-top">` +
    `<label for="docs-nav" class="docs-menu" role="button" tabindex="0" aria-label="Docs pages" aria-controls="docs-panel" aria-expanded="false">${ICON_MENU}</label>` +
    `<a class="docs-brand" href="/docs" aria-label="Languid docs">${LOGO}<span class="wm">Languid</span><span class="sep" aria-hidden="true">/</span><span class="path">docs</span></a>` +
    `<div class="docs-acts">` +
    `<button type="button" class="docs-search" aria-label="Search the docs" aria-keyshortcuts="Meta+K Control+K /" hidden>${ICON_SEARCH}<span class="l">Search</span><kbd>⌘K</kbd></button>` +
    `<a class="docs-md" href="${mdHref(doc)}">Markdown</a>` +
    `<nav class="docs-nav" aria-label="Account">${nav}</nav>` +
    `</div></header>`
  return page(
    200,
    doc.slug ? `${doc.title} · Languid docs` : 'Languid docs',
    `<aside class="docs-panel" id="docs-panel" aria-label="Docs">${prods}${tree}` +
      `<p class="docs-panel-foot"><a href="${mdHref(doc)}">Markdown</a>${nav}</p></aside>` +
      `<label for="docs-nav" class="docs-scrim" aria-hidden="true"></label>` +
      (toc ? `<details class="docs-otp"><summary><span class="l">On this page</span><span class="cur">${r.headings[0].text}</span>${ICON_CHEVRON}</summary><nav aria-label="On this page">${toc}</nav></details>` : '') +
      `<div class="docs-wrap"><article class="docs"><p class="docs-kicker">${esc(doc.section)}</p>${r.html}` +
      `<nav class="docs-foot" aria-label="Previous and next">` +
      (prev ? `<a class="prev" href="${href(prev)}" rel="prev">${esc(prev.title)}</a>` : '<span></span>') +
      (next ? `<a class="next" href="${href(next)}" rel="next">Next: ${esc(next.title)}</a>` : '<span></span>') +
      `</nav></article>` +
      // The rail's column stays when there is no list, so the article starts at the same place on every page.
      (toc ? `<aside class="docs-rail" aria-label="On this page"><p class="docs-label">On this page</p><nav>${toc}</nav></aside>` : '<div class="docs-rail" aria-hidden="true"></div>') +
      `</div>` +
      `<dialog class="docs-find" aria-label="Search the docs"><form method="dialog" class="q">${ICON_SEARCH}` +
      `<input type="search" placeholder="Search the docs" aria-label="Search the docs" role="combobox" aria-expanded="true" aria-controls="docs-find-list" aria-autocomplete="list" autocomplete="off" autocapitalize="none" spellcheck="false">` +
      `<button class="x" value="close" aria-label="Close"><span class="k">Esc</span><span class="c">Close</span></button></form>` +
      `<ul class="list" id="docs-find-list" role="listbox" aria-label="Results"></ul></dialog>` +
      `<script src="${DOCS_JS_HREF}" defer></script>`,
    {
      path,
      header,
      script: true,
      bodyClass: 'docs',
      share: { title: doc.slug ? `${doc.title} · Languid docs` : 'Languid docs', description: doc.description, url: `${origin}${path}`, image: `${origin}${cardHref(doc)}`, imageAlt: `${cardTitle(doc)}: ${doc.description}` },
      markdown: mdHref(doc),
      headers: { link: [`<${mdHref(doc)}>; rel="alternate"; type="text/markdown"`, LLMS_LINKS].join(', '), 'x-llms-txt': '/llms.txt' },
    },
  )
}

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

/** What the docs' search (⌘K) looks through: every page, its headings, and the languid commands on it. */
export interface DocsSearchIndex {
  pages: { title: string; section: string; href: string }[]
  sections: { title: string; page: string; href: string }[]
  commands: { command: string; page: string; href: string }[]
}

const searchIndexes = new Map<string, string>()
/** /docs/search.json, made once per origin (the commands name it). */
export function docsSearchJson(origin: string): string {
  let json = searchIndexes.get(origin)
  if (json) return json
  const index: DocsSearchIndex = { pages: [], sections: [], commands: [] }
  const seen = new Set<string>()
  for (const p of DOC_PAGES) {
    const r = renderedDoc(p, origin)
    index.pages.push({ title: p.title, section: p.section, href: href(p) })
    for (const h of [...r.headings, ...r.subheads]) index.sections.push({ title: unescape(h.text), page: p.title, href: `${href(p)}#${h.id}` })
    for (const c of r.commands) {
      if (seen.has(c)) continue
      seen.add(c)
      index.commands.push({ command: c, page: p.title, href: href(p) })
    }
  }
  for (const d of referenceDocs()) index.sections.push({ title: d.title, page: 'Method reference', href: href(d) })
  searchIndexes.set(origin, (json = JSON.stringify(index)))
  return json
}

/** /sitemap.xml: the front page and every docs page. */
export function sitemapXml(origin: string): string {
  const urls = ['/', ...DOC_PAGES.map(href), ...referenceDocs().map(href)]
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `  <url><loc>${esc(origin + u)}</loc></url>\n`).join('') + '</urlset>\n'
}

/** /robots.txt: the public pages are open to crawlers; signed-in pages and the APIs aren't worth their time. */
export function robotsTxt(origin: string): string {
  return ['User-agent: *', 'Allow: /', ...['/agents/', '/settings', '/oauth/', '/xrpc/', '/mcp', '/admin'].map((p) => `Disallow: ${p}`), '', `Sitemap: ${origin}/sitemap.xml`, ''].join('\n')
}

/** /llms.txt: what Languid is and every docs page, as Markdown links an agent can follow. */
export function llmsTxt(origin: string): string {
  const sections = [...new Set(DOC_PAGES.map((p) => p.section))]
  return (
    `# Languid\n\n` +
    `> Languid runs AI agents that work for you in the background. Each agent has a name, a memory and a model you choose. Languid stores their threads and memory in your own account. Agents keep working on Languid's servers after you close the browser.\n\n` +
    `Every docs page is Markdown at the address below. ${origin}/llms-docs.txt is every page in one file, and ${origin}/llms-full.txt adds the method reference. Source: ${SOURCE}\n\n` +
    sections
      .map((s) => `## ${s}\n\n${DOC_PAGES.filter((p) => p.section === s).map((p) => `- [${p.title}](${origin}${mdHref(p)}): ${p.description}`).join('\n')}\n`)
      .join('\n') +
    `\n## Method reference\n\n${referenceDocs().map((p) => `- [${p.title}](${origin}${mdHref(p)}): ${referenceSummary(p.title)}`).join('\n')}\n`
  )
}

/** /llms-full.txt: every docs page's Markdown in sidebar order, then every method's reference, in one file. */
export function llmsFullTxt(origin: string, reference = true): string {
  const one = (p: DocPage) => `<page title="${p.title}" url="${origin}${href(p)}">\n${p.description}\n\n${docMarkdown(p, origin).trim()}\n</page>\n`
  const what = reference ? `Every page of ${origin}/docs, then the method reference. ${origin}/llms-docs.txt is the same without the reference.` : `Every page of ${origin}/docs. ${origin}/llms-full.txt adds the method reference.`
  return `# Languid docs, in full\n\n${what} The list of pages is ${origin}/llms.txt.\n\n` + [...DOC_PAGES, ...(reference ? referenceDocs() : [])].map(one).join('\n')
}

/** The HTTP Link header's pointers to the docs for agents, on every docs page. */
export const LLMS_LINKS = '</llms.txt>; rel="llms-txt", </llms-full.txt>; rel="llms-full-txt", </llms-docs.txt>; rel="llms-docs-txt"'

