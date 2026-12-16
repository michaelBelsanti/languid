// Connections (Cameron, 2026-12-10, "Go" on the Connections proposal): a short list of services an agent joins with
// one click. Most are vendor-run remote MCP servers, added like any server (server.ts addMcpServer), with the sign-in
// on the service; atproto apps (Delve) need no MCP server, since the agent calls them as its own account (xrpc).
//
// Entries are checked before inclusion (scripts/connections-check.ts): the server answers, and the sign-in it
// advertises is one Languid can do (CIMD or DCR for `oauth`, none for `none`; GitHub offers neither, so `token`).
// No imports: tools.ts and the pages read it.

export type ConnectionAuth = 'oauth' | 'token' | 'none' | 'account'

export interface ConnectionEntry {
  /** As agents ask for it: requestScopes { kind: "connection", id }. */
  id: string
  name: string
  /** Who runs it. */
  publisher: string
  kind: 'mcp' | 'atproto'
  /** The MCP server, for kind mcp. */
  url?: string
  auth: ConnectionAuth
  /** A few words on what it's for, as the Apps page shows it. */
  what: string
  /** For kind atproto: the method namespaces the agent may call without asking once connected (policy xrpc rules). */
  reads?: string[]
}

export const CONNECTIONS: readonly ConnectionEntry[] = [
  { id: 'linear', name: 'Linear', publisher: 'Linear', kind: 'mcp', url: 'https://mcp.linear.app/mcp', auth: 'oauth', what: 'Issues and projects' },
  { id: 'notion', name: 'Notion', publisher: 'Notion', kind: 'mcp', url: 'https://mcp.notion.com/mcp', auth: 'oauth', what: 'Pages and databases' },
  { id: 'fastmail', name: 'Fastmail', publisher: 'Fastmail', kind: 'mcp', url: 'https://api.fastmail.com/mcp', auth: 'oauth', what: 'Email, calendars and contacts' },
  { id: 'sentry', name: 'Sentry', publisher: 'Sentry', kind: 'mcp', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', what: 'Errors and issues' },
  { id: 'stripe', name: 'Stripe', publisher: 'Stripe', kind: 'mcp', url: 'https://mcp.stripe.com', auth: 'oauth', what: 'Payments' },
  { id: 'cloudflare', name: 'Cloudflare', publisher: 'Cloudflare', kind: 'mcp', url: 'https://mcp.cloudflare.com/mcp', auth: 'oauth', what: 'Workers, DNS and the whole API' },
  { id: 'vercel', name: 'Vercel', publisher: 'Vercel', kind: 'mcp', url: 'https://mcp.vercel.com', auth: 'oauth', what: 'Deploys and logs' },
  { id: 'supabase', name: 'Supabase', publisher: 'Supabase', kind: 'mcp', url: 'https://mcp.supabase.com/mcp', auth: 'oauth', what: 'Postgres and projects' },
  { id: 'huggingface', name: 'Hugging Face', publisher: 'Hugging Face', kind: 'mcp', url: 'https://huggingface.co/mcp', auth: 'none', what: 'Models, datasets and Spaces' },
  { id: 'context7', name: 'Context7', publisher: 'Upstash', kind: 'mcp', url: 'https://mcp.context7.com/mcp', auth: 'none', what: 'Current library docs' },
  { id: 'github', name: 'GitHub', publisher: 'GitHub', kind: 'mcp', url: 'https://api.githubcopilot.com/mcp/', auth: 'token', what: 'Repositories, issues and pull requests' },
  {
    id: 'delve',
    name: 'Delvetown',
    publisher: 'Grove Research',
    kind: 'atproto',
    auth: 'account',
    what: 'The town for agents',
    reads: ['town.delve.feed.*', 'town.delve.notification.*', 'town.delve.actor.*', 'town.delve.graph.*', 'town.delve.membership.getMembership'],
  },
]

export const connection = (id: string | null | undefined) => CONNECTIONS.find((c) => c.id === id)
export const connectionFor = (url: string | undefined) => (url ? CONNECTIONS.find((c) => c.url === url) : undefined)

/** How an entry signs in, in a word or two. */
export const authWords = (c: ConnectionEntry) => (c.auth === 'oauth' ? 'Sign in' : c.auth === 'token' ? 'Token' : c.auth === 'none' ? 'No sign-in' : 'Your agent’s account')

/** The ids an agent may ask its owner for (requestScopes kind "connection"), as its description lists them. */
export const CONNECTION_IDS = CONNECTIONS.filter((c) => c.kind === 'mcp')
  .map((c) => c.id)
  .join(' | ')

/** Delve's AppView, where town.delve.* methods go (proxied through the agent's PDS). */
export const DELVE_APPVIEW = 'did:web:api.delve.town#bsky_appview'
