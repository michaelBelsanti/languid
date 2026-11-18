// Owner-scoped subscription logins: a ChatGPT plan (openai-codex) and a SuperGrok / X Premium plan
// (xai). Both use the provider's headless device flow: no local callback listener, pasted tokens, or
// credentials sent to the browser. Tokens are sealed at rest (sealed-credentials.ts).
import crypto from 'node:crypto'
import path from 'node:path'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Models } from '@earendil-works/pi-ai'
import { SealedCredentialStore } from './sealed-credentials.ts'
import { home } from './state.ts'

export const CODEX = 'openai-codex'
export const XAI = 'xai'
export type Subscription = typeof CODEX | typeof XAI
const TTL = 15 * 60_000
export type Connection = { status: 'disconnected' | 'pending' | 'connected' | 'error'; code?: string; url?: string }
type Flow = { controller: AbortController; timer: NodeJS.Timeout; view: Connection; done: Promise<void> }

/** Never render an arbitrary provider URL as a trusted approval link. */
const APPROVAL: Record<Subscription, (url: string) => boolean> = {
  [CODEX]: (url) => url === 'https://auth.openai.com/codex/device',
  [XAI]: (url) => {
    try {
      const u = new URL(url)
      return u.protocol === 'https:' && !u.username && !u.password && !u.port && (u.hostname === 'x.ai' || u.hostname.endsWith('.x.ai'))
    } catch {
      return false
    }
  },
}

export class ChatGPTConnections {
  private runtimes = new Map<string, Promise<ModelRuntime>>()
  private flows = new Map<string, Flow>()
  /** Which subscriptions each owner has a stored login for, known once their runtime is open. */
  private stored = new Map<string, Set<string>>()
  private factory: (did: string) => Promise<ModelRuntime>
  constructor(factory: (did: string) => Promise<ModelRuntime> = (did) => ModelRuntime.create({
    credentials: new SealedCredentialStore(path.join(home(), 'model-auth', crypto.createHash('sha256').update(did).digest('hex'), 'auth.json')),
    modelsPath: null,
  })) { this.factory = factory }

  runtime(did: string) {
    let runtime = this.runtimes.get(did)
    if (!runtime) {
      runtime = this.factory(did).then(async (r) => {
        this.stored.set(did, new Set((await r.listCredentials()).map((c) => c.providerId)))
        return r
      })
      this.runtimes.set(did, runtime)
      runtime.catch(() => this.runtimes.delete(did))
    }
    return runtime
  }

  /** Whether this owner has signed in to a subscription. Only known after `runtime(did)` resolves. */
  has(did: string, provider: Subscription) {
    return this.stored.get(did)?.has(provider) ?? false
  }

  async status(did: string, provider: Subscription = CODEX): Promise<Connection> {
    const flow = this.flows.get(`${provider} ${did}`)
    if (flow) return { ...flow.view }
    const credentials = await (await this.runtime(did)).listCredentials()
    return { status: credentials.some((c) => c.providerId === provider) ? 'connected' : 'disconnected' }
  }

  async start(did: string, provider: Subscription = CODEX) {
    const key = `${provider} ${did}`
    if (this.flows.get(key)?.view.status === 'pending') return
    if (this.flows.size >= 100) throw new Error('Too many connections in progress. Try again later.')
    const runtime = await this.runtime(did)
    // Recheck after awaiting initialization: simultaneous clicks start only one login.
    if (this.flows.get(key)?.view.status === 'pending') return
    const controller = new AbortController()
    const flow: Flow = {
      controller,
      view: { status: 'pending' },
      timer: setTimeout(() => {
        controller.abort()
        if (this.flows.get(key) === flow) this.flows.delete(key)
      }, TTL),
      done: Promise.resolve(),
    }
    flow.timer.unref()
    this.flows.set(key, flow)
    flow.done = runtime.login(provider, 'oauth', {
      signal: controller.signal,
      prompt: async (prompt) => {
        if (prompt.type === 'select' && prompt.options.some((o) => o.id === 'device_code')) return 'device_code'
        throw new Error('Unsupported login prompt')
      },
      notify: (event) => {
        if (event.type === 'device_code') {
          if (!APPROVAL[provider](event.verificationUri)) throw new Error('Unexpected approval URL')
          flow.view = { status: 'pending', code: event.userCode, url: event.verificationUri }
        }
      },
    }, { agentName: 'languid' }).then(() => {
      flow.view = { status: 'connected' }
      this.stored.get(did)?.add(provider)
    }, () => {
      // Provider errors can contain token responses. Never expose or log them.
      flow.view = { status: 'error' }
    })
  }

  async disconnect(did: string, provider: Subscription = CODEX) {
    const key = `${provider} ${did}`
    const flow = this.flows.get(key)
    if (flow) {
      flow.controller.abort()
      clearTimeout(flow.timer)
      await flow.done // A login already committing must finish before deleting its credential.
      this.flows.delete(key)
    }
    await (await this.runtime(did)).logout(provider)
    this.stored.get(did)?.delete(provider)
  }

  async close() {
    for (const flow of this.flows.values()) {
      clearTimeout(flow.timer)
      flow.controller.abort()
    }
    await Promise.all([...this.flows.values()].map((f) => f.done))
    this.flows.clear()
  }
}

/**
 * Host API keys stay shared; other owners never inherit the host's Codex login. `ownerKeys` names
 * the providers the owner has their own API key for (model-keys.ts): those providers' models all run
 * on the owner's runtime.
 */
export function withOwnerChatGPT(host: Models, owner: Models, useHostCodex: () => boolean = () => false, ownerKeys: () => string[] = () => []): Models {
  const ownerProviders = () => [CODEX, ...ownerKeys()]
  const sourceFor = (provider: string | undefined) =>
    provider === CODEX ? (useHostCodex() ? host : owner) : provider && ownerKeys().includes(provider) ? owner : host
  return new Proxy(host, {
    get(target, prop) {
      if (prop === 'getAvailable') return async (provider?: string, options?: any) => {
        if (provider) return sourceFor(provider).getAvailable(provider, options)
        const mine = ownerProviders()
        const available = (await target.getAvailable(provider, options)).filter((m) => !mine.includes(m.provider))
        for (const p of mine) available.push(...await sourceFor(p).getAvailable(p, options))
        return available
      }
      const value = Reflect.get(target, prop, target)
      if (typeof value !== 'function') return value
      return (...args: any[]) => {
        const first = args[0]
        const provider = typeof first === 'string' ? first : first?.provider
        const source = sourceFor(provider)
        return Reflect.get(source, prop, source).apply(source, args)
      }
    },
  })
}
