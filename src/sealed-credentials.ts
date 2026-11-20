// pi's credential store for owners' subscription logins (ChatGPT, SuperGrok/X), with every token
// sealed with LANGUID_SECRET_KEY (secrets.ts) before it touches disk. Same file and shape as pi's
// auth.json, so a login saved before sealing still reads, and is sealed the first time it's opened.
// Without a key (dev stacks) tokens stay as they are, like the rest of state.json's secrets.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Credential, CredentialInfo, CredentialStore } from '@earendil-works/pi-ai'
import { canSeal, isSealed, seal, unseal } from './secrets.ts'

type Data = Record<string, Credential>

/** Every string field but the type tag is a secret, or close enough to one (an account id). */
const mapSecrets = (c: Credential, f: (v: string) => string): Credential =>
  Object.fromEntries(Object.entries(c).map(([k, v]) => [k, k !== 'type' && typeof v === 'string' ? f(v) : v])) as Credential

const hasPlain = (data: Data) =>
  Object.values(data).some((c) => Object.entries(c).some(([k, v]) => k !== 'type' && typeof v === 'string' && !isSealed(v)))

export class SealedCredentialStore implements CredentialStore {
  private chain: Promise<unknown> = Promise.resolve()
  private file: string
  constructor(file: string) {
    this.file = file
    // Seal a login saved in plain text before this store existed.
    const data = this.load()
    if (canSeal() && hasPlain(data)) this.save(data)
  }

  private load(): Data {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'))
    } catch (e: any) {
      if (e.code === 'ENOENT') return {}
      throw e
    }
  }

  private save(data: Data) {
    const sealed = Object.fromEntries(Object.entries(data).map(([k, c]) => [k, mapSecrets(c, seal)]))
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    try {
      fs.writeFileSync(tmp, JSON.stringify(sealed), { mode: 0o600 })
      fs.renameSync(tmp, this.file)
    } catch (e) {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {}
      throw e
    }
  }

  /** One write at a time, so a token refresh and a logout can't interleave. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => {})
    return next
  }

  async read(providerId: string) {
    const c = this.load()[providerId]
    return c && mapSecrets(c, unseal)
  }

  async list(): Promise<readonly CredentialInfo[]> {
    return Object.entries(this.load()).map(([providerId, c]) => ({ providerId, type: c.type }))
  }

  modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>) {
    return this.serial(async () => {
      const data = this.load()
      const current = data[providerId] && mapSecrets(data[providerId], unseal)
      const next = await fn(current)
      if (next === undefined) return current
      data[providerId] = next
      this.save(data)
      return next
    })
  }

  delete(providerId: string) {
    return this.serial(async () => {
      const data = this.load()
      if (!(providerId in data)) return
      delete data[providerId]
      this.save(data)
    })
  }
}
