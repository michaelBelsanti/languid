// A model provider's error in words for the chat, not the raw response ("400 {"type":"error","error":{…}}").

/** The provider's own message out of an HTTP status plus JSON body; a refusal for length says so plainly. */
import { dropped } from './dropped.ts'

export function readableModelError(raw: string): string {
  let text = raw.trim()
  const m = /^(\d{3})\s+(\{[\s\S]*\})$/.exec(text)
  if (m) {
    try {
      const body = JSON.parse(m[2]) as { error?: { message?: unknown } | string; message?: unknown }
      const inner = typeof body.error === 'string' ? body.error : typeof body.error?.message === 'string' ? body.error.message : typeof body.message === 'string' ? body.message : undefined
      if (inner) text = inner
    } catch (e) {
      dropped('Not JSON after all: keep the whole text', e)
    }
  }
  const long = /prompt is too long:\s*([\d,]+)\s*tokens?\s*>\s*([\d,]+)/i.exec(text)
  if (long) {
    const n = (s: string) => Number(s.replace(/,/g, '')).toLocaleString('en-US')
    return `This conversation is too long for the model: ${n(long[1])} tokens, and it takes at most ${n(long[2])}.`
  }
  return text
}
