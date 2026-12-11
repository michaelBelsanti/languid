// Reads an uploaded transcript with its source's adapter (src/import/<source>.ts).

import { parseAtif } from './atif.ts'
import { parseChatGpt } from './chatgpt.ts'
import { parseClaudeCode } from './claude-code.ts'
import { parseCodex } from './codex.ts'
import { parseHermes } from './hermes.ts'
import { parseLetta } from './letta.ts'
import { parseOpenCode } from './opencode.ts'
import { parsePi } from './pi.ts'
import type { ParsedTranscript, Transcript, TranscriptSource } from './types.ts'

const ADAPTERS: Record<TranscriptSource, (t: Transcript) => ParsedTranscript> = {
  chatgpt: parseChatGpt,
  'claude-code': parseClaudeCode,
  codex: parseCodex,
  opencode: parseOpenCode,
  pi: parsePi,
  letta: parseLetta,
  'letta-code': parseLetta,
  atif: parseAtif,
  hermes: parseHermes,
}

/** Throws a TranscriptError when the files aren't what the source writes. */
export const parseTranscript = (source: TranscriptSource, t: Transcript): ParsedTranscript => ADAPTERS[source](t)
