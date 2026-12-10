// How much a model can read at once, from the best source there is: a window the model itself refused a prompt
// over (learned at run time), then the model's own entry (the provider's metadata, or the server setting).
//
// A refusal names the real limit ("prompt is too long: 79075 tokens > 65536 maximum"), whatever a server
// listing or setting said, so it wins until the service restarts; the next refusal teaches it again.

/** When nothing says: most models served today read at least this much. */
export const FALLBACK_WINDOW = 128_000

const learned = new Map<string, number>()
const key = (provider: string, id: string) => `${provider}/${id}`

/** Remember the window a refusal named for this model. Only ever shrinks it. */
export function learnWindow(provider: string, id: string, window: number) {
  if (!Number.isFinite(window) || window < 1024) return
  const k = key(provider, id)
  const had = learned.get(k)
  if (had === undefined || window < had) learned.set(k, window)
}

/** The model's window: the smallest of its own entry and anything learned from a refusal. */
export function windowOf(model: { provider: string; id: string; contextWindow?: number }): number {
  const own = model.contextWindow || FALLBACK_WINDOW
  const l = learned.get(key(model.provider, model.id))
  return l ? Math.min(own, l) : own
}

/** Tests only. */
export function forgetWindows() {
  learned.clear()
}
