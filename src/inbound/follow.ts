// Following a run a chat message started: approval questions to the owner as they come, typing while
// it works, one reminder when the agent ends a turn without answering what was addressed to it, and a
// short notice when it fails. One question the app refuses doesn't stop the rest.

import type { ApprovalEvent, RunView, Started } from './types.ts'

export interface FollowHooks {
  run(id: string): RunView | undefined
  /** Post the question to the owner (and remember it, to edit once answered). */
  ask(run: string, ev: ApprovalEvent): Promise<void>
  /** A call was answered, here, on the web or by the timeout. */
  decided(run: string, ev: { id: string; approved: boolean; reason?: string }): Promise<void>
  /** A question of this run is open (no typing meanwhile). */
  asking(run: string): boolean
  /** Show typing; resolves once the app took it. */
  typing?(): Promise<unknown> | void
  /** Send the one reminder turn. */
  remind(run: string): Promise<Started | undefined>
  /** Post a short notice that the run failed. */
  failed(error: string | undefined): Promise<void>
  note(text: string, error?: boolean): void
  /** The first sign of an answer (typing taken, or a reply sent). */
  answering?(): void
  /** The run (and any reminder) ended. */
  ended?(r: RunView, lastText: string): Promise<void>
  /** Stop following when this says so (the bot was removed). */
  gone?(): boolean
}

export interface FollowResult {
  replied: boolean
  /** What the runs followed cost, when the host says (USD). */
  usd: number
  status?: RunView['status']
}

const parseText = (args: string | undefined): string | undefined => {
  try {
    const t = JSON.parse(args ?? '')?.text
    return typeof t === 'string' && t.trim() ? t : undefined
  } catch {
    return undefined
  }
}

const parseReason = (args: string | undefined): string => {
  try {
    return String(JSON.parse(args ?? '')?.reason ?? '')
  } catch {
    return ''
  }
}

/**
 * Follow `start` until it ends. `quiet`: overheard, not addressed: no typing, and silence is fine.
 * The agent's plain text is private notes: only send_message reaches the app; a send or a dismiss
 * counts as an answer.
 */
export async function follow(h: FollowHooks, start: Started, o: { quiet?: boolean; pollMs?: number; typingMs?: number } = {}): Promise<FollowResult> {
  const addressed = !o.quiet
  let quiet = !!o.quiet
  let runId = start.run
  let seen = start.since
  let reminded = false
  let replied = false
  let lastText = ''
  let lastTyping = 0
  let usd = 0
  const pending = new Map<string, string>()
  for (;;) {
    if (h.gone?.()) return { replied, usd }
    const r = h.run(runId)
    if (!r) return { replied, usd }
    for (const ev of r.events.slice(seen)) {
      seen++
      if (ev.type === 'tool_call' && ev.tool === 'send_message' && ev.id) pending.set(ev.id, parseText(ev.arguments) ?? '')
      else if (ev.type === 'tool_result' && ev.tool === 'send_message' && ev.id && pending.has(ev.id)) {
        const caption = pending.get(ev.id)!
        pending.delete(ev.id)
        if (!ev.isError) {
          replied = true
          quiet = false
          lastText = caption || 'sent an attachment'
          h.answering?.()
        }
      } else if (ev.type === 'tool_call' && ev.tool === 'dismiss') {
        replied = true
        const reason = parseReason(ev.arguments)
        h.note(`chose not to answer${reason ? `: ${reason}` : ''}`)
      } else if (ev.type === 'approval' && ev.id) {
        await h.ask(runId, ev as ApprovalEvent).catch((err) => h.note(`couldn't post an approval question; it waits in the Inbox: ${err?.message ?? err}`, true))
      } else if (ev.type === 'decision' && ev.id) {
        await h.decided(runId, { id: ev.id, approved: !!ev.approved, ...(ev.reason ? { reason: ev.reason } : {}) }).catch((err) => h.note(`couldn't mark an approval question answered: ${err?.message ?? err}`, true))
      }
    }
    if (r.status !== 'running') {
      usd += r.usd ?? 0
      if (!replied && addressed && r.status === 'done' && !r.stopped) {
        if (!reminded) {
          reminded = true
          const next = await h.remind(runId).catch((err) => (h.note(`couldn't remind the agent: ${err?.message ?? err}`, true), undefined))
          if (next?.run && next.run !== runId) {
            h.note('the agent ended a turn without answering, so Languid sent one reminder')
            runId = next.run
            seen = next.since
            continue
          }
        } else h.note('the agent neither answered nor dismissed, even after a reminder', true)
      } else if (!replied && !addressed) h.note('stayed quiet')
      if (r.status === 'error' && !r.stopped) {
        h.note(`the run failed: ${r.error ?? 'unknown error'}`, true)
        await h.failed(r.error).catch((err) => h.note(`couldn't post that the run failed: ${err?.message ?? err}`, true))
      }
      await h.ended?.(r, lastText).catch((err) => h.note(`couldn't finish up after the run: ${err?.message ?? err}`, true))
      return { replied, usd, status: r.status }
    }
    if (!quiet && !h.asking(runId) && h.typing && Date.now() - lastTyping > (o.typingMs ?? 5000)) {
      lastTyping = Date.now()
      void Promise.resolve(h.typing()).then(() => h.answering?.(), () => undefined)
    }
    // Unref'd: following never keeps a process alive by itself.
    await new Promise((res) => setTimeout(res, o.pollMs ?? 700).unref?.())
  }
}
