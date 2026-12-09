// Repeated model sign-in failures: when one owner's calls to one provider fail on authentication
// several times in a row (a revoked ChatGPT token, a deleted API key), the service logs one ops
// error, so the ops agent's Error triage hears about it instead of the owner failing quietly.
// Counts only, in memory: no prompts or replies are kept, and a restart starts the counts over.

import type { Api, AssistantMessage, Context, Model, Models } from '@earendil-works/pi-ai'

/** Errors that mean the provider refused who we are, not what we asked. */
export const AUTH_FAILURE = /authenticat|unauthori[sz]ed|\b401\b|\b403\b|forbidden|invalid[ _-]?(?:api[ _-]?)?key|incorrect api key|token (?:has )?expired|token_expired|invalidated.{0,20}token|token.{0,20}invalidated|sign-in has expired|connect \S+ again/i
/** Failures in a row before the ops log hears about it. */
export const AUTH_STREAK = 3

type Outcome = Pick<AssistantMessage, 'stopReason' | 'errorMessage'> | undefined

export class AuthStreaks {
  private counts = new Map<string, number>()
  private onStreak: (owner: string, provider: string, count: number, message: string) => void
  constructor(onStreak: (owner: string, provider: string, count: number, message: string) => void) {
    this.onStreak = onStreak
  }

  /** One call's outcome. Fires once per streak, at AUTH_STREAK; any other outcome but a stop ends it. */
  observe(owner: string, provider: string | undefined, m: Outcome) {
    if (!m || !provider || m.stopReason === 'aborted') return
    const key = `${owner}|${provider}`
    if (m.stopReason !== 'error' || !AUTH_FAILURE.test(m.errorMessage ?? '')) {
      this.counts.delete(key)
      return
    }
    const n = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, n)
    if (n === AUTH_STREAK) this.onStreak(owner, provider, n, m.errorMessage ?? '')
  }

  /** `models` with every call's outcome observed for `owner`. Calls and results pass through unchanged. */
  watch<T extends Models>(models: T, owner: string): T {
    const self = this
    type Call = (model: Model<Api>, context: Context, options?: object) => unknown
    type Stream = { result?: () => Promise<AssistantMessage> } | undefined
    return new Proxy(models, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target)
        if (typeof v !== 'function') return v
        if (prop === 'stream' || prop === 'streamSimple') {
          return ((model, context, options) => {
            const s: Stream = v.call(target, model, context, options)
            if (typeof s?.result === 'function') s.result().then((m) => self.observe(owner, model?.provider, m), () => undefined)
            return s
          }) satisfies Call
        }
        if (prop === 'complete' || prop === 'completeSimple') {
          return (async (model, context, options) => {
            try {
              const m = await v.call(target, model, context, options)
              self.observe(owner, model?.provider, m)
              return m
            } catch (e) {
              self.observe(owner, model?.provider, { stopReason: 'error', errorMessage: e instanceof Error ? e.message : String(e) })
              throw e
            }
          }) satisfies Call
        }
        return v.bind(target)
      },
    })
  }
}
