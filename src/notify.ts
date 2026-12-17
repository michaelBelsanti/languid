// Notifications: an agent tells its owner something through whichever channels the owner attached
// on /settings/notifications: their agent's Discord bot (a DM), Telegram (a DM), email (sent through comail, to an
// address the owner verified), and web push to browsers they turned it on in. More channels slot in
// as entries of CHANNELS.
//
// Everything here is private to the owner: it lives in the service's state, never in a public repo,
// and the email address and push subscriptions are sealed with LANGUID_SECRET_KEY (secrets.ts).
// Web pushes carry no payload, so the push service sees nothing: the browser's service worker asks
// the service for the text (GET /notifications/pending, with the owner's session) and shows it.

import { evalRun, refuseInEval } from './eval-guard.ts'
import type { StateView } from './state-access.ts'
import crypto from 'node:crypto'
import { isSealed, seal, unseal } from './secrets.ts'
import type { State } from './state.ts'
import { processEnv } from './config.ts'
import { selfHosted } from './selfhost.ts'

export type ChannelId = 'discord' | 'telegram' | 'email' | 'push'

export interface PushDevice {
  id: string
  /** The browser's PushSubscription as JSON, sealed. */
  subscription: string
  /**
   * An app's push endpoint (Android over UnifiedPush): any public HTTPS host the owner's distributor picked, reached
   * through safeFetch, and sent a small encrypted message (sendAppPush), since an app can't take an empty one.
   */
  app?: true
  /** What the owner's browser called itself, for the list. */
  label: string
  createdAt: string
}

export interface NotifySettings {
  /** Channels the owner turned off; absent means on. */
  off?: ChannelId[]
  email?: {
    /** Sealed. */
    address: string
    verifiedAt?: string
    /** Sealed: a new address waiting on its code or link. `address` stays in use until then. */
    pending?: string
    /** sha256 of the code we sent, until it's entered. */
    codeHash?: string
    codeExpiresAt?: string
    codeSentAt?: string
    tries?: number
    /** sha256 of the token in a confirm link (sign-up sends one), until it's opened. */
    linkHash?: string
    linkExpiresAt?: string
  }
  push?: PushDevice[]
}

export interface Notice {
  id: string
  agent: string
  /** The agent's display name or handle, for the title. */
  from: string
  title: string
  text: string
  /** Where clicking it goes: the thread on the service. */
  url: string
  at: number
  /** The thread it's about, for apps to open. */
  thread?: string
  /** What it is, for apps: a chat that finished (`reply`) or a call waiting on the owner (`approval`). */
  kind?: 'reply' | 'approval'
}

export const MAX_TITLE = 120
export const MAX_TEXT = 2000
/** Per agent: at most this many notifications an hour, and this many a day. */
export const HOURLY_LIMIT = 10
export const DAILY_LIMIT = 40

const reveal = (v: string) => (isSealed(v) ? unseal(v) : v)
export const settingsOf = (state: State, did: string): NotifySettings | undefined => state.notify?.[did]
export function editSettings(state: State, did: string): NotifySettings {
  state.notify ??= {}
  return (state.notify[did] ??= {})
}

export const emailOf = (s?: NotifySettings): string | undefined => (s?.email?.address ? reveal(s.email.address) : undefined)
/** The address a code or link went to and isn't confirmed yet: a new one while the old stays in use, or the first. */
export const unconfirmedEmailOf = (s?: NotifySettings): string | undefined =>
  s?.email?.pending ? reveal(s.email.pending) : s?.email && !s.email.verifiedAt ? emailOf(s) : undefined
export const isOn = (s: NotifySettings | undefined, ch: ChannelId) => !s?.off?.includes(ch)

export function setOn(state: State, did: string, ch: ChannelId, on: boolean) {
  const s = editSettings(state, did)
  const off = new Set(s.off ?? [])
  if (on) off.delete(ch)
  else off.add(ch)
  s.off = [...off]
  if (!s.off.length) delete s.off
}

// ---- email --------------------------------------------------------------------------------------

const EMAIL = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/
export const validEmail = (s: string) => s.length <= 254 && EMAIL.test(s)
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex')

/** How the service sends email: comail's API, or the operator's own SMTP server (LANGUID_SMTP_URL). */
export type ComailConfig = { key: string; did: string; from: string; smtp?: undefined } | { smtp: string; from: string }

/**
 * The install's own public host name, from LANGUID_URL, on a self-hosted install (src/selfhost.ts):
 * what its email and push senders default to instead of languid.ai's. Null there when LANGUID_URL is
 * an IP address or localhost; undefined on the hosted service.
 */
export function selfHostName(env: NodeJS.ProcessEnv = processEnv()): string | null | undefined {
  if (!selfHosted(env)) return undefined
  let host: string
  try { host = new URL(env.LANGUID_URL?.trim() ?? '').hostname } catch { return null }
  return host.includes('.') && !/^[\d.]+$/.test(host) && !host.startsWith('[') && host !== 'localhost' ? host : null
}

/**
 * How the service sends email, if it can: comail when COMAIL_API_KEY and COMAIL_DID are set, else the
 * SMTP server in LANGUID_SMTP_URL (smtp://user:pass@host:587 or smtps://…:465). The sender is
 * COMAIL_FROM (or LANGUID_SMTP_FROM); a self-hosted install defaults to notifications@<its host>.
 */
export function comailConfig(env: NodeJS.ProcessEnv = processEnv()): ComailConfig | undefined {
  const key = env.COMAIL_API_KEY?.trim()
  const did = (env.COMAIL_DID || env.LANGUID_BRAND_DID)?.trim()
  const smtp = env.LANGUID_SMTP_URL?.trim()
  const own = selfHostName(env)
  const from = (env.COMAIL_FROM?.trim() || (smtp ? env.LANGUID_SMTP_FROM?.trim() : '') || (own === undefined ? 'notifications@languid.ai' : own ? `notifications@${own}` : '')).trim()
  if (!from) return undefined
  if (key && did) return { key, did, from }
  return smtp && /^smtps?:\/\//i.test(smtp) ? { smtp, from } : undefined
}

/** One email over the operator's SMTP server. */
async function sendSmtp(cfg: { smtp: string; from: string }, msg: { to: string; subject: string; text: string }): Promise<void> {
  const { createTransport } = await import('nodemailer')
  // The timeouts are transport options (a second argument is only message defaults, where they did nothing).
  const transport = createTransport({ url: cfg.smtp, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 20_000 })
  try {
    const info = await transport.sendMail({ from: cfg.from, to: msg.to, subject: msg.subject, text: msg.text })
    if (info.rejected?.length && !info.accepted?.length) throw new SendError('email not sent: the address was rejected')
  } catch (e) {
    if (e instanceof SendError) throw e
    const code = (e as { responseCode?: number }).responseCode
    // 4xx replies and dropped connections are worth a retry; 5xx are not.
    throw new SendError(`email not sent (SMTP${code ? ` ${code}` : ''}: ${String((e as Error)?.message ?? e).slice(0, 200)})`, !code || code < 500)
  } finally {
    transport.close()
  }
}

export class SendError extends Error {
  retryable: boolean
  constructor(message: string, retryable = false) {
    super(message)
    this.retryable = retryable
  }
}

/** One email through comail (docs.comail.at/docs/send-api), or the operator's SMTP server. */
export async function sendEmail(cfg: ComailConfig, msg: { to: string; subject: string; text: string; category?: string }, f: typeof fetch = fetch): Promise<void> {
  refuseInEval('email')
  const subject = msg.subject.replace(/[\r\n]+/g, ' ').slice(0, 200)
  if (cfg.smtp !== undefined) return sendSmtp(cfg, { to: msg.to, subject, text: msg.text })
  const r = await f('https://smtp.atmos.email/v1/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-atmos-did': cfg.did, authorization: `Bearer ${cfg.key}` },
    body: JSON.stringify({ from: cfg.from, to: msg.to, subject, text: msg.text, ...(msg.category ? { category: msg.category } : {}) }),
    signal: AbortSignal.timeout(20_000),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) throw new SendError(`email not sent (${r.status}${j?.code ? ` ${j.code}` : ''})`, r.status === 429 || r.status >= 500)
  if (Array.isArray(j?.rejected) && j.rejected.length && !(j?.accepted ?? []).length) throw new SendError('email not sent: the address was rejected')
}

/**
 * Every email the service sends, in one count: languid.ai's sending domain is warming up (at most 100 an
 * hour and 1,000 a day at comail), so the service stays well under that. In memory: a restart starts the
 * count over, which the margin covers. A third of each limit is kept for account email (codes, confirm
 * links, credit): agents' notifications and test sends (`shared`) stop short of it.
 */
export class MailGuard {
  private sent: number[] = []
  readonly hourly: number
  readonly daily: number
  constructor(hourly = 60, daily = 600) {
    this.hourly = hourly
    this.daily = daily
  }
  /** Why an email can't go now, or undefined (and the send is counted). `shared`: not account email. */
  take(now = Date.now(), shared = false): string | undefined {
    this.sent = this.sent.filter((t) => t > now - 24 * 3600_000)
    const keep = (n: number) => (shared ? Math.round(n / 3) : 0)
    if (this.sent.filter((t) => t > now - 3600_000).length >= this.hourly - keep(this.hourly)) return 'Languid has sent its email for this hour. Try again later.'
    if (this.sent.length >= this.daily - keep(this.daily)) return 'Languid has sent its email for today. Try again tomorrow.'
    this.sent.push(now)
    return undefined
  }
  /** Emails counted in the last hour and day. */
  counts(now = Date.now()) {
    const day = this.sent.filter((t) => t > now - 24 * 3600_000)
    return { hour: day.filter((t) => t > now - 3600_000).length, day: day.length }
  }
}

/** The service's one guard. */
export const mailGuard = new MailGuard()

/**
 * Where an address being confirmed goes: in place of an unconfirmed one, or beside a confirmed one
 * (`pending`), which stays in use until the new one is confirmed.
 */
function addressFields(prev: NotifySettings['email'], address: string): { address: string; verifiedAt?: string; pending?: string } {
  return prev?.verifiedAt ? { address: prev.address, verifiedAt: prev.verifiedAt, pending: seal(address) } : { address: seal(address) }
}

/** A code or link was confirmed: a pending address takes over from the old one. */
function confirmed(e: NonNullable<NotifySettings['email']>, now: number) {
  if (e.pending) e.address = e.pending
  delete e.pending
  e.verifiedAt = new Date(now).toISOString()
  delete e.linkHash
  delete e.linkExpiresAt
  delete e.codeHash
  delete e.codeExpiresAt
  delete e.tries
}

/** Start verifying `address`: store it sealed with a fresh code, and return the code to send. */
export function startEmailVerification(state: State, did: string, address: string, now = Date.now()): string {
  const s = editSettings(state, did)
  const prev = s.email
  // One code a minute per owner, whatever the address, so changing it each time doesn't get around this.
  if (prev?.codeSentAt && now - Date.parse(prev.codeSentAt) < 60_000) throw new SendError('A code went out under a minute ago. Check your inbox, or try again shortly.')
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
  s.email = { ...addressFields(prev, address), codeHash: hash(`${did}:${code}`), codeExpiresAt: new Date(now + 15 * 60_000).toISOString(), codeSentAt: new Date(now).toISOString(), tries: 0 }
  return code
}

/** Stop changing to a new address: the confirmed one stays, and the code or link sent to the new one stops working. */
export function cancelEmailChange(state: State, did: string) {
  const e = state.notify?.[did]?.email
  if (!e?.verifiedAt) return
  state.notify![did].email = { address: e.address, verifiedAt: e.verifiedAt, ...(e.codeSentAt ? { codeSentAt: e.codeSentAt } : {}) }
}

/** Check a code the owner entered. Returns an error sentence, or undefined when it verified. */
export function finishEmailVerification(state: State, did: string, code: string, now = Date.now()): string | undefined {
  const e = state.notify?.[did]?.email
  if (!e?.codeHash) return 'Add your email address first.'
  if (!e.codeExpiresAt || Date.parse(e.codeExpiresAt) < now) return 'That code has expired. Send a new one.'
  if ((e.tries ?? 0) >= 5) return 'Too many wrong codes. Send a new one.'
  const a = Buffer.from(hash(`${did}:${code.trim()}`))
  const b = Buffer.from(e.codeHash)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    e.tries = (e.tries ?? 0) + 1
    return "That code doesn't match."
  }
  confirmed(e, now)
  return undefined
}

/** Start verifying `address` with a link (sign-up has no page to type a code on): returns the link's token, good for 7 days. */
export function startEmailLink(state: State, did: string, address: string, now = Date.now()): string {
  const token = crypto.randomBytes(24).toString('base64url')
  const s = editSettings(state, did)
  s.email = { ...addressFields(s.email, address), linkHash: hash(token), linkExpiresAt: new Date(now + 7 * 86_400_000).toISOString() }
  return token
}

/** The owner a confirm link is for, if it's known and not expired. Changes nothing. */
export function emailLinkOwner(state: Pick<StateView, 'notify'>, token: string, now = Date.now()): string | undefined {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return undefined
  const h = hash(token)
  for (const [did, s] of Object.entries(state.notify ?? {})) {
    const e = s.email
    if (!e?.linkHash || e.linkHash.length !== h.length || !crypto.timingSafeEqual(Buffer.from(e.linkHash), Buffer.from(h))) continue
    return e.linkExpiresAt && Date.parse(e.linkExpiresAt) >= now ? did : undefined
  }
  return undefined
}

/** Use a confirm link: the owner whose address it verified, or undefined when it's unknown or expired. */
export function confirmEmailLink(state: State, token: string, now = Date.now()): string | undefined {
  const did = emailLinkOwner(state, token, now)
  if (did) confirmed(state.notify![did].email!, now)
  return did
}

export const emailVerified = (s?: NotifySettings) => !!s?.email?.verifiedAt

export function removeEmail(state: State, did: string) {
  const s = state.notify?.[did]
  if (s) delete s.email
}

// ---- web push -----------------------------------------------------------------------------------

/** Push services browsers use. Subscriptions elsewhere are refused, so the service never posts to an address an owner made up. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/]

export function parseSubscription(raw: unknown): { endpoint: string; keys?: unknown } {
  const sub: any = typeof raw === 'string' ? JSON.parse(raw) : raw
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : ''
  let u: URL
  try {
    u = new URL(endpoint)
  } catch {
    throw new Error('not a push subscription')
  }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.some((re) => re.test(u.hostname))) throw new Error("that browser's push service isn't supported")
  if (endpoint.length > 1000) throw new Error('not a push subscription')
  return { endpoint, keys: sub.keys }
}

export function addPushDevice(state: State, did: string, subscription: unknown, label: string, now = new Date()): PushDevice {
  const sub = parseSubscription(subscription)
  const s = editSettings(state, did)
  s.push ??= []
  // The same browser subscribing again replaces its old entry.
  s.push = s.push.filter((d) => parseSubscription(reveal(d.subscription)).endpoint !== sub.endpoint)
  if (s.push.length >= 10) s.push.shift()
  const device = { id: crypto.randomBytes(6).toString('hex'), subscription: seal(JSON.stringify(sub)), label: label.replace(/[\r\n]+/g, ' ').slice(0, 80) || 'A browser', createdAt: now.toISOString() }
  s.push.push(device)
  return device
}

/** An app's push endpoint and its Web Push keys (RFC 8291), as UnifiedPush's connector gives them: any public HTTPS URL. */
export function parseAppEndpoint(raw: unknown): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const sub = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : ''
  let u: URL
  try {
    u = new URL(endpoint)
  } catch {
    throw new Error('not a push endpoint')
  }
  if (u.protocol !== 'https:' || u.username || u.password || endpoint.length > 1000) throw new Error('a push endpoint must be an https address')
  const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : ''
  const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : ''
  if (Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length !== 16) throw new Error('a push endpoint needs its p256dh and auth keys')
  return { endpoint, keys: { p256dh, auth } }
}

/** An app's push endpoint for the owner: the same endpoint registering again replaces its entry. */
export function addAppDevice(state: State, did: string, raw: unknown, label: string, now = new Date()): PushDevice {
  const sub = parseAppEndpoint(raw)
  const s = editSettings(state, did)
  s.push ??= []
  s.push = s.push.filter((d) => endpointOf(d) !== sub.endpoint)
  if (s.push.length >= 10) s.push.shift()
  const device: PushDevice = { id: crypto.randomBytes(6).toString('hex'), subscription: seal(JSON.stringify(sub)), app: true, label: label.replace(/[\r\n]+/g, ' ').slice(0, 80) || 'A phone', createdAt: now.toISOString() }
  s.push.push(device)
  return device
}

/** Remove the device with this endpoint (an app signing out); true when there was one. */
export function removePushEndpoint(state: State, did: string, endpoint: string): boolean {
  const d = state.notify?.[did]?.push?.find((x) => endpointOf(x) === endpoint)
  return d ? removePushDevice(state, did, d.id) : false
}

const endpointOf = (d: PushDevice): string | undefined => {
  try {
    return (d.app ? parseAppEndpoint(reveal(d.subscription)) : parseSubscription(reveal(d.subscription))).endpoint
  } catch {
    return undefined
  }
}

export function removePushDevice(state: State, did: string, id: string): boolean {
  const s = state.notify?.[did]
  if (!s?.push) return false
  const before = s.push.length
  s.push = s.push.filter((d) => d.id !== id)
  if (!s.push.length) delete s.push
  return before !== (s.push?.length ?? 0)
}

/** A short hash of a device's push endpoint: the settings page's script compares its own against it. */
export function pushKey(s: NotifySettings | undefined, id: string): string | undefined {
  const p = pushEndpoints(s).find((x) => x.id === id)
  return p ? crypto.createHash('sha256').update(p.endpoint).digest('hex').slice(0, 16) : undefined
}
export const pushEndpoints = (s?: NotifySettings) => (s?.push ?? []).filter((d) => !d.app).map((d) => ({ id: d.id, endpoint: parseSubscription(reveal(d.subscription)).endpoint }))
/** The owner's app endpoints (Android), with their keys. */
export const appEndpoints = (s?: NotifySettings) => (s?.push ?? []).filter((d) => d.app).map((d) => ({ id: d.id, ...parseAppEndpoint(reveal(d.subscription)) }))

export interface VapidKeys {
  publicKey: string
  privateKey: string
  subject: string
}

const b64url = (b: Buffer) => b.toString('base64url')

/** The service's VAPID keys, if set. */
export function vapidKeys(env: NodeJS.ProcessEnv = processEnv()): VapidKeys | undefined {
  const publicKey = env.LANGUID_VAPID_PUBLIC_KEY?.trim()
  const privateKey = env.LANGUID_VAPID_PRIVATE_KEY?.trim()
  if (!publicKey || !privateKey) return undefined
  // Push services want a contact: https: or mailto:. A self-hosted install gives its own address.
  const own = selfHostName(env)
  const fallback = own === undefined ? 'https://languid.ai' : own ? `https://${own}` : 'mailto:languid@localhost'
  return { publicKey, privateKey, subject: env.LANGUID_VAPID_SUBJECT?.trim() || fallback }
}

/** A fresh VAPID key pair, base64url: the uncompressed public point and the private scalar. */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk: any = privateKey.export({ format: 'jwk' })
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from((publicKey.export({ format: 'jwk' }) as any).x, 'base64url'), Buffer.from((publicKey.export({ format: 'jwk' }) as any).y, 'base64url')])
  return { publicKey: b64url(pub), privateKey: jwk.d }
}

/** The Authorization header for a push to `endpoint` (RFC 8292). */
export function vapidAuthorization(keys: VapidKeys, endpoint: string, now = Date.now()): string {
  const pub = Buffer.from(keys.publicKey, 'base64url')
  const key = crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)) }, format: 'jwk' })
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64url(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })))
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`
}

/** Wake a browser: an empty push. Returns 'gone' when the subscription has expired. */
export async function sendPush(keys: VapidKeys, endpoint: string, f: typeof fetch = fetch): Promise<'ok' | 'gone'> {
  refuseInEval('browser push')
  parseSubscription({ endpoint })
  const r = await f(endpoint, {
    method: 'POST',
    headers: { authorization: vapidAuthorization(keys, endpoint), ttl: '86400', urgency: 'normal', 'content-length': '0' },
    signal: AbortSignal.timeout(15_000),
  })
  if (r.status === 404 || r.status === 410) return 'gone'
  if (!r.ok) throw new SendError(`push failed (${r.status})`, r.status === 429 || r.status >= 500)
  return 'ok'
}

/**
 * A Web Push message body encrypted for one device (RFC 8291, aes128gcm, one record): its p256dh and auth keys, and a
 * fresh sender key and salt each time.
 */
export function encryptPush(keys: { p256dh: string; auth: string }, plaintext: Buffer): Buffer {
  const ua = Buffer.from(keys.p256dh, 'base64url')
  const authSecret = Buffer.from(keys.auth, 'base64url')
  const ecdh = crypto.createECDH('prime256v1')
  const as = ecdh.generateKeys()
  const shared = ecdh.computeSecret(ua)
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32))
  const salt = crypto.randomBytes(16)
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce)
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const rs = Buffer.alloc(4)
  rs.writeUInt32BE(4096)
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, body])
}

/** The app's push message: only a nudge to fetch what's new (ai.languid.notify.listPending), never the notice itself. */
export const APP_PUSH_BODY = Buffer.from('{"t":"sync"}')

export type AppFetch = (url: string, init: { method: string; headers: Record<string, string>; body: Uint8Array<ArrayBuffer>; signal: AbortSignal }) => Promise<Response>

/** Wake an app: a small encrypted message to its endpoint. Returns 'gone' when the endpoint has expired. */
export async function sendAppPush(keys: VapidKeys, device: { endpoint: string; keys: { p256dh: string; auth: string } }, f: AppFetch): Promise<'ok' | 'gone'> {
  refuseInEval('app push')
  const body = new Uint8Array(encryptPush(device.keys, APP_PUSH_BODY))
  const r = await f(device.endpoint, {
    method: 'POST',
    headers: { authorization: vapidAuthorization(keys, device.endpoint), ttl: '86400', urgency: 'high', 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', 'content-length': String(body.length) },
    body,
    signal: AbortSignal.timeout(15_000),
  })
  if (r.status === 404 || r.status === 410) return 'gone'
  if (!r.ok) throw new SendError(`push failed (${r.status})`, r.status === 429 || r.status >= 500)
  return 'ok'
}

/** Notifications waiting for an owner's browsers to show, in memory: a day at most, 50 per owner. */
export class PendingNotices {
  private byOwner = new Map<string, Notice[]>()
  add(did: string, n: Notice) {
    const list = this.fresh(did)
    list.push(n)
    if (list.length > 50) list.splice(0, list.length - 50)
    this.byOwner.set(did, list)
  }
  /** Those newer than `since` (ms), newest last. */
  since(did: string, since = 0): Notice[] {
    return this.fresh(did).filter((n) => n.at > since)
  }
  private fresh(did: string) {
    const cut = Date.now() - 24 * 3600_000
    return (this.byOwner.get(did) ?? []).filter((n) => n.at > cut)
  }
}

// ---- rate limit ---------------------------------------------------------------------------------

/** Notifications sent per agent, by time, to keep an agent from spamming its owner. */
export class NotifyLimiter {
  private sent = new Map<string, number[]>()
  /** Why `agent` can't notify now, or undefined (and the send is counted). */
  take(agent: string, now = Date.now()): string | undefined {
    const times = (this.sent.get(agent) ?? []).filter((t) => t > now - 24 * 3600_000)
    if (times.filter((t) => t > now - 3600_000).length >= HOURLY_LIMIT) return `you've sent ${HOURLY_LIMIT} notifications in the last hour; wait, or put several things in one`
    if (times.length >= DAILY_LIMIT) return `you've sent ${DAILY_LIMIT} notifications today; save the rest for when your principal is next here`
    times.push(now)
    this.sent.set(agent, times)
    return undefined
  }
}

/** Service notices per owner (src/server.ts pushNotice): at most this many an hour and a day. */
export const SERVICE_HOURLY_LIMIT = 30
export const SERVICE_DAILY_LIMIT = 200

/** Service notices sent per owner, so a busy afternoon of chats can't flood their browsers. */
export class ServiceNoticeLimiter {
  private sent = new Map<string, number[]>()
  /** True when `did` may get another notice now (and it's counted). */
  take(did: string, now = Date.now()): boolean {
    const times = (this.sent.get(did) ?? []).filter((t) => t > now - 24 * 3600_000)
    if (times.filter((t) => t > now - 3600_000).length >= SERVICE_HOURLY_LIMIT || times.length >= SERVICE_DAILY_LIMIT) return false
    times.push(now)
    this.sent.set(did, times)
    return true
  }
}

/** Test emails per owner: a few an hour, so pressing Test can't use up the service's email. */
export class TestEmailLimiter {
  private sent = new Map<string, number[]>()
  readonly hourly: number
  constructor(hourly = 3) {
    this.hourly = hourly
  }
  /** Why `did` can't send a test now, or undefined (and the test is counted). */
  take(did: string, now = Date.now()): string | undefined {
    const times = (this.sent.get(did) ?? []).filter((t) => t > now - 3600_000)
    if (times.length >= this.hourly) return `You've sent ${this.hourly} test emails in the last hour. Try again later.`
    times.push(now)
    this.sent.set(did, times)
    return undefined
  }
}

// ---- channels -----------------------------------------------------------------------------------

export interface ChannelDeps {
  state: State
  did: string
  agent: string
  thread?: string
  env: NodeJS.ProcessEnv
  /** The agent's Discord bot, when it has one: sends a DM to its owner. */
  discordDm?: (text: string) => Promise<string>
  hasDiscord: boolean
  /** The owner's linked Telegram account, when there is one: sends a DM there. */
  telegramDm?: (from: string, title: string, text: string) => Promise<string>
  pending: PendingNotices
  fetch: typeof fetch
  /** Reaches an app's push endpoint, any host the owner's distributor chose: safeFetch on the service. */
  appFetch?: AppFetch
  /** Save state after removing an expired push subscription. */
  dropDevice: (id: string) => void
}

export interface Channel {
  id: ChannelId
  name: string
  /** Attached: the owner set it up (and the service can send through it). */
  attached(d: ChannelDeps): boolean
  send(d: ChannelDeps, n: Notice): Promise<void>
}

export const CHANNELS: Channel[] = [
  {
    id: 'discord',
    name: 'Discord',
    attached: (d) => d.hasDiscord && !!d.discordDm,
    async send(d, n) {
      await d.discordDm!(`**${n.title}**\n${n.text}`)
    },
  },
  {
    id: 'telegram',
    name: 'Telegram',
    attached: (d) => !!d.telegramDm,
    async send(d, n) {
      await d.telegramDm!(n.from, n.title, n.text)
    },
  },
  {
    id: 'email',
    name: 'Email',
    attached: (d) => !!comailConfig(d.env) && emailVerified(settingsOf(d.state, d.did)),
    async send(d, n) {
      const to = emailOf(settingsOf(d.state, d.did))!
      const base = new URL(n.url).origin
      const held = mailGuard.take(Date.now(), true)
      if (held) throw new SendError(held, true)
      await sendEmail(comailConfig(d.env)!, { to, subject: `${n.from}: ${n.title}`, text: `${n.text}\n\nOpen the conversation: ${n.url}\n\nYou get these because you turned on email notifications. Turn them off: ${base}/settings/notifications` }, d.fetch)
    },
  },
  {
    id: 'push',
    name: 'Browser',
    attached: (d) => !!vapidKeys(d.env) && (settingsOf(d.state, d.did)?.push?.length ?? 0) > 0,
    async send(d, n) {
      d.pending.add(d.did, n)
      const keys = vapidKeys(d.env)!
      const s = settingsOf(d.state, d.did)
      const appFetch: AppFetch = d.appFetch ?? ((url, init) => d.fetch(url, init))
      const results = await Promise.allSettled([
        ...pushEndpoints(s).map(async (p) => {
          if ((await sendPush(keys, p.endpoint, d.fetch)) === 'gone') d.dropDevice(p.id)
        }),
        ...appEndpoints(s).map(async (p) => {
          if ((await sendAppPush(keys, p, appFetch)) === 'gone') d.dropDevice(p.id)
        }),
      ])
      if (results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason
    },
  },
]

export interface Delivery {
  sent: string[]
  failed: { channel: string; error: string }[]
}

/** Send `n` through every attached channel the owner left on. */
export async function deliver(d: ChannelDeps, n: Notice): Promise<Delivery> {
  refuseInEval('a notification')
  const s = settingsOf(d.state, d.did)
  const out: Delivery = { sent: [], failed: [] }
  await Promise.all(
    CHANNELS.filter((c) => isOn(s, c.id) && c.attached(d)).map(async (c) => {
      try {
        await c.send(d, n)
        out.sent.push(c.name)
      } catch (e: any) {
        out.failed.push({ channel: c.name, error: String(e?.message ?? e).slice(0, 200) })
      }
    }),
  )
  return out
}

/**
 * A notice from the service itself, not one the agent chose to send: a chat the owner started on the web
 * finished, or a call waits on their answer. It goes only to the owner's browsers, when browser
 * notifications are on: Discord, Telegram and email carry what agents send with notify. The browser
 * leaves it out while that thread is open and focused (SW_JS). Never from an eval. Returns whether it went.
 */
export async function pushNotice(d: ChannelDeps, n: Notice): Promise<boolean> {
  if (evalRun()) return false
  const push = CHANNELS.find((c) => c.id === 'push')!
  if (!isOn(settingsOf(d.state, d.did), 'push') || !push.attached(d)) return false
  await push.send(d, n)
  return true
}

export function notice(agent: string, from: string, title: string, text: string, url: string, now = Date.now(), about: { thread?: string; kind?: Notice['kind'] } = {}): Notice {
  return { id: crypto.randomBytes(8).toString('hex'), agent, from, title: title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE), text: text.trim().slice(0, MAX_TEXT), url, at: now, ...about }
}
