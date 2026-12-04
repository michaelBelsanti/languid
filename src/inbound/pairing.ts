// Pairing (borrowed from OpenClaw and Hermes): someone the bot doesn't answer DMs it, gets a short
// one-time code, and the owner approves it from the Inbox or the bot's page. Approved senders are
// "paired": they can DM the agent, in threads of their own. Pure functions over the lists each bot
// keeps in state; the apps send the replies.

import crypto from 'node:crypto'

/** Who may DM a bot: only its owner (the default), owner and paired senders, anyone, or nobody. */
export type DmPolicy = 'owner' | 'pairing' | 'anyone' | 'off'

export const DM_POLICIES: readonly DmPolicy[] = ['owner', 'pairing', 'anyone', 'off']

/** The settings page's words for each. */
export const DM_LABEL: Record<DmPolicy, string> = { owner: 'Only me', pairing: 'Pairing', anyone: 'Anyone', off: 'Off' }

export const isDmPolicy = (x: unknown): x is DmPolicy => typeof x === 'string' && (DM_POLICIES as readonly string[]).includes(x)

export interface PairedSender {
  /** The app's id for the account. */
  id: string
  name: string
  handle?: string
  /** When the owner approved it. */
  at: string
}

export interface PairingRequest {
  code: string
  id: string
  name: string
  handle?: string
  /** Where to tell them they're paired: a Discord DM channel, a Telegram chat. */
  chat: string
  at: string
  expires: number
}

/** How long a code waits for the owner. */
export const PAIRING_TTL_MS = 3600_000
/** Requests waiting at once, per bot. */
export const MAX_PENDING = 3

/** No 0/O, 1/I/L: a code people can read out. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function pairingCode(): string {
  const bytes = crypto.randomBytes(8)
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')
}

/** Requests still waiting. */
export const pending = (list: PairingRequest[] | undefined, now = Date.now()) => (list ?? []).filter((r) => r.expires > now)

export const isPaired = (paired: PairedSender[] | undefined, id: string) => !!paired?.some((p) => p.id === id)

/**
 * A sender asks to pair. Their request while one waits (no new code), a new one when there's room,
 * or none when MAX_PENDING already wait. `list` is the new list to keep.
 */
export function requestPairing(
  list: PairingRequest[] | undefined,
  sender: { id: string; name: string; handle?: string; chat: string },
  now = Date.now(),
  code = pairingCode(),
): { list: PairingRequest[]; request?: PairingRequest; fresh: boolean } {
  const live = pending(list, now)
  const waiting = live.find((r) => r.id === sender.id)
  if (waiting) return { list: live, request: waiting, fresh: false }
  if (live.length >= MAX_PENDING) return { list: live, fresh: false }
  const request: PairingRequest = { code, id: sender.id, name: sender.name, ...(sender.handle ? { handle: sender.handle } : {}), chat: sender.chat, at: new Date(now).toISOString(), expires: now + PAIRING_TTL_MS }
  return { list: [...live, request], request, fresh: true }
}

/** Take a waiting request by its code (any case): the new list, and the request when it was waiting. */
export function takePairing(list: PairingRequest[] | undefined, code: string, now = Date.now()): { list: PairingRequest[]; request?: PairingRequest } {
  const live = pending(list, now)
  const want = code.trim().toUpperCase()
  const request = live.find((r) => r.code === want)
  return { list: live.filter((r) => r !== request), ...(request ? { request } : {}) }
}

/** Add an approved sender (once). */
export function addPaired(paired: PairedSender[] | undefined, r: { id: string; name: string; handle?: string }, now = Date.now()): PairedSender[] {
  return [...(paired ?? []).filter((p) => p.id !== r.id), { id: r.id, name: r.name, ...(r.handle ? { handle: r.handle } : {}), at: new Date(now).toISOString() }]
}

/** What the bot replies to someone waiting to pair. */
export const pairingReply = (code: string) => `Pairing code: ${code}. The bot's owner can approve it on Languid.`
export const PAIRING_FULL = 'Too many pairing requests are waiting. Try again later.'
export const pairedReply = (agent: string) => `Paired. You can message ${agent} here now.`

/** A waiting request as the Inbox and bot pages show it. */
export interface PairingRow {
  app: 'discord' | 'telegram'
  /** The bot's key: a Discord application id, a Telegram bot id. */
  bot: string
  botName: string
  agent: string
  code: string
  name: string
  handle?: string
  expires: number
}
