// Minimal fetch-based XRPC client. No generated lexicon types: the Spaces
// alpha endpoints are not in a published @atproto/api yet.

export class XrpcError extends Error {
  status: number
  error?: string
  constructor(nsid: string, status: number, error?: string, message?: string) {
    super(`${nsid}: ${status} ${error ?? ''} ${message ?? ''}`.trim())
    this.status = status
    this.error = error
  }
}

export type Headers = Record<string, string>

/** An XRPC call made as one account on its PDS (a password session, or an owner's OAuth session). Fails with XrpcError. */
export type PdsCall = <T = any>(nsid: string, opts?: { params?: Record<string, unknown>; body?: unknown }) => Promise<T>

export async function xrpc<T = any>(
  service: string,
  nsid: string,
  opts: { params?: Record<string, unknown>; body?: unknown; headers?: Headers; method?: 'GET' | 'POST' } = {},
): Promise<T> {
  const url = new URL(`/xrpc/${nsid}`, service)
  for (const [k, v] of Object.entries(opts.params ?? {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v))
  }
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')
  const headers: Headers = { ...opts.headers }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(url, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })
  const text = await res.text()
  let data: any = {}
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { message: text }
    }
  }
  if (!res.ok) throw new XrpcError(nsid, res.status, data.error, data.message)
  return data as T
}

export interface SessionData {
  did: string
  handle: string
  accessJwt: string
  refreshJwt: string
}

/** A password session against a PDS, with transparent token refresh. */
export class Session {
  service: string
  data: SessionData

  constructor(service: string, data: SessionData) {
    this.service = service
    this.data = data
  }

  get did() {
    return this.data.did
  }

  static async login(service: string, identifier: string, password: string) {
    const data = await xrpc<SessionData>(service, 'com.atproto.server.createSession', {
      body: { identifier, password },
    })
    return new Session(service, data)
  }

  private async refresh() {
    this.data = await xrpc<SessionData>(this.service, 'com.atproto.server.refreshSession', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.data.refreshJwt}` },
    })
  }

  async call<T = any>(nsid: string, opts: { params?: Record<string, unknown>; body?: unknown; method?: 'GET' | 'POST' } = {}): Promise<T> {
    const run = () =>
      xrpc<T>(this.service, nsid, { ...opts, headers: { authorization: `Bearer ${this.data.accessJwt}` } })
    try {
      return await run()
    } catch (e) {
      if (e instanceof XrpcError && (e.error === 'ExpiredToken' || e.status === 401) && this.data.refreshJwt) {
        await this.refresh()
        return run()
      }
      throw e
    }
  }
}
