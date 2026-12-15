// A failed CLI command, told to the signed-in service for its error stream (src/error-stream.ts,
// ai.languid.ops.clientError): the error's class and message, the command word, the client's version
// and platform. Never the arguments. Best effort and quick: at most two seconds, never throws, and
// nothing at all with LANGUID_TELEMETRY=off or when not signed in. Light on imports, so the quick
// path in src/cli.ts (unknown commands) can use it without loading src/main.ts.

import { installedClient } from './client-update.ts'
import { dropped } from './dropped.ts'
import { getEnv } from './config.ts'

export interface CliFailure {
  name?: string
  message: string
  command?: string
  /** Looks like a bug (not one of the CLI's own messages). */
  bug?: boolean
}

export async function reportCliFailure(f: CliFailure, server: { url?: string; token?: string }): Promise<void> {
  if (getEnv('LANGUID_TELEMETRY') === 'off' || !server.url || !server.token) return
  const installed = installedClient()
  const body = {
    message: f.message.slice(0, 1000),
    ...(f.name ? { name: f.name.slice(0, 120) } : {}),
    ...(f.command && /^[a-z][a-z0-9-]{0,39}$/.test(f.command) ? { command: f.command } : {}),
    ...(installed ? { client: installed.version } : {}),
    platform: `${process.platform}/${process.arch}`,
    bug: f.bug === true,
  }
  try {
    await fetch(new URL('/xrpc/ai.languid.ops.clientError', server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${server.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    })
  } catch (e) {
    dropped("Best effort: a report that can't be sent is not the person's problem", e)
  }
}

/** The signed-in service from the state file, without loading the rest of the CLI. */
export async function stateServer(): Promise<{ url?: string; token?: string }> {
  try {
    const { loadState } = await import('./state.ts')
    const state = loadState()
    return { url: getEnv('LANGUID_SERVER') ?? state.server?.url, token: getEnv('LANGUID_SERVER_TOKEN') ?? state.server?.token }
  } catch {
    return {}
  }
}
