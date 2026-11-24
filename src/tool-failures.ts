// Failed tool calls in one run: what went wrong, said so the model can fix it; a tally that warns
// the model on the second identical failure and stops the run on the third, so a model that keeps
// making the same bad call doesn't spend the owner's credit until the step limit. Ops hear of each
// failure by tool and kind only (no arguments, no content).

/** The second identical failure in a run gets a warning in its result; the third stops the run. */
export const REPEAT_WARN = 2
export const REPEAT_STOP = 3

/** What kind of failure a call had, for ops. */
export type FailureKind = 'invalid' | 'unknown-tool' | 'blocked' | 'error' | 'truncated' | 'aborted'

/** A failed call, as ops see it. `fields` names the arguments validation rejected (schema names, never values). */
export interface ToolFailure {
  thread: string
  tool: string
  kind: FailureKind
  /** How many times in a row this call failed this way in the run. */
  repeat: number
  fields?: string[]
  provider?: string
  model?: string
}

/** A run stopped because one call kept failing the same way. */
export interface ToolLoop {
  thread: string
  tool: string
  count: number
  /** What went wrong, without the arguments the model sent. */
  error: string
  provider?: string
  model?: string
}

/** A validation error's text without the "Received arguments" pi-ai adds (those are the model's content). */
export const errorHead = (error: string) => error.split(/\n\s*Received arguments:/)[0].trim()

/** The arguments a validation error names: "  - to: missing" gives "to". */
export const invalidFields = (error: string) => [...errorHead(error).matchAll(/^\s*-\s*([\w./[\]-]+):/gm)].map((m) => m[1])

/**
 * A failed call's error, said so the model can fix it: a validation error lists each argument it
 * missed with what that argument is for, and says to call again with it.
 */
export function explainToolError(tool: { name: string; parameters?: any }, error: string, context: { routed?: boolean } = {}): string {
  if (!/^Validation failed/i.test(error)) return error
  const props = tool.parameters?.properties ?? {}
  const missing = [...errorHead(error).matchAll(/^\s*-\s*([\w-]+):\s*missing/gm)].map((m) => m[1])
  const lines = [errorHead(error)]
  for (const name of missing) {
    const d = props[name]?.description
    if (d) lines.push(`\`${name}\` is required here: ${d}`)
  }
  // A thread that no longer talks on Discord or Telegram (its channel moved to another thread):
  // there's nowhere to post without `to`, and plain text is what the owner sees.
  if (tool.name === 'send_message' && missing.includes('to') && !context.routed) {
    lines.push('This conversation is not connected to a Discord or Telegram chat right now, so there is nowhere to send without `to`. Your plain text reply is shown here. To post on Discord or Telegram, give `to` (discord_channels lists the places).')
  }
  lines.push(missing.length ? 'Call it again with every required argument, or answer in plain text.' : 'Fix the arguments and call it again, or answer in plain text.')
  return lines.join('\n')
}

/** The note added to a result that failed the same way twice in a run. */
export const repeatWarning = (tool: string, n: number) =>
  `\n\n${tool} has now failed ${n} times in a row with this same error. Change the arguments or stop calling it: one more identical failure stops this turn.`

/** What the owner sees on a run stopped by a repeating failure. */
export const loopStopText = (tool: string, count: number, error: string) => {
  const first = errorHead(error).replace(/\s+/g, ' ').slice(0, 200)
  return `Stopped this turn: ${tool} failed ${count} times in a row with the same error, so the agent was not asked again. Last error: ${first}`
}

/** One run's failed calls, by tool and error. A call that succeeds clears its tool's tally. */
export class FailureTally {
  private counts = new Map<string, number>()
  /** Notes a call's outcome; returns how many times in a row it has failed this way (0 for a success). */
  note(tool: string, isError: boolean, error = ''): number {
    if (!isError) {
      for (const k of [...this.counts.keys()]) if (k.startsWith(`${tool}\n`)) this.counts.delete(k)
      return 0
    }
    const key = `${tool}\n${errorHead(error).slice(0, 500)}`
    const n = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, n)
    return n
  }
}

/** Thrown inside a turn's loop to end the run: one call failed REPEAT_STOP times the same way. */
export class ToolLoopError extends Error {
  readonly loop: Omit<ToolLoop, 'thread' | 'provider' | 'model'>
  constructor(loop: Omit<ToolLoop, 'thread' | 'provider' | 'model'>) {
    super(loopStopText(loop.tool, loop.count, loop.error))
    this.name = 'ToolLoopError'
    this.loop = loop
  }
}
