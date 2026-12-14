#!/usr/bin/env node
// languid CLI entry. A static import of a missing package fails while Node links
// modules, before any of the CLI runs, so the CLI is loaded here dynamically to
// turn an unfinished install into an instruction instead of a stack trace.
// Help, --version, update and unknown commands are answered here without loading
// the rest of the CLI (src/main.ts), which takes over a second to load.

import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')

// node:sqlite (Node 22) warns on every start that it is experimental; nobody running languid can act on it.
const emitWarning = process.emitWarning.bind(process) as (...args: unknown[]) => void
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (/SQLite is an experimental feature/.test(typeof warning === 'string' ? warning : warning?.message)) return
  emitWarning(warning, ...rest)
}) as typeof process.emitWarning

try {
  const args = process.argv.slice(2)
  ;(await import('./client-update.ts')).ensureAcpCommand()
  if (args[0] === 'update') {
    const { clientUpdateCommand } = await import('./client-update.ts')
    process.exitCode = await clientUpdateCommand(args.slice(1))
  } else if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
    const { clientVersion } = await import('./client-update.ts')
    console.log(`languid ${clientVersion()}`)
  } else if (!(await quickAnswer(args))) await import('./main.ts')
} catch (e: any) {
  const missing = e?.code === 'ERR_MODULE_NOT_FOUND' && /Cannot find package '([^']+)'/.exec(e.message)?.[1]
  if (!missing || !declared(missing)) throw e
  console.error(`\x1b[31merror:\x1b[0m languid's dependencies aren't installed (missing ${missing}).\n` +
    `  Run: cd ${ROOT} && pnpm install`)
  process.exit(1)
}

/** Help and unknown commands, answered without loading src/main.ts. False when main has to answer. */
async function quickAnswer(args: string[]): Promise<boolean> {
  const usage = await import('./cli-usage.ts')
  const [first, second] = args
  const interactive = process.stdin.isTTY && process.stdout.isTTY
  // Bare `languid` in a terminal is the first-run flow; piped, it prints the usage.
  if (!args.length) {
    if (interactive) return false
    console.log(usage.fullUsage())
    return true
  }
  if (args.length === 1 && ['--help', '-h', 'help'].includes(first)) {
    console.log(usage.fullUsage())
    return true
  }
  if (first === 'help' && args.length === 2) {
    const topic = usage.helpTopic(second)
    if (!topic) return unknown(second)
    console.log(usage.commandHelp(topic))
    return true
  }
  const dashDash = args.indexOf('--')
  const wantsHelp = args.slice(0, dashDash < 0 ? undefined : dashDash).some((a) => a === '--help' || a === '-h')
  if (wantsHelp && !first.startsWith('-') && first !== 'chat') {
    const topic = usage.helpTopic(first)
    console.log(topic ? usage.commandHelp(topic) : usage.fullUsage())
    return true
  }
  if (!first.startsWith('-') && first !== 'help' && !usage.COMMAND_NAMES.has(first)) return unknown(first)
  return false

  async function unknown(word: string): Promise<true> {
    console.error(usage.unknownCommand(word))
    process.exitCode = 2
    // A command word this client doesn't know is often one a newer client has: the service's error stream hears of it.
    if (/^[a-z][a-z-]{1,30}$/.test(word)) {
      const { reportCliFailure, stateServer } = await import('./cli-report.ts')
      await reportCliFailure({ message: `no command ${word}`, command: word }, await stateServer())
    }
    return true
  }

}

/** Whether package.json lists the package: then it's the install that's behind, not the code. */
function declared(name: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    return name in { ...pkg.dependencies, ...pkg.devDependencies }
  } catch {
    return false
  }
}
