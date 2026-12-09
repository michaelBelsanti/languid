// Audio heard in a chat app (Telegram, Discord, Colibri): what the agent reads about it. Pure; the
// transcribing itself is src/transcribe.ts and src/server.ts transcribeHeard.

/** What became of audio heard in a chat app: its text, or why there is none. */
export type Heard = { text: string } | { error: string }

/**
 * Transcribes audio heard in a chat app for `agent`, billed to its owner. Never throws: a failure is
 * `{ error }` in words the agent can pass on (src/server.ts transcribeHeard, src/transcribe.ts).
 */
export type HearAudio = (audio: Buffer, mimeType: string, seconds?: number) => Promise<Heard>

/**
 * The note an agent reads for a voice message or audio file, on one line: what it was, how long, and
 * its transcript, or why there isn't one. `what` is "voice message" or "audio: <name>"; `link` keeps
 * the original where the app serves one.
 */
export function heardNote(what: string, heard: Heard | undefined, seconds?: number, link?: string): string {
  const head = [what, seconds && seconds > 0 ? `${Math.round(seconds)}s` : '', link ?? ''].filter(Boolean).join(', ')
  if (!heard) return `[${head}]`
  if ('error' in heard) return `[${head}: couldn't be transcribed (${heard.error})]`
  const text = heard.text.replace(/\s+/g, ' ').trim()
  return text ? `[${head}, transcript: "${text}"]` : `[${head}: no speech in it]`
}
