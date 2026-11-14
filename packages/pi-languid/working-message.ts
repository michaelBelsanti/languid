import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { callIntention } from '../../src/tools.ts'

/** The latest running call owns the loader; when it ends, fall back to any still running call. */
export function registerToolIntentStatus(pi: ExtensionAPI, attached: () => boolean) {
  const running = new Map<string, string>()
  const show = (ctx: ExtensionContext) => {
    if (ctx.hasUI) ctx.ui.setWorkingMessage([...running.values()].at(-1))
  }
  const reset = (_event: unknown, ctx: ExtensionContext) => {
    if (!running.size) return
    running.clear()
    show(ctx)
  }

  pi.on('tool_execution_start', (event, ctx) => {
    if (!attached()) return
    const intention = callIntention(event.args)
    if (!intention) return
    // Keep the loader to one short line, even if a model supplied a multiline intention.
    running.set(event.toolCallId, intention.replace(/\s+/g, ' ').slice(0, 160))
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
