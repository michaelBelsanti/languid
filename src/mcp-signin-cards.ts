// MCP servers that stopped taking a stored sign-in: one Inbox card each until the owner signs in again (2026-12-11:
// Linear for shub.club and knotless for chemicalplant.zone failed on run after run, and nothing asked their owners).
// A card is set when a server refuses an OAuth sign-in Languid holds (401 after the refresh, or with no refresh token)
// and goes when a listing works again, the sign-in changes (a new one, or a sign-out), or the server is removed.
// Cards live in the host's kv_state (host.sqlite), so a restart keeps them; clients only render them.

import { hostStore } from './host-store.ts'

const NS = 'mcpSignIns'

/** One card: a server, whose sign-in (the owner's, or an agent's own: `principal`) it refused, and where to sign in again. */
export interface McpSignInCard {
  /** The person whose Inbox shows it. */
  owner: string
  /** Whose sign-in it was: the owner, or agent:<did>. */
  principal: string
  url: string
  /** The agent whose Tools settings start the sign-in, and the server's slug there. */
  agent: string
  slug: string
  /** The refused sign-in's mark (McpHost.credentialMark): a different one means the owner signed in again. */
  cred: string
  at: string
}

/** Where the cards are kept: the host store, or (no host store, in some tests) this process. */
export interface CardKv {
  allKv<T>(ns: string): Record<string, T>
  getKv<T>(ns: string, key: string): T | undefined
  setKv(ns: string, key: string, value: unknown): void
  deleteKv(ns: string, key: string): void
}

const memory = new Map<string, unknown>()
const memoryKv: CardKv = {
  allKv: <T>() => Object.fromEntries(memory) as Record<string, T>,
  getKv: <T>(_: string, k: string) => memory.get(k) as T | undefined,
  setKv: (_, k, v) => void memory.set(k, v),
  deleteKv: (_, k) => void memory.delete(k),
}
const kv = (): CardKv => hostStore() ?? memoryKv

const keyOf = (owner: string, principal: string, url: string) => `${owner} ${principal} ${url}`

/** The server refused the stored sign-in: put up its card, once (later turns that fail the same way change nothing). */
export function setCard(card: Omit<McpSignInCard, 'at'>, store: CardKv = kv()): boolean {
  const key = keyOf(card.owner, card.principal, card.url)
  const had = store.getKv<McpSignInCard>(NS, key)
  if (had && had.cred === card.cred) return false
  store.setKv(NS, key, { ...card, at: new Date().toISOString() })
  return true
}

/** The server works with this sign-in again, or it's gone: take its card down. */
export function clearCard(owner: string, principal: string, url: string, store: CardKv = kv()) {
  const key = keyOf(owner, principal, url)
  if (store.getKv(NS, key)) store.deleteKv(NS, key)
}

/**
 * The owner's cards, oldest first. `current` says what's true now: the sign-in's mark (undefined when there's none) and
 * whether the agent still has the server; a card whose sign-in changed, or whose server is gone, is taken down here.
 */
export function cardsFor(owner: string, current: (c: McpSignInCard) => { cred: string | undefined; hasServer: boolean }, store: CardKv = kv()): McpSignInCard[] {
  const out: McpSignInCard[] = []
  for (const [key, c] of Object.entries(store.allKv<McpSignInCard>(NS))) {
    if (c.owner !== owner) continue
    const now = current(c)
    if (now.cred !== c.cred || !now.hasServer) {
      store.deleteKv(NS, key)
      continue
    }
    out.push(c)
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

/** A server's name as the owner knows it: its host without api. or mcp. (mcp.linear.app is linear.app). */
export function serverName(url: string): string {
  try {
    return new URL(url).host.replace(/^(api|mcp)\./, '')
  } catch {
    return url
  }
}
