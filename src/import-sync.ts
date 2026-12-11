// Opt-in sync of a tool's new conversations into an agent (Cameron, 2026-12-11, decision card "Opt-in auto sync":
// "you can also turn on per tool and agent (e.g. Claude Code into cameron.stream) and new sessions sync as they
// finish").
//
// The service holds which tools sync into which agent (the agent's sealed config, `importSync`; only the owner turns
// one on, through ai.languid.agent.setImportSync) and the words for each. A computer's runner asks for them
// (ai.languid.agent.listImportSync) and, every SYNC_MS, imports what changed since its last round and has been
// quiet for QUIET_MS (a conversation still going waits for the next round), through the same paced, rerunnable
// import as `languid import` (src/import-background.ts). Where each round got to is the computer's own (imports/
// sync.json), since each computer syncs its own files. Off by default; `languid import sync off` turns every one off.

import { isTranscriptSource, sourceName } from './import/types.ts'

export interface ImportSync {
  source: string
  since: string
}

/** What a sync looks like to its owner, as the service says it (clients show `text` as it is). */
export interface ShownSync extends ImportSync {
  agent: string
  handle: string
  text: string
}

/** How often a runner looks for new conversations to sync. */
export const SYNC_MS = 5 * 60_000
/** A conversation changed less than this long ago may still be going: it waits for the next round. */
export const QUIET_MS = 10 * 60_000

/** The syncs after turning `source`'s on or off: one per tool, kept with when it was first turned on. */
export function withSync(cur: ImportSync[], source: string, on: boolean, now = new Date()): ImportSync[] {
  if (!isTranscriptSource(source)) throw new Error(`no such tool: ${source}`)
  const has = cur.some((s) => s.source === source)
  if (on) return has ? cur : [...cur, { source, since: now.toISOString() }]
  return cur.filter((s) => s.source !== source)
}

export function syncText(s: ImportSync, handle: string): string {
  return `${sourceName(s.source)} into ${handle}: new conversations import as they finish`
}
