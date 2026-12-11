// Owner-scoped subscription logins: a ChatGPT plan (openai-codex) and a SuperGrok / X Premium plan
// (xai). Both use the provider's headless device flow: no local callback listener, pasted tokens, or
// credentials sent to the browser. Tokens are sealed at rest (sealed-credentials.ts).
import crypto from 'node:crypto'
import path from 'node:path'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type AssistantMessageEvent, type Context, type CredentialStore, type Model, type Models } from '@earendil-works/pi-ai'
import { failed } from './remote-steps.ts'
import { SealedCredentialStore } from './sealed-credentials.ts'
import { home } from './state.ts'

export const CODEX = 'openai-codex'
export const XAI = 'xai'
export type Subscription = typeof CODEX | typeof XAI
const TTL = 15 * 60_000
export type Connection = { status: 'disconnected' | 'pending' | 'connected' | 'expired' | 'error'; code?: string; url?: string }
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
  /** Owners whose ChatGPT sign-in OpenAI refused and couldn't be renewed: they must connect again. */
  private expired = new Set<string>()
  private stores = new Map<string, CredentialStore>()
  private listeners: ((did: string, provider: Subscription) => void)[] = []
  private factory: (did: string) => Promise<ModelRuntime>
  private storeFor: (did: string) => CredentialStore
  constructor(
    factory?: (did: string) => Promise<ModelRuntime>,
    storeFor: (did: string) => CredentialStore = (did) =>
      new SealedCredentialStore(path.join(home(), 'model-auth', crypto.createHash('sha256').update(did).digest('hex'), 'auth.json')),
  ) {
    this.storeFor = storeFor
    this.factory = factory ?? ((did) => ModelRuntime.create({ credentials: this.store(did), modelsPath: null }))
  }

  /** The owner's credential store: one per owner, shared by their runtime and token renewal. */
  private store(did: string) {
    let store = this.stores.get(did)
    if (!store) this.stores.set(did, (store = this.storeFor(did)))
    return store
  }

  /** The access token the owner's stored login holds now, to tell a refused token from a renewed one. */
  async accessToken(did: string, provider: Subscription = CODEX): Promise<string | undefined> {
    const c = await this.store(did).read(provider)
    return c?.type === 'oauth' ? c.access : undefined
  }

  /**
   * OpenAI can revoke a ChatGPT access token before its stated expiry (a sign-out elsewhere, a plan
   * or limit change), and pi refreshes only by the clock, so the refused token would be sent until
   * then. Mark the stored login expired, unless it has changed since `refused` was sent: the next
   * call then refreshes it with the refresh token, under the store's lock. False when there's no
   * login to renew.
   */
  async expire(did: string, refused: string | undefined, provider: Subscription = CODEX): Promise<boolean> {
    let found = false
    await this.store(did).modify(provider, async (c) => {
      if (c?.type !== 'oauth') return undefined
      found = true
      return c.access === refused && c.expires > 0 ? { ...c, expires: 0 } : undefined
    })
    return found
  }

  /** Call `fn` each time an owner finishes connecting a subscription. */
  onConnected(fn: (did: string, provider: Subscription) => void) {
    this.listeners.push(fn)
  }

  /** Remember that the owner's login can't be renewed, until they connect again. */
  markExpired(did: string, provider: Subscription = CODEX) {
    this.expired.add(`${provider} ${did}`)
  }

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
    if (!credentials.some((c) => c.providerId === provider)) return { status: 'disconnected' }
    return { status: this.expired.has(`${provider} ${did}`) ? 'expired' : 'connected' }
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
      this.expired.delete(key)
      this.stored.get(did)?.add(provider)
      for (const fn of this.listeners) fn(did, provider)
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
    this.expired.delete(key)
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

/** OpenAI's replies to a ChatGPT access token it no longer accepts ("Encountered invalidated oauth token for user" since 2026-12), and pi's when renewing it fails. */
export const REFUSED = /authentication token|token (?:has )?expired|token_expired|token.{0,20}invalidated|invalidated.{0,20}token|unauthorized|\b401\b/i
const RENEW_FAILED = /OAuth refresh failed for openai-codex/
export const RECONNECT_MESSAGE = 'Your ChatGPT sign-in has expired and couldn’t be renewed. Connect ChatGPT again under Settings, Model connections.'

const refused = (m: AssistantMessage | undefined) => m?.stopReason === 'error' && REFUSED.test(m.errorMessage ?? '')

/**
 * `models` (the owner's runtime) with ChatGPT calls that OpenAI refuses for a stale token renewed and
 * made once more, as Codex itself does on a 401. When renewing fails too, the error says to connect
 * ChatGPT again, and the settings page shows the login as expired.
 */
export function renewingChatGPT<T extends Models>(models: T, did: string, connections: ChatGPTConnections): T {
  const friendly = (m: AssistantMessage): AssistantMessage => {
    if (m.stopReason !== 'error' || !(RENEW_FAILED.test(m.errorMessage ?? '') || refused(m))) return m
    connections.markExpired(did)
    return { ...m, errorMessage: RECONNECT_MESSAGE }
  }
  type Call = (model: Model<Api>, context: Context, options?: object) => AsyncIterable<AssistantMessageEvent>
  const stream = (call: Call) =>
    (model: Model<Api>, context: Context, options?: object) => {
      if (model?.provider !== CODEX) return call(model, context, options)
      const out = createAssistantMessageEventStream()
      void (async () => {
        try {
          const sent = await connections.accessToken(did)
          for (let attempt = 0; ; attempt++) {
            // Hold events until the first one past `start`: a refused token fails before any content.
            const held: AssistantMessageEvent[] = []
            let retry = false
            let passing = false
            for await (const e of call(model, context, options)) {
              if (passing) {
                out.push(e.type === 'error' ? { ...e, error: friendly(e.error) } : e)
                continue
              }
              if (e.type === 'start') {
                held.push(e)
                continue
              }
              if (e.type === 'error' && attempt === 0 && e.reason === 'error' && refused(e.error) && await connections.expire(did, sent)) {
                retry = true
                break
              }
              passing = true
              for (const h of held) out.push(h)
              out.push(e.type === 'error' ? { ...e, error: friendly(e.error) } : e)
            }
            if (!retry) {
              if (!passing) for (const h of held) out.push(h)
              break
            }
          }
        } catch (e) {
          out.push({ type: 'error', reason: 'error', error: failed(model, e) })
        }
        out.end()
      })()
      return out
    }
  return new Proxy(models, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target)
      if (typeof v !== 'function') return v
      if (prop === 'stream' || prop === 'streamSimple') return stream((m, c, o) => v.call(target, m, c, o))
      if (prop === 'complete' || prop === 'completeSimple') {
        const s = stream((m, c, o) => Reflect.get(target, prop === 'complete' ? 'stream' : 'streamSimple', target).call(target, m, c, o))
        return async (model: Model<Api>, context: Context, options?: object) => {
          if (model?.provider !== CODEX) return v.call(target, model, context, options)
          return (s(model, context, options) as ReturnType<typeof createAssistantMessageEventStream>).result()
        }
      }
      return v.bind(target)
    },
  })
}
