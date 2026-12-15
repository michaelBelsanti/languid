// An agent's MCP servers and what each of their tools may do, kept in its private space as one
// ai.languid.mcp.servers record (rkey "self"), signed by the host.
//
// The space is private but not only Languid's: an agent app password can write there too. So the
// host signs the record (HMAC-SHA256, key derived from LANGUID_SECRET_KEY) over the owner's DID,
// the agent's DID and the servers, and a record whose signature is missing or wrong counts as no
// record at all: no MCP tools. Nothing a space writer can do widens what the agent may call.
//
// Per tool: Ask, Always or Never. A tool the owner hasn't set yet starts at Always if the server marks it
// read-only, Ask otherwise; Never is only ever the owner's choice (Cameron, 2026-12-04). Each tool's
// setting carries a hash of its name, description and input schema as the owner saw them; when the
// server changes a tool, it goes back to Ask until the owner looks again (the settings page says
// "changed"). Always never covers a call whose arguments are over 2,000 characters.

import crypto from 'node:crypto'
import { dropped } from './dropped.ts'

export type McpMode = 'ask' | 'always' | 'never'
export const MCP_MODES: readonly McpMode[] = ['ask', 'always', 'never']

export interface McpToolSetting {
  mode: McpMode
  /** toolHash of the tool when the owner set its mode. */
  hash: string
}

export interface McpServerSetting {
  /** The prefix of its tools' names, unique per agent: letters, digits, _ and -. */
  slug: string
  /** A remote server: its https URL, called by the host. */
  url?: string
  /** A local server: the computer whose ~/.languid/mcp.json starts it, and its name there. */
  computer?: string
  server?: string
  tools: Record<string, McpToolSetting>
  /**
   * Whose account a remote server acts as: absent, the owner's (one sign-in for all their agents); "agent", this
   * agent's own, with a sign-in kept for this agent alone (mcpPrincipal).
   */
  account?: 'agent'
  /** A sign-in as the agent: who connected it and when, the client and what it was granted. The audit trail, in the agent's space. */
  connected?: { by: string; at: string; client?: string; scope?: string }
}

/** The key a remote server's sign-in is kept under: the owner's DID, or the agent's for a server that acts as the agent. */
export const mcpPrincipal = (owner: string, agentDid: string, s: Pick<McpServerSetting, 'account'>) => (s.account === 'agent' ? `agent:${agentDid}` : owner)

export interface McpServersRecord {
  servers: McpServerSetting[]
  updatedAt: string
  /** The host's HMAC over owner, agent and servers (mcpSignature). */
  signature?: string
}

/** Calls whose arguments are longer than this always ask, whatever the tool's mode. */
export const MAX_ALWAYS_ARGS = 2_000
/** More enabled MCP tools than this, and the model gets one mcp_tools tool that finds and calls them. */
export const MAX_DIRECT_TOOLS = 20
/** A server-written tool description, at most. */
export const MAX_DESCRIPTION = 1_000
/** A tool's input schema as JSON, at most; bigger tools aren't offered. */
export const MAX_SCHEMA_CHARS = 20_000
export const MAX_SERVERS = 20

/** JSON with object keys sorted, so the same value always hashes the same. */
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x))
}

/** A tool as the owner approved it: name, description and input schema. */
export function toolHash(t: { name: string; description?: string; inputSchema?: unknown }): string {
  return crypto.createHash('sha256').update(canonical([t.name, t.description ?? '', t.inputSchema ?? {}])).digest('base64url').slice(0, 32)
}

/** The record's signature: only the host, which has the secret, can make one. */
export function mcpSignature(secret: string, owner: string, agent: string, servers: McpServerSetting[]): string {
  const key = crypto.createHmac('sha256', secret).update('languid/mcp-config/v1').digest()
  return crypto.createHmac('sha256', key).update(canonical([owner, agent, servers])).digest('base64url')
}

/** The servers in a record, if the host signed it for this owner and agent; otherwise none. */
export function verifiedServers(secret: string, owner: string, agent: string, rec: unknown): McpServerSetting[] | undefined {
  const r = rec as McpServersRecord | undefined
  if (!r || !Array.isArray(r.servers) || typeof r.signature !== 'string') return undefined
  const want = Buffer.from(mcpSignature(secret, owner, agent, r.servers))
  const have = Buffer.from(r.signature)
  if (want.length !== have.length || !crypto.timingSafeEqual(want, have)) return undefined
  return r.servers
}

/** A record for these servers, signed. */
export function signedRecord(secret: string, owner: string, agent: string, servers: McpServerSetting[], now = new Date()): McpServersRecord {
  return { servers, updatedAt: now.toISOString(), signature: mcpSignature(secret, owner, agent, servers) }
}

const clean = (s: string) => s.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/_{2,}/g, '_').replace(/^[_-]+|[_-]+$/g, '')

/** A slug for a server: its name, or the main word of its host (mcp.linear.app is linear). */
export function slugFor(name: string, taken: Iterable<string> = []): string {
  let base = name
  try {
    const host = new URL(name).hostname.split('.').filter((p) => !/^(mcp|api|www|app|server|com|net|org|io|ai|dev|app|co)$/i.test(p))
    base = host[0] ?? new URL(name).hostname
  } catch (e) {
    dropped("an MCP server name that isn't a URL", e)
  }
  base = clean(base).toLowerCase().slice(0, 24) || 'server'
  const used = new Set(taken)
  if (!used.has(base)) return base
  for (let i = 2; ; i++) if (!used.has(`${base}${i}`)) return `${base}${i}`
}

/** The model's name for a server's tool: <slug>__<tool>, only [a-zA-Z0-9_-], at most 64 characters. */
export function mcpToolName(slug: string, tool: string): string {
  const name = `${slug}__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  if (name.length <= 64) return name
  const h = crypto.createHash('sha256').update(tool).digest('hex').slice(0, 6)
  return `${name.slice(0, 57)}_${h}`
}

/** Whether a tool name is an MCP tool's (built-in tools never have a double underscore). */
export const isMcpName = (name: string) => name === 'mcp_tools' || name === 'mcp_skill' || name.includes('__')

export interface ModeState {
  mode: McpMode
  /** The server changed the tool since the owner set its mode, so it's back to Ask. */
  changed?: boolean
  /** The owner hasn't set this tool yet: it has the default mode (defaultMode). */
  fresh?: boolean
}

type LiveTool = { name: string; description?: string; inputSchema?: unknown; annotations?: { readOnlyHint?: unknown } }

/** A tool the owner hasn't set: Always when the server marks it read-only, Ask otherwise. */
export const defaultMode = (live: LiveTool): McpMode => (live.annotations?.readOnlyHint === true ? 'always' : 'ask')

/** What a tool may do now, given its saved setting and the tool as the server describes it today. */
export function modeOf(setting: McpToolSetting | undefined, live: LiveTool): ModeState {
  if (!setting || !MCP_MODES.includes(setting.mode)) return { mode: defaultMode(live), fresh: true }
  if (setting.hash !== toolHash(live)) return { mode: setting.mode === 'never' ? 'never' : 'ask', changed: true }
  return { mode: setting.mode }
}

export interface McpDecision {
  effect: 'allow' | 'ask' | 'deny'
  reason: string
}

/** The arguments without call_intention, as the server will get them. */
export function argumentsSize(argumentsJson: string): number {
  try {
    const { call_intention: _i, ...rest } = JSON.parse(argumentsJson) ?? {}
    return JSON.stringify(rest).length
  } catch {
    return argumentsJson.length
  }
}

/** What a tool's mode says about one call. Machines and Auto mode never widen this. */
export function decideMcp(mode: McpMode, label: string, argumentsJson: string): McpDecision {
  if (mode === 'never') return { effect: 'deny', reason: `${label} is turned off in its settings` }
  if (mode === 'always') {
    if (argumentsSize(argumentsJson) > MAX_ALWAYS_ARGS) return { effect: 'ask', reason: `${label} has arguments over ${MAX_ALWAYS_ARGS.toLocaleString('en-US')} characters, so it asks first` }
    return { effect: 'allow', reason: `${label} always runs` }
  }
  return { effect: 'ask', reason: `${label} asks first` }
}

/** A server-written description, cut short, for the model. */
export function shortDescription(s: unknown): string {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''
  return t.length > MAX_DESCRIPTION ? `${t.slice(0, MAX_DESCRIPTION)}…` : t
}

/** The input schema the model gets: an object schema, or none if it's not usable or too big. */
export function usableSchema(s: unknown): Record<string, unknown> | undefined {
  const schema = s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : { type: 'object', properties: {} }
  if (schema.type !== undefined && schema.type !== 'object') return undefined
  if (JSON.stringify(schema).length > MAX_SCHEMA_CHARS) return undefined
  return { ...schema, type: 'object', properties: (schema.properties as object) ?? {} }
}
