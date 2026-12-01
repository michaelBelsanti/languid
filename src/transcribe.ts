// Voice messages: the composer's mic records speech, and this turns it into text the owner edits
// before sending. Whisper on Together, on Languid's key, billed to the owner's credit like other calls.
import type { State } from './state.ts'
import { budgetLeft, managedPrice } from './owners.ts'
import { recordUsage } from './usage.ts'
import { meterTranscription } from './meter.ts'
import type { StateView } from './state-access.ts'

/** The model, as usage shows it. */
export const TRANSCRIBE_MODEL = 'together/openai/whisper-large-v3'
/** What Together bills per minute of audio, in US dollars. */
export const PRICE_PER_MINUTE = 0.0015
/** A recording is at most this long; the page stops recording there. */
export const MAX_SECONDS = 300
/** And at most this big (5 minutes of Opus is well under 2 MB). */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024

const EXTENSIONS: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-m4a': 'm4a' }

/** The recording's type without codecs, if it's one Whisper reads. */
export function audioType(mimeType: unknown): string | undefined {
  const t = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : ''
  return t in EXTENSIONS ? t : undefined
}

/** Whether the service can transcribe: it has a Together key. */
export const canTranscribe = (env: NodeJS.ProcessEnv = process.env) => !!env.TOGETHER_API_KEY?.trim()

/** Why `did` may not transcribe now, or undefined if they may. */
export function transcribeRefusal(state: StateView, did: string): string | undefined {
  const left = budgetLeft(state, did)
  return left !== undefined && left <= 0 ? "you've used your credit on this service, so voice messages are off until you add more (Billing)" : undefined
}

/** The text of `audio`, and how many seconds long it was. */
export async function transcribe(audio: Buffer, mimeType: string, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<{ text: string; seconds: number }> {
  const key = env.TOGETHER_API_KEY?.trim()
  if (!key) throw new Error('voice messages are not set up on this service')
  const form = new FormData()
  form.set('file', new Blob([new Uint8Array(audio)], { type: mimeType }), `voice.${EXTENSIONS[mimeType] ?? 'webm'}`)
  form.set('model', TRANSCRIBE_MODEL.slice('together/'.length))
  form.set('response_format', 'verbose_json')
  const r = await fetchImpl('https://api.together.xyz/v1/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}` },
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
export function chargeTranscription(state: State, did: string, agent: string, seconds: number, now = new Date()): number {
  const cost = (Math.max(1, Math.ceil(seconds)) / 60) * PRICE_PER_MINUTE
  const o = state.owners?.[did]
  const charged = o ? managedPrice(cost) : 0
  if (o) {
    o.spentUsd = (o.spentUsd ?? 0) + charged
    o.providerCostUsd = (o.providerCostUsd ?? 0) + cost
  }
  recordUsage(state, did, { at: now.toISOString(), agent, model: TRANSCRIBE_MODEL, input: 0, output: 0, cached: 0, cost, charged, source: 'voice' })
  meterTranscription(state, did, agent, seconds, now)
  return charged
}
