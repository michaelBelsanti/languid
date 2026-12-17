// Auto-titling: a new thread's name, written by a small hosted model from its first message while
// the agent answers it. The call goes through the owner's metered models (owners.ts meteredModels),
// so it's billed to their credit like any other call; without credit, or if it fails, the thread
// simply keeps its first message as its name.

import type { Models } from '@earendil-works/pi-ai'
import { getEnv } from './config.ts'
import { INKLING } from './models.ts'
import { REMOTE_OK } from './remote-steps.ts'
import { readableTurn, stripTempPaths } from './thread-names.ts'

/** The model that writes titles: the house Inkling 2 Small. */
export const TITLE_MODEL = INKLING

/**
 * The model titles and Home's suggestions use, with its key: the house Inkling where this service has it, else the
 * install's default model (LANGUID_DEFAULT_MODEL), so a self-hosted install without Inkling still names threads.
 */
export async function titleModel(models: Models, onMiss?: (reason: string) => void): Promise<{ model: NonNullable<ReturnType<Models['getModel']>> } | undefined> {
  const candidates = [TITLE_MODEL, getEnv('LANGUID_DEFAULT_MODEL')?.trim()].filter((v): v is string => !!v && v.indexOf('/') > 0)
  const why: string[] = []
  for (const ref of [...new Set(candidates)]) {
    const slash = ref.indexOf('/')
    const model = models.getModel(ref.slice(0, slash) as any, ref.slice(slash + 1))
    if (!model) {
      why.push(`no model ${ref}`)
      continue
    }
    const auth = await models.getAuth(model.provider as any).catch((e) => {
      console.warn(`auto-title: getAuth(${model.provider}) failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (auth) return { model }
    why.push(`no key for ${model.provider}`)
  }
  onMiss?.(why.join('; ') || 'no title model')
  return undefined
}

export const MAX_TITLE = 60

const SYSTEM =
  'You name chat threads. Answer immediately with only a short, specific title for the conversation: 3 to 6 words, ' +
  'in the language of the message, no quotes, no trailing punctuation, no emoji, no "Title:" prefix. Think as little as possible.'

/**
 * Room for the answer. Inkling 2 Small reasons even when asked not to (about 60 to 250 tokens before
 * a title), so a tight cap leaves it with no text at all.
 */
export const TITLE_MAX_TOKENS = 600

/** How many of an agent's unnamed threads the one-time backfill titles, most recently active first. */
export const BACKFILL_LIMIT = 30

/** The model's answer as a title, or undefined if nothing usable is left. */
export function cleanTitle(raw: string): string | undefined {
  let t = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  t = t.split('\n').find((l) => l.trim())?.trim() ?? ''
  t = t.replace(/^(?:title|thread title)\s*:\s*/i, '').replace(/^[#*\s]+|[*\s]+$/g, '')
  t = t.replace(/^["'“”‘’`«]+|["'“”‘’`»]+$/g, '').trim()
  t = t.replace(/[.!?,;:…]+$/u, '').replace(/\s+/g, ' ').trim()
  if (t.length > MAX_TITLE) {
    const cut = t.slice(0, MAX_TITLE + 1)
    const space = cut.lastIndexOf(' ')
    t = (space > MAX_TITLE / 2 ? cut.slice(0, space) : t.slice(0, MAX_TITLE)).replace(/[\s,;:–—-]+$/u, '')
  }
  return t || undefined
}

/**
 * A title for a thread that begins with `message` (and `reply`, if there is one yet), or undefined
 * when there's no model for it, no credit, or the call fails. Never throws; `onMiss` hears why
 * there's no title, so failures show in the logs.
 */
export async function suggestTitle(
  models: Models,
  message: string,
  o: { reply?: string; timeoutMs?: number; onMiss?: (reason: string) => void } = {},
): Promise<string | undefined> {
  const miss = (reason: string) => (o.onMiss?.(reason), undefined)
  // A pasted image's temp path says nothing about the thread; a message that was only that keeps "Pasted image".
  const text = stripTempPaths(readableTurn(message))
  if (!text) return undefined
  try {
    let reason = ''
    const picked = await titleModel(models, (r) => (reason = r))
    if (!picked) return miss(reason)
    const { model } = picked
    const reply = o.reply?.replace(/\s+/g, ' ').trim()
    const prompt = `First message:\n${text.slice(0, 4000)}` + (reply ? `\n\nReply:\n${reply.slice(0, 2000)}` : '')
    const signal = AbortSignal.timeout(o.timeoutMs ?? 20_000)
    const res = await models
      .streamSimple(model, { systemPrompt: SYSTEM, messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] } as any, { maxTokens: TITLE_MAX_TOKENS, reasoning: 'off', signal, [REMOTE_OK]: 'now' } as any)
      .result()
    if (res.stopReason === 'error' || res.stopReason === 'aborted') return miss(`${res.stopReason}: ${res.errorMessage ?? 'no message'}`)
    const title = cleanTitle(res.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join(''))
    return title ?? miss(`no text (stop ${res.stopReason}, ${res.usage?.output ?? '?'} tokens out)`)
  } catch (e: any) {
    return miss(e?.message ?? String(e))
  }
}

type ThreadLike = { rkey: string; value: { named?: boolean; ephemeral?: boolean; parent?: unknown } }
type MessageLike = { value: { thread: string; role: string; parts: { type: string; text?: string }[] } }

const textOf = (m: MessageLike) =>
  m.value.parts
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join(' ')
    .trim()

/**
 * The threads the one-time backfill names: unnamed, listed ones (not task, one-off or Machine-run
 * threads) that have a first message with words in it, most recently active first, at most `limit`.
 * Each comes with its first message and the first reply's text, if any. `messages` are in order.
 */
export function backfillCandidates(threads: ThreadLike[], messages: MessageLike[], automated: Set<string>, limit = BACKFILL_LIMIT) {
  const open = new Map(threads.filter((t) => !t.value.named && !t.value.ephemeral && !t.value.parent && !automated.has(t.rkey)).map((t) => [t.rkey, t]))
  const lastSeen = new Map<string, number>()
  const first = new Map<string, string>()
  const reply = new Map<string, string>()
  messages.forEach((m, i) => {
    const th = m.value.thread
    if (!open.has(th)) return
    lastSeen.set(th, i)
    if (m.value.role === 'user' && !first.has(th)) first.set(th, textOf(m))
    else if (m.value.role === 'assistant' && first.has(th) && !reply.has(th)) reply.set(th, textOf(m))
  })
  return [...first]
    .filter(([, text]) => !!stripTempPaths(readableTurn(text)))
    .sort(([a], [b]) => lastSeen.get(b)! - lastSeen.get(a)!)
    .slice(0, limit)
    .map(([thread, message]) => ({ thread, message, ...(reply.get(thread) ? { reply: reply.get(thread) } : {}) }))
}
