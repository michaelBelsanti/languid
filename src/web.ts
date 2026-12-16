// Shared navigation rail, switcher, page shell, and re-exports across web modules.

import { groupsEnabled } from './groups.ts'
import { SETUP_STEP_LABEL, type SetupStep } from './home-page.ts'
import {
  APP_AGENT,
  APP_GEAR,
  APP_LIST,
  APP_RAIL,
  DESCRIPTION,
  FAVICON_HREF,
  ICON_CARET,
  ICON_EXTERNAL,
  ICON_FEEDBACK,
  LOGO,
  NAV,
  NAV_CHECK,
  NAV_CLOSE,
  NAV_DOCS,
  NAV_ACCOUNT,
  NAV_LABELS,
  NAV_GEAR,
  NAV_HOME,
  NAV_MENU,
  NAV_OUT,
  NAV_PLUS,
  NAV_SOURCE,
  NEW_TAB,
  PRELOAD,
  RAIL_MEMORY,
  RAIL_ROUTINES,
  RAIL_THREADS,
  RAIL_TRAINING,
  RAIL_EVALS,
  RAIL_ANALYTICS,
  RAIL_BLUESKY,
  SETTINGS_NAV,
  SOURCE_URL,
  STYLE_LINK,
  agentBase,
  esc,
  feedbackHref,
  headers,
  ICON_GROUP,
  ICON_INBOX,
  ICON_SEARCH,
  MSGR_RING,
  initialOf,
  isSettingsPath,
  agentSelfLabel,
  agentTabOf,
  type Page,
  type RailView,
} from './web-assets.ts'
import { FORMS_JS_HREF, NAV_JS_HREF } from './web-scripts.ts'
import { ago } from './chat-page.ts'
import type { AgentState } from './web-assets.ts'

export {
  AGENT_COOKIE,
  AGENT_HEAD,
  AGENT_ONLY_OUTPUT,
  AGENT_TABS,
  APP_AGENT,
  APP_GEAR,
  APP_LIST,
  APP_ICON,
  APP_RAIL,
  COLOR_SCHEME_HINT,
  COPY_INNER,
  DISPLAY,
  FAVICON,
  FONT_FILES,
  ICON_ARCHIVE,
  ICON_FEEDBACK,
  ICON_GROUP,
  ICON_INBOX,
  ICON_SPIN,
  ICON_WRENCH,
  INTER,
  INTER_HREF,
  LOGO,
  SEG_CSS,
  SETTINGS_NAV,
  SETTINGS_PATHS,
  SNAIL_MARK,
  SOURCE_URL,
  STYLE_CSS,
  STYLE_HREF,
  TOOL_LABEL,
  VERDICT_ICONS,
  agentAskLabel,
  agentBase,
  agentSelfLabel,
  agentState,
  agentTabOf,
  appManifest,
  esc,
  feedbackHref,
  isOwnAccountAgent,
  isSettingsPath,
  sentence,
  setAgentHandles,
  rowMark,
  shellGlyph,
  styleHref,
  toast,
  workingLabel,
  type AgentState,
  type AgentTab,
  type Page,
  type RailView,
} from './web-assets.ts'
import { SITE_JS_HREF } from './site-traffic.ts'
export {
  CHAT_JS,
  CHAT_JS_HREF,
  DOCS_JS,
  DOCS_JS_HREF,
  FORMS_JS,
  FORMS_JS_HREF,
  NAV_JS,
  NAV_JS_HREF,
  WELCOME_JS,
  WELCOME_JS_HREF,
} from './web-scripts.ts'
export {
  COMMUNITY_LINKS,
  FIRST_JOBS,
  FIRST_TASK_MAX,
  INVITES_FROM,
  accountChoices,
  accountHost,
  accountPage,
  agentAccountPage,
  firstJobFromText,
  firstJobPrompt,
  flowPage,
  handleFromName,
  handleShapeOk,
  installCommand,
  installCommandWindows,
  installScript,
  isAgentHome,
  isFirstJob,
  landingPage,
  loginCommand,
  newAgentPage,
  noSpacesPage,
  notFoundPage,
  notInvitedPage,
  plainPageHeaders,
  riskNotice,
  setHandleExample,
  signupDonePage,
  signupGonePage,
  signupPage,
  spaceRequestPage,
  suggestedAgentBase,
  suggestedAgentName,
  terminalConfirmPage,
  terminalDonePage,
  terminalHandlePage,
  toPds,
  wakingEnd,
  wakingHeaders,
  wakingStart,
  welcomeHead,
  welcomePage,
  type AgentHome,
  type CreditConnecting,
  type FirstJob,
} from './onboarding-page.ts'
export {
  ago,
  approvalHtml,
  argsHtml,
  callChange,
  callDetail,
  callIntention,
  callSummary,
  changeHtml,
  channelPostHtml,
  chatPage,
  clipUrls,
  diffText,
  failReason,
  feedbackHtml,
  lowerFirst,
  mcpSub,
  modelMenuRest,
  modelPickerHtml,
  plainCaseName,
  repeatedFailures,
  runEndHtml,
  scopeQuestionHtml,
  scriptMethods,
  sentHtml,
  sentPlace,
  taskResultHtml,
  taskThread,
  xrpcQuestionHtml,
  type ChatCall,
  type ChatItem,
  type ChatView,
  type DiffLine,
  type FileChange,
  type ModelPickerView,
} from './chat-page.ts'

/**
 * The rail (Cameron, 2026-12-05, "Rail + Trail"; on every app page since 2026-12-07): icon buttons with optional labels. The snail at the top
 * (the only one on the screen), New agent while there is none (the agent switcher is in the header since 2026-12-08), then Home and
 * Inbox (a count of what waits on the owner and of unread Updates), then the current agent's pages (2026-12-16: the rail holds them,
 * no tab row): Threads, Memory, Routines, Evals (Apps is a row of the agent's Settings); then the owner's own Bluesky (/bluesky), Training (only some), the agent's
 * groups and Analytics (once the owner has a project); at the foot Settings and the account. On a phone it's the sheet the menu
 * button opens, each button with its name beside it.
 */
export function appRail(v: RailView): string {
  const cur = currentOf(v)
  const base = cur ? agentBase(cur.name) : ''
  const waiting = (v.inbox ?? 0) + (v.notices ?? 0)
  const on = (yes: boolean) => (yes ? ' aria-current="page"' : '')
  const btn = (href: string, icon: string, label: string, current: boolean, extra = '', nav = label.toLowerCase()) =>
    `<a class="rb" href="${esc(href)}" title="${esc(label)}" data-nav="${nav}"${on(current)}${extra}>${icon}<span class="rl">${esc(label)}</span>`
  const tab = cur ? agentTabOf(v.path, cur.name) : undefined
  const sub = (seg: string) => !!cur && (v.path === `${base}/${seg}` || v.path.startsWith(`${base}/${seg}/`))
  // The agent is named once, in the header (agentSwitch); the rail has a circle only to make the first one.
  const agent = cur ? '' : `<a class="rail-av new" href="/agents/new" title="New agent">${NAV_PLUS}<span class="rl">New agent</span></a>`
  const title = (n: number) => (v.inbox && v.notices ? `${v.inbox} waiting on you, ${v.notices} unread` : v.notices ? `${n} unread` : `${n} waiting on you`)
  return (
    `<label for="nav-open" class="nav-close" role="button" tabindex="0" aria-label="Close menu">${NAV_CLOSE}</label>` +
    `<a class="rail-logo" href="/" aria-label="Languid" title="Languid">${LOGO}<span>Languid</span></a>` +
    agent +
    `<nav class="rail-items" aria-label="App">` +
    btn('/', NAV_HOME, 'Home', v.path === '/') + `</a>` +
    btn('/inbox', ICON_INBOX, 'Inbox', v.path === '/inbox' || v.path.startsWith('/notifications')) + (waiting ? `<span class="state count" title="${title(waiting)}">${waiting}</span>` : '') + `</a>` +
    (cur
      ? btn(`${base}/threads`, RAIL_THREADS, 'Threads', v.path === base || sub('threads') || tab === 'activity', ` data-base="${esc(base)}"`) + `</a>` +
        btn(`${base}/memory`, RAIL_MEMORY, 'Memory', tab === 'memory') + `</a>` +
        btn(`${base}/routines`, RAIL_ROUTINES, 'Routines', tab === 'routines') + `</a>` +
        btn(`${base}/evals`, RAIL_EVALS, 'Evals', tab === 'evals') + `</a>`
      : '') +
    btn('/bluesky', RAIL_BLUESKY, 'Bluesky', v.path === '/bluesky') + `</a>` +
    (v.training ? btn('/training', RAIL_TRAINING, 'Training', v.path === '/training' || v.path.startsWith('/training/')) + `</a>` : '') +
    (v.groups ?? []).map((g) => btn(g.href, ICON_GROUP, g.label, v.path === g.href, '', 'group') + (g.waiting ? `<span class="state count" title="${g.waiting} waiting on someone">${g.waiting}</span>` : '') + `</a>`).join('') +
    (v.analytics ? btn('/analytics', RAIL_ANALYTICS, 'Analytics', v.path === '/analytics' || v.path.startsWith('/analytics/')) + `</a>` : '') +
    `</nav>` +
    recentThreads(v.recent) +
    `<div class="rail-foot">` +
    `<button type="button" class="rb rail-labels" hidden aria-expanded="false" title="Show labels">${NAV_LABELS}<span class="rl">Show labels</span></button>` +
    btn('/settings', NAV_GEAR, 'Settings', isSettingsPath(v.path)) + `</a>` +
    accountMenu(v.handle, v.accounts ?? [], { creditUsd: v.creditUsd, avatar: v.avatar, path: v.path }) +
    `</div>` +
    `<script src="${NAV_JS_HREF}"></script>`
  )
}

/**
 * The current agent's recent threads, under the pages in the phone drawer (Cameron, 2026-12-13: jump straight to a
 * thread). Titles only, the open one marked; nothing at all when there are none. On desktop, recent threads stay in Threads.
 */
function recentThreads(list: RailView['recent']): string {
  if (!list?.length) return ''
  return (
    `<nav class="rail-recent" aria-label="Recent threads"><h2>Recent</h2>` +
    list.map((t) => `<a href="${esc(t.href)}" title="${esc(t.title)}" data-nav="recent"${t.current ? ' aria-current="page"' : ''}><span>${esc(t.title)}</span></a>`).join('') +
    `</nav>`
  )
}

/** One agent as the Messenger column lists it. `at` and `text` are its newest thread's last message; absent when its store isn't loaded. */
export interface MessengerRow {
  name: string
  label: string
  handle: string
  state?: AgentState
  at?: string
  text?: string
  you?: boolean
  thread?: string
  message?: string
  activity?: string
  /** The agent's profile picture (/avatar/<did>, the cached proxy); the initial shows through when there's none. */
  avatar?: string
}

/** The rows newest first; agents with nothing known (store not loaded) last, in the order given. */
export function messengerOrder(rows: MessengerRow[]): MessengerRow[] {
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (b.r.at ?? '').localeCompare(a.r.at ?? '') || a.i - b.i).map((x) => x.r)
}

/**
 * The Messenger column (Cameron, 2026-12-15: "like Grok Bot … talk to lots of agents easily"; a toggle in Settings → Layout):
 * beside the rail, every agent of the owner's, newest activity first, each with its picture over its initial (Cameron, 2026-12-16:
 * "can you add profile pics there please"; this list only), its name, a short time and its
 * last message on one line. Running: a ring around the avatar; waiting on the owner: the Inbox mark, and the line in ink.
 * A search field filters by name (NAV_JS). Each row has a gear to the agent's Settings, shown over the time on hover or focus
 * (Cameron, 2026-12-16: he and a tester hunted for agent settings). Hidden on a phone, where the drawer stays.
 */
export function messengerColumn(rows: MessengerRow[], o: { current?: string; now?: number } = {}): string {
  const row = (r: MessengerRow) => {
    const approval = r.state === 'waiting' ? ICON_INBOX.replace('aria-hidden="true"', 'role="img" aria-label="Waiting for approval"') : ''
    const side = approval + (r.at ? esc(ago(r.at, o.now)) : '')
    const line = r.activity ?? (r.text ? `${r.you ? 'You: ' : ''}${r.text}` : r.handle)
    const target = agentBase(r.name) + (r.thread ? `?thread=${encodeURIComponent(r.thread)}` : '')
    const meta = r.thread ? ` data-agent="${esc(r.name)}" data-thread="${esc(r.thread)}"${r.message && !r.you ? ` data-incoming="${esc(r.message)}"` : ''}` : ''
    const cls = ['m-row', r.state === 'waiting' ? 'wait' : ''].filter(Boolean).join(' ')
    return (
      `<div class="m-item" data-name="${esc(r.label.toLowerCase())} ${esc(r.handle.toLowerCase())}">` +
      `<a class="${cls}" href="${esc(target)}"${meta} data-nav="messenger"${r.name === o.current ? ' aria-current="page"' : ''}>` +
      `<span class="m-av"><span aria-hidden="true">${esc(initialOf(r.label).toUpperCase())}</span>${r.avatar ? `<img src="${esc(r.avatar)}" alt="" width="36" height="36" decoding="async" loading="lazy">` : ''}${r.state === 'running' ? MSGR_RING : ''}</span><span class="m-nm">${esc(r.label)}</span><span class="m-t">${side}</span><span class="m-pv">${esc(line)}</span></a>` +
      `<a class="m-set" href="${esc(agentBase(r.name))}/settings" title="Settings" aria-label="Settings for ${esc(r.label)}" data-nav="messenger-settings">${NAV_GEAR}</a></div>`
    )
  }
  return (
    `<section class="msgr" aria-label="Agents"><div class="m-head"><h2>Agents</h2><a class="m-new" href="/agents/new" title="New agent" aria-label="New agent">${NAV_PLUS}</a></div>` +
    `<label class="m-find">${ICON_SEARCH}<input type="search" placeholder="Search" aria-label="Search agents" autocomplete="off" spellcheck="false"></label>` +
    `<nav class="m-rows" aria-label="Agents">${messengerOrder(rows).slice(0, MESSENGER_ROWS).map(row).join('')}${rows.length > MESSENGER_ROWS ? `<a class="m-all" href="/agents" data-nav="all-agents">All agents</a>` : ''}</nav></section>`
  )
}

/** Which agent a page is about: the one whose page it is, else the one the rail's links go to. */
const currentOf = (v: RailView) => v.agents.find((a) => v.path === agentBase(a.name) || v.path.startsWith(`${agentBase(a.name)}/`)) ?? v.agents.find((a) => a.name === v.agent) ?? v.agents[0]

/**
 * The agent switcher, in an agent page's header (Cameron, 2026-12-08: "let's put the switcher in the header, but let's drop the
 * like FV like little avatar image"): the agent's name and a caret, then a slash before the page's own name. It opens the
 * owner's agents, Waiting for approval on one that waits, then New agent. The agent's Settings is the gear at the right of the
 * header (agentGear). No script: a details element (NAV_JS closes it on a click elsewhere).
 */
export function agentSwitch(v: RailView): string {
  const cur = currentOf(v)
  if (!cur) return ''
  const shown = (a: { name: string; displayName?: string; handle: string; you?: boolean }) => (a.you ? a.handle : agentSelfLabel(a))
  return (
    `<details class="switch agent-switch" id="agent-switch"><summary title="Switch agent" data-nav="switch-agent"><span class="name">${esc(shown(cur))}</span>${ICON_CARET.replace('<svg ', '<svg class="caret" ')}</summary>` +
    `<div class="menu">` +
    // A search over every agent (the Agents table), the most recent few, then All agents: never the whole list (2026-12-16).
    `<form class="switch-find" method="get" action="/agents" role="search"><input type="search" name="q" placeholder="Search agents" aria-label="Search agents" autocomplete="off" spellcheck="false"></form>` +
    v.agents.slice(0, SWITCH_RECENT).map((a) => `<a class="acct agent ${a.state ?? 'idle'}" href="${agentBase(a.name)}" title="${esc(a.handle)}"${a === cur ? ' aria-current="true"' : ''}><span class="name">${esc(shown(a))}</span>${a.state === 'waiting' ? '<span class="state">Waiting for approval</span>' : ''}${a === cur ? NAV_CHECK : ''}</a>`).join('') +
    (v.agents.length > SWITCH_RECENT ? `<a class="act" href="/agents" data-nav="all-agents">All agents</a>` : '') +
    `<hr><a class="act" href="/agents/new">${NAV_PLUS}New agent</a></div></details>` +
    `<span class="crumb-sep" aria-hidden="true">/</span>`
  )
}

/** How many agents the header's switcher lists (most recent first) before All agents. */
export const SWITCH_RECENT = 8
/** How many rows the Messenger column draws before All agents. */
export const MESSENGER_ROWS = 50

/** A Settings page in the nav: its address, its label, what follows the label (What's new's dot), and whether it opens in a new tab (Docs). */
type SettingsLink = { href: string; label: string; extra?: string; ext?: boolean; agent?: boolean; /** Other pages it stands for (Billing: Plans). */ also?: string[] }

/** What the account Settings nav shows beyond its fixed pages: the owner's agents (each to its own Settings), Admin, What's new's dot. */
type SettingsNavOptions = { admin?: boolean; news?: boolean; agents?: { name: string; label: string }[] }

/** The account Settings pages, in groups (2026-12-16: account Settings holds only what belongs to the owner). Agents, each to its
 * own Settings, and New agent; Admin only for admins; What's new with its dot. Docs is in the account menu. */
function settingsGroups(o: SettingsNavOptions): [string, SettingsLink[]][] {
  const l = (href: string, label: string, more: Partial<SettingsLink> = {}): SettingsLink => ({ href, label, ...more })
  return [
    ['Account', [l('/profile', 'About you'), l('/settings/notifications', 'Notifications'), l('/settings/layout', 'Layout')]],
    // One item, the Agents table: never a list of agents in a nav (2026-12-16).
    ['Agents', [l('/agents', 'Agents')]],
    ['Connections', [l('/settings/models', 'Models'), l('/settings/compute', 'Compute'), l('/computers', 'Computers'), l('/settings/apps', 'Chat apps'), l('/settings/api-keys', 'API keys'), ...(groupsEnabled().on ? [l('/settings/groups', 'Groups')] : [])]],
    ['Money', [l('/billing', 'Billing', { also: ['/plans'] }), l('/usage', 'Usage')]],
    ['Languid', [l('/whats-new', 'What’s new', { extra: o.news ? '<span class="dot" title="Something new since you last looked"></span>' : '' }), ...(o.admin ? [l('/admin', 'Admin')] : [])]],
  ]
}

/** The Settings groups as links, the page this is marked; cls is each link's class. */
function settingsLinks(path: string, o: SettingsNavOptions, cls = ''): string {
  const cl = (k: SettingsLink) => {
    const names = [cls, k.agent ? 'agent' : ''].filter(Boolean).join(' ')
    return names ? ` class="${names}"` : ''
  }
  const link = (k: SettingsLink) =>
    k.ext
      ? `<a${cl(k)} href="${k.href}"${NEW_TAB}>${k.label}${ICON_EXTERNAL}</a>`
      : `<a${cl(k)} href="${esc(k.href)}"${[k.href, ...(k.also ?? [])].some((h) => path === h || path.startsWith(h + '/')) ? ' aria-current="page"' : ''}>${esc(k.label)}${k.extra ?? ''}</a>`
  return settingsGroups(o).map(([g, links]) => `<h2>${g}</h2>${links.map(link).join('')}`).join('')
}

/** The account Settings sub-nav, in groups; the page this is marked. The next setup step, named, while setup isn't done. A column left of the page on a computer, a row over it on a phone. */
export function settingsNav(path: string, o: SettingsNavOptions & { setup?: SetupStep } = {}): string {
  return `<nav class="set-nav" aria-label="Settings">${o.setup ? `<h2>Setup</h2><a class="finish" href="/?setup=show">${SETUP_STEP_LABEL[o.setup]}</a>` : ''}${settingsLinks(path, o)}</nav>`
}


/**
 * The gear at the right of an agent page's header, to its Settings (Cameron, 2026-12-16: agent settings were hard to find). The
 * agent's pages are in the rail and the header names the agent, so an agent page has no head or tab row of its own.
 */
export function agentGear(agent: string, current = false): string {
  return `<a class="top-gear" href="${agentBase(agent)}/settings" title="Settings" aria-label="Settings"${current ? ' aria-current="page"' : ''} data-nav="agent-settings">${NAV_GEAR}</a>`
}

/**
 * The account icon at the foot of the rail opens a menu: credit,
 * Send feedback, Docs and Source, then the browser's signed-in accounts (one click switches), adding
 * another, and signing out of the one in use. No script: a details element.
 */
function accountMenu(handle: string, others: { did: string; handle: string; avatar?: string }[], more: { creditUsd?: number; /** The signed-in account's Bluesky avatar. */ avatar?: string; /** The page it's on, for Send feedback. */ path?: string } = {}): string {
  const initial = (h: string) => `<span class="avatar" aria-hidden="true">${esc(initialOf(h).toUpperCase())}</span>`
  // The picture sits over the initial: with none (the route answers a transparent image) or a failed load (alt="" shows
  // nothing), the initial shows through, never a broken image.
  const pic = (h: string, avatar?: string) => (avatar ? `<span class="avatar" aria-hidden="true">${esc(initialOf(h).toUpperCase())}<img src="${esc(avatar)}" alt="" width="30" height="30" decoding="async"></span>` : initial(h))
  const mine = pic(handle, more.avatar)
  // Keep existing balances accessible. An empty balance points to the owner's model connections.
  const out = more.creditUsd !== undefined && more.creditUsd <= 0
  const balance = more.creditUsd === undefined ? '' : out ? `<a class="act bal-row" href="/settings/models">Model connections</a>` : `<a class="act bal-row" href="/billing"><span>Credit</span><span class="bal">$${more.creditUsd.toFixed(2)}</span></a>`
  return (
    `<details class="who rail-who"><summary title="${esc(handle)}" aria-label="Account: ${esc(handle)}" data-nav="account" class="rb">${NAV_ACCOUNT}<span class="rl">${esc(handle)}</span></summary>` +
    `<div class="menu">${balance}${balance ? '<hr>' : ''}` +
    `<a class="act" href="${esc(feedbackHref(more.path ?? '/'))}" data-nav="feedback" data-feedback aria-haspopup="dialog" aria-expanded="false"${more.path === '/feedback' ? ' aria-current="page"' : ''}>${ICON_FEEDBACK}Send feedback</a>` +
    `<a class="act" href="/docs" data-nav="docs"${NEW_TAB}>${NAV_DOCS}Docs</a>` +
    (SOURCE_URL ? `<a class="act" href="${esc(SOURCE_URL)}" data-nav="source"${NEW_TAB}>${NAV_SOURCE}Source</a>` : '') +
    `<hr><div class="acct current" aria-current="true">${mine}<span class="handle">${esc(handle)}</span>${NAV_CHECK}</div>` +
    others.map((o) => `<form method="post" action="/oauth/web/switch"><input type="hidden" name="did" value="${esc(o.did)}"><button class="acct" title="Switch to ${esc(o.handle)}">${pic(o.handle, o.avatar)}<span class="handle">${esc(o.handle)}</span></button></form>`).join('') +
    `<hr><a class="act" href="/?add">${NAV_PLUS}Add another account</a>` +
    `<form method="post" action="/oauth/web/logout"><button class="act">${NAV_OUT}Sign out</button></form>` +
    `</div></details>`
  )
}

/** What a link to a page shows where it's shared. `image` and `url` are absolute. */
export interface Share {
  title: string
  description: string
  url: string
  image: string
  imageAlt: string
}

/** The description and link-preview tags. Pages without their own card share Languid's. */
function shareMeta(s: Share | undefined): string {
  if (!s) return `<meta name="description" content="${esc(DESCRIPTION)}"><meta property="og:title" content="Languid"><meta property="og:description" content="${esc(DESCRIPTION)}">`
  return (
    `<meta name="description" content="${esc(s.description)}">` +
    `<meta property="og:type" content="article"><meta property="og:site_name" content="Languid">` +
    `<meta property="og:title" content="${esc(s.title)}"><meta property="og:description" content="${esc(s.description)}"><meta property="og:url" content="${esc(s.url)}">` +
    `<meta property="og:image" content="${esc(s.image)}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${esc(s.imageAlt)}">` +
    `<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(s.title)}"><meta name="twitter:description" content="${esc(s.description)}"><meta name="twitter:image" content="${esc(s.image)}"><meta name="twitter:image:alt" content="${esc(s.imageAlt)}">`
  )
}

export function page(
  status: number,
  title: string,
  main: string,
  opts: { headers?: Record<string, string | string[]>; formAction?: string; path?: string; nav?: string; script?: boolean | 'only' | 'signin'; microphone?: boolean; wide?: boolean; bodyClass?: string; footer?: boolean; app?: boolean; style?: string; settings?: boolean; share?: Share; /** The page's own top bar, in place of the mark and nav (the docs). */ header?: string; /** The page as Markdown: a link agents find in the head (the docs). */ markdown?: string; /** false: no view ping (a page holding a secret). */ ping?: boolean } = {},
): Page {
  const head =
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">` +
    `<meta name="theme-color" content="#faf9f6" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#131210" media="(prefers-color-scheme:dark)">` +
    `<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">` +
    `<title>${esc(title)}</title>${shareMeta(opts.share)}` +
    `<link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml"><link rel="apple-touch-icon" href="/icon.png"><link rel="manifest" href="/manifest.webmanifest">` +
    `${PRELOAD}${STYLE_LINK}`
  if (opts.app) {
    // The rail's agents and account are the signed-in owner's: the server fills APP_RAIL in as it sends the page.
    const crumb = title.replace(/ · Languid$/, '') || 'Home'
    const isHome = crumb === 'Languid' || crumb === 'Home'
    // The page names itself once: a heading that says what the top bar says is the title on a computer, and the top bar's
    // name is the title on a phone (STYLE, .titled and h1.dup).
    const first = /<h1(\s[^>]*)?>([^]*?)<\/h1>/.exec(main)
    const dup = !!first && !first[1]?.includes('class=') && first[2].replace(/<[^>]*>/g, '').trim().toLowerCase() === crumb.trim().toLowerCase()
    if (dup && first) main = main.slice(0, first.index) + `<h1 class="dup"${first[1] ?? ''}>${first[2]}</h1>` + main.slice(first.index + first[0].length)
    return {
      status,
      headers: { ...headers(opts.formAction, opts.script ?? 'only', opts.microphone), ...opts.headers },
      body:
        head +
        `<body class="app"><input type="checkbox" id="nav-open" class="nav-state" aria-hidden="true">` +
        `<aside class="app-nav rail" aria-label="Languid">${APP_RAIL}</aside>${APP_LIST}` +
        `<label for="nav-open" class="nav-scrim" aria-hidden="true"></label>` +
        `<div class="app-body"><header class="app-top${dup ? ' titled' : ''}"><label for="nav-open" class="nav-toggle" role="button" tabindex="0" aria-label="Menu" aria-expanded="false">${NAV_MENU}</label>` +
        `<div class="top-crumb">${APP_AGENT}<b class="app-crumb${isHome ? ' is-home' : ''}">${esc(isHome ? 'Home' : crumb)}</b></div>` +
        `${APP_GEAR}<a class="m-inbox" href="/inbox" hidden aria-label="Waiting on you"></a>${opts.nav ? `<nav>${opts.nav}</nav>` : ''}</header>` +
        // An account Settings page sits in the Settings shell: its sub-nav (the server fills SETTINGS_NAV in) and the section.
        `<main>${opts.settings ? `<div class="settings-shell">${SETTINGS_NAV}<div class="set-pane">${main}</div></div>` : main}</main></div><script src="${FORMS_JS_HREF}" defer></script></html>`,
    }
  }
  return {
    status,
    headers: { ...headers(opts.formAction, opts.script, opts.microphone), ...opts.headers },
    body:
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">` +
      // The landing is light on top in both schemes (its bands), so the phone browser's bar is paper there too.
      (opts.bodyClass === 'landing'
        ? `<meta name="theme-color" content="#faf9f6">`
        : `<meta name="theme-color" content="#faf9f6" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#131210" media="(prefers-color-scheme:dark)">`) +
      `<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">` +
      `<title>${esc(title)}</title>${shareMeta(opts.share)}` +
      `<link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml"><link rel="apple-touch-icon" href="/icon.png"><link rel="manifest" href="/manifest.webmanifest">` +
      (opts.markdown ? `<link rel="alternate" type="text/markdown" href="${esc(opts.markdown)}">` : '') +
      `${PRELOAD}${STYLE_LINK}${opts.style ? `<style>${opts.style}</style>` : ''}${opts.wide || opts.bodyClass ? `<body class="${opts.wide ? 'wide' : esc(opts.bodyClass!)}">` : ''}` +
      (opts.header ??
        `<header><a class="mark" href="/">${LOGO}` +
        `<span><b>Languid</b><span class="path">${esc(opts.path ?? '/')}</span></span></a><nav>${opts.nav ?? NAV}</nav></header><hr>`) +
      `<main>${main}</main>${opts.footer === false ? '' : '<footer>Languid · <a href="/">Home</a> · <a href="/docs">Docs</a></footer>'}` +
      // The view ping (src/site-traffic.ts): counted by the service even when a cache serves the page.
      (status === 200 && opts.ping !== false ? `<script src="${SITE_JS_HREF}" defer></script>` : '') +
      `</html>`,
  }
}

/** A page with the title as its heading: the sign-in steps and errors. */
export function simplePage(status: number, title: string, body: string, extra: Record<string, string | string[]> = {}, opts: { formAction?: string; ping?: boolean } = {}): Page {
  return page(status, 'Languid', `<h2>${esc(title)}</h2>${body}`, { headers: extra, ...(opts.formAction ? { formAction: opts.formAction } : {}), ...(opts.ping === false ? { ping: false } : {}) })
}


