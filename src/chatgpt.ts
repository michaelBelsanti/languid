// Owner-scoped ChatGPT subscriptions. Use OpenAI's headless device flow: no local
// callback listener, pasted tokens, or credentials sent to the browser.
import crypto from 'node:crypto'
import path from 'node:path'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Models } from '@earendil-works/pi-ai'
import { ANTHROPIC } from './anthropic.ts'
import { home } from './state.ts'

export const CODEX = 'openai-codex'
const TTL = 15 * 60_000
export type Connection = { status: 'disconnected' | 'pending' | 'connected' | 'error'; code?: string; url?: string }
type Flow = { controller: AbortController; timer: NodeJS.Timeout; view: Connection; done: Promise<void> }

export class ChatGPTConnections {
  private runtimes = new Map<string, Promise<ModelRuntime>>()
  private flows = new Map<string, Flow>()
  private factory: (did: string) => Promise<ModelRuntime>
  constructor(factory: (did: string) => Promise<ModelRuntime> = (did) => ModelRuntime.create({
    authPath: path.join(home(), 'model-auth', crypto.createHash('sha256').update(did).digest('hex'), 'auth.json'),
    modelsPath: null,
  })) { this.factory = factory }

  runtime(did: string) {
    let runtime = this.runtimes.get(did)
    if (!runtime) {
      runtime = this.factory(did)
      this.runtimes.set(did, runtime)
      runtime.catch(() => this.runtimes.delete(did))
    }
    return runtime
  }

  async status(did: string): Promise<Connection> {
    const flow = this.flows.get(did)
    if (flow) return { ...flow.view }
    const credentials = await (await this.runtime(did)).listCredentials()
    return { status: credentials.some((c) => c.providerId === CODEX) ? 'connected' : 'disconnected' }
  }

  async start(did: string) {
    if (this.flows.get(did)?.view.status === 'pending') return
    if (this.flows.size >= 100) throw new Error('Too many connections in progress. Try again later.')
    const runtime = await this.runtime(did)
    // Recheck after awaiting initialization: simultaneous clicks start only one login.
    if (this.flows.get(did)?.view.status === 'pending') return
    const controller = new AbortController()
    const flow: Flow = {
      controller,
      view: { status: 'pending' },
      timer: setTimeout(() => {
        controller.abort()
        if (this.flows.get(did) === flow) this.flows.delete(did)
      }, TTL),
      done: Promise.resolve(),
    }
    flow.timer.unref()
    this.flows.set(did, flow)
    flow.done = runtime.login(CODEX, 'oauth', {
      signal: controller.signal,
      prompt: async (prompt) => {
        if (prompt.type === 'select' && prompt.options.some((o) => o.id === 'device_code')) return 'device_code'
        throw new Error('Unsupported ChatGPT login prompt')
      },
      notify: (event) => {
        if (event.type === 'device_code') {
          // Never render an arbitrary provider URL as a trusted approval link.
          if (event.verificationUri !== 'https://auth.openai.com/codex/device') throw new Error('Unexpected approval URL')
          flow.view = { status: 'pending', code: event.userCode, url: event.verificationUri }
        }
      },
    }, { agentName: 'languid' }).then(() => {
      flow.view = { status: 'connected' }
    }, () => {
      // Provider errors can contain token responses. Never expose or log them.
      flow.view = { status: 'error' }
    })
  }

  async disconnect(did: string) {
    const flow = this.flows.get(did)
    if (flow) {
      flow.controller.abort()
      clearTimeout(flow.timer)
      await flow.done // A login already committing must finish before deleting its credential.
      this.flows.delete(did)
    }
    await (await this.runtime(did)).logout(CODEX)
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
 * Host API keys stay shared; other owners never inherit the host's Codex login. With
 * `ownerClaude` true, the owner's own Anthropic key (anthropic.ts) serves every `anthropic` model.
 */
export function withOwnerChatGPT(host: Models, owner: Models, useHostCodex: () => boolean = () => false, ownerClaude: () => boolean = () => false): Models {
  const ownerProviders = () => [CODEX, ...(ownerClaude() ? [ANTHROPIC] : [])]
  const sourceFor = (provider: string | undefined) =>
    provider === CODEX ? (useHostCodex() ? host : owner) : provider === ANTHROPIC && ownerClaude() ? owner : host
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
