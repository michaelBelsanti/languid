/**
 * Threads someone outside Languid writes in: a Bluesky mention, a chat-app guest, a Colibri or group member, another
 * agent. Their text is in the thread's context, so no run there goes on Allow all (Cameron, 2026-12-09: "the
 * permissions seem to be on allow all, even though this was invoked by a Blue Sky test"). Auto stays, and Allow all
 * becomes Auto: Auto judges each call against the owner's own latest message only (autoCheck in server.ts), so what
 * a guest wrote can't widen what gets approved. Forcing Ask first instead left Void silent in Colibri for want of a
 * yes the channel never showed (Cameron, 2026-12-09: "This should be on auto mode").
 */

/** Ways a turn reaches an agent from outside: chat-app bots, Bluesky, Colibri, groups, agent messaging. */
export const OUTSIDE_VIAS: ReadonlySet<string> = new Set(['discord', 'telegram', 'bluesky', 'delve', 'colibri', 'tangled', 'group', 'message', 'inbox', 'atproto'])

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
    if (v.guest || v.via === 'bluesky' || v.via === 'tangled') return true
    return v.author !== o.owner && v.author !== o.self && OUTSIDE_VIAS.has(v.via ?? '')
  })
}

/** The approval a run in such a thread gets: Auto instead of Allow all; Ask first, Auto and Deny stay. */
export const outsideApproval = <M extends string>(mode: M): Exclude<M, 'allow'> | 'auto' => (mode === 'allow' ? 'auto' : (mode as Exclude<M, 'allow'>))
