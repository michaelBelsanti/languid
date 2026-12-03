import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { callIntention } from '../../src/tools.ts'

/**
 * The latest running call owns the loader; when it ends, any still running call does, and between
 * steps the latest step keeps it (as the web chat's run line), until the run ends.
 */
export function registerToolIntentStatus(pi: ExtensionAPI, attached: () => boolean) {
  const running = new Map<string, string>()
  let latest: string | undefined
  let shown: string | undefined
  const show = (ctx: ExtensionContext) => {
    const message = [...running.values()].at(-1) ?? latest
    if (message === shown) return
    shown = message
    if (ctx.hasUI) ctx.ui.setWorkingMessage(message)
  }
  const reset = (_event: unknown, ctx: ExtensionContext) => {
    running.clear()
    latest = undefined
    show(ctx)
  }

  pi.on('tool_execution_start', (event, ctx) => {
    if (!attached()) return
    const intention = callIntention(event.args)
    if (!intention) return
    // Keep the loader to one short line, even if a model supplied a multiline intention.
    latest = intention.replace(/\s+/g, ' ').trim().slice(0, 160)
    running.set(event.toolCallId, latest)
    show(ctx)
  })
  pi.on('tool_execution_end', (event, ctx) => {
    if (running.delete(event.toolCallId)) show(ctx)
  })
  // Also clear on interruption or session changes, even if no tool-end event arrives.
  pi.on('agent_end', reset)
  pi.on('session_start', reset)
  pi.on('session_shutdown', reset)
}
