// Which Languid thread a chat place talks in. One key function for every app; each app keeps the
// map (place key -> thread rkey) in its own state.

import type { InboundMessage, Place } from './types.ts'

/**
 * The key a place's thread is kept under in the app's routes. A guest's DM never shares the owner's
 * thread: it gets a key of its own, with the guest's id in it.
 */
export function routeKey(m: Pick<InboundMessage, 'place' | 'sender'>): string {
  return m.place.kind === 'dm' && m.sender.relation === 'guest' ? `${m.place.id}#${m.sender.id}` : m.place.id
}

/** The guard's key for a place, across bots and apps. */
export const placeKey = (m: Pick<InboundMessage, 'app' | 'bot'> & { place: Place }) => `${m.app}:${m.bot}:${m.place.id}`

/** Where an app keeps its routes. */
export interface RouteStore {
  get(key: string): string | undefined
  /** Keep `key` -> `thread`, before the run starts (tool selection and replies without `to` need it). Overheard: a route, but not a conversation of the agent's. */
  set(key: string, thread: string, o: { overheard: boolean }): void
}
