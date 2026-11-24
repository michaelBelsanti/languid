// Auto-titling: a new thread's name, written by a small hosted model from its first message while
// the agent answers it. The call goes through the owner's metered models (owners.ts meteredModels),
// so it's billed to their credit like any other call; without credit, or if it fails, the thread
// simply keeps its first message as its name.

import type { Models } from '@earendil-works/pi-ai'
import { INKLING } from './models.ts'
import { stripTempPaths } from './thread-names.ts'

/** The model that writes titles: the house Inkling 2 Small. */
export const TITLE_MODEL = INKLING

export const MAX_TITLE = 60

const SYSTEM =
  'You name chat threads. Reply with only a short, specific title for the conversation: 3 to 6 words, ' +
  'in the language of the message, no quotes, no trailing punctuation, no emoji, no "Title:" prefix.'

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
 * when there's no model for it, no credit, or the call fails. Never throws.
 */
export async function suggestTitle(models: Models, message: string, reply?: string, timeoutMs = 20_000): Promise<string | undefined> {
  // A pasted image's temp path says nothing about the thread; a message that was only that keeps "Pasted image".
  const text = stripTempPaths(message)
  if (!text) return undefined
  try {
    const slash = TITLE_MODEL.indexOf('/')
    const model = models.getModel(TITLE_MODEL.slice(0, slash) as any, TITLE_MODEL.slice(slash + 1))
    if (!model) return undefined
    if (!(await models.getAuth(model.provider as any).catch(() => undefined))) return undefined
    const prompt = `First message:\n${text.slice(0, 4000)}` + (reply?.trim() ? `\n\nReply:\n${reply.replace(/\s+/g, ' ').trim().slice(0, 2000)}` : '')
    const signal = AbortSignal.timeout(timeoutMs)
    const res = await models
      .streamSimple(model, { systemPrompt: SYSTEM, messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] } as any, { maxTokens: 64, reasoning: 'off', signal } as any)
      .result()
    if (res.stopReason === 'error' || res.stopReason === 'aborted') return undefined
    return cleanTitle(res.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join(''))
  } catch {
    return undefined
  }
}
