// Languid product analytics for Node.js 18 and later (docs/site/analytics-node.md), served at
// /static/analytics-node.mjs. One file with no dependencies: save it next to your code and import it.
//
//   import { Languid } from './languid-analytics.mjs'
//   const languid = new Languid('lpk_...', { host: 'https://languid.ai' })
//   languid.capture({ distinctId: user.id, event: 'signed_up', properties: { plan: 'pro' } })
//   await languid.shutdown()

const VERSION = '1.0.0'

export class Languid {
  /**
   * @param {string} apiKey the project key (lpk_...)
   * @param {{ host?: string, flushAt?: number, flushInterval?: number, maxQueueSize?: number, onError?: (error: Error) => void }} [options]
   */
  constructor(apiKey, options = {}) {
    if (typeof apiKey !== 'string' || !apiKey.startsWith('lpk_')) throw new Error('Languid: pass your project key, which starts with lpk_')
    this.apiKey = apiKey
    this.host = (options.host ?? 'https://languid.ai').replace(/\/+$/, '')
    this.flushAt = options.flushAt ?? 20
    this.flushInterval = options.flushInterval ?? 10_000
    this.maxQueueSize = options.maxQueueSize ?? 10_000
    this.onError = options.onError ?? ((e) => console.warn(`[languid] ${e.message}`))
    this.queue = []
    this.timer = undefined
    this.sending = Promise.resolve()
  }

  /**
   * Queue an event. `consent: true` says the person agreed to usage events; without it, events the
   * project defines as usage are skipped.
   * @param {{ distinctId?: string, event: string, properties?: Record<string, unknown>, timestamp?: Date | string, consent?: boolean }} message
   */
  capture({ distinctId, event, properties = {}, timestamp, consent }) {
    if (typeof event !== 'string' || !event) throw new Error('Languid: capture needs an event name')
    const props = { ...properties, $lib: 'languid-node', $lib_version: VERSION }
    if (consent) props.$consent = true
    const ts = timestamp instanceof Date ? timestamp.toISOString() : (timestamp ?? new Date().toISOString())
    this.queue.push({ event, ...(distinctId !== undefined ? { distinct_id: String(distinctId) } : {}), properties: props, timestamp: ts })
    if (this.queue.length > this.maxQueueSize) this.queue.splice(0, this.queue.length - this.maxQueueSize)
    if (this.queue.length >= this.flushAt) void this.flush()
    else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), this.flushInterval)
      this.timer.unref?.()
    }
  }

  /** Send everything queued. Never rejects: errors go to onError. */
  flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    const batch = this.queue.splice(0)
    if (!batch.length) return this.sending
    this.sending = this.sending.then(async () => {
      for (let i = 0; i < batch.length; i += 1000) {
        try {
          const res = await fetch(`${this.host}/batch/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ api_key: this.apiKey, batch: batch.slice(i, i + 1000) }),
            signal: AbortSignal.timeout(10_000),
          })
          if (!res.ok) {
            const body = await res.json().catch(() => ({}))
            const details = body.rejected ? body.rejected.map((r) => r.error.detail) : [body.detail ?? `HTTP ${res.status}`]
            for (const d of details) this.onError(new Error(`event not saved: ${d}`))
          }
        } catch (e) {
          this.onError(e instanceof Error ? e : new Error(String(e)))
        }
      }
    })
    return this.sending
  }

  /** Send what's queued and stop. Call before your process exits, or the last events are lost. */
  async shutdown() {
    await this.flush()
  }
}
