// An agent's settings page (`/agents/<name>/settings`, the Settings tab of the agent's page): everything about the agent its
// owner can change, in five tabs. The display name and handle, model and instructions, how long threads are compacted,
// whether finished jobs get a look, which computers the agent may use and what runs there without asking (per tool, and bash
// commands), whether calls ask first (Permissions), which services and records the agent's scripts may use, and (advanced)
// which methods they may call.
// Most settings use plain forms; the app passwords card uses a script to show the credential once.

import type { CompactionSettings } from './compaction.ts'
import { DEFAULT_IDLE_MINUTES, DEFAULT_KEEP_RECENT_TOKENS, DEFAULT_RESERVE_TOKENS, IDLE_LIMITS } from './compaction.ts'
import { serviceLabel } from './atproto/service-proxy.ts'
import { RULE_TOOLS, toolMode, type ComputerRules } from './permissions.ts'
import type { PolicyRule } from './policy.ts'
import { ABILITIES, abilityChoice, COMPUTER_ROWS, type Choice } from './abilities.ts'
import { WHO_LABEL } from './messaging.ts'
import type { Block } from './records.ts'
import type { TelemetryStatus } from './telemetry.ts'
import { CONNECTIONS, type Connection, HOUSE_LABEL, makerOf, RECENT_SHOWN } from './model-groups.ts'
import { AGENT_HEAD, agentBase, esc, toast, page, type Page } from './web.ts'
import { CHEVRON, copyButton, KIT_CSS, segmented, tag } from './ui-kit.ts'
import { SPEEDS_SHOWN } from './speed.ts'
import { DELETE_GRACE_DAYS } from './manager.ts'
import { appPasswordsCard } from './agent-password-page.ts'
import type { McpMode } from './mcp-config.ts'
import { CONNECT_APPS } from './mcp-connect.ts'

type Notice = { text: string; error?: boolean }

export interface SettingsView {
  agent: string
  /** The display name the owner set, if any. */
  displayName?: string
  handle: string
  /** True for the service's ops account, which cannot mint PDS app passwords. */
  opsAccount?: boolean
  /** The agent is its owner's own account: Languid can't manage its app passwords. */
  ownAccount?: boolean
  /** The suffix every handle on its PDS has, like ".languid.ai". */
  handleDomain: string
  /** Whether the owner can change the handle here: only for accounts Languid made on its own PDS. */
  handleEditable?: boolean
  did: string
  /** The tab shown: one of SETTINGS_TABS. */
  tab?: string
  model: { provider: string; id: string }
  /** Models the service can call for this owner. */
  models: { provider: string; id: string; name: string; contextWindow?: number; connection?: Connection; /** Reasoning levels it supports, for models that reason; empty when it does not. */ levels?: string[] }[]
  /** How hard the agent's model reasons, for threads that pick none: pi's thinking level. */
  reasoning?: string
  /**
   * Speed (src/speed.ts) for threads that pick none and for routines: Fast, or Slow on Sail's flex compute. Present only
   * when the agent's model can run slow: with what each costs per million tokens, input and output, as charged.
   */
  background?: { speed: 'fast' | 'slow'; fast: { input: number; output: number }; slow: { input: number; output: number } }
  /** Models this owner picked lately, newest first, as provider/id. */
  recentModels?: string[]
  /** The models Languid picks (LANGUID_HOUSE_MODELS), first in the menu. */
  houseModels?: string[]
  systemPrompt: string
  compaction: { reserveTokens?: number; keepRecentTokens?: number; idle?: { enabled?: boolean; minutes?: number; minTokens?: number } }
  /** Whether the agent's model runs on Languid's credit, so quiet conversations are compacted unless the owner turns it off. */
  idleDefault?: boolean
  /** What compaction works out to with the current model, if it is known. */
  limits?: CompactionSettings
  wakeOnJobEnd: boolean
  /** Whether computer tools that change things ask first, run, or go to a classifier (the agent's config). Absent: ask. */
  approval?: 'ask' | 'allow' | 'auto'
  computers: { name: string; online: boolean; allowed: boolean }[]
  /** The owner's rules for each computer it may use (none saved means it asks before everything). */
  rules: { computer: string; rules: ComputerRules }[]
  blocks: Block[]
  /** The agent's own script policy as JSON, or undefined when it uses the default. */
  policy?: string
  defaultPolicy: string
  /** Who besides the owner may message it (src/messaging.ts), with the accounts let in or turned away by handle. */
  messaging?: { who: 'me' | 'chosen' | 'follows' | 'anyone'; allow: { did: string; handle: string }[]; deny: { did: string; handle: string }[] }
  /** Accounts the owner trusts like themselves (AgentConfig.members), by handle. */
  members?: { did: string; handle: string }[]
  /** Guests on Discord, Telegram and Colibri get turn and spend caps (src/inbound/guard.ts); off by default. */
  limitGuests?: boolean
  /** The Spaces it is in: groups by name, and whether it is in a Colibri community. */
  spaces?: { groups: string[]; colibri: boolean }
  /** Every rule of its script policy, builtins included: what the list of abilities reads (abilities.ts). */
  policyRules?: PolicyRule[]
  /** The record-write rules in its policy (see isWriteRule), in order. */
  writeRules: PolicyRule[]
  /** The authenticated-service rules in its policy (see isServiceRule), in order. */
  serviceRules?: PolicyRule[]
  /** The XRPC method rules in its policy (see isXrpcRule), in order: what Always allow on a call saves. */
  methodRules?: PolicyRule[]
  /**
   * An agent on its owner's account: access its sign-in grants or could (`scope` is an EXTRA_SCOPES id or a scope), in
   * words, whether it has it, and for a scope just declared, when a sign-in can ask for it.
   */
  access?: { scope: string; what: string; granted: boolean; readyAt?: string }[]
  /** Whether the sign-in's grant could be read (signed out, or another server's session: unknown). */
  accessKnown?: boolean
  /** Sites web_fetch opens without asking (src/fetch-domains.ts), newest first. */
  fetchDomains?: string[]
  /** How many task threads it has: tasks' and one-off ones, which thread lists leave out. */
  taskThreads?: number
  /** Threads the owner archived, newest first: restored or deleted from the Threads tab. */
  archivedThreads?: { rkey: string; name: string; updatedAt: string; archivedAt: string }[]
  /** Its MCP servers (Tools tab); undefined hides the cards' contents. */
  mcp?: McpView
  /** The MCP Connections (src/connections.ts) not added yet, each one click under MCP servers. */
  mcpConnections?: { id: string; name: string; what: string; auth: string }[]
  /**
   * Which page: undefined is the index (a row per section with its current value); a section's id is that section's own
   * page; More rules and Script permissions are pages under Permissions (2026-12-16: You → Agents → one agent → one thing).
   */
  sub?: SettingsSection | 'rules' | 'scripts'
  /** The apps it's in, for the Apps row: "Bluesky, Tangled", and whether one needs a sign-in. */
  apps?: { names: string[]; needsSignIn?: boolean }
  /** Direct messages (src/dm-page.ts): its row's value, for an agent with an inbox. */
  dm?: string
  /** Who wakes it from its inbox ("Off", or its wake rules in short), for the People rows; with `dm`. */
  dmWakes?: string
  /** Its error reports and whether they're shared; undefined if they couldn't be read. */
  telemetry?: TelemetryStatus
  notice?: Notice
}

/** One MCP tool on the Tools tab. */
export interface McpToolView {
  name: string
  title?: string
  description: string
  mode: McpMode
  /** The server changed it since its mode was set: back to Ask until saved again. */
  changed?: boolean
  /** Not set yet: at its default (Always if read-only, else Ask) until the owner saves. */
  fresh?: boolean
  readOnly?: boolean
  hash: string
}

/** One MCP server the agent has, remote or on a computer. */
export interface McpServerView {
  slug: string
  /** A remote server's URL. */
  url?: string
  computer?: string
  server?: string
  signedIn?: 'oauth' | 'key'
  /** Signs in as the agent's own account (Connect knotless), not the owner's. */
  account?: 'agent'
  status: 'ok' | 'auth' | 'error' | 'offline' | 'checking'
  message?: string
  tools: McpToolView[]
}

export interface McpView {
  servers: McpServerView[]
  /** Servers each allowed computer reports from its ~/.languid/mcp.json, and whether the agent has them. */
  local: { computer: string; online: boolean; servers: { name: string; tools: number; error?: string; added: boolean }[] }[]
  /** A record Languid didn't sign: every server is off until saved again. */
  tampered?: boolean
}

/** Bounds the save handler enforces; the form says the same. */
export const SETTINGS_LIMITS = {
  /** app.bsky.actor.profile's own limit on displayName, in characters (graphemes). */
  displayName: 64,
  systemPrompt: 100_000,
  reserveTokens: { min: 1_000, max: 200_000 },
  keepRecentTokens: { min: 1_000, max: 500_000 },
  policyRules: 200,
}

/**
 * The settings page: one page in groups, in this order, with an index beside it (Cameron, 2026-12-09, direction A: "One page").
 * Save handlers send the owner back to a card's anchor. The ids stay those of the old tabs, so `?tab=` links still land.
 */
export const SETTINGS_TABS = [
  { id: 'general', label: 'Model', sections: ['model'] },
  { id: 'profile', label: 'Profile', sections: ['name', 'handle', 'app-passwords'] },
  { id: 'instructions', label: 'Instructions', sections: ['instructions'] },
  { id: 'threads', label: 'Threads', sections: ['archived', 'long-threads', 'jobs', 'tasks'] },
  { id: 'computers', label: 'Computers', sections: ['computers', 'rules'] },
  { id: 'tools', label: 'Tools', sections: ['mcp', 'mcp-local'] },
  { id: 'permissions', label: 'Permissions', sections: ['access', 'abilities', 'more', 'approval', 'sites', 'services', 'writes', 'scripts'] },
  { id: 'advanced', label: 'Advanced', sections: ['errors', 'about', 'data', 'move', 'delete'] },
] as const

/** The tab a card is on (General for anything unknown). */
export const tabOf = (section: string) => SETTINGS_TABS.find((t) => (t.sections as readonly string[]).includes(section))?.id ?? 'general'

/** A section's own page: /agents/<a>/settings/<section>, in the index's order. Apps is the agent's Apps page. */
export const SETTINGS_SECTIONS = ['model', 'profile', 'instructions', 'apps', 'tools', 'computers', 'permissions', 'threads', 'advanced'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]
/** A section page's tab (SETTINGS_TABS id); Model is the old General. */
export const sectionTab = (s: string) => (s === 'model' ? 'general' : s)
/** The section page a tab or card is on: ?tab= and card anchors of the one-page Settings land on their section's page. */
export const sectionOf = (tabOrCard: string): SettingsSection | undefined => {
  const t = SETTINGS_TABS.find((x) => x.id === tabOrCard) ?? SETTINGS_TABS.find((x) => (x.sections as readonly string[]).includes(tabOrCard))
  const id = tabOrCard === 'records' ? 'permissions' : t?.id
  return id === 'general' ? 'model' : (SETTINGS_SECTIONS as readonly string[]).includes(id ?? '') ? (id as SettingsSection) : undefined
}

/** A context window in words a person reads: "1M tokens", "200K tokens". */
export function tokenSize(x: number) {
  if (x >= 950_000) return `${+(x / 1_000_000).toFixed(1)}M tokens`
  if (x >= 1_000) return `${Math.round(x / 1_000)}K tokens`
  return `${x} tokens`
}

const CSS =
  '<style>' +
  // One page in groups (SETTINGS_TABS): a group's name in Comfortaa over hairline-divided groups; a card is a labelled block, no box.
  '.set-one{display:grid;grid-template-columns:10rem minmax(0,1fr);gap:var(--s-7);align-items:start;margin-top:var(--s-4)}' +
  '.set-idx{position:sticky;top:calc(64px + var(--s-4));display:flex;flex-direction:column;gap:2px;padding-top:var(--s-4)}' +
  '.set-idx a{display:flex;align-items:center;min-height:var(--control);padding:0 var(--s-3);border-radius:var(--r-pill);color:var(--ink2);text-decoration:none;font-size:var(--t-sm)}' +
  '.set-idx a:hover{background:var(--tint);color:var(--fg)}.set-idx a[aria-current]{background:var(--tint2);color:var(--fg)}' +
  '.set-body{min-width:0;max-width:44rem}' +
  '.grp{padding:var(--s-5) 0 var(--s-1);scroll-margin-top:72px}.grp+.grp{border-top:var(--hairline) solid var(--hair)}' +
  `.app-body>main .grp>h2{margin:0 0 var(--s-4);font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-weight:var(--w-regular);font-size:var(--d-sm);line-height:1.3}` +
  '.app-body>main .card,.card{border:0;border-radius:0;padding:0;margin:0 0 var(--s-5);scroll-margin-top:72px}' +
  '.card>form>.field:first-child,.card>h3+form>.field{margin-top:0}#mcp>form+form{margin-top:var(--s-2)}' +
  '.app-body>main .card h3,.card h3{margin:0 0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.grp>h2 .saved,.card h3 .saved{margin-left:var(--s-2);font-family:"Libre Franklin",Inter,system-ui,sans-serif;font-size:var(--t-xs);font-weight:var(--w-regular);letter-spacing:0;text-transform:none;color:var(--muted)}.saved.err{color:var(--red)}' +
  '@media(max-width:47.99rem){.set-one{display:block}.set-idx{display:none}}' +
  '.card > p.muted:first-of-type{margin-top:0}' +
  '.muted{color:var(--muted)}' +
  '.field{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.4rem 0}' +
  '.num label{display:block;margin:.8rem 0 .2rem;font-weight:500;font-size:.92rem}' +
  '.num input{width:10rem}.num input[type=number]{width:11rem;max-width:100%}' +
  '.num small,.choice small{display:block;color:var(--muted);font-size:.85rem;margin-top:.2rem}' +
  '.choice{display:flex;gap:.6rem;align-items:flex-start;margin:.5rem 0;cursor:pointer}' +
  '.choice input{flex:none;width:auto;margin:.3rem 0 0;accent-color:var(--green)}' +
  'select{font:inherit;padding:.25rem .5rem;border:2px solid var(--line);border-radius:8px;background:transparent;color:inherit;max-width:100%}' +
  'textarea{width:100%;box-sizing:border-box;resize:vertical}' +
  'textarea.code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  'button.link{background:none;border:none;padding:0;color:var(--green);font:inherit;font-size:.85rem;cursor:pointer;text-decoration:underline}' +
  'p.notice{margin:1rem 0}' +
  '#instructions p.count{margin:var(--s-2) 0 0;font-size:var(--t-sm)}' +
  '.app-body>main .card.danger{border-top:var(--hairline) solid var(--hair);padding-top:var(--s-5)}' +
  '.danger button{color:var(--red);border-color:var(--red)}.danger button:hover{background:rgb(var(--red-rgb)/.08);color:var(--red);border-color:var(--red)}' +
  '.status{font-size:.85rem;color:var(--muted);white-space:nowrap}.status.up{color:var(--green)}' +
  '.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;background:var(--muted);margin-right:.35rem;vertical-align:.05rem}' +
  '.up .dot{background:var(--green)}' +
  '.rows{list-style:none;padding:0;margin:.5rem 0}' +
  '.rows li{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:baseline;justify-content:space-between;padding:.5rem 0;border-bottom:1px solid var(--line);text-indent:0;padding-left:0}' +
  '.rows li::before{content:none}.rows li:last-child{border-bottom:none}' +
  '.rows .what{flex:1 1 16rem;min-width:0}' +
  '.rows .what small{display:block;color:var(--muted);font-size:.85rem}' +
  '.rows details{flex-basis:100%}.rows details summary{font-size:.85rem;color:var(--muted);cursor:pointer}' +
  '.rows pre{white-space:pre-wrap;word-break:break-word;font-size:.8rem;max-height:20rem;overflow:auto}' +
  '.tag{display:inline-block;font-size:.75rem;padding:0 .4rem;border-radius:6px;border:1px solid var(--line);color:var(--muted);margin-left:.35rem}' +
  '.tag.on{border-color:var(--green);color:var(--green)}' +
  'dl.facts{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem;margin:.25rem 0;font-size:.9rem}' +
  'dl.facts dt{color:var(--muted)}dl.facts dd{margin:0;word-break:break-all}' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '.rules-for{border-top:var(--hairline) solid var(--hair);padding-top:var(--s-3);margin-top:var(--s-3)}.app-body>main .rules-for h3,.rules-for h3{margin:0 0 var(--s-2);font-size:var(--t-sm);font-weight:var(--w-medium);letter-spacing:0;text-transform:none;color:var(--fg)}' +
  '.rules-for .saved{margin-left:var(--s-2);font-size:var(--t-xs);font-weight:var(--w-regular);color:var(--muted)}.rules-doc{margin:var(--s-3) 0 0;font-size:var(--t-sm)}.rules-doc a{color:var(--muted)}' +
  '.modes{display:grid;gap:.4rem;margin:.4rem 0}' +
  '.mode{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:space-between}.mode small{color:var(--muted);font-size:.85rem}' +
  // The Settings tab's own sections: smaller than the agent's tab rail, and they scroll sideways on a phone instead of wrapping.
  // The sections of Settings: pills, as in account Settings, so they don't read as a second tab rail.
  'nav.tabs{display:flex;gap:2px;margin:0;overflow-x:auto;scrollbar-width:none}nav.tabs::-webkit-scrollbar{display:none}' +
  'nav.tabs a{flex:none;padding:.3rem .7rem;border-radius:var(--r-pill);color:var(--ink2);text-decoration:none;font-size:var(--t-sm);white-space:nowrap}' +
  'nav.tabs a:hover{background:var(--tint);color:var(--fg)}nav.tabs a[aria-current]{background:var(--tint2);color:var(--fg)}' +
  '.tabs-pick{display:none;position:relative;width:fit-content}' +
  '.tabs-pick>summary{display:inline-flex;align-items:center;gap:var(--s-2);height:var(--control);padding:0 var(--s-3) 0 var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);font-size:var(--t-sm);color:var(--fg);cursor:pointer;list-style:none}' +
  '.tabs-pick>summary::-webkit-details-marker{display:none}.tabs-pick>summary .k-chev{width:16px;height:16px;transform:rotate(90deg);transition:transform var(--fast) ease-out}.tabs-pick[open]>summary .k-chev{transform:rotate(-90deg)}' +
  '.tabs-pick>nav{position:absolute;z-index:30;top:calc(100% + var(--s-1));left:0;min-width:12rem;display:flex;flex-direction:column;padding:var(--s-1);background:var(--bg);border:var(--hairline) solid var(--fg);border-radius:var(--r-panel)}' +
  '.tabs-pick>nav a{display:flex;align-items:center;min-height:var(--control);padding:0 var(--s-3);border-radius:var(--r-pill);color:var(--ink2);text-decoration:none;font-size:var(--t-sm)}.tabs-pick>nav a:hover{background:var(--tint);color:var(--fg)}.tabs-pick>nav a[aria-current]{background:var(--tint2);color:var(--fg)}' +
  '@media(max-width:47.99rem){.tabs-pick{display:block;margin-top:var(--s-3)}}' +
  '.handle-domain{color:var(--muted)}' +
  // On a phone the handle, its domain and Save share one row, as Display name's field and Save do.
  '@media(max-width:47.99rem){.field>input[name=handle]{flex:1 1 6rem;min-width:0}}' +
  // One line per tool: its name and the start of its description, which opens to the whole of it; the mode at the right.
  '.mcp-tools{list-style:none;padding:0;margin:0 0 var(--s-3)}' +
  '.mcp-tools li{display:flex;gap:var(--s-3);align-items:center;padding:var(--s-2) 0;border-bottom:var(--hairline) solid var(--hair);text-indent:0;padding-left:0}' +
  '.mcp-tools li::before{content:none}.mcp-tools li:last-child{border-bottom:none}' +
  '.mcp-tools .what{flex:1;min-width:0}' +
  '.mcp-tools .what>summary{display:flex;align-items:baseline;gap:var(--s-2);list-style:none;cursor:pointer;min-width:0}.mcp-tools .what>summary::-webkit-details-marker{display:none}' +
  '.mcp-tools .what>summary .k-tag{align-self:center;flex:none}' +
  '.mcp-tools .t{flex:none;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--t-sm);color:var(--fg)}' +
  '.mcp-tools .d{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--t-sm);color:var(--muted)}' +
  '.mcp-tools .what[open]>summary .d{display:none}.mcp-tools .what>p{margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--ink2);overflow-wrap:anywhere}' +
  '.mcp-tools .what>summary:hover .t{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}' +
  '@media(max-width:47.99rem){.mcp-tools li{flex-wrap:wrap;gap:var(--s-1) var(--s-3)}.mcp-tools .what{flex:1 1 100%}.mcp-tools .what>summary{flex-wrap:wrap;row-gap:0}.mcp-tools .t{max-width:100%}.mcp-tools .d{flex-basis:100%}}' +
  'button.fill{background:var(--fg);border-color:var(--fg);color:var(--bg)}button.fill:hover{background:var(--fg);color:var(--bg);opacity:.86}' +
  '.app-body>main .abilities li.group,.abilities li.group{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);padding-top:var(--s-4);border-bottom:0}' +
  '.chips{display:flex;flex-wrap:wrap;gap:var(--s-1);margin-top:var(--s-1)}' +
  'button.chip{background:none;cursor:pointer;height:auto;line-height:inherit}' +
  '.chip{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--t-xs);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);padding:0 var(--s-2);color:var(--muted)}' +
  '.set-sub{max-width:44rem;margin-top:var(--s-5)}.set-sub .card+.card{margin-top:var(--s-6)}.set-saved{margin:0 0 var(--s-2)}' +
  '.set-index{max-width:44rem;margin-top:var(--s-4)}' +
  '.badge{display:inline-flex;align-items:center;height:22px;padding:0 var(--s-2);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);margin-left:var(--s-2);vertical-align:middle}' +
  '.badge.ink{border-color:var(--fg);color:var(--fg)}' +
  '.mcp-head{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center;justify-content:space-between}' +
  '.mcp-head h3{margin:0}.mcp-actions{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center}' +
  '.mcp-actions form{margin:0}' +
  '.mcp-field input{flex:1 1 14rem;min-width:0}' +
  '.rows input.member-add{flex:none;width:14rem;max-width:100%}' +
  '.rows a.k-btn .k-chev{width:1rem;height:1rem;margin-right:calc(-1 * var(--s-1));color:var(--faint)}' +
  '#mcp>.k-tip,#mcp-local>.k-tip{margin:0 0 var(--s-3)}#mcp-local>.k-tip{margin:var(--s-3) 0 0}' +
  '.mcp-list{margin:0 0 var(--s-4)}.mcp-list>li>.k-row form{margin:0}' +
  'details.mcp-srv>summary{list-style:none;cursor:pointer}details.mcp-srv>summary::-webkit-details-marker{display:none}' +
  'details.mcp-srv>summary:hover{background:var(--tint)}details.mcp-srv>summary .k-chev{transition:transform var(--fast) ease-out}details.mcp-srv[open]>summary .k-chev{transform:rotate(90deg)}' +
  '.mcp-body{padding:0 var(--s-2) var(--s-4) calc(2rem + var(--s-5))}.mcp-body .k-next{margin:var(--s-2) 0 var(--s-3)}' +
  'details.mcp-other{margin:0 0 var(--s-3);font-size:var(--t-sm)}details.mcp-other>summary{cursor:pointer;color:var(--muted);width:fit-content}details.mcp-other form{margin:var(--s-2) 0 0}' +
  '.mcp-foot{display:flex;flex-wrap:wrap;gap:var(--s-4);margin-top:var(--s-4)}.mcp-foot form{margin:0}' +
  '@media(max-width:47.99rem){.mcp-body{padding-left:var(--s-1)}}' +
  '.mcp-cmds{margin:0}.mcp-cmds dt{font-size:var(--t-sm);color:var(--muted);margin:var(--s-3) 0 var(--s-1)}.mcp-cmds dt:first-child{margin-top:0}.mcp-cmds dd.cmd{margin:0;max-width:none}.mcp-cmds pre{white-space:pre;overflow-x:auto}' +
  '</style>'

/** On your computers, before there are any: what to run on a computer to add a server there. */
const LOCAL_COMMANDS: [string, string][] = [
  ['Import from Claude, Cursor or VS Code', 'languid mcp import'],
  ['Add one', 'languid mcp add notes -- npx -y @modelcontextprotocol/server-filesystem ~/notes'],
]

/** Where an autosaving section says Saving…, Saved or what went wrong (FORMS_JS fills it). */
const SAVED = ' <span class="saved" data-saved role="status" aria-live="polite"></span>'
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const n = (x: number) => x.toLocaleString('en-US')

export function agentSettingsPage(v: SettingsView): Page {
  const base = agentBase(v.agent)
  const action = `${base}/settings`
  // 'autosave': the form saves as a field changes (FORMS_JS), saying so in its section's heading (SAVED).
  const form = (act: string, body: string, cls = '') =>
    `<form method="post" action="${action}"${act === 'mcp-signin' || act === 'mcp-connection' ? ' data-navigate' : ''}${cls === 'autosave' ? ' data-autosave' : cls ? ` class="${cls}"` : ''}>${hidden('action', act)}${body}</form>`
  const current = `${v.model.provider}/${v.model.id}`
  const currentModel = v.models.find((m) => `${m.provider}/${m.id}` === current)

  // The owner's own account goes by its handle: its name (cameron-stream) is only a key (2026-12-09).
  const unnamed = v.ownAccount ? v.handle : v.agent
  const shown = v.displayName || unnamed

  // ---- display name and handle
  const handleLabel = v.handle.endsWith(v.handleDomain) ? v.handle.slice(0, -v.handleDomain.length) : v.handle
  // Only an account Languid made on its own PDS takes a new handle here; any other keeps the one its host gave it.
  const handleCard =
    `<section class="card" id="handle"><h3>Handle${v.handleEditable ? SAVED : ''}</h3>` +
    (v.handleEditable
      ? form(
          'handle',
          `<div class="field"><input name="handle" value="${esc(handleLabel)}" maxlength="20" aria-label="Handle" autocomplete="off" autocapitalize="off" spellcheck="false" required><span class="handle-domain">${esc(v.handleDomain)}</span></div>`,
          'autosave',
        )
      : `<p>${esc(v.handle)}</p>`) +
    `</section>`
  const nameCard =
    `<section class="card" id="name"><h3>Display name${SAVED}</h3>` +
    form(
      'name',
      `<div class="field"><input name="displayName" value="${esc(v.displayName ?? '')}" placeholder="${esc(unnamed)}" maxlength="${SETTINGS_LIMITS.displayName}" aria-label="Display name" autocomplete="off"></div>`,
      'autosave',
    ) +
    `</section>`

  // ---- model
  // Recent choices first, then every model under the connection that pays for it. Saving picks one value,
  // so a model listed twice is selected once: in Recent when it's there.
  const REASONING_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const REASONING_OPTIONS: [string, string][] = [
    ['off', 'No reasoning'],
    ['low', 'Low reasoning'],
    ['medium', 'Medium reasoning'],
    ['high', 'High reasoning'],
    ['xhigh', 'X-high reasoning'],
    ['max', 'Max reasoning'],
  ]
  const shownLevelsOf = (levels: string[] | undefined): [string, string][] => {
    if (levels === undefined) return REASONING_OPTIONS.slice(0, 4)
    if (!levels.length) return [REASONING_OPTIONS[0]]
    const kept = REASONING_OPTIONS.filter(([k]) => levels.includes(k))
    return kept.length ? kept : [REASONING_OPTIONS[0]]
  }
  const clampOption = (opts: [string, string][], want: string) => {
    const keys = opts.map(([k]) => k)
    if (keys.includes(want)) return want
    const at = REASONING_ORDER.indexOf(want)
    return (at >= 0 ? REASONING_ORDER.slice(at).find((l) => keys.includes(l)) ?? REASONING_ORDER.slice(0, at).reverse().find((l) => keys.includes(l)) : undefined) ?? keys[0]
  }
  const modelOption = (m: SettingsView['models'][number], selected: boolean) => {
    const value = `${m.provider}/${m.id}`
    const levelsAttr = m.levels !== undefined ? ` data-levels="${esc(shownLevelsOf(m.levels).map(([k]) => k).join(' '))}"` : ''
    return `<option value="${esc(value)}"${levelsAttr}${selected ? ' selected' : ''}>${esc(m.name)} · ${esc(makerOf(m))}${m.contextWindow ? ` · ${tokenSize(m.contextWindow)}` : ''}</option>`
  }
  const recent = (v.recentModels ?? []).flatMap((x) => v.models.filter((m) => `${m.provider}/${m.id}` === x)).slice(0, RECENT_SHOWN)
  const house = (v.houseModels ?? []).flatMap((x) => v.models.filter((m) => `${m.provider}/${m.id}` === x))
  const inHouse = house.some((m) => `${m.provider}/${m.id}` === current)
  const inRecent = !inHouse && recent.some((m) => `${m.provider}/${m.id}` === current)
  const optgroup = (label: string, models: SettingsView['models'], top: boolean) =>
    models.length ? `<optgroup label="${esc(label)}">${models.map((m) => modelOption(m, `${m.provider}/${m.id}` === current && (top || !(inRecent || inHouse)))).join('')}</optgroup>` : ''
  const modelOptions =
    (currentModel ? '' : `<option value="${esc(current)}" selected>${esc(current)}</option>`) +
    optgroup(HOUSE_LABEL, house, true) +
    optgroup('Recent', recent, inRecent) +
    CONNECTIONS.map((c) => optgroup(c.label, v.models.filter((m) => (m.connection ?? 'languid') === c.id), false)).join('')
  const bg = v.background
  const perM = (p: { input: number; output: number }) => `$${p.input.toFixed(2)} in, $${p.output.toFixed(2)} out`
  const backgroundRow = bg
    ? form(
        'speed',
        `<div class="field"><span id="speed-label">Speed</span>${segmented({ name: 'speed', labelledBy: 'speed-label', value: bg.speed, options: [['fast', `<span title="${esc(SPEEDS_SHOWN.fast.expect)}">${SPEEDS_SHOWN.fast.label}</span>`], ['slow', `<span title="${esc(SPEEDS_SHOWN.slow.expect)}">${SPEEDS_SHOWN.slow.label}</span>`]] })}</div>` +
          `<p class="muted">${SPEEDS_SHOWN.fast.label} ${perM(bg.fast)}. ${SPEEDS_SHOWN.slow.label} ${perM(bg.slow)}. Per million tokens.</p>`,
        'autosave',
      )
    : ''
  const reasoningOpts = shownLevelsOf(currentModel?.levels)
  const selectedReasoning = clampOption(reasoningOpts, v.reasoning ?? 'medium')
  const modelCard =
    `<section class="card" id="model"><h3>Model${SAVED}</h3>` +
    form('model', `<div class="field"><select name="model" aria-label="Model" title="Model for new threads">${modelOptions}</select>` +
      `<select name="reasoning" aria-label="Reasoning" title="Reasoning, for models that can">` +
      reasoningOpts.map(([k, label]) => `<option value="${k}"${k === selectedReasoning ? ' selected' : ''}>${label}</option>`).join('') +
      `</select></div>`, 'autosave') +
    backgroundRow +
    `</section>`

  // ---- instructions
  const promptCard =
    `<section class="card" id="instructions"><h3>Instructions${SAVED}</h3>` +
    form(
      'prompt',
      `<textarea name="systemPrompt" rows="14" maxlength="${SETTINGS_LIMITS.systemPrompt}" aria-label="System prompt" required>${esc(v.systemPrompt)}</textarea>` +
        `<p class="muted count">${n(v.systemPrompt.length)} of ${n(SETTINGS_LIMITS.systemPrompt)} characters</p>`,
      'autosave',
    ) +
    `</section>`

  // ---- long threads (compaction)
  const r = SETTINGS_LIMITS.reserveTokens
  const k = SETTINGS_LIMITS.keepRecentTokens
  const effective = v.limits
    ? `<p>With ${esc(currentModel?.name ?? current)} (${tokenSize(v.limits.contextWindow)}), a thread is summarized past about <b>${n(v.limits.threshold)}</b> tokens, keeping the last <b>${n(v.limits.keepRecent)}</b> as they were. From about ${n(v.limits.pressure)}, ${esc(shown)} gets a reminder to save to memory first.</p>`
    : `<p class="muted">Unknown model, so the numbers can't be shown.</p>`
  const idle = v.compaction.idle
  const idleOn = idle?.enabled ?? !!v.idleDefault
  const compactionCard =
    `<section class="card" id="long-threads"><h3>Long threads</h3>` +
    effective +
    form(
      'compaction',
      `<div class="num"><label for="reserve">Room to leave free</label>` +
        `<input id="reserve" name="reserveTokens" type="number" inputmode="numeric" min="${r.min}" max="${r.max}" step="1" placeholder="${n(DEFAULT_RESERVE_TOKENS)} (default)" value="${v.compaction.reserveTokens ?? ''}">` +
        `<small>Summarize this many tokens before the window is full. At most a quarter of the window.</small></div>` +
        `<div class="num"><label for="keep">Recent history kept word for word</label>` +
        `<input id="keep" name="keepRecentTokens" type="number" inputmode="numeric" min="${k.min}" max="${k.max}" step="1" placeholder="${n(DEFAULT_KEEP_RECENT_TOKENS)} (default)" value="${v.compaction.keepRecentTokens ?? ''}">` +
        `<small>Tokens of the latest messages left unsummarized. At most 30% of the window.</small></div>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    form(
      'idle-compaction',
      `<label class="choice"><input type="checkbox" name="idleEnabled" value="on"${idleOn ? ' checked' : ''}>` +
        `<span>Compact quiet conversations<small>When a long conversation goes quiet, your agent summarizes it so picking it back up costs less.</small></span></label>` +
        `<div class="num"><label for="idle-minutes">Minutes of quiet</label>` +
        `<input id="idle-minutes" name="idleMinutes" type="number" inputmode="numeric" min="${IDLE_LIMITS.minutes.min}" max="${IDLE_LIMITS.minutes.max}" step="1" placeholder="${DEFAULT_IDLE_MINUTES} (default)" value="${idle?.minutes ?? ''}">` +
        `<small>The default summarizes while the provider still has the conversation cached.</small></div>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    `</section>`

  // ---- background jobs
  const jobsCard =
    `<section class="card" id="jobs"><h3>Background jobs</h3>` +
    form(
      'jobs',
      `<label class="choice"><input type="checkbox" name="wakeOnJobEnd" value="on"${v.wakeOnJobEnd ? ' checked' : ''}>` +
        `<span>Look over finished jobs<small>When a job ${esc(shown)} started ends, ${esc(shown)} gets a short turn, without tools, to read the result.</small></span></label>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    `</section>`

  // ---- task threads: kept until the owner deletes them, only shown when there are some
  const tasks = v.taskThreads ?? 0
  const threadsWord = `${n(tasks)} task thread${tasks === 1 ? '' : 's'}`
  const tasksCard = tasks
    ? `<section class="card" id="tasks"><h3>Task threads</h3>` +
      form(
        'delete-tasks',
        `<label class="choice"><input type="checkbox" name="confirm" value="yes" required><span>Delete ${threadsWord} and every message, tool call and result in them<small>This can't be undone.</small></span></label>` +
          `<p><button class="small k-danger-go">Delete ${threadsWord}</button></p>`,
      ) +
      `</section>`
    : ''

  // ---- archived threads: restore, or delete for good (confirmed in the row, FORMS_JS)
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const archived = v.archivedThreads ?? []
  const archivedCard = archived.length
    ? `<section class="card" id="archived"><h3>Archived threads</h3>` +
      `<ul class="k-list">` +
      archived
        .map(
          (t) =>
            `<li class="k-row"><span class="k-main"><span class="k-title">${esc(t.name)}</span>` +
            `<span class="k-sub">Archived ${day(t.archivedAt)} · last message ${day(t.updatedAt)}</span>` +
            `<span class="k-sub k-ask">Delete this thread for good? ${esc(shown)}'s memory stays.</span></span>` +
            `<span class="k-do"><button type="button" class="k-quiet" data-ask>Delete</button>` +
            form('restore-thread', `${hidden('thread', t.rkey)}<button class="small">Restore</button>`) +
            `</span>` +
            `<span class="k-do k-ask"><button type="button" class="k-quiet" data-cancel>Cancel</button>` +
            form('delete-thread', `${hidden('thread', t.rkey)}<button class="small k-danger-go">Delete</button>`) +
            `</span></li>`,
        )
        .join('') +
      `</ul></section>`
    : ''

  // ---- computers and always-allow rules
  const computerList = v.computers.length
    ? form(
        'computers',
        v.computers
          .map(
            (c) =>
              `<label class="choice"><input type="checkbox" name="computer" value="${esc(c.name)}"${c.allowed ? ' checked' : ''}>` +
              `<span>${esc(c.name)} <span class="status${c.online ? ' up' : ''}"><span class="dot"></span>${c.online ? 'online' : 'offline'}</span></span></label>`,
          )
          .join('') + `<p><button class="small">Save</button></p>`,
      )
    : `<p class="muted">No computers yet. <a href="/computers">Add one</a>.</p>`
  const computersCard =
    `<section class="card" id="computers"><h3>Computers</h3>` +
    computerList +
    `</section>`

  // ---- what runs without asking, per computer
  const modeLabel = { ask: 'Ask me first', allow: 'Always allow', deny: 'Never allow' } as const
  const toolHelp: Record<string, string> = { bash: 'run commands', edit: 'edit files', write: 'write files' }
  const ruleForm = (c: { computer: string; rules: ComputerRules }) =>
    `<section class="rules-for"><h3>${esc(c.computer)}${SAVED}</h3>` +
    form(
      'rules',
      hidden('computer', c.computer) +
        `<div class="modes">` +
        RULE_TOOLS.map((tool) => {
          const mode = toolMode(c.rules, tool)
          return (
            `<label class="mode"><span><code>${tool}</code> <small>${toolHelp[tool]}</small></span>` +
            `<select name="tool:${tool}" aria-label="${tool} on ${esc(c.computer)}">` +
            (['ask', 'allow', 'deny'] as const).map((m) => `<option value="${m}"${m === mode ? ' selected' : ''}>${modeLabel[m]}</option>`).join('') +
            `</select></label>`
          )
        }).join('') +
        `</div>` +
        `<div class="num"><label for="allow-${esc(c.computer)}">Commands that run without asking</label>` +
        `<textarea class="code" id="allow-${esc(c.computer)}" name="allowCommands" rows="3" spellcheck="false" placeholder="git status&#10;npm test">${esc(c.rules.allowCommands.join('\n'))}</textarea>` +
        `</div>` +
        `<div class="num"><label for="deny-${esc(c.computer)}">Commands ${esc(shown)} may never run</label>` +
        `<textarea class="code" id="deny-${esc(c.computer)}" name="denyCommands" rows="3" spellcheck="false" placeholder="rm -rf&#10;git push --force">${esc(c.rules.denyCommands.join('\n'))}</textarea>` +
        `</div>`,
      'autosave',
    ) +
    `</section>`
  const rulesCard =
    `<section class="card" id="rules"><h3>What runs without asking</h3>` +
    // How commands match lives in the docs (computers#change-the-rules), not here (no helper sentences, Cameron 2026-12-09).
    (v.rules.length ? v.rules.map(ruleForm).join('') : '') +
    `<p class="rules-doc"><a href="/docs/computers#change-the-rules" target="_blank" rel="noopener">How rules match</a></p>` +
    `</section>`

  // ---- sites web_fetch reads without asking (src/fetch-domains.ts)
  const sites = v.fetchDomains ?? []
  const sitesCard =
    `<section class="card" id="sites"><h3>Sites ${esc(shown)} reads without asking</h3>` +
    (sites.length
      ? `<ul class="rows">` +
        sites.map((d) => `<li><span class="what"><code>${esc(d)}</code></span>` + form('site-remove', hidden('domain', d) + `<button class="k-quiet">Remove</button>`) + `</li>`).join('') +
        `</ul>`
      : `<p class="muted">None yet.</p>`) +
    form(
      'site-add',
      `<div class="num"><label for="site-host">Site</label><input id="site-host" name="domain" placeholder="github.com or *.example.com" spellcheck="false" autocapitalize="off" required></div>` +
        `<div class="field"><button class="small">Allow site</button></div>`,
    ) +
    `</section>`

  // ---- an agent on its owner's account: one sign-in grants every service (oauth.ts withAllServices). Shown only while
  // the latest sign-in lacks some of it; the button signs in again asking for all of it.
  const missing = v.accessKnown ? (v.access ?? []).filter((a) => !a.granted) : []
  const accessCard = missing.length
    ? `<section class="card" id="access"><h3>Finish signing in</h3>` +
      `<ul class="rows"><li><span class="what">${esc(missing.map((a) => a.what).join(', '))}<span class="tag">not allowed</span></span>` +
      form('grant-access', missing.map((a) => hidden('scope', a.scope)).join('') + `<button class="small">Sign in again</button>`) +
      `</li></ul></section>`
    : ''

  // ---- authenticated XRPC calls (ai.languid.xrpc.call): methods by NSID, and the older whole-service grants
  const methodRules = v.methodRules ?? []
  const serviceRules = v.serviceRules ?? []
  const ruleTag = (r: PolicyRule) => (r.effect === 'approve' ? '<span class="tag">asks first</span>' : '<span class="tag on">allowed</span>')
  const rows = [
    ...methodRules.map(
      (r) =>
        `<li><span class="what"><code>${esc(r.xrpc!)}</code>${ruleTag(r)}` +
        `<small>${r.xrpc!.endsWith('.*') ? `Every method under ${esc(r.xrpc!.slice(0, -2))}` : 'This method'}, on any service, as ${esc(v.handle)}</small></span>` +
        form('method-remove', hidden('rule', JSON.stringify(r)) + `<button class="k-quiet">Remove</button>`) +
        `</li>`,
    ),
    ...serviceRules.map(
      (r) =>
        `<li><span class="what"><code>${esc(serviceLabel(r.service!))}</code>${ruleTag(r)}<span class="tag">every method</span>` +
        `<small>${r.service === 'pds' ? `Any call to ${esc(shown)}’s own account server` : `Any call to ${esc(r.service!)} as ${esc(v.handle)}`}. Saved before approvals went by method.</small></span>` +
        form('service-remove', hidden('rule', JSON.stringify(r)) + `<button class="k-quiet">Remove</button>`) +
        `</li>`,
    ),
  ]
  const servicesCard =
    `<section class="card" id="services"><h3>Calls ${esc(shown)} makes without asking</h3>` +
    `<p class="muted">${esc(shown)} makes these calls to Bluesky and other services as <b>${esc(v.handle)}</b>. Always allow on an approval adds its method here.</p>` +
    (rows.length ? `<ul class="rows">${rows.join('')}</ul>` : `<p class="muted">None yet.</p>`) +
    form(
      'method-add',
      `<div class="num"><label for="method-nsid">Method</label><input id="method-nsid" name="nsid" placeholder="app.bsky.feed.*" spellcheck="false" autocapitalize="off" required>` +
        `<small>A method (<code>app.bsky.feed.getTimeline</code>), or a namespace for all of its methods (<code>app.bsky.feed.*</code>).</small></div>` +
        `<div class="field"><select name="effect" aria-label="Approval"><option value="allow">Without asking</option><option value="approve">Ask me first</option></select>` +
        `<button class="small">Allow method</button></div>`,
    ) +
    `</section>`

  // ---- record writes
  const whereLabel = (r: PolicyRule) => (r.foreign ? 'in other accounts’ repos, such as Tangled repositories' : r.repo === 'self' ? 'in the private space' : r.repo === 'network' ? 'on the public account' : 'in the private space and on the public account')
  const writeList = v.writeRules.length
    ? `<ul class="rows">` +
      v.writeRules
        .map(
          (r) =>
            `<li><span class="what"><code>${esc(r.collection!)}${r.rkey ? `/${esc(r.rkey)}` : ''}</code>${r.effect === 'approve' ? '<span class="tag">asks first</span>' : '<span class="tag on">allowed</span>'}` +
            `<small>Create, replace and delete ${r.rkey ? 'that item' : 'this kind of data'} ${whereLabel(r)}</small></span>` +
            form('write-remove', hidden('rule', JSON.stringify(r)) + `<button class="k-quiet">Remove</button>`) +
            `</li>`,
        )
        .join('') +
      `</ul>`
    : `<p class="muted">None.</p>`
  const writesCard =
    `<section class="card" id="writes"><h3>Data scripts can save</h3>` +
    `<p class="muted">Kinds of data ${esc(shown)}’s scripts may create, change and delete. Data in the private space stays private; data on ${esc(v.handle)}’s public account anyone can read. Languid’s own data is always off limits.</p>` +
    writeList +
    form(
      'write-add',
      `<div class="num"><label for="write-collection">Kind of data</label><input id="write-collection" name="collection" placeholder="app.bsky.feed.post" spellcheck="false" autocapitalize="off" required>` +
        `<small>Its ID, such as <code>app.bsky.feed.like</code> for Bluesky likes. <code>*</code> matches any.</small></div>` +
        `<div class="num"><label for="write-rkey">One item’s key (optional)</label><input id="write-rkey" name="rkey" placeholder="self" spellcheck="false" autocapitalize="off">` +
        `<small>Leave empty for every item.</small></div>` +
        `<div class="field"><select name="where" aria-label="Where"><option value="network">Public account</option><option value="self">Private space</option><option value="both">Both</option><option value="other">Other accounts’ repos</option></select>` +
        `<select name="effect" aria-label="Ask first"><option value="approve">Ask me first</option><option value="allow">Without asking</option></select>` +
        `<button class="small">Allow</button></div>`,
    ) +
    `</section>`

  // ---- script permissions (advanced)
  const policyCard =
    `<section class="card" id="scripts">` +
    `<p class="muted">API methods ${esc(shown)}’s scripts may call. First match wins: <code>allow</code>, <code>approve</code> (ask first) or <code>deny</code>; no match is denied. Account, credential, identity and moderation methods are always denied.</p>` +
    `<p>${v.policy === undefined ? `${esc(shown)} uses the default rules.` : `${esc(shown)} uses custom rules.`}</p>` +
    form(
      'policy',
      `<textarea class="code" name="policy" rows="12" spellcheck="false" aria-label="Script permission rules, as JSON">${esc(v.policy ?? v.defaultPolicy)}</textarea>` +
        `<p class="muted" style="font-size:.85rem">Each rule: <code>{"method": "...", "effect": "allow"}</code>, optionally with <code>"collection"</code>, <code>"rkey"</code>, <code>"repo"</code> (<code>self</code> or <code>network</code>), <code>"service"</code> and <code>"xrpc"</code>. At most ${SETTINGS_LIMITS.policyRules}.</p>` +
        `<p><button class="small">Save rules</button></p>`,
    ) +
    (v.policy === undefined ? '' : form('policy-default', `<button class="small" title="Drop the custom rules and go back to the default">Use the default rules</button>`)) +
    `</section>`

  // ---- error reports
  const t = v.telemetry
  let reportsCard = ''
  if (t) {
    const who = `<b>${esc(t.recipient.handle)}</b>`
    const state = t.shared
      ? `<p>Shared with ${who}, who maintains Languid.</p>` +
        form('telemetry-stop', `<button class="small">Stop sharing</button>`)
      : (t.sharing ? `<p>Not shared. You said no${t.sharing.decidedAt ? ` on ${esc(t.sharing.decidedAt.slice(0, 10))}` : ''}.</p>` : `<p><b>Share these with ${who}?</b> They maintain Languid.</p>`) +
        `<div class="field">` +
        form('telemetry-share', `<button class="small">Share</button>`) +
        (t.sharing ? '' : form('telemetry-stop', `<button class="small">No thanks</button>`)) +
        `</div>`
    const fb = t.feedback ?? []
    const feedbackList = fb.length
      ? `<h3>Feedback from ${esc(shown)}</h3><ul class="rows">` +
        fb
          .map(
            (f) =>
              `<li><span class="what"><span class="tag">${esc(f.kind)}</span> ${esc(f.text.length > 300 ? f.text.slice(0, 299) + '…' : f.text)}` +
              `<small>${esc(f.createdAt.replace('T', ' ').slice(0, 16))} UTC${f.provider ? ` · ${esc(f.provider)}/${esc(f.model ?? '')}` : ''}</small></span>` +
              (f.text.length > 300 ? `<details><summary>All of it</summary><pre>${esc(f.text)}</pre></details>` : '') +
              (f.reply
                ? `<span class="what reply"><span class="tag">${esc(f.reply.status)}${f.reply.version ? ` ${esc(f.reply.version)}` : ''}</span> Languid's maintainer: ${esc(f.reply.text)}` +
                  `<small>${esc(f.reply.createdAt.replace('T', ' ').slice(0, 16))} UTC${f.reply.delivered ? ` · ${esc(shown)} has seen the reply` : ''}</small></span>`
                : '') +
              `</li>`,
          )
          .join('') +
        `</ul>` +
        ((t.feedbackCount ?? 0) > fb.length ? `<p class="muted">The latest ${fb.length} of ${n(t.feedbackCount!)}.</p>` : '')
      : ''
    const list = t.recent.length
      ? `<ul class="rows">` +
        t.recent
          .map(
            (r) =>
              `<li><span class="what"><code>${esc(r.name)}</code><span class="tag">${esc(r.source)}</span> ${esc(r.message.length > 200 ? r.message.slice(0, 199) + '…' : r.message)}` +
              `<small>${esc(r.createdAt.replace('T', ' ').slice(0, 16))} UTC${r.method ? ` · ${esc(r.method)}` : ''}${r.provider ? ` · ${esc(r.provider)}/${esc(r.model ?? '')}` : ''}${r.version ? ` · ${esc(r.version)}` : ''}</small></span>` +
              (r.stack ? `<details><summary>Stack</summary><pre>${esc(r.stack)}</pre></details>` : '') +
              `</li>`,
          )
          .join('') +
        `</ul>` +
        (t.count > t.recent.length ? `<p class="muted">The latest ${t.recent.length} of ${n(t.count)}.</p>` : '') +
        ''
      : `<p class="muted">No errors so far.</p>`
    const clear = t.recent.length || fb.length ? form('telemetry-clear', `<button class="k-quiet">Delete all reports and feedback</button>`) : ''
    reportsCard =
      `<section class="card" id="errors"><h3>Error reports</h3>` +
      `<p class="muted">What failed and where, with secrets removed, and feedback ${esc(shown)} sends. Never your messages, prompts or tool output.</p>` +
      state +
      list +
      feedbackList +
      clear +
      `</section>`
  }

  const about =
    `<section class="card" id="about"><h3>About</h3><dl class="facts">` +
    `<dt>Display name</dt><dd>${esc(shown)}</dd>` +
    `<dt>Handle</dt><dd>${esc(v.handle)}</dd>` +
    (v.ownAccount ? '' : `<dt>Name</dt><dd>${esc(v.agent)}</dd>`) +
    `<dt>DID</dt><dd><code>${esc(v.did)}</code></dd>` +
    `</dl></section>`

  // ---- MCP servers (Tools tab): each server is one row that opens to its tools; what needs you is open already.
  const mcp = v.mcp ?? { servers: [], local: [] }
  const modeWord = { ask: 'Ask', always: 'Always', never: 'Never' } as const
  // One line per tool. Only Changed gets a tag: it's the one state that needs the owner. A tool not set yet shows its
  // default (Always if the server marks it read-only, else Ask), which is what it does now.
  const toolRow = (t: McpToolView) =>
    `<li><details class="what"><summary><span class="t">${esc(t.title || t.name)}</span>` +
    (t.changed ? tag('Changed', 'on') : '') +
    (t.description ? `<span class="d">${esc(t.description)}</span>` : '') +
    `</summary>` +
    (t.description ? `<p>${esc(t.description)}</p>` : '') +
    `</details>` +
    hidden(`hash:${t.name}`, t.hash) +
    segmented({ name: `mode:${t.name}`, label: t.title || t.name, value: t.mode, size: 'sm', options: (['ask', 'always', 'never'] as const).map((m) => [m, modeWord[m]]) }) +
    `</li>`
  const signInBox = (s: McpServerView, where: string) =>
    `<div class="k-next"><p><b>Sign in to ${where}</b></p>` +
    form('mcp-signin', hidden('slug', s.slug) + `<button class="small fill">Sign in</button>`) +
    `</div>` +
    `<details class="mcp-other"><summary>Use a client ID or an API key</summary>` +
    form(
      'mcp-signin',
      hidden('slug', s.slug) +
        `<div class="field mcp-field"><input name="clientId" placeholder="Client ID" aria-label="Client ID" autocomplete="off" spellcheck="false" required>` +
        `<input name="clientSecret" type="password" placeholder="Client secret (optional)" aria-label="Client secret" autocomplete="off"><button class="small">Sign in</button></div>`,
    ) +
    form(
      'mcp-key',
      hidden('slug', s.slug) +
        `<div class="field mcp-field"><input name="key" type="password" placeholder="API key" aria-label="API key" autocomplete="off" required>` +
        `<input name="header" placeholder="Header (Authorization)" aria-label="Header" spellcheck="false" autocapitalize="off"><button class="small">Save key</button></div>`,
    ) +
    `</details>`
  const serverBlock = (s: McpServerView) => {
    const readOnly = s.tools.filter((t) => t.readOnly && t.mode !== 'always').length
    const status =
      s.status === 'offline' ? tag('Offline')
      : s.status === 'checking' ? tag('Checking')
      : s.status === 'auth' ? tag('Needs sign-in')
      : s.status === 'error' ? tag('Unreachable', 'bad')
      : ''
    const where = s.url ? esc(new URL(s.url).host) : `${esc(s.server ?? '')} on ${esc(s.computer ?? '')}`
    const offerSignIn = s.status === 'auth' || (s.url && (s.status === 'error' || (s.status === 'checking' && !s.signedIn)))
    const needs = offerSignIn || s.status === 'error' || s.tools.some((t) => t.changed)
    const count = s.tools.length ? `${s.tools.length} tool${s.tools.length === 1 ? '' : 's'}` : ''
    const always = s.tools.filter((t) => t.mode === 'always').length
    const off = s.tools.filter((t) => t.mode === 'never').length
    const signed = s.signedIn === 'key' ? 'key saved' : s.signedIn ? (s.account === 'agent' ? `as ${v.handle}` : 'signed in') : ''
    return (
      `<li><details class="mcp-srv"${needs ? ' open' : ''}><summary class="k-row"><span class="k-av" aria-hidden="true">${esc((s.slug.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase())}</span>` +
      `<span class="k-main"><span class="k-title">${esc(s.slug)}</span><span class="k-sub">${where}${count ? ` · ${count}` : ''}${always ? ` · ${always} without asking` : ''}${off ? ` · ${off} off` : ''}${signed && s.status === 'ok' ? ` · ${signed}` : ''}</span></span>` +
      `${status}${CHEVRON}</summary><div class="mcp-body">` +
      (s.message && s.status !== 'ok' && s.status !== 'auth' ? `<p class="k-tip">${esc(s.message)}</p>` : '') +
      (offerSignIn ? (s.account === 'agent' ? `<div class="k-next">${form('mcp-connect', hidden('slug', s.slug) + `<button class="small fill">Connect ${esc(v.handle)}</button>`)}</div>` : signInBox(s, where)) : '') +
      (s.tools.length
        ? form(
            'mcp-tools',
            hidden('slug', s.slug) +
              `<ul class="mcp-tools">${s.tools.map(toolRow).join('')}</ul>` +
              `<div class="mcp-actions"><button class="small fill">Save</button>` +
              (readOnly ? `<button class="small" name="readonly" value="1" title="The server labels these read-only. Check them before you allow them.">Always allow read-only (${readOnly})</button>` : '') +
              `</div>`,
          )
        : '') +
      `<div class="mcp-foot">` +
      (s.url && s.signedIn && s.account !== 'agent' ? form('mcp-signout', hidden('slug', s.slug) + `<button class="k-quiet" title="Sign out of ${where} for all your agents">Sign out</button>`) : '') +
      form('mcp-remove', hidden('slug', s.slug) + `<button class="k-quiet">${s.account === 'agent' ? 'Disconnect' : `Remove ${esc(s.slug)}`}</button>`) +
      `</div></div></details></li>`
    )
  }
  const remote = mcp.servers.filter((s) => s.url)
  const mcpCard =
    `<section class="card" id="mcp"><h3>MCP servers</h3>` +
    (mcp.tampered ? `<p class="notice error" role="alert">These settings weren't saved by Languid, so every server is off. Save each server's tools again to turn them back on.</p>` : '') +
    (remote.length ? `<ul class="k-list mcp-list">${remote.map(serverBlock).join('')}</ul>` : '') +
    // The catalog's servers not added yet (src/connections.ts): one click each, then the vendor's sign-in when it needs one.
    (v.mcpConnections?.length
      ? `<ul class="k-list mcp-list">${v.mcpConnections
          .map((c) => `<li><div class="k-row"><span class="k-av" aria-hidden="true">${esc(c.name.slice(0, 1))}</span><span class="k-main"><span class="k-title">${esc(c.name)}</span><span class="k-sub">${esc(`${c.what} · ${c.auth}`)}</span></span>${form('mcp-connection', hidden('id', c.id) + '<button class="small">Connect</button>')}</div></li>`)
          .join('')}</ul>`
      : '') +
    CONNECT_APPS.filter((a) => !remote.some((s) => s.url === a.url && s.account === 'agent'))
      .map((a) => form('connect-app', hidden('app', a.id) + `<button class="small">Connect ${esc(a.name)}</button>`))
      .join('') +
    form(
      'mcp-add',
      `<div class="k-inline mcp-add"><input id="mcp-url" name="url" type="url" placeholder="https://mcp.example.com/mcp" aria-label="MCP server address" spellcheck="false" autocapitalize="off" required><button class="small${remote.length ? '' : ' fill'}">Add server</button></div>`,
    ) +
    `</section>`
  const localServers = mcp.servers.filter((s) => !s.url)
  const available = mcp.local.flatMap((c) => c.servers.filter((x) => !x.added).map((x) => ({ c, x })))
  const mcpLocalCard =
    `<section class="card" id="mcp-local"><h3>On your computers</h3>` +
    (localServers.length || available.length
      ? `<ul class="k-list mcp-list">` +
        localServers.map(serverBlock).join('') +
        available
          .map(
            ({ c, x }) =>
              `<li><div class="k-row"><span class="k-av" aria-hidden="true">${esc((x.name.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase())}</span>` +
              `<span class="k-main"><span class="k-title">${esc(x.name)}</span><span class="k-sub">${esc(c.computer)} · ${x.error ? esc(x.error) : `${x.tools} tool${x.tools === 1 ? '' : 's'}`}</span></span>` +
              (c.online ? '' : tag('Offline')) +
              form('mcp-local-add', hidden('computer', c.computer) + hidden('server', x.name) + `<button class="small">Add</button>`) +
              `</div></li>`,
          )
          .join('') +
        `</ul>`
      : // Nothing yet: the two commands that add one, each ready to copy.
        `<dl class="mcp-cmds">` +
        LOCAL_COMMANDS.map(([label, cmd]) => `<dt>${esc(label)}</dt><dd class="cmd"><pre><code>${esc(cmd)}</code></pre>${copyButton({ text: cmd, label: 'Copy command' })}</dd>`).join('') +
        `</dl>`) +
    `</section>`

  // ---- move: to another account the owner has, which signs in to take it (src/transfer.ts).
  const moveCard =
    v.opsAccount || v.ownAccount
      ? ''
      : `<section class="card" id="move"><h3>Move to another account</h3>` +
        `<p class="muted">Credit, model connections and paid seats stay with this account.</p>` +
        form(
          'move',
          `<div class="field"><input name="account" placeholder="you.bsky.social" aria-label="Handle of the account to move it to" autocomplete="off" autocapitalize="off" spellcheck="false" required><button class="small">Move</button></div>`,
        ) +
        `</section>`

  // ---- delete: last, apart from the rest, and only with the handle typed out.
  const deleteCard =
    `<section class="card danger" id="delete"><h3>Delete agent</h3>` +
    `<p class="muted">Stops every run and deactivates ${esc(shown)}’s account. The handle stays taken. After ${DELETE_GRACE_DAYS} days, the account and everything in it are deleted for good.</p>` +
    form(
      'delete',
      `<div class="field"><input name="confirm" placeholder="${esc(v.handle)}" aria-label="Type ${esc(v.handle)} to confirm" autocomplete="off" autocapitalize="off" spellcheck="false" required><button class="small k-danger-go">Delete ${esc(shown)}</button></div>` +
        `<p class="muted">Type <b>${esc(v.handle)}</b> to confirm.</p>`,
    ) +
    `</section>`

  // ---- what the agent can do: one list, each row Always, Ask or Never (abilities.ts)
  const choiceWord: Record<Choice, string> = { always: 'Always', ask: 'Ask', never: 'Never' }
  const toChoice = (m: string): Choice => (m === 'allow' ? 'always' : m === 'deny' ? 'never' : 'ask')
  const seg = (name: string, label: string, current: string, options: [string, string][]) =>
    segmented({ name, label, value: current, options })
  const threeWay = (name: string, label: string, current: Choice) => seg(name, label, current, (['always', 'ask', 'never'] as const).map((c) => [c, choiceWord[c]]))
  const chips = (xs: string[]) => (xs.length ? `<span class="chips">${xs.map((x) => `<span class="chip">${esc(x)}</span>`).join('')}</span>` : '')
  const row = (label: string, control: string, extra = '', id = '') => `<li${id ? ` id="${id}"` : ''}><span class="what">${esc(label)}${extra}</span>${control}</li>`
  const groupHead = (name: string) => `<li class="group">${esc(name)}</li>`
  const policyRules = v.policyRules ?? []
  const abilityRows = [...new Set(ABILITIES.map((a) => a.group))].map(
    (g) => groupHead(g) + ABILITIES.filter((a) => a.group === g).map((a) => row(a.label, threeWay(`ab:${a.id}`, a.label, abilityChoice(policyRules, a)))).join(''),
  )
  const msg = v.messaging ?? { who: 'me' as const, allow: [], deny: [] }
  const peopleRows =
    groupHead('People') +
    row(
      `Who can message ${shown}`,
      // Four choices don't fit a phone as a segmented control: a menu.
      `<select name="who" aria-label="Who can message ${esc(shown)}">${(['me', 'chosen', 'follows', 'anyone'] as const).map((w) => `<option value="${w}"${w === msg.who ? ' selected' : ''}>${WHO_LABEL[w]}</option>`).join('')}</select>`,
      // Each chip removes that account from the list when pressed (the form's Save, with `unlist`).
      [...msg.allow.map((a) => ['Always', a] as const), ...msg.deny.map((a) => ['Never', a] as const)].length
        ? `<span class="chips">${[...msg.allow.map((a) => ['Always', a] as const), ...msg.deny.map((a) => ['Never', a] as const)]
            .map(([w, a]) => `<button class="chip" name="unlist" value="${esc(a.did)}" title="Remove ${esc(a.handle)} from the list" aria-label="Remove ${esc(a.handle)} (${w})">${w} ${esc(a.handle)} ×</button>`)
            .join('')}</span>`
        : '',
      'messaging',
    ) +
    row(
      'Members',
      `<input class="member-add" name="member" placeholder="Add a handle" aria-label="Add a member to ${esc(shown)} by handle" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="253">`,
      (v.members ?? []).length
        ? `<span class="chips">${(v.members ?? []).map((a) => `<button class="chip" name="unmember" value="${esc(a.did)}" title="Remove ${esc(a.handle)} from members" aria-label="Remove ${esc(a.handle)} from members">${esc(a.handle)} ×</button>`).join('')}</span>`
        : '',
      'members',
    ) +
    // Who wakes it from its inbox (Cameron, 2026-12-16: "I don't see a way to configure wakes"): its rules are on Direct messages.
    (v.dmWakes ? row(`Who wakes ${shown}`, `<a class="k-btn" href="${base}/settings/messages#wake-on">${esc(v.dmWakes)}${CHEVRON}</a>`, '', 'wakes') : '') +
    row('Limit guests', seg('limitGuests', 'Limit guests', v.limitGuests ? 'on' : 'off', [['off', 'Off'], ['on', 'On']]), '', 'limit-guests')
  // Wakes on Bluesky and Colibri's channels are on the agent's Apps (2026-12-16).
  const sp = v.spaces ?? { groups: [], colibri: false }
  const spaceRows = sp.groups.length ? groupHead('Spaces') + row('Groups', `<span class="tag">Reads and writes</span>`, chips(sp.groups)) : ''
  // Plain pages open unasked (methods.ts plainPublicPage); a link with a query string asks unless its site is listed.
  const webRows = groupHead('The web') + row('Open links', `<span class="tag">Always</span>`, chips(v.fetchDomains ?? []))
  const computerRows = v.rules.map(
    (c) =>
      groupHead(c.computer) +
      COMPUTER_ROWS.map((r) =>
        row(
          r.label,
          threeWay(`pc:${c.computer}:${r.id}`, `${r.label} on ${c.computer}`, toChoice(toolMode(c.rules, r.tools[0]))),
          r.id === 'bash' ? chips([...c.rules.allowCommands.map((x) => `Always ${x}`), ...c.rules.denyCommands.map((x) => `Never ${x}`)]) : '',
        ),
      ).join(''),
  )
  const everythingElse = row('Everything else', seg('approval', 'Everything else', v.approval ?? 'ask', [['allow', 'Always'], ['ask', 'Ask'], ['auto', 'Auto']]), '', 'approval')
  const abilitiesCard =
    `<section class="card" id="abilities"><h3>What ${esc(shown)} can do</h3>` +
    form('abilities', `<ul class="rows abilities">${peopleRows}${abilityRows.join('')}${spaceRows}${webRows}${computerRows.join('')}${everythingElse}</ul><p><button class="small">Save</button></p>`) +
    `</section>`
  // More rules and Script permissions are pages of their own (2026-12-16: every fold becomes its own page).
  const linkRow = (href: string, title: string, sub = '') =>
    `<li><a class="k-row" href="${esc(href)}"><span class="k-main"><span class="k-title">${esc(title)}</span>${sub ? `<span class="k-sub">${esc(sub)}</span>` : ''}</span>${CHEVRON}</a></li>`
  const moreCard =
    `<section class="card" id="more"><ul class="k-list">` +
    linkRow(`${base}/settings/rules`, 'More rules', 'Sites, services and kinds of data') +
    linkRow(`${base}/settings/scripts`, 'Script permissions', v.policy === undefined ? 'Default rules' : 'Custom rules') +
    `</ul></section>`
  const dataCard = `<section class="card" id="data"><ul class="k-list">${linkRow(`${base}/records`, 'Browse data')}</ul></section>`

  const cards: Record<string, string> = {
    name: nameCard,
    handle: handleCard,
    'app-passwords': v.opsAccount || v.ownAccount ? '' : appPasswordsCard(v.agent),
    model: modelCard,
    instructions: promptCard,
    'long-threads': compactionCard,
    jobs: jobsCard,
    archived: archivedCard,
    tasks: tasksCard,
    computers: computersCard,
    rules: rulesCard,
    mcp: mcpCard,
    'mcp-local': mcpLocalCard,
    abilities: abilitiesCard,
    more: moreCard,
    // Inside More rules (moreCard) and the list; their ids stay as anchors.
    approval: '',
    sites: '',
    access: accessCard,
    services: '',
    writes: '',
    scripts: '',
    errors: reportsCard,
    about,
    data: dataCard,
    move: moveCard,
    delete: deleteCard,
  }
  const settingsPath = `${base}/settings`
  // More rules and Script permissions: pages under Permissions.
  if (v.sub === 'rules' || v.sub === 'scripts') {
    const title = v.sub === 'rules' ? 'More rules' : 'Script permissions'
    return page(
      200,
      `${title} · Languid`,
      KIT_CSS +
        CSS +
        AGENT_HEAD('settings') +
        `<p class="k-crumb"><a href="${settingsPath}">Settings</a> / <a href="${settingsPath}/permissions">Permissions</a></p><div class="k-head"><div><h1>${title}</h1></div></div>` +
        toast(v.notice) +
        `<div class="set-sub">${v.sub === 'rules' ? sitesCard + servicesCard + writesCard : policyCard}</div>`,
      { path: `${settingsPath}/${v.sub}`, app: true, script: true },
    )
  }

  // One section on its own page: its cards, a group whose first card has the group's own name dropping that heading.
  const sectionBody = (id: string) => {
    const g = SETTINGS_TABS.find((x) => x.id === sectionTab(id))
    if (!g) return ''
    const html = g.sections.map((c) => cards[c]).filter(Boolean)
    if (!html.length) return ''
    let saved = ''
    const first = html[0].replace(new RegExp(`^(<section class="card[^"]*" id="[^"]+">)<h3>${g.label}((?: <span class="saved"[^>]*></span>)?)</h3>`), (_m, open: string, sv: string) => {
      saved = sv
      return open
    })
    return `<div class="set-sub">${saved ? `<p class="set-saved">${saved}</p>` : ''}${[first, ...html.slice(1)].join('')}</div>`
  }
  const label = (id: SettingsSection) => (id === 'model' ? 'Model' : id === 'apps' ? 'Apps' : (SETTINGS_TABS.find((x) => x.id === id)?.label ?? id))
  if (v.sub) {
    const title = label(v.sub)
    return page(
      200,
      `${title} · Languid`,
      KIT_CSS +
        CSS +
        AGENT_HEAD('settings') +
        `<p class="k-crumb"><a href="${settingsPath}">Settings</a></p><div class="k-head"><div><h1>${title}</h1></div></div>` +
        toast(v.notice) +
        sectionBody(v.sub),
      // Allow under Access goes on to a sign-in at the account's host: forms may lead there.
      { path: `${settingsPath}/${v.sub}`, app: true, script: true, formAction: "'self' https:" },
    )
  }

  // The index: a row per section with its current value, each opening the section's page.
  const reasoningWord = v.reasoning && v.reasoning !== 'off' ? ` · reasoning ${v.reasoning}` : ''
  const remoteServers = (v.mcp?.servers ?? []).filter((x) => x.url || x.computer)
  const tools = remoteServers.reduce((t, x) => t + x.tools.length, 0)
  const needsMcp = remoteServers.some((x) => x.status === 'auth' || x.status === 'error')
  const allowed = v.computers.filter((c) => c.allowed)
  const who = v.messaging ? WHO_LABEL[v.messaging.who] : WHO_LABEL.me
  const approval = v.approval === 'allow' ? 'Always' : v.approval === 'auto' ? 'Auto' : 'Ask'
  const promptLine = v.systemPrompt.trim() ? `${n([...v.systemPrompt].length)} characters` : 'None'
  const archivedN = v.archivedThreads?.length ?? 0
  const values: Record<SettingsSection, [string, string]> = {
    model: [`${currentModel?.name ?? current}${reasoningWord}`, ''],
    profile: [[v.displayName, v.handle].filter(Boolean).join(' · '), ''],
    instructions: [promptLine, ''],
    apps: [v.apps?.names.length ? v.apps.names.join(', ') : 'None', v.apps?.needsSignIn ? tag('Needs sign-in', 'bad') : ''],
    tools: [remoteServers.length ? `${n(remoteServers.length)} MCP server${remoteServers.length === 1 ? '' : 's'} · ${n(tools)} tool${tools === 1 ? '' : 's'}` : 'No MCP servers', needsMcp ? tag('Needs sign-in', 'bad') : ''],
    computers: [allowed.length ? allowed.map((c) => c.name).join(', ') : 'None', ''],
    permissions: [`Messages from ${who.toLowerCase()} · Everything else ${approval}`, ''],
    threads: [archivedN ? `${n(archivedN)} archived` : 'No archived threads', ''],
    advanced: [v.telemetry?.shared ? 'Error reports shared · Move, delete' : 'Error reports, move, delete', ''],
  }
  const href = (id: SettingsSection) => (id === 'apps' ? `${base}/apps` : `${settingsPath}/${id}`)
  const indexRows = SETTINGS_SECTIONS.map(
    (id) =>
      `<li><a class="k-row" href="${href(id)}"><span class="k-main"><span class="k-title">${label(id)}</span><span class="k-sub">${esc(values[id][0])}</span></span>${values[id][1]}${CHEVRON}</a></li>` +
      // Direct messages (src/dm-page.ts) sits after Permissions, for an agent with an inbox.
      (id === 'permissions' && v.dm ? `<li><a class="k-row" href="${settingsPath}/messages"><span class="k-main"><span class="k-title">Direct messages</span><span class="k-sub">${esc(v.dm)}</span></span>${CHEVRON}</a></li>` : ''),
  ).join('')
  return page(
    200,
    `Settings · Languid`,
    KIT_CSS + CSS + AGENT_HEAD('settings') + `<h1>Settings</h1>` + toast(v.notice) + `<ul class="k-list set-index">${indexRows}</ul>`,
    { path: settingsPath, app: true, script: true },
  )
}
