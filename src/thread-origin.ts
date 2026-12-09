/**
 * Threads someone outside Languid writes in: a Bluesky mention, a chat-app guest, a Colibri or group member, another
 * agent. Their text is in the thread's context, so no run there goes on Allow all or Auto: every call that asks goes
 * to the owner (Cameron, 2026-12-09: "the permissions seem to be on allow all, even though this was invoked by a Blue
 * Sky test"). The chat shows such a thread's permissions as Ask first.
 */

/** Ways a turn reaches an agent from outside: chat-app bots, Bluesky, Colibri, groups, agent messaging. */
export const OUTSIDE_VIAS: ReadonlySet<string> = new Set(['discord', 'telegram', 'bluesky', 'colibri', 'group', 'message', 'atproto'])

interface Turn {
  value: { thread: string; role: string; author: string; via?: string; guest?: string }
}

/**
 * Whether someone outside wrote a user turn in `thread`: a guest, anyone but the owner and the agent through an outside
 * way in, or a Bluesky wake at all (even the owner's mention carries the public thread's other posts).
 */
export function outsideThread(messages: readonly Turn[], thread: string, o: { owner: string; self: string }): boolean {
  return messages.some((m) => {
    const v = m.value
    if (v.thread !== thread || v.role !== 'user') return false
    if (v.guest || v.via === 'bluesky') return true
    return v.author !== o.owner && v.author !== o.self && OUTSIDE_VIAS.has(v.via ?? '')
  })
}

/** The approval a run in such a thread gets: Ask first instead of Allow all or Auto; Deny stays. */
export const outsideApproval = <M extends string>(mode: M): M | 'ask' => (mode === 'allow' || mode === 'auto' ? 'ask' : mode)
