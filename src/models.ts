// Model access for everything languid runs headlessly (the harness, CLI checks).
//
// Uses pi's ModelRuntime, the same Models collection the pi CLI uses:
//   - every built-in provider,
//   - credentials from pi's auth.json (~/.pi/agent/auth.json, or
//     $PI_CODING_AGENT_DIR/auth.json), so `pi /login` subscription logins
//     (xAI, Anthropic Pro/Max, ChatGPT, Copilot, ...) work here too,
//   - environment API keys when nothing is stored for a provider,
//   - OAuth refresh under pi's file lock, so a running pi and languid never
//     both refresh (and invalidate) the same rotating token.

import { ModelRuntime } from '@earendil-works/pi-coding-agent'

let runtime: Promise<ModelRuntime> | undefined

export function createModels(): Promise<ModelRuntime> {
  runtime ??= ModelRuntime.create()
  return runtime
}
