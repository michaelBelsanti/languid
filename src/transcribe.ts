// Speech to text, for the composer's mic, ai.languid.voice.transcribe, and voice messages and audio heard
// in Telegram, Discord and Colibri. ElevenLabs Scribe v2 through OpenRouter on Languid's key (Cameron,
// 2026-12-09: "Whisper is quite dated"; Scribe v2 is near the top of Artificial Analysis' AA-WER board at
// about 2.2%, at $0.22 an hour), billed to the owner's credit at what OpenRouter says it cost plus the
// markup. Without an OpenRouter key, Whisper on Together. With LANGUID_TRANSCRIBE_URL, any OpenAI-compatible
// speech-to-text server (speaches, whisper.cpp, vLLM, OpenAI itself), which costs owners nothing here.
import type { State } from './state.ts'
import { addOwnerSpend, budgetLeft, managedPrice } from './owners.ts'
import { recordUsage } from './usage.ts'
import { meterTranscription } from './meter.ts'
import type { StateView } from './state-access.ts'
import { processEnv } from './config.ts'
export type { Heard } from './inbound/heard.ts'

/** The model, as usage shows it. */
export const TRANSCRIBE_MODEL = 'openrouter/elevenlabs/scribe-v2'
/** What OpenRouter lists it at per minute of audio, in US dollars: the charge when a response doesn't say its cost. */
export const PRICE_PER_MINUTE = 0.0036667
/** Whisper on Together, where there's no OpenRouter key. */
const TOGETHER_MODEL = 'together/openai/whisper-large-v3'
const TOGETHER_PRICE_PER_MINUTE = 0.0015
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

/** One speech-to-text server: `usage` and `perMinute` are how it's shown and charged. */
export interface TranscribeEndpoint {
  url: string
  key?: string
  model: string
  own: boolean
  usage: string
  perMinute: number
}

/**
 * Where voice goes, in the order tried: the operator's own server (LANGUID_TRANSCRIBE_URL) alone; else
 * OpenRouter on its key, then Together on its key when OpenRouter fails (say, out of credit).
 */
export function transcribeEndpoints(env: NodeJS.ProcessEnv = processEnv()): TranscribeEndpoint[] {
  const base = env.LANGUID_TRANSCRIBE_URL?.trim().replace(/\/+$/, '')
  if (base) {
    const model = env.LANGUID_TRANSCRIBE_MODEL?.trim() || 'whisper-1'
    return [{ url: `${base}/audio/transcriptions`, key: env.LANGUID_TRANSCRIBE_API_KEY?.trim() || undefined, model, own: true, usage: `local/${model}`, perMinute: 0 }]
  }
  const out: TranscribeEndpoint[] = []
  const openrouter = env.OPENROUTER_API_KEY?.trim()
  if (openrouter) out.push({ url: 'https://openrouter.ai/api/v1/audio/transcriptions', key: openrouter, model: TRANSCRIBE_MODEL.slice('openrouter/'.length), own: false, usage: TRANSCRIBE_MODEL, perMinute: PRICE_PER_MINUTE })
  const together = env.TOGETHER_API_KEY?.trim()
  if (together) out.push({ url: 'https://api.together.xyz/v1/audio/transcriptions', key: together, model: TOGETHER_MODEL.slice('together/'.length), own: false, usage: TOGETHER_MODEL, perMinute: TOGETHER_PRICE_PER_MINUTE })
  return out
}

/** The first place voice goes, if any. */
export const transcribeEndpoint = (env: NodeJS.ProcessEnv = processEnv()): TranscribeEndpoint | undefined => transcribeEndpoints(env)[0]

/** Whether the service can transcribe. */
export const canTranscribe = (env: NodeJS.ProcessEnv = processEnv()) => !!transcribeEndpoint(env)

/** Why `did` may not transcribe now, or undefined if they may. */
export function transcribeRefusal(state: StateView, did: string, env: NodeJS.ProcessEnv = processEnv()): string | undefined {
  if (transcribeEndpoint(env)?.own) return undefined
  const left = budgetLeft(state, did)
  return left !== undefined && left <= 0 ? "you've used your credit on this service, so voice messages are off until you add more (Billing)" : undefined
}

/** What a transcription gave: its text, length, which model (as usage shows it), and what the provider says it cost (USD), when it says. */
export interface Transcribed {
  text: string
  seconds: number
  model?: string
  cost?: number
}

/** The text of `audio`, from the first server that answers (src/transcribe.ts transcribeEndpoints). */
export async function transcribe(audio: Buffer, mimeType: string, env: NodeJS.ProcessEnv = processEnv(), fetchImpl: typeof fetch = fetch): Promise<Transcribed> {
  const all = transcribeEndpoints(env)
  if (!all.length) throw new Error('voice messages are not set up on this service')
  const failed: string[] = []
  for (const to of all) {
    try {
      return await transcribeAt(to, audio, mimeType, fetchImpl)
    } catch (e) {
      failed.push(`${to.usage}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  throw new Error(failed.join('; '))
}

async function transcribeAt(to: TranscribeEndpoint, audio: Buffer, mimeType: string, fetchImpl: typeof fetch): Promise<Transcribed> {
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
  const heard = typeof j.duration === 'number' && j.duration > 0 ? j.duration : j?.usage?.seconds
  const seconds = typeof heard === 'number' && heard > 0 ? heard : NaN
  const cost = j?.usage?.cost
  return { text, seconds, model: to.usage, ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { cost } : {}) }
}

/**
 * Charge `did` for `seconds` of transcription and add it to their usage: what the provider said it cost
 * (`used.cost`) when it said, else the listed price per minute of the model used; plus the markup.
 * Returns what they were charged.
 */
export function chargeTranscription(state: State, did: string, agent: string, seconds: number, now = new Date(), env: NodeJS.ProcessEnv = processEnv(), used: Pick<Transcribed, 'model' | 'cost'> = {}): number {
  // The operator's own server: free here, and usage shows its model.
  const all = transcribeEndpoints(env)
  const to = all.find((x) => x.usage === used.model) ?? all[0]
  const providerCost = used.cost
  if (to?.own) {
    recordUsage(state, did, { at: now.toISOString(), agent, model: to.usage, input: 0, output: 0, cached: 0, cost: 0, charged: 0, source: 'voice' })
    return 0
  }
  const cost = providerCost !== undefined && Number.isFinite(providerCost) && providerCost >= 0 ? providerCost : (Math.max(1, Math.ceil(seconds)) / 60) * (to?.perMinute ?? PRICE_PER_MINUTE)
  const o = state.owners?.[did]
  const charged = o ? managedPrice(cost, o) : 0
  if (o) addOwnerSpend(did, charged, cost, (fn) => fn(state))
  recordUsage(state, did, { at: now.toISOString(), agent, model: used.model ?? to?.usage ?? TRANSCRIBE_MODEL, input: 0, output: 0, cached: 0, cost, charged, source: 'voice' })
  meterTranscription(state, did, agent, seconds, now)
  return charged
}
