// Voice messages: the composer's mic records speech, and this turns it into text the owner edits
// before sending. Whisper on Together, on Languid's key, billed to the owner's credit like other calls;
// or, with LANGUID_TRANSCRIBE_URL, any OpenAI-compatible speech-to-text server (speaches, whisper.cpp,
// vLLM, OpenAI itself), which costs owners nothing here.
import type { State } from './state.ts'
import { budgetLeft, managedPrice } from './owners.ts'
import { recordUsage } from './usage.ts'
import { meterTranscription } from './meter.ts'
import type { StateView } from './state-access.ts'
export type { Heard } from './inbound/heard.ts'

/** The model, as usage shows it. */
export const TRANSCRIBE_MODEL = 'together/openai/whisper-large-v3'
/** What Together bills per minute of audio, in US dollars. */
export const PRICE_PER_MINUTE = 0.0015
/** A recording is at most this long; the page stops recording there. */
export const MAX_SECONDS = 300
/** And at most this big (5 minutes of Opus is well under 2 MB). */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024

const EXTENSIONS: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/opus': 'ogg', 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/x-m4a': 'm4a', 'audio/flac': 'flac', 'audio/x-flac': 'flac' }

/** The recording's type without codecs, if it's one Whisper reads. */
export function audioType(mimeType: unknown): string | undefined {
  const t = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : ''
  return t in EXTENSIONS ? t : undefined
}

/** A voice message or audio file heard in a chat app (Telegram, Discord, Colibri) is transcribed if at most this long. */
export const MAX_HEARD_SECONDS = 600

/** Where voice goes: the operator's own server (LANGUID_TRANSCRIBE_URL), else Together on its key, else nowhere. */
export function transcribeEndpoint(env: NodeJS.ProcessEnv = process.env): { url: string; key?: string; model: string; own: boolean } | undefined {
  const base = env.LANGUID_TRANSCRIBE_URL?.trim().replace(/\/+$/, '')
  if (base) return { url: `${base}/audio/transcriptions`, key: env.LANGUID_TRANSCRIBE_API_KEY?.trim() || undefined, model: env.LANGUID_TRANSCRIBE_MODEL?.trim() || 'whisper-1', own: true }
  const key = env.TOGETHER_API_KEY?.trim()
  return key ? { url: 'https://api.together.xyz/v1/audio/transcriptions', key, model: TRANSCRIBE_MODEL.slice('together/'.length), own: false } : undefined
}

/** Whether the service can transcribe. */
export const canTranscribe = (env: NodeJS.ProcessEnv = process.env) => !!transcribeEndpoint(env)

/** Why `did` may not transcribe now, or undefined if they may. */
export function transcribeRefusal(state: StateView, did: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (transcribeEndpoint(env)?.own) return undefined
  const left = budgetLeft(state, did)
  return left !== undefined && left <= 0 ? "you've used your credit on this service, so voice messages are off until you add more (Billing)" : undefined
}

/** The text of `audio`, and how many seconds long it was. */
export async function transcribe(audio: Buffer, mimeType: string, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<{ text: string; seconds: number }> {
  const to = transcribeEndpoint(env)
  if (!to) throw new Error('voice messages are not set up on this service')
  const form = new FormData()
  form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `voice.${EXTENSIONS[mimeType] ?? 'webm'}`)
  form.set('model', to.model)
  form.set('response_format', 'verbose_json')
  const r = await fetchImpl(to.url, {
    method: 'POST',
    headers: to.key ? { authorization: `Bearer ${to.key}` } : {},
    body: form,
    signal: AbortSignal.timeout(60_000),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`transcription failed (${r.status}${j?.error?.message ? `: ${j.error.message}` : ''})`)
  const text = typeof j.text === 'string' ? j.text.trim() : ''
  const seconds = typeof j.duration === 'number' && j.duration > 0 ? j.duration : NaN
  return { text, seconds }
}

/** Charge `did` for `seconds` of transcription and add it to their usage. Returns what they were charged. */
export function chargeTranscription(state: State, did: string, agent: string, seconds: number, now = new Date(), env: NodeJS.ProcessEnv = process.env): number {
  // The operator's own server: free here, and usage shows its model.
  const to = transcribeEndpoint(env)
  if (to?.own) {
    recordUsage(state, did, { at: now.toISOString(), agent, model: `local/${to.model}`, input: 0, output: 0, cached: 0, cost: 0, charged: 0, source: 'voice' })
    return 0
  }
  const cost = (Math.max(1, Math.ceil(seconds)) / 60) * PRICE_PER_MINUTE
  const o = state.owners?.[did]
  const charged = o ? managedPrice(cost, o) : 0
  if (o) {
    o.spentUsd = (o.spentUsd ?? 0) + charged
    o.providerCostUsd = (o.providerCostUsd ?? 0) + cost
  }
  recordUsage(state, did, { at: now.toISOString(), agent, model: TRANSCRIBE_MODEL, input: 0, output: 0, cached: 0, cost, charged, source: 'voice' })
  meterTranscription(state, did, agent, seconds, now)
  return charged
}
