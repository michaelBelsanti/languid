// Progress for long CLI commands (`languid agent import`, `languid import`): on a terminal, a status line that
// updates in place; elsewhere (a log, a pipe), the same line printed at most every PLAIN_MS, so a log still shows the
// command moving. `line` prints a line that stays.

/** How often a status line is printed when output isn't a terminal. */
export const PLAIN_MS = 10_000

export interface Progress {
  /** Where the command is now: replaces the last status line. */
  step(text: string): void
  /** A line that stays (a phase done, a warning). */
  line(text: string): void
  /** End the status line, if one is showing. */
  done(): void
}

export function progress(out: NodeJS.WriteStream = process.stdout, now: () => number = Date.now): Progress {
  const tty = !!out.isTTY
  let live = false
  let printedAt = 0
  const clear = () => {
    if (live) out.write('\r\x1b[2K')
    live = false
  }
  return {
    step(text) {
      if (tty) {
        const width = out.columns && out.columns > 10 ? out.columns - 1 : 200
        out.write(`\r\x1b[2K${text.length > width ? `${text.slice(0, width - 1)}…` : text}`)
        live = true
      } else if (now() - printedAt >= PLAIN_MS) {
        out.write(`${text}\n`)
        printedAt = now()
      }
    },
    line(text) {
      clear()
      out.write(`${text}\n`)
    },
    done: clear,
  }
}

/** n of total, with the share done when the total is known; past the total (it was an estimate) just n, never "16 of 15". */
export const ofTotal = (n: number, total?: number) => (total && n <= total ? `${n.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} (${Math.floor((n / total) * 100)}%)` : n.toLocaleString('en-US'))
