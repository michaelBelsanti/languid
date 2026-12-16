// Sign-in with an atproto account (OAuth), for clients that aren't browsers.
//
// The service is the OAuth client. A CLI starts a login and gets a URL and a
// short code; the owner opens the URL, signs in at their PDS, checks the code
// against their terminal and approves; the CLI's poll then returns a session
// token for that DID. The scope proves who the owner is (`atproto`) and lets the
// service create and manage that owner's agent spaces, under the owner's own
// DID. On their public repo it grants one collection, ai.languid.owner.profile
// (what they said they use Languid for), and no access to other spaces.
// The service keeps the owner's OAuth session for that: `act(did)` makes calls
// with it, when an agent is created.
//
// The confirmation step is what stops a login link sent to someone else from
// handing their session to the sender's terminal (device-code phishing).
//
// The sign-in mechanics (client metadata for loopback and public origins,
// cookie handling, state checks) follow identity's cli/src/auth.ts.

import { isSealed, seal, unseal } from './secrets.ts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { JoseKey, NodeOAuthClient, type NodeSavedSession, type NodeSavedState } from '@atproto/oauth-client-node'
import { safeDispatchFetchWrap } from '@atproto-labs/fetch-node'
import { checkUrl, guardedLookup } from './net-guard.ts'
import { alreadyReported, dropped } from './dropped.ts'
import { getEnv } from './config.ts'

/**
 * Each OAuth request signs a DPoP proof with the session's key, and the client makes that key anew from its stored
 * JWK every time, importing it again: createPrivateKey took 1.7 s of each busy minute in the host's profiles
 * (2026-12-10). The imported key is kept per JWK (by its hash) and algorithm, in this process only.
 */
const keyObjs = new Map<string, Promise<unknown>>()
const joseProto = JoseKey.prototype as unknown as { getKeyObj(this: { jwk: unknown }, alg: string): Promise<unknown> }
const importKey = joseProto.getKeyObj
joseProto.getKeyObj = function (alg: string) {
  const id = `${alg}:${crypto.createHash('sha256').update(JSON.stringify(this.jwk)).digest('base64url')}`
  let got = keyObjs.get(id)
  if (!got) {
    if (keyObjs.size >= 2000) keyObjs.clear()
    got = importKey.call(this, alg)
    keyObjs.set(id, got)
    got.catch(() => keyObjs.delete(id))
  }
  return got
}
import { withRetryAfter, XrpcError, type AgentSession, type PdsCall } from './atproto/xrpc.ts'
import { handleDid, resolveRepo, verifiedHandle } from './atproto/identity.ts'
import { NSID } from './records.ts'
import { BSKY_APPVIEW_SCOPE, BSKY_WRITE_SCOPES, COLIBRI_SPACE_SCOPE_V1, EXTRA_SCOPES, scopesOfExtra } from './scopes.ts'
export { BSKY_APPVIEW_SCOPE, BSKY_CHAT_SCOPE, EXTRA_SCOPES, extraScope, grantedExtras } from './scopes.ts'
import { COLIBRI_MOD_SCOPE, SPACE_MEMBERS_SCOPE } from './space-access.ts'
import { timedPds } from './request-timing.ts'
import { guardXrpc } from './eval-guard.ts'
import { guardReplyTargets } from './reply-guard.ts'
import { spaceArgsInForm } from './space-uri.ts'
import { retryRead } from './atproto/read-retry.ts'
import { metadataFallback } from './oauth-metadata.ts'
import { agentAccountPage, esc, noSpacesPage, notInvitedPage, sentence, simplePage, terminalConfirmPage, terminalDonePage, terminalHandlePage, type Page } from './web.ts'
import { writeFileAtomic, writeFileAtomicQuiet } from './durable.ts'

export type { Page }

/**
 * `atproto` identifies the owner. The first `space:` permission is for agent spaces under the owner's
 * own DID (the default authority, `self`) and nothing else: create them and manage their members, and
 * read the owner's own records there (`read_self`, the narrowest read). The second lets the service
 * write the owner's answers to approval requests as them, into their own repo of an agent space: only
 * ai.languid.tool.approval (store.ts approvers). The agent writes everything else. The third is the
 * owner's own private space (skey `self`), where the service keeps the
 * owner profile for them: create it, add the owner as its member, and read and write that one
 * collection. `repo:` allows only deleting the profile's old public copy (it was public until Nov 19).
 * The authorization server must be able to resolve both space types' lexicons (records.ts) or it
 * refuses the request.
 */
export const OAUTH_SCOPE = [
  'atproto',
  `space:${NSID.spaceAgent}?action=read_self&manage=create&manage=update&manage=delete`,
  `space:${NSID.spaceAgent}?collection=${NSID.toolApproval}&action=create&action=update`,
  `space:${NSID.spaceOwner}?skey=self&collection=${NSID.ownerProfile}&action=read_self&action=create&action=update&manage=create&manage=update`,
  `repo:${NSID.ownerProfile}?action=delete`,
].join(' ')

/**
 * Graders (src/graders.ts) are their own records in the agent space, written as the owner. Grants made before the
 * collection was in the agent space type don't reach it (2026-12-14: cameron.stream's migration got ScopeMissingError),
 * so the first refused write keeps this for the owner's next sign-in (server.ts migrateGraders).
 */
export const GRADER_SPACE_SCOPE = `space:${NSID.spaceAgent}?collection=${NSID.evalGrader}&collection=${NSID.evalCase}&action=read_self&action=create&action=update&action=delete`

/**
 * Grades kept away from the agent (Cameron, 2026-12-16: an agent mustn't see, change or delete its own grades): with
 * `evals.gradesTo: 'owner'` the service writes an agent's grades as its owner into the owner's own private space
 * (skey self), never the agent's. Asked for at the owner's next sign-in once they choose it (server.ts setGradesTo).
 */
export const OWNER_GRADES_SCOPE = `space:${NSID.spaceOwner}?skey=self&collection=${NSID.evalGrade}&action=read_self&action=create&action=update&action=delete`

/**
 * Training (src/train-eval.ts) keeps an agent's episodes and their checks in its holdout space, written as the owner.
 * Grants made before these collections were in the agent space type don't reach them (ScopeMissingError, 2026-12-10:
 * Void's import), so the first write that is refused keeps this for the owner's next sign-in (server.ts holdoutWrite).
 */
export const TRAINING_SPACE_SCOPE = `space:${NSID.spaceAgent}?collection=${NSID.trainEpisodes}&collection=${NSID.trainChecks}&collection=${NSID.trainMarks}&collection=${NSID.trainMark}&collection=${NSID.trainCorrection}&collection=${NSID.annotateTask}&collection=${NSID.annotateItem}&collection=${NSID.annotateAnswer}&action=read_self&action=create&action=update&action=delete`

/** Marking a thread in chat needs only this collection, not episodes, old marks, checks, corrections or blobs. */
export const TRACE_MARK_SCOPE = `space:${NSID.spaceAgent}?collection=${NSID.trainMark}&action=read_self&action=create&action=update&action=delete`

/**
 * Memory files (ai.languid.file) in an agent space. A grant from before files were in the agent space type doesn't reach
 * them (ScopeMissingError, 2026-12-10: Void's blocks couldn't move), so the first refused move keeps this for the
 * owner's next sign-in (store.ts migrateToFiles, server.ts), and the owner's Inbox asks for it until a sign-in grants it.
 */
export const FILES_SPACE_SCOPE = `space:${NSID.spaceAgent}?collection=${NSID.file}&action=read_self&action=create&action=update&action=delete`

/** The `space:` grant that lets the service write as the account itself in its agent spaces: everything an agent writes there. */
export const SELF_AGENT_SPACE_SCOPE = `space:${NSID.spaceAgent}?action=read_self&action=create&action=update&action=delete`

/**
 * An account that runs itself as an agent (Settings → Run this account as an agent) grants more: the
 * service writes the agent's records into its own repo of the agent space (SELF_AGENT_SPACE_SCOPE),
 * uploads the agent's blobs, and writes the agent's public records (a post the owner approved, a
 * site) to the account's public repo, as a delegated agent account's password lets it. Asked for only
 * by accounts that run themselves as agents; everyone else signs in with OAUTH_SCOPE.
 */
/**
 * The agent's error reports and feedback space (src/telemetry.ts) on the account's own PDS: make it, write in it,
 * and add Languid's ops account as a reader when the owner shares. Hosts resolve its declaration (spaceTelemetryLexicon)
 * through `_lexicon.space.languid.ai`; while it wasn't published, bsky.social turned away any sign-in asking for it.
 */
export const TELEMETRY_SPACE_SCOPE = `space:${NSID.spaceTelemetry}?skey=self&action=read_self&action=create&action=update&action=delete&manage=create&manage=update`

/**
 * An account the owner already has, run as their agent (createLinkedAgent), writes in an agent space under the owner's
 * DID, not its own: the default authority (`self`) doesn't reach it, and the PDS turns every read and write away
 * (ScopeMissingError, 2026-12-08). `authority=*` covers it; the space's member list still decides who may write.
 */
export const LINKED_AGENT_SPACE_SCOPE = `space:${NSID.spaceAgent}?authority=*&action=read_self&action=create&action=update&action=delete`

export const SELF_AGENT_SCOPE = [OAUTH_SCOPE, SELF_AGENT_SPACE_SCOPE, LINKED_AGENT_SPACE_SCOPE, TELEMETRY_SPACE_SCOPE, 'blob:*/*', 'repo:*', BSKY_APPVIEW_SCOPE].join(' ')

/** Everything any sign-in may ask for, for the client metadata: a host turns away a request for more than the client declares. */
/** A scope with every EXTRA_SCOPES service added (Bluesky, Bluesky chat, Colibri): what an own-account sign-in asks for. */
export const withAllServices = (scope: string) => [...new Set([...scope.split(' '), ...EXTRA_SCOPES.flatMap(scopesOfExtra)])].join(' ')
/** What every own-account sign-in asks for: running the agent, and every service it can use. */
export const OWN_ACCOUNT_SCOPE = withAllServices(SELF_AGENT_SCOPE)
export const CLIENT_SCOPE = [SELF_AGENT_SCOPE, ...EXTRA_SCOPES.flatMap((e) => [e.scope, ...(e.also ?? [])]).filter((x) => !SELF_AGENT_SCOPE.split(' ').includes(x)), SPACE_MEMBERS_SCOPE, COLIBRI_MOD_SCOPE, COLIBRI_SPACE_SCOPE_V1, ...BSKY_WRITE_SCOPES].join(' ')

/** Whether a grant covers the agent's own error reports space (sign-ins before 2026-12-02 don't: Languid's ops account keeps theirs). */
export const grantsTelemetry = (scope: string) => scope.split(' ').some((s) => s === `space:${NSID.spaceTelemetry}` || s.startsWith(`space:${NSID.spaceTelemetry}?`))

/**
 * The error an authorization server put on the callback (`error`, `error_description`, `iss`), as a
 * sentence for the sign-in page, or undefined when there is none.
 */
export function hostError(params: URLSearchParams): string | undefined {
  const code = params.get('error')
  if (!code) return undefined
  const iss = params.get('iss')
  const host = iss && URL.canParse(iss) ? new URL(iss).host : "your account's server"
  const detail = (params.get('error_description') ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
  return `The sign-in at ${host} ended with an error: ${detail ? `“${detail}” (${code.slice(0, 60)})` : code.slice(0, 60)}. Try again.`
}

/** Whether a granted scope covers the `space:` permissions: a PDS without Spaces drops them (bsky.social did on 2026-11-30, before its Spaces beta; it keeps them since 2026-12-01). */
export const grantsSpaces = (scope: string) => scope.split(' ').some((s) => s.startsWith('space:'))
/**
 * Whether a granted scope lets the service run the account as an agent: writes in its agent spaces
 * beyond approvals, blobs, and its public repo. Read loosely, since an authorization server may write
 * a grant back in its own normal form: the Spaces beta expands a bare `space:` grant to the
 * collections the space type declares, at issue and at every refresh.
 */
export const grantsSelfAgent = (scope: string) => {
  const parts = scope.split(' ')
  const space = parts.some((s) => {
    if (s !== `space:${NSID.spaceAgent}` && !s.startsWith(`space:${NSID.spaceAgent}?`)) return false
    const params = new URLSearchParams(s.slice(s.indexOf('?') + 1))
    const collections = params.getAll('collection')
    const actions = params.getAll('action')
    // No actions named means the defaults, create among them.
    const creates = actions.length === 0 || actions.includes('create')
    // The owner's approvals-only grant names just that collection; an agent's covers the type's.
    return creates && (collections.length === 0 || collections.includes('*') || collections.some((c) => c !== NSID.toolApproval))
  })
  return space && parts.some((s) => s.startsWith('blob')) && parts.some((s) => s === 'repo:*' || s.startsWith('repo:*?'))
}
const FLOW_COOKIE = 'languid_login'
/** Marks a callback loaded again from this origin, so a browser that still sends no flow cookie isn't sent round twice. */
const RETRY_PARAM = 'languid_retry'
/** A browser's signed-in session (web sign-in): a session token, the same kind the CLI gets. */
export const SESSION_COOKIE = 'languid_session'
/** The browser's other signed-in accounts: their session tokens, dot-separated (see the account menu). */
export const ACCOUNTS_COOKIE = 'languid_accounts'
/** How long a sign-in link lasts. Long enough to make an account at a PDS, check email for a code and come back. */
const LOGIN_TTL_MS = 30 * 60_000
const MAX_PENDING = 200
/** Sign-ins in progress from one client (an IPv4 address or an IPv6 /64, limits.ts client): one can't take every slot. */
const MAX_PENDING_PER_CLIENT = 10
/** A browser opened a terminal's sign-in link that has run out, or was already used. */
const LINK_GONE = 'this sign-in link timed out. Go back to the window where you typed languid login, and a new link opens by itself. You can also use Languid here on the web, with nothing to install.'
/** The terminal asked about a sign-in that has run out (the CLI starts a new one by itself). */
const POLL_GONE = 'this sign-in timed out; start a new one'
const HANDLE = /^(did:(plc|web):[a-zA-Z0-9._:%-]+|[a-zA-Z0-9][a-zA-Z0-9.-]{1,252})$/

/** The OAuth half that talks to the owner's PDS; replaced by a fake in tests. */
export interface OAuthProtocol {
  metadata(): unknown
  /**
   * Where to send the browser to sign in. `input` is a handle, a DID, or a sign-in server's URL (the
   * person picks their account there). `scope` defaults to OAUTH_SCOPE; `prompt: 'create'` opens the
   * server's sign-up instead of its sign-in.
   */
  authorize(input: string, state: string, scope?: string, opts?: { prompt?: 'create' }): Promise<URL>
  /** The DID a handle names, or null when it names no account. Optional: without it, sign-in goes straight to the PDS. */
  resolve?(handle: string): Promise<string | null>
  /** The PLC directory's host when it has no record of this did:plc (a DID made on a private PLC); undefined otherwise. */
  missingDid?(did: string): Promise<string | undefined>
  /** The PDS's host when the DID's PDS has no OAuth (no protected-resource metadata: 404 or 501); undefined otherwise. */
  noOAuth?(did: string): Promise<string | undefined>
  /** Who signed in. `scope` is what their PDS granted, and `pds` its URL, when the protocol knows them (a fake may not). */
  callback(params: URLSearchParams): Promise<{ did: string; state: string | null; scope?: string; pds?: string; handle?: string }>
  /** Make calls as a signed-in owner on their PDS, within the scope they granted. Fails with LoginError 401 when their sign-in has lapsed. */
  act(did: string): Promise<PdsCall>
  /** The same sign-in as an agent session (calls, blob uploads and downloads), for an account that runs itself as an agent. */
  agent?(did: string): Promise<AgentSession>
  /** What a signed-in account's PDS granted, and the PDS's URL; undefined when it isn't signed in here. */
  granted?(did: string): Promise<{ scope: string; pds: string } | undefined>
  /** The public signing keys of a confidential client, for /oauth/jwks.json; none for a public one. */
  jwks?(): { keys: Record<string, unknown>[] }
  /** Drop (and revoke) the owner's OAuth session. */
  forget(did: string): Promise<void>
}

export class LoginError extends Error {
  status: number
  /** What kind of failure, where a page shows it differently: cancelled at the PDS, a handle that names nobody, or an account not invited here. */
  code?: 'cancelled' | 'not-found' | 'not-invited'
  constructor(status: number, message: string, code?: LoginError['code']) {
    super(message)
    this.status = status
    if (code) this.code = code
  }
}

/** A Space owner's answer to an agent's request to join (src/space-access.ts), carried through their sign-in. */
export interface SpaceGrant {
  /** The agent that asked. */
  agent: string
  /** The request's record key. */
  rkey: string
  decision: 'approve' | 'deny'
  /** What the sign-in asks for besides the account's usual grant: SPACE_MEMBERS_SCOPE (default), or COLIBRI_MOD_SCOPE for a Colibri moderator. */
  scope?: typeof SPACE_MEMBERS_SCOPE | typeof COLIBRI_MOD_SCOPE
}

/** What a sign-in form shows for a handle that names no account. */
export const handleNotFound = (handle: string) => `We couldn't find ${handle}. Check the spelling, including the part after the dot.`

/** What a sign-in form shows when the account's PDS has no OAuth sign-in. */
export const noOAuthSignIn = (handle: string, pdsHost: string) => `${handle} is on ${pdsHost}, which doesn't support OAuth sign-in yet, so Languid can't sign you in with it.`

/** What a sign-in form shows for a handle whose DID the PLC directory doesn't know: a PDS on a private PLC (Andy's self-host trial, 2026-12-03). */
export const didNotFound = (handle: string, did: string, plcHost: string) =>
  `${handle} resolves to ${did}, but ${plcHost} has no record of it. A PDS on a private PLC directory needs LANGUID_PLC set to that directory's address.`

/**
 * The origin atproto OAuth can use for a service URL, or why it can't. Authorization servers fetch
 * client metadata from a public HTTPS origin on port 443; the only exception is a loopback client.
 */
export function oauthOrigin(serviceUrl: string): { origin: string; loopback: boolean } | { reason: string } {
  let u: URL
  try {
    u = new URL(serviceUrl)
  } catch {
    return { reason: `"${serviceUrl}" is not a URL` }
  }
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
    // Redirects to a loopback client must use the IP literal, not "localhost".
    return { origin: `http://127.0.0.1:${u.port || '80'}`, loopback: true }
  }
  if (u.protocol !== 'https:') return { reason: `${u.origin} is not HTTPS (or loopback)` }
  if (u.port && u.port !== '443') return { reason: `${u.origin} is not on port 443` }
  return { origin: u.origin, loopback: false }
}

/**
 * Languid's OAuth signing keys (LANGUID_OAUTH_KEYS): a JSON list of private ES256 JWKs, each with a
 * `kid`, newest first. With them, a public (non-loopback) service is a confidential client
 * (`private_key_jwt`): it signs every token request, and hosts let its sign-ins last far longer than a
 * public client's (about two weeks). New sign-ins use the first key; a sign-in stays bound to the key
 * it was made or upgraded with, so a key is kept (and published) after a newer one is added, until
 * the sign-ins made with it are gone. `scripts/oauth-key.ts` adds one. Without any, the client is public.
 */
export function oauthKeysFromEnv(raw = getEnv('LANGUID_OAUTH_KEYS')): Record<string, unknown>[] {
  if (!raw?.trim()) return []
  const keys = JSON.parse(raw) as unknown
  if (!Array.isArray(keys) || !keys.every((k) => k && typeof k === 'object' && typeof (k as { kid?: unknown }).kid === 'string' && typeof (k as { d?: unknown }).d === 'string')) {
    throw new Error('LANGUID_OAUTH_KEYS must be a JSON list of private JWKs, each with a kid')
  }
  return keys as Record<string, unknown>[]
}

export function clientMetadata(origin: string, loopback: boolean, confidential = false) {
  const redirect = `${origin}/oauth/callback`
  const client_id = loopback
    ? `http://localhost?${new URLSearchParams({ redirect_uri: redirect, scope: CLIENT_SCOPE })}`
    : `${origin}/oauth/client-metadata.json`
  return {
    client_id,
    client_name: 'languid',
    client_uri: origin,
    redirect_uris: [redirect] as [string],
    grant_types: ['authorization_code', 'refresh_token'] as ['authorization_code', 'refresh_token'],
    // Everything any sign-in may ask for; each asks for its own part (OAUTH_SCOPE, or SELF_AGENT_SCOPE).
    scope: CLIENT_SCOPE,
    response_types: ['code'] as ['code'],
    application_type: (loopback ? 'native' : 'web') as 'native' | 'web',
    // A loopback client is always public.
    ...(confidential && !loopback
      ? { token_endpoint_auth_method: 'private_key_jwt' as const, token_endpoint_auth_signing_alg: 'ES256', jwks_uri: `${origin}/oauth/jwks.json` }
      : { token_endpoint_auth_method: 'none' as const }),
    dpop_bound_access_tokens: true,
  }
}

/**
 * What an owner sees when their sign-in with their own account's host can't be used any more. `signInLapsed`
 * (colibri-listen.ts) matches "has lapsed".
 */
export const LAPSED_SIGN_IN = 'your sign-in has lapsed; sign in again'

/** An error and its causes on one line, for the log. */
function describeCause(e: unknown): string {
  const parts: string[] = []
  for (let c: unknown = e, i = 0; c && i < 4; c = (c as { cause?: unknown }).cause, i++) {
    parts.push(c instanceof Error ? `${c.name}: ${c.message}` : String(c))
  }
  return parts.join(' <- ') || 'unknown'
}

/**
 * How long after start the session store keeps sign-ins the client would drop after a failed refresh.
 * Authorization servers cache client metadata (Bluesky's for 10 minutes), so right after the client
 * becomes confidential a refresh can fail on a stale copy and would otherwise lose the sign-in. The
 * refresh token isn't used up by a refusal, so the next try works.
 */
const KEEP_SESSIONS_MS = 15 * 60_000

/**
 * A small JSON-file key/value store (0600), for the OAuth client's state and sessions. Entries older
 * than `ttlMs` are dropped on the next write, so abandoned sign-ins don't pile up.
 */
function fileStore<T>(file: string, ttlMs?: number) {
  let cache: Record<string, T> | undefined
  const born = new Map<string, number>()
  // Entries from before this process started count from when it started, so a restart mid-sign-in
  // (a deploy) doesn't drop the sign-ins in progress at the next one.
  const started = Date.now()
  const load = () => {
    if (cache) return cache
    let raw: string
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch {
      return (cache = {})
    }
    // Sealed when LANGUID_SECRET_KEY is set: these hold OAuth tokens and DPoP keys. A file that
    // won't open is an error, not an empty store, so the next save can't wipe it.
    const text = unseal(raw.trim())
    try {
      cache = JSON.parse(text)
    } catch {
      cache = {}
    }
    // Written before there was a key: seal it now rather than at the next change.
    if (!isSealed(raw.trim()) && seal('x') !== 'x') save()
    return cache!
  }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeFileAtomic(file, seal(JSON.stringify(cache)))
  }
  // Read it now, so a store written before there was a key is sealed when the service starts.
  load()
  return {
    async set(key: string, value: T) {
      const all = load()
      if (ttlMs) {
        for (const k of Object.keys(all)) if ((born.get(k) ?? started) + ttlMs < Date.now()) delete all[k]
        born.set(key, Date.now())
      }
      all[key] = value
      save()
    },
    async get(key: string) {
      return load()[key]
    },
    async del(key: string) {
      delete load()[key]
      save()
    },
  }
}

/**
 * The fetch the OAuth client uses: the installation's own PDS and PLC (`trusted`) through the global fetch (which
 * carries the PDS's bypass key and private route, src/pds-bypass.ts), redirects handed back; everything else through an undici dispatcher
 * whose connect lookup is net-guard's, and whose every hop must pass net-guard's URL policy.
 */
export function oauthFetch(trusted: string[], lookup = guardedLookup()): typeof fetch {
  const origins = new Set(trusted.flatMap((t) => {
    try {
      return [new URL(t).origin]
    } catch {
      return []
    }
  }))
  const guarded = safeDispatchFetchWrap({
    fetch: (input, init) => globalThis.fetch(input, init),
    lookup,
    checkUrl: (u) => {
      if (origins.has(u.origin)) return undefined
      try {
        checkUrl(u)
        return undefined
      } catch (e) {
        return (e instanceof Error ? e.message : String(e)) as never
      }
    },
  })
  return ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const origin = URL.canParse(url) ? new URL(url).origin : ''
    // A trusted origin's redirect is handed back, never followed past the checks.
    return origins.has(origin) ? globalThis.fetch(input, { ...init, redirect: 'manual' }) : guarded(input, init)
  }) as typeof fetch
}

/**
 * The real protocol, on @atproto/oauth-client-node (PKCE, PAR and DPoP are inside it).
 * `resolver` is an XRPC host that resolves handles (the service's PDS); `plc` overrides the PLC
 * directory and `allowHttp` permits an http PDS, both for the dev stack.
 */
type OAuthHandleResolver = Exclude<ConstructorParameters<typeof NodeOAuthClient>[0]['handleResolver'], string | URL | undefined>

/** The OAuth client's handle resolver: handleDid against the service's PDS. */
export function handleResolverFor(resolver: string): OAuthHandleResolver {
  return { resolve: async (handle, o) => (await handleDid(handle, resolver, o?.signal)) as Awaited<ReturnType<OAuthHandleResolver['resolve']>> }
}

export function atprotoProtocol(opts: { origin: string; loopback: boolean; dir: string; resolver: string; plc?: string; allowHttp?: boolean; keys?: Record<string, unknown>[]; declared?: () => string[] }): OAuthProtocol {
  const keys = opts.loopback ? [] : (opts.keys ?? [])
  const metadata = clientMetadata(opts.origin, opts.loopback, keys.length > 0)
  const sessions = fileStore<NodeSavedSession>(path.join(opts.dir, 'sessions.json'))
  const started = Date.now()
  let forgetting = new Set<string>()
  // A sign-in made while the client was public moves to the current key on its next refresh: hosts
  // allow a public sign-in to become confidential, and the refresh then binds it to that key.
  const current = keys[0]?.kid as string | undefined
  const sessionStore = {
    async get(did: string) {
      const s = await sessions.get(did)
      if (s && current && (!s.authMethod || s.authMethod.method === 'none')) {
        return { ...s, authMethod: { method: 'private_key_jwt' as const, kid: current } }
      }
      return s
    },
    set: (did: string, value: NodeSavedSession) => sessions.set(did, value),
    async del(did: string) {
      if (!forgetting.has(did) && current && Date.now() - started < KEEP_SESSIONS_MS) return
      await sessions.del(did)
    },
  }
  const locks = new Map<string, Promise<unknown>>()
  const lapsedLogged = new Set<string>()
  const client = new NodeOAuthClient({
    // Why the client dropped a saved sign-in (a refused refresh, a revoked token, the PDS moving to another address).
    // "deleted by another process" only means there was none saved: restore says that once per account.
    onSessionDeleted: (sub: string, cause: unknown) => {
      if (!/deleted by another process/.test(describeCause(cause))) console.warn(`oauth sign-in for ${sub} dropped: ${describeCause(cause)}`)
    },
    onSessionUpdated: (sub: string) => lapsedLogged.delete(sub),
    // The DID document of whoever signs in names their PDS, and the PDS names its authorization server: every
    // request there is checked as it connects (src/net-guard.ts), on every redirect hop.
    // An OAuth server's metadata survives it being briefly unreachable: tried twice, then its last copy (src/oauth-metadata.ts).
    fetch: metadataFallback(opts.allowHttp ? (input, init) => globalThis.fetch(input, init) : oauthFetch([opts.resolver, opts.plc ?? 'https://plc.directory'])),
    clientMetadata: metadata as any,
    ...(keys.length ? { keyset: keys.map((k) => new JoseKey({ ...k, alg: 'ES256', key_ops: ['sign'] } as never)) } : {}),
    stateStore: fileStore<NodeSavedState>(path.join(opts.dir, 'state.json'), LOGIN_TTL_MS),
    sessionStore,
    // The service's PDS first, then the handle's own DNS and well-known file (handleDid), as resolve does.
    handleResolver: handleResolverFor(opts.resolver),
    allowHttp: opts.allowHttp,
    ...(opts.plc ? { plcDirectoryUrl: opts.plc } : {}),
    // One service process: an in-process lock is enough to keep token refreshes from racing.
    requestLock: async (key, fn) => {
      const prev = locks.get(key) ?? Promise.resolve()
      const run = prev.then(fn, fn)
      locks.set(key, run.catch(alreadyReported))
      return run
    },
  })
  async function restore(did: string) {
    try {
      return await client.restore(did)
    } catch (e) {
      // Why, once per DID until it works again: a sign-in is lost for a reason worth knowing (2026-12-14: Modal PDS
      // sign-ins kept lapsing, and nothing said it was the PDS's address changing under them).
      if (!lapsedLogged.has(did)) {
        lapsedLogged.add(did)
        console.warn(`oauth restore(${did}) failed: ${describeCause(e)}`)
      }
      throw new LoginError(401, LAPSED_SIGN_IN)
    }
  }
  /**
   * The account's session now, kept per DID until its next sign-in. A session holds the DPoP key it was made with but reads
   * tokens from the store, so one kept across a new sign-in (new tokens, bound to a new key) fails every call with
   * "Invalid DPoP key binding" (2026-12-03: Void after Allow). Callers ask on every call; callback and forget drop it.
   */
  const live = new Map<string, Promise<Awaited<ReturnType<typeof restore>>>>()
  function liveSession(did: string) {
    let s = live.get(did)
    if (!s) {
      s = restore(did)
      live.set(did, s)
      s.catch(() => {
        if (live.get(did) === s) live.delete(did)
      })
    }
    return s
  }
  return {
    // Scopes owners approved since (server.ts allowScopeChange) are declared too: a host refuses a scope the metadata lacks.
    metadata: () => {
      const more = opts.loopback ? [] : (opts.declared?.() ?? []).filter((x) => !CLIENT_SCOPE.split(' ').includes(x))
      return more.length ? { ...client.clientMetadata, scope: [CLIENT_SCOPE, ...more].join(' ') } : client.clientMetadata
    },
    jwks: () => client.jwks as unknown as { keys: Record<string, unknown>[] },
    authorize: (input, state, scope = OAUTH_SCOPE, o = {}) => client.authorize(input, { state, scope, ...(o.prompt ? { prompt: o.prompt } : {}) }),
    // The same resolver the OAuth client uses (the service's PDS resolves any handle).
    async resolve(handle) {
      const r = await fetch(`${opts.resolver}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`, { signal: AbortSignal.timeout(5000) })
      // The PDS knows only its own accounts under its domain (and asks an AppView for the rest): resolve it ourselves.
      if (r.status === 400) return handleDid(handle, opts.resolver, AbortSignal.timeout(10_000))
      if (!r.ok) throw new Error(`resolveHandle: HTTP ${r.status}`)
      const did = ((await r.json()) as { did?: unknown }).did
      return typeof did === 'string' ? did : null
    },
    async missingDid(did) {
      if (!/^did:plc:[a-z2-7]{24}$/.test(did)) return undefined
      const plc = opts.plc ?? 'https://plc.directory'
      const r = await fetch(`${plc}/${did}`, { signal: AbortSignal.timeout(5000) })
      return r.status === 404 ? new URL(plc).host : undefined
    },
    async noOAuth(did) {
      const { pds } = await resolveRepo(did, opts.resolver, AbortSignal.timeout(5000))
      const get = opts.allowHttp ? fetch : oauthFetch([opts.resolver, opts.plc ?? 'https://plc.directory'])
      const r = await get(`${pds}/.well-known/oauth-protected-resource`, { signal: AbortSignal.timeout(5000) })
      return r.status === 404 || r.status === 501 ? new URL(pds).host : undefined
    },
    async callback(params) {
      const { session, state } = await client.callback(params)
      // A new sign-in: new tokens and a new DPoP key; sessions made before it are dropped (liveSession).
      live.delete(session.did)
      const info = await session.getTokenInfo(false).catch((e) => {
        console.warn(`oauth callback getTokenInfo(${session.did}) failed: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
      // A sign-in started from a server rather than a handle learns the handle here: only one that
      // resolves back to this DID.
      const handle = await verifiedHandle(session.did, opts.resolver, AbortSignal.timeout(5000)).catch((e) => {
        console.warn(`oauth verifiedHandle(${session.did}) failed: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
      return { did: session.did, state: state ?? null, ...(info ? { scope: info.scope, pds: info.aud } : {}), ...(handle ? { handle } : {}) }
    },
    async act(did) {
      await liveSession(did)
      return async (nsid, opts = {}) => oauthCall(await liveSession(did), nsid, opts)
    },
    async granted(did) {
      const session = await client.restore(did).catch((e) => {
        const msg = e instanceof Error ? e.message : String(e)
        if (!/deleted|not found|unknown session/i.test(msg)) console.warn(`oauth restore(${did}) failed: ${msg}`)
        return undefined
      })
      const info = await session?.getTokenInfo(false).catch((e) => {
        console.warn(`oauth getTokenInfo(${did}) failed: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
      return info ? { scope: info.scope, pds: info.aud } : undefined
    },
    async agent(did) {
      await liveSession(did)
      return {
        did,
        call: async (nsid, opts = {}) => oauthCall(await liveSession(did), nsid, opts),
        async upload(nsid, data, contentType) {
          const session = await liveSession(did)
          const res = await timedPds(() => session.fetchHandler(`/xrpc/${nsid}`, { method: 'POST', headers: { 'content-type': contentType }, body: data as BodyInit }))
          const out = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
          if (!res.ok) throw withRetryAfter(new XrpcError(nsid, res.status, out.error, out.message), res.headers, res.url)
          return out as never
        },
        async download(nsid, params) {
          params = spaceArgsInForm(nsid, { params }).params
          const session = await liveSession(did)
          const res = await timedPds(() => retryRead('GET', () => session.fetchHandler(`/xrpc/${nsid}?${new URLSearchParams(params)}`, { method: 'GET' })))
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
            throw new XrpcError(nsid, res.status, err.error, err.message)
          }
          return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'application/octet-stream' }
        },
      }
    },
    async forget(did) {
      live.delete(did)
      forgetting = new Set(forgetting).add(did)
      try {
        await client.revoke(did).catch((e) => dropped('revoking an OAuth session at its server while forgetting it', e))
        await sessions.del(did).catch((e) => dropped('deleting a stored OAuth session while forgetting it', e))
      } finally {
        forgetting.delete(did)
      }
    },
  }
}

type OAuthSessionLike = { fetchHandler(pathname: string, init?: RequestInit): Promise<Response> }

/** One XRPC call through an OAuth session (DPoP and token refresh are the session's). Fails with XrpcError. */
async function oauthCall(session: OAuthSessionLike, nsid: string, opts: { params?: Record<string, unknown>; body?: unknown; method?: 'GET' | 'POST'; headers?: Record<string, string>; signal?: AbortSignal } = {}) {
  // An eval run never writes outside Languid's own private spaces (src/eval-guard.ts).
  guardXrpc(nsid, opts)
  // A reply goes only to a post that exists (src/reply-guard.ts).
  await guardReplyTargets(nsid, opts.body)
  opts = spaceArgsInForm(nsid, opts)
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(opts.params ?? {})) {
    if (Array.isArray(v)) {
      for (const item of v) if (item !== undefined && item !== null) query.append(k, String(item))
    } else if (v !== undefined && v !== null) query.set(k, String(v))
  }
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET')
  const headers: Record<string, string> = { ...opts.headers, ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}) }
  // A query whose connection dropped before any answer is tried again (src/atproto/read-retry.ts); never a POST.
  const res = await timedPds(() => retryRead(method, () => session.fetchHandler(`/xrpc/${nsid}${query.size ? `?${query}` : ''}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  }), { signal: opts.signal }))
  const text = await res.text()
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { message: text }
  }
  if (!res.ok) throw withRetryAfter(new XrpcError(nsid, res.status, data.error, data.message), res.headers, res.url)
  return data
}

/** A sign-in started (sent to the PDS), failed, or finished (`signed-in`: the PDS said who it is). */
export interface LoginEvent {
  type: 'started' | 'failed' | 'signed-in'
  kind: 'cli' | 'web'
  /** As typed, or as the session says; empty when the CLI named no one and the browser hasn't yet. */
  handle: string
  did?: string
  reason?: string
}

interface Login {
  id: string
  /** `cli`: started by `languid login`, approved in the browser, collected by the CLI's poll. `web`: started and finished in one browser. */
  kind: 'cli' | 'web'
  secretHash: string
  code: string
  /** Who's signing in. Empty for a CLI login started without one, until the browser says. */
  handle: string
  /** CLI login: the account the terminal named when it started (empty: the browser says), restored when the link is opened again. */
  named?: string
  /** Display hint only: the CLI flow also serves Languid Desktop. */
  desktop?: boolean
  createdAt: number
  /** Set when the browser opens the login URL; the callback and approval must carry it as a cookie. */
  browser?: string
  /** OAuth `state` for this login. */
  state?: string
  did?: string
  status: 'pending' | 'signed-in' | 'approved' | 'denied'
  /** Who started it, hashed (limits.ts client: an address or IPv6 /64), for the per-client cap. */
  client?: string
  reason?: string
  /** Web sign-in: the page on this service to land on afterwards, such as an app's approval page. */
  next?: string
  /**
   * Web sign-in to run the account itself as an agent: asks for SELF_AGENT_SCOPE, then `selfAgent` makes the agent.
   * `space-grant`: the owner of a Space answers an agent's request to join it (`grant`), with SPACE_MEMBERS_SCOPE added.
   */
  intent?: 'self-agent' | 'link-agent' | 'space-grant' | 'move-agent'
  /** A move-agent sign-in: the agent the signed-in owner (`owner`) gives to the account signing in. */
  move?: string
  /** A space-grant sign-in: which request, and the answer given before signing in. */
  grant?: SpaceGrant
  /** A link-agent sign-in: the signed-in owner whose agent the account becomes. A move-agent sign-in: the owner moving it. */
  owner?: string
  /** A self- or link-agent sign-in from the welcome page: the first message to send the new agent. */
  setup?: AgentSetup
  /**
   * Started by someone already signed in here (an owner signing in again as their agent's account): their DID. Its
   * callback may then find it by the OAuth state when the flow cookie doesn't come back, but only in a browser signed
   * in as them (2026-12-10: Void's sign-in from the Inbox came back without the cookie).
   */
  by?: string
}

/** What the welcome page hands an agent made at the end of a sign-in: its first message. */
export interface AgentSetup {
  prompt?: string
}

/** A path on this service to return to after a web sign-in; anything else (another host, `//x`, `/\t/x`) is dropped. */
export function returnPath(next: unknown): string | undefined {
  // No control characters, spaces or backslashes anywhere: browsers drop tabs and newlines, so `/\t/evil.example` is `//evil.example`.
  return typeof next === 'string' && next.length <= 4096 && /^\/(?![/\\])/.test(next) && !/[\x00-\x20\x7f\\]/.test(next) ? next : undefined
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const rand = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url')
const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

function userCode() {
  const alphabet = 'BCDFGHJKLMNPQRSTVWXZ23456789' // no vowels or look-alikes
  const pick = () => Array.from(crypto.randomBytes(4), (b) => alphabet[b % alphabet.length]).join('')
  return `${pick()}-${pick()}`
}

export function cookie(header: string | undefined, name: string) {
  if (!header || header.length > 8192) return undefined
  const found = header.split(';').flatMap((part) => {
    const i = part.indexOf('=')
    return i > 0 && part.slice(0, i).trim() === name ? [part.slice(i + 1).trim()] : []
  })
  return found.length === 1 ? found[0] : undefined
}

/**
 * A sign-in server's origin from what someone typed (`bsky.social`, `https://pds.example.com`), or a
 * LoginError. HTTPS only, except plain http when this service itself runs on loopback (a dev stack).
 */
export function parseServer(server: unknown, allowHttp = false): string {
  const raw = typeof server === 'string' ? server.trim() : ''
  const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`
  const bad = new LoginError(400, 'Enter a server address, like bsky.social or https://pds.example.com.')
  if (!raw || !URL.canParse(withScheme)) throw bad
  const u = new URL(withScheme)
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw bad
  if (u.username || u.password || !u.hostname.includes('.') && !allowHttp) throw bad
  return u.origin
}

function parseHandle(handle: unknown) {
  const h = typeof handle === 'string' ? handle.trim().replace(/^@/, '') : ''
  if (!HANDLE.test(h)) throw new LoginError(400, 'handle must look like you.example.com (or a DID)')
  return h
}

/**
 * Pending logins. `allowed` decides whether a DID may sign in to this service; `mint` creates a
 * session token: for a CLI login, handed to the CLI once the owner has approved; for a web login, set
 * as the browser's session cookie.
 *
 * A web login skips the code confirmation. That step exists because a CLI login is started in one
 * place (a terminal) and finished in another (a browser), so a link started by someone else could
 * sign *their* terminal in as you. A web login starts and ends in the same browser, bound by the flow
 * cookie, and the session it makes lives only in that browser.
 */
export class Logins {
  private pending = new Map<string, Login>()
  private protocol: OAuthProtocol
  private origin: string
  private secure: boolean
  /** Other origins this service's own pages are served at (a self-hosted install's LAN address). */
  private extraOrigins: string[]
  private allowed: (did: string) => boolean
  private admit?: (who: { did: string; handle: string }) => boolean
  private agentScope?: (did: string) => boolean | Promise<boolean>
  private extraScopes?: (did: string) => string[] | Promise<string[]>
  private declared?: () => string[]
  private homePds?: string
  private selfAgent?: (who: { did: string; handle: string; pds?: string }, setup?: AgentSetup) => Promise<string>
  private linkAgent?: (who: { did: string; handle: string; pds?: string }, owner: string, setup?: AgentSetup) => Promise<string>
  private moveAgent?: (who: { did: string; handle: string }, owner: string, agent: string) => Promise<string>
  private kept: (did: string) => boolean
  private granted?: (did: string, scope: string | undefined) => void
  private knownHandle?: (did: string) => string | undefined
  private agentOwner?: (did: string) => { agent: string; owner: string } | undefined
  private spaceGrant?: (who: { did: string; handle: string; scope?: string }, grant: SpaceGrant) => Promise<Page>
  private mint: (did: string, handle: string, kind: 'cli' | 'web') => { token: string; expiresAt: string }
  private keep?: (cookieHeader: string | undefined, did: string) => string[]
  private file?: string
  private onEvent?: (e: LoginEvent) => void

  constructor(opts: {
    protocol: OAuthProtocol
    origin: string
    allowed: (did: string) => boolean
    /**
     * Open sign-in: an account `allowed` refuses may still come in on the web, if its PDS supports
     * Spaces. Called once, after it signed in; true when it's now an owner. Without it, invite-only.
     */
    admit?: (who: { did: string; handle: string }) => boolean
    /**
     * Whether a DID's sign-ins ask for SELF_AGENT_SCOPE: an account that runs itself as an agent (so a narrower grant
     * doesn't replace its broader one), or an owner on another PDS (so running their account as an agent needs no second sign-in).
     */
    agentScope?: (did: string) => boolean | Promise<boolean>
    /** For an account run as an agent: EXTRA_SCOPES to ask for besides SELF_AGENT_SCOPE (what it holds, and what its owner just allowed). */
    extraScopes?: (did: string) => string[] | Promise<string[]>
    /** Scopes the client metadata declares beyond CLIENT_SCOPE (see atprotoProtocol's `declared`). */
    declared?: () => string[]
    /** Languid's own PDS: a sign-in that starts at any other server asks for SELF_AGENT_SCOPE. */
    homePds?: string
    /** Run a signed-in account as an agent (a self-agent sign-in): make it, and say where to go. Throws LoginError to show a reason. */
    selfAgent?: (who: { did: string; handle: string; pds?: string }, setup?: AgentSetup) => Promise<string>
    /** Run an account the owner already has as their agent (a link-agent sign-in): make it, and say where to go. The owner stays signed in. */
    linkAgent?: (who: { did: string; handle: string; pds?: string }, owner: string, setup?: AgentSetup) => Promise<string>
    /** Move an owner's agent to the account that just signed in (a move-agent sign-in): do it, and say where to go. Throws LoginError to show a reason. */
    moveAgent?: (who: { did: string; handle: string }, owner: string, agent: string) => Promise<string>
    /**
     * A Space's owner signed in to answer an agent's request to join it: act on it, and the page to show. Unless `kept`,
     * the account's sign-in is dropped once the answer is in.
     */
    spaceGrant?: (who: { did: string; handle: string; scope?: string }, grant: SpaceGrant) => Promise<Page>
    /** Accounts whose sign-in Languid works through (owners, accounts run as agents); `allowed` without it. */
    kept?: (did: string) => boolean
    /** Any sign-in came back: the account, and what its host granted (when known). */
    granted?: (did: string, scope: string | undefined) => void
    /** The handle the service already knows for an account, for a sign-in whose handle doesn't resolve back just now. */
    knownHandle?: (did: string) => string | undefined
    /**
     * An account that is someone else's agent (a Familiar, or an account linked as one): its name and its owner's handle.
     * Such an account never signs in as an owner (Cameron, 2026-12-08: "you shouldn't sign in as an agent").
     */
    agentOwner?: (did: string) => { agent: string; owner: string } | undefined
    mint: (did: string, handle: string, kind: 'cli' | 'web') => { token: string; expiresAt: string }
    extraOrigins?: string[]
    /** On a web sign-in, the cookies that keep the browser's other accounts signed in beside the new one. */
    keep?: (cookieHeader: string | undefined, did: string) => string[]
    /** Where sign-ins in progress are kept (sealed), so a restart while someone is at their PDS doesn't strand them. */
    file?: string
    /** Each sign-in started, failed or finished, for the funnel. */
    onEvent?: (e: LoginEvent) => void
  }) {
    this.protocol = opts.protocol
    this.origin = opts.origin
    this.secure = opts.origin.startsWith('https:')
    this.allowed = opts.allowed
    this.admit = opts.admit
    this.agentScope = opts.agentScope
    this.extraScopes = opts.extraScopes
    this.declared = opts.declared
    if (opts.homePds) this.homePds = new URL(opts.homePds).origin
    this.selfAgent = opts.selfAgent
    this.linkAgent = opts.linkAgent
    this.moveAgent = opts.moveAgent
    this.spaceGrant = opts.spaceGrant
    this.kept = opts.kept ?? opts.allowed
    this.granted = opts.granted
    this.knownHandle = opts.knownHandle
    this.agentOwner = opts.agentOwner
    this.mint = opts.mint
    this.extraOrigins = opts.extraOrigins ?? []
    this.keep = opts.keep
    this.file = opts.file
    this.onEvent = opts.onEvent
    this.load()
  }

  private load() {
    if (!this.file) return
    try {
      const saved = JSON.parse(unseal(fs.readFileSync(this.file, 'utf8').trim())) as Login[]
      for (const l of saved) if (l && typeof l.id === 'string') this.pending.set(l.id, l)
    } catch (e) {
      dropped('None yet, or unreadable: start with none', e)
    }
    this.sweep()
  }

  /** Keep the sign-ins in progress on disk; best effort, since losing them only means starting again. */
  private save() {
    if (!this.file) return
    writeFileAtomicQuiet(this.file, seal(JSON.stringify([...this.pending.values()])), { mkdir: true })
  }

  private emit(e: LoginEvent) {
    try {
      this.onEvent?.(e)
    } catch (e) {
      dropped('a sign-in event listener that threw', e)
    }
  }

  /** Fail a sign-in: say so to the funnel, and keep the reason for the CLI's poll. */
  private fail(l: Login, reason: string) {
    l.status = 'denied'
    l.reason = reason
    this.emit({ type: 'failed', kind: l.kind, handle: l.handle, ...(l.did ? { did: l.did } : {}), reason })
    this.save()
  }

  metadata() {
    return this.protocol.metadata()
  }

  private sweep() {
    let dropped = false
    for (const [id, l] of this.pending) {
      if (l.createdAt + LOGIN_TTL_MS < Date.now()) {
        this.pending.delete(id)
        dropped = true
      }
    }
    if (dropped) this.save()
  }

  private get(id: unknown, gone = LINK_GONE) {
    this.sweep()
    const l = typeof id === 'string' ? this.pending.get(id) : undefined
    if (!l) throw new LoginError(404, gone)
    return l
  }

  private setCookie(value: string, maxAge: number) {
    return `${FLOW_COOKIE}=${value}; Path=/oauth; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${this.secure ? '; Secure' : ''}`
  }

  /** The browser's session cookie; an empty value with maxAge 0 clears it. */
  sessionCookie(value: string, maxAge: number) {
    return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${this.secure ? '; Secure' : ''}`
  }

  /** The browser's other accounts (their session tokens); none clears it. */
  accountsCookie(tokens: string[], maxAge: number) {
    return `${ACCOUNTS_COOKIE}=${tokens.join('.')}; Path=/; Max-Age=${tokens.length ? maxAge : 0}; HttpOnly; SameSite=Lax${this.secure ? '; Secure' : ''}`
  }

  /** Whether a browser form came from this service's own pages. */
  sameOrigin(originHeader: string | undefined) {
    return originHeader === this.origin || (!!originHeader && this.extraOrigins.includes(originHeader))
  }

  /** A browser session for `did`, without a trip to their PDS: the Set-Cookie for a one-time sign-in link (server.ts). */
  linkSession(did: string, handle: string, maxAge: number): string {
    const { token } = this.mint(did, handle, 'web')
    return this.sessionCookie(token, maxAge)
  }

  private reserve(client?: string): string | undefined {
    this.sweep()
    const key = client ? sha(`login-client:${client}`).slice(0, 24) : undefined
    if (key) {
      let mine = 0
      for (const l of this.pending.values()) if (l.client === key && l.status === 'pending') mine++
      if (mine >= MAX_PENDING_PER_CLIENT) throw new LoginError(429, 'too many sign-ins in progress from here; try again in a few minutes')
    }
    if (this.pending.size >= MAX_PENDING) throw new LoginError(429, 'too many sign-ins in progress; try again in a few minutes')
    return key
  }

  /**
   * The CLI starts a login. `secret` is the CLI's alone; `url` and `code` are for the owner. Without
   * a handle, the browser that opens `url` says who: its own session, or the account typed there.
   */
  start(handle?: unknown, client?: string, desktop = false) {
    const h = handle === undefined || handle === null || handle === '' ? '' : parseHandle(handle)
    const key = this.reserve(client)
    const secret = rand()
    const l: Login = { id: rand(16), kind: 'cli', secretHash: sha(secret), code: userCode(), handle: h, named: h, desktop, createdAt: Date.now(), status: 'pending', ...(key ? { client: key } : {}) }
    this.pending.set(l.id, l)
    this.save()
    return {
      login: l.id,
      secret,
      code: l.code,
      url: `${this.origin}/oauth/login?flow=${l.id}`,
      expiresAt: new Date(l.createdAt + LOGIN_TTL_MS).toISOString(),
      /** Seconds the link lasts: the CLI counts them on its own clock, which can differ from this one. */
      expiresIn: LOGIN_TTL_MS / 1000,
    }
  }

  /**
   * A browser starts a web login from the sign-in form on `/`: bind this browser to it and send it to
   * the PDS. The form must come from this service's own page.
   */
  async startWeb(handle: unknown, originHeader: string | undefined, next?: unknown, intent?: Login['intent'], owner?: string, setup?: AgentSetup, grant?: SpaceGrant, move?: string, by?: string, client?: string): Promise<Page> {
    if ((intent === 'link-agent' || intent === 'move-agent') && !owner) throw new LoginError(400, 'sign in first')
    if (intent === 'move-agent' && !move) throw new LoginError(400, 'no agent to move')
    if (intent === 'space-grant' && !grant) throw new LoginError(400, 'no request to answer')
    if (!this.sameOrigin(originHeader)) throw new LoginError(403, "this sign-in didn't come from this service's own page")
    const h = parseHandle(handle)
    if (!h.startsWith('did:') && !h.includes('.')) throw new LoginError(400, `Type your whole handle, including the part after the dot, like ${h}.bsky.social.`, 'not-found')
    const key = this.reserve(client)
    // Before the trip to the PDS: a handle that names nobody, or an account this service won't let in,
    // gets its answer here, before anyone types a password on their PDS. A resolver that's down falls
    // through to the PDS as before.
    let resolved: string | undefined
    if (this.protocol.resolve) {
      let did: string | null | undefined
      try {
        did = h.startsWith('did:') ? h : await this.protocol.resolve(h)
      } catch {
        did = undefined
      }
      if (did === null) {
        this.emit({ type: 'failed', kind: 'web', handle: h, reason: `${h} resolves to no account` })
        throw new LoginError(400, handleNotFound(h), 'not-found')
      }
      // With open sign-in, anyone may try: whether their PDS supports Spaces is known once they're back.
      if (did && intent !== 'link-agent' && intent !== 'space-grant' && !this.allowed(did) && !this.admit) {
        this.emit({ type: 'failed', kind: 'web', handle: h, did, reason: `${did} is not invited to this Languid service` })
        throw new LoginError(403, `There's no Languid account for ${h} yet.`, 'not-invited')
      }
      resolved = did ?? undefined
    }
    const l: Login = { id: rand(16), kind: 'web', secretHash: '', code: '', handle: h, createdAt: Date.now(), status: 'pending', browser: rand(), state: rand(), next: returnPath(next), ...(intent ? { intent } : {}), ...(intent === 'link-agent' || intent === 'move-agent' ? { owner } : {}), ...(intent === 'move-agent' ? { move } : {}), ...(intent === 'space-grant' ? { grant } : {}), ...(intent && setup?.prompt ? { setup: { prompt: setup.prompt.slice(0, 2000) } } : {}), ...(by ? { by } : {}), ...(key ? { client: key } : {}) }
    let to: URL
    try {
      to = await this.authorizeAll(h, l.state!, (all) => this.scopeFor(h, resolved, intent, grant, all))
    } catch (e: any) {
      const reason = `could not start sign-in for ${h}: ${e?.message ?? e}`
      this.emit({ type: 'failed', kind: 'web', handle: h, reason })
      // The handle resolved, but its DID didn't: say which directory doesn't know it, not that the handle is misspelled.
      const plcHost = resolved?.startsWith('did:plc:') ? await this.protocol.missingDid?.(resolved).catch((x: unknown) => {
            console.warn(`sign-in: PLC lookup for ${resolved} failed: ${x instanceof Error ? x.message : x}`)
            return undefined
          }) : undefined
      if (plcHost) throw new LoginError(400, didNotFound(h, resolved!, plcHost), 'not-found')
      // The handle and DID resolved, but the PDS has no OAuth yet (a test PDS, 2026-12-14: cameron.pds-test.languid.ai
      // answered 501 and sign-in said "We couldn't find" it).
      const pdsHost = resolved ? await this.protocol.noOAuth?.(resolved).catch((x: unknown) => {
            console.warn(`sign-in: OAuth check for ${resolved} failed: ${x instanceof Error ? x.message : x}`)
            return undefined
          }) : undefined
      if (pdsHost) throw new LoginError(400, noOAuthSignIn(h, pdsHost))
      if (/resolve/i.test(String(e?.message ?? e))) throw new LoginError(400, handleNotFound(h), 'not-found')
      throw new LoginError(400, `We couldn't open the sign-in page for ${h}. Try again in a minute.`)
    }
    this.pending.set(l.id, l)
    this.save()
    this.emit({ type: 'started', kind: 'web', handle: h })
    return { status: 303, headers: { location: to.toString(), 'set-cookie': this.setCookie(l.browser!, LOGIN_TTL_MS / 1000), 'cache-control': 'no-store' }, body: '' }
  }

  /**
   * A web sign-in that starts at a sign-in server rather than a handle: the person picks or types their
   * account there, or with `create`, makes a new one there (OAuth `prompt=create`). Any atproto host
   * works: bsky.social, a self-hosted PDS, another provider. The handle is learned on the way back.
   */
  async startServer(server: unknown, originHeader: string | undefined, create: boolean, next?: unknown, client?: string): Promise<Page> {
    if (!this.sameOrigin(originHeader)) throw new LoginError(403, "this sign-in didn't come from this service's own page")
    const url = parseServer(server, this.origin.startsWith('http:'))
    const key = this.reserve(client)
    const l: Login = { id: rand(16), kind: 'web', secretHash: '', code: '', handle: '', createdAt: Date.now(), status: 'pending', browser: rand(), state: rand(), next: returnPath(next), ...(key ? { client: key } : {}) }
    let to: URL
    try {
      // Another server than Languid's own: the account may run as its own agent, so ask once for all of it.
      const other = !!this.homePds && new URL(url).origin !== this.homePds
      to = await this.authorizeAll(url, l.state!, async (all) => (other ? (all ? withAllServices(SELF_AGENT_SCOPE) : SELF_AGENT_SCOPE) : OAUTH_SCOPE), create ? { prompt: 'create' } : {})
    } catch (e) {
      const host = new URL(url).host
      this.emit({ type: 'failed', kind: 'web', handle: host, reason: `could not start sign-in at ${host}: ${e instanceof Error ? e.message : String(e)}` })
      throw new LoginError(400, `We couldn't find an atproto sign-in server at ${host}. Check the address, or sign in with your handle instead.`, 'not-found')
    }
    this.pending.set(l.id, l)
    this.save()
    this.emit({ type: 'started', kind: 'web', handle: new URL(url).host })
    return { status: 303, headers: { location: to.toString(), 'set-cookie': this.setCookie(l.browser!, LOGIN_TTL_MS / 1000), 'cache-control': 'no-store' }, body: '' }
  }

  /**
   * The scope a sign-in asks for: SELF_AGENT_SCOPE to run the account as an agent, for an account
   * that already does (a narrower grant would replace its broader one and stop its agent), or for an
   * account on another PDS (agentScope says which); else OAUTH_SCOPE. `did` when known; otherwise the
   * handle is resolved, if it can be.
   */
  /**
   * Start a sign-in asking for every service an own-account agent can use (`all`), so the owner signs in once (Cameron,
   * 2026-12-03: "rethink the entire permissions system"). A host that turns that ask away gets the narrower one.
   */
  private async authorizeAll(target: string, state: string, scope: (all: boolean) => Promise<string>, opts: { prompt?: 'create' } = {}): Promise<URL> {
    const wide = await scope(true)
    try {
      return await this.protocol.authorize(target, state, wide, opts)
    } catch (e) {
      const narrow = await scope(false)
      if (narrow === wide) throw e
      console.warn(`sign-in for ${target} asking for every service refused, asking for less: ${e instanceof Error ? e.message : String(e)}`)
      return await this.protocol.authorize(target, state, narrow, opts)
    }
  }

  private async scopeFor(handle: string, did?: string, intent?: Login['intent'], grant?: SpaceGrant, all = false): Promise<string> {
    if (intent === 'space-grant') {
      // An owner here keeps what their sign-in grants (a narrower grant would replace it); anyone else grants only this.
      if (!did && handle.startsWith('did:')) did = handle
      if (!did && this.protocol.resolve) {
        did =
          (await this.protocol.resolve(handle).catch((e) => {
            console.warn(`oauth resolve(${handle}) failed: ${e instanceof Error ? e.message : e}`)
            return null
          })) ?? undefined
      }
      const base = did && this.kept(did) ? await this.scopeFor(handle, did) : 'atproto'
      return `${base} ${grant?.scope === COLIBRI_MOD_SCOPE ? COLIBRI_MOD_SCOPE : SPACE_MEMBERS_SCOPE}`
    }
    if (!did && handle.startsWith('did:')) did = handle
    if (intent === 'self-agent' || intent === 'link-agent') return this.withExtras(did, all)
    if (!this.agentScope) return OAUTH_SCOPE
    if (!did && this.protocol.resolve) {
      did =
        (await this.protocol.resolve(handle).catch((e) => {
          console.warn(`oauth resolve(${handle}) failed: ${e instanceof Error ? e.message : e}`)
          return null
        })) ?? undefined
    }
    if (did && (await Promise.resolve(this.agentScope(did)).catch(() => false))) return this.withExtras(did, all)
    return did ? this.withKept(did) : OAUTH_SCOPE
  }

  /**
   * OAUTH_SCOPE and what this owner allowed since (keepScopes: /bluesky's Reconnect, training's records), declared ones only.
   * An owner who doesn't run their account as an agent asked for OAUTH_SCOPE alone before 2026-12-14, so kept scopes waited forever.
   */
  private async withKept(did: string): Promise<string> {
    const base = OAUTH_SCOPE.split(' ')
    const extras = this.extraScopes ? await Promise.resolve(this.extraScopes(did)).catch(() => []) : []
    const declared = new Set([...CLIENT_SCOPE.split(' '), ...(this.declared?.() ?? [])])
    return [...base, ...new Set(extras.filter((x) => declared.has(x) && !base.includes(x)))].join(' ')
  }

  /** SELF_AGENT_SCOPE and the EXTRA_SCOPES this account keeps or was just allowed: only declared ones, so none can turn the sign-in away. */
  private async withExtras(did: string | undefined, all = false): Promise<string> {
    const base = (all ? withAllServices(SELF_AGENT_SCOPE) : SELF_AGENT_SCOPE).split(' ')
    const extras = did && this.extraScopes ? await Promise.resolve(this.extraScopes(did)).catch(() => []) : []
    const declared = new Set([...CLIENT_SCOPE.split(' '), ...(this.declared?.() ?? [])])
    return [...base, ...new Set(extras.filter((x) => declared.has(x) && !base.includes(x)))].join(' ')
  }

  /** Where to send this login's browser to sign in at its PDS. */
  private async toPds(l: Login, status: number, headers: Record<string, string> = {}): Promise<Page> {
    l.state = rand()
    let to: URL
    try {
      to = await this.authorizeAll(l.handle, l.state, (all) => this.scopeFor(l.handle, undefined, undefined, undefined, all))
    } catch (e: any) {
      throw new LoginError(400, `could not start sign-in for ${l.handle}: ${e?.message ?? e}`)
    }
    return { status, headers: { location: to.toString(), ...headers, 'cache-control': 'no-store' }, body: '' }
  }

  /** The page where the owner checks a terminal's code and approves it. */
  private confirm(l: Login, viaSession: boolean, headers: Record<string, string> = {}): Page {
    return terminalConfirmPage({ flow: l.id, handle: l.handle, did: l.did!, code: l.code, origin: this.origin, otherAccount: viaSession, desktop: l.desktop }, headers)
  }

  /**
   * The owner's browser opens the login URL, and is bound to the login by a cookie. A browser already
   * signed in here (as the account named, or with none named) goes straight to confirming the code,
   * with no trip to the PDS: its session already says who it is. With no account named and no
   * session, the page asks which account. Otherwise it goes to the PDS.
   */
  async browse(id: unknown, session?: { did: string; handle: string }): Promise<Page> {
    const l = this.get(id)
    if (l.kind !== 'cli') throw new LoginError(404, LINK_GONE)
    if (l.status === 'approved') return terminalDonePage(true, { 'cache-control': 'no-store' }, l.desktop)
    if (l.status === 'denied') throw new LoginError(410, LINK_GONE)
    // Opening the link again starts the browser part over, in whichever browser opened it last. A
    // link checker or preview that fetched it first (mail scanners, chat previews, SmartScreen) then
    // doesn't use it up, and neither does a second click. Opening it grants nothing: the browser
    // still signs in at the PDS, and the owner still checks the code.
    l.browser = rand()
    l.did = undefined
    l.state = undefined
    l.status = 'pending'
    if (l.named !== undefined) l.handle = l.named
    this.save()
    const bind = { 'set-cookie': this.setCookie(l.browser, LOGIN_TTL_MS / 1000), 'cache-control': 'no-store' }
    if (session && this.allowed(session.did) && (!l.handle || l.handle === session.handle || l.handle === session.did)) {
      l.did = session.did
      l.handle = session.handle
      l.status = 'signed-in'
      this.save()
      return this.confirm(l, true, bind)
    }
    if (!l.handle) return terminalHandlePage({ flow: l.id, origin: this.origin, desktop: l.desktop }, bind)
    try {
      const page = await this.toPds(l, 302, { 'set-cookie': bind['set-cookie'] })
      this.save()
      this.emit({ type: 'started', kind: 'cli', handle: l.handle })
      return page
    } catch (e: any) {
      this.fail(l, e.message)
      throw e
    }
  }

  /**
   * The browser says which account a terminal signs in as (`/oauth/login/handle`): no account was
   * named, or the owner chose another than the browser's own. Then on to that account's PDS.
   */
  async chooseHandle(form: URLSearchParams, cookieHeader: string | undefined, originHeader: string | undefined): Promise<Page> {
    const l = this.get(form.get('flow'))
    const browser = cookie(cookieHeader, FLOW_COOKIE)
    if (l.kind !== 'cli' || !this.sameOrigin(originHeader) || !browser || !l.browser || !same(browser, l.browser) || (l.status !== 'pending' && l.status !== 'signed-in')) {
      throw new LoginError(403, 'this sign-in did not come from the browser that opened it')
    }
    const typed = form.get('handle') ?? ''
    try {
      const h = parseHandle(typed)
      l.handle = h
      l.did = undefined
      l.status = 'pending'
      const page = await this.toPds(l, 303)
      this.save()
      this.emit({ type: 'started', kind: 'cli', handle: l.handle })
      return page
    } catch (e: any) {
      if (!(e instanceof LoginError)) throw e
      // Back to the form, with the reason and what was typed.
      return terminalHandlePage({ flow: l.id, origin: this.origin, desktop: l.desktop, error: e.message, handle: typed, status: e.status })
    }
  }

  /**
   * The PDS sends the browser back. On success, a CLI login asks the owner to confirm the code their
   * terminal shows; a web login sets the browser's session cookie and goes to `/`. `signedIn` is the DID of the
   * browser's session here, if it has one: a sign-in it started (`by`) comes back to it even without the flow cookie.
   */
  async callback(params: URLSearchParams, cookieHeader: string | undefined, signedIn?: string): Promise<Page> {
    this.sweep()
    const browser = cookie(cookieHeader, FLOW_COOKIE)
    const retried = params.has(RETRY_PARAM)
    params = new URLSearchParams(params)
    params.delete(RETRY_PARAM)
    // Back from the PDS without the flow cookie: iOS Safari can hold a SameSite=Lax cookie back on the cross-site
    // return (2026-12-11: a new owner's first callback failed, and reloading the same URL signed him in). Load the
    // same callback once more from this origin, where the browser sends it; the code isn't redeemed until then.
    if (!browser && !retried && params.has('state') && (params.has('code') || params.has('error'))) {
      const again = `/oauth/callback?${new URLSearchParams([...params, [RETRY_PARAM, '1']])}`
      return {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
        body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="0;url=${esc(again)}"><title>Signing in</title><p style="font-family:system-ui,sans-serif;padding:24px">Signing in… <a href="${esc(again)}">Continue</a></p>`,
      }
    }
    let l = browser ? [...this.pending.values()].find((p) => p.browser && same(p.browser, browser)) : undefined
    // No flow cookie came back (or another sign-in's): a sign-in this browser's own session started is found by the
    // state its host sent back, which the OAuth client checks against what it stored. Someone else's callback link
    // opened here finds nothing: its sign-in wasn't started by this session.
    let early: Awaited<ReturnType<OAuthProtocol['callback']>> | undefined
    if ((!l || l.status !== 'pending') && signedIn && params.has('code') && !params.has('error')) {
      const mine = [...this.pending.values()].filter((p) => p.kind === 'web' && p.status === 'pending' && p.by && same(p.by, signedIn))
      if (mine.length) {
        early = await this.protocol.callback(params).catch((e: unknown) => {
          console.warn(`sign-in came back without its cookie and couldn't be finished: ${e instanceof Error ? e.message : String(e)}`)
          return undefined
        })
        const found = early?.state ? mine.find((p) => p.state && same(p.state, early!.state!)) : undefined
        if (found) l = found
        else early = undefined
      }
    }
    // Cancelled at the PDS: nothing failed, so the browser goes back with a neutral note.
    if (params.get('error') === 'access_denied') {
      if (l?.status === 'pending') this.fail(l, 'cancelled at the PDS')
      throw new LoginError(400, 'sign-in cancelled', 'cancelled')
    }
    // Nothing pending, but this browser is signed in here: a reload or back to a callback that already went through.
    if (!l && signedIn) return { status: 303, headers: { location: `${this.origin}/`, 'cache-control': 'no-store' }, body: '' }
    if (!l || l.status !== 'pending') {
      this.emit({ type: 'failed', kind: l?.kind ?? 'web', handle: l?.handle ?? '', reason: l ? `came back to a sign-in that was ${l.status}` : 'came back to a sign-in this service no longer had' })
      throw new LoginError(400, 'this sign-in timed out or was started in another browser. Sign in again.')
    }
    // The account's sign-in server sent back an error instead of a code: show its words, not a guess.
    const returned = hostError(params)
    if (returned) {
      this.fail(l, `sign-in failed: ${returned}`)
      throw new LoginError(400, returned)
    }
    let result = early
    try {
      result ??= await this.protocol.callback(params)
    } catch (e: any) {
      this.fail(l, `sign-in failed: ${e?.message ?? e}`)
      throw new LoginError(400, "sign-in didn't finish. Try again.")
    }
    if (!result.state || !l.state || !same(result.state, l.state)) {
      this.fail(l, 'sign-in could not be verified')
      throw new LoginError(400, "sign-in didn't finish. Try again.")
    }
    // Started from a server, not a handle: the account's own handle, else the one the service already knows for it
    // (a re-sign-in to grant an agent more access, when resolving the handle back failed), and its DID only as a last resort.
    // A typed handle counts only when it's the account that actually signed in: picking another account at the
    // sign-in server must not carry someone else's handle into the session.
    if (!l.handle || l.handle.toLowerCase() !== result.handle?.toLowerCase()) l.handle = result.handle ?? this.knownHandle?.(result.did) ?? result.did
    try {
      this.granted?.(result.did, result.scope)
    } catch (e) {
      dropped("What waits on a grant is the service's business; the sign-in goes on", e)
    }
    const clearFlow = this.setCookie('', 0)
    // A PDS without Spaces drops the space: permissions it doesn't know and signs the account in with
    // the rest. Nothing here works without them, so say so, and keep nothing of theirs.
    // (A Colibri moderator answering an agent's application needs no Spaces: Colibri keeps its members.)
    if (result.scope !== undefined && !grantsSpaces(result.scope) && !(l.intent === 'space-grant' && l.grant?.scope === COLIBRI_MOD_SCOPE)) {
      l.did = result.did
      this.fail(l, `${result.did}'s PDS${result.pds ? ` (${result.pds})` : ''} doesn't support Spaces`)
      await this.protocol.forget(result.did).catch((e) => console.warn(`oauth forget(${result.did}) failed: ${e instanceof Error ? e.message : e}`))
      if (l.kind === 'cli') throw new LoginError(403, `${l.handle}'s PDS doesn't support atproto Spaces yet, which Languid keeps everything in. Sign in again once it does.`)
      this.pending.delete(l.id)
      this.save()
      return noSpacesPage({ handle: l.handle, did: result.did, ...(result.pds ? { pds: result.pds } : {}) }, { 'set-cookie': clearFlow })
    }
    // A Space's owner answering an agent's request to join it: nobody is signed in to Languid by it.
    if (l.intent === 'space-grant' && l.kind === 'web') {
      this.pending.delete(l.id)
      this.save()
      try {
        if (!this.spaceGrant || !l.grant) throw new LoginError(400, "this service can't answer that request")
        const page = await this.spaceGrant({ did: result.did, handle: l.handle, ...(result.scope !== undefined ? { scope: result.scope } : {}) }, l.grant)
        return { ...page, headers: { ...page.headers, 'set-cookie': clearFlow } }
      } catch (e: unknown) {
        const page = Logins.errorPage(e instanceof LoginError ? e : new LoginError(400, `couldn't answer the request: ${e instanceof Error ? e.message : String(e)}`))
        return { ...page, headers: { ...page.headers, 'set-cookie': clearFlow } }
      } finally {
        // An owner's sign-in is what their agents work through: it stays.
        if (!this.kept(result.did)) await this.protocol.forget(result.did).catch((e) => console.warn(`oauth forget(${result.did}) failed: ${e instanceof Error ? e.message : e}`))
      }
    }
    // An account the owner already has, signed in to run as their agent: it never becomes an owner or gets a session,
    // and the owner who started it stays signed in in this browser.
    if (l.intent === 'link-agent' && l.kind === 'web') {
      this.pending.delete(l.id)
      this.save()
      try {
        if (!this.linkAgent || !l.owner) throw new LoginError(400, "this service can't run another account as your agent")
        if (result.did === l.owner) throw new LoginError(400, 'That’s the account you signed in with. Choose Your own account to run it as your agent.')
        if (result.scope !== undefined && !grantsSelfAgent(result.scope)) throw new LoginError(403, `${l.handle}'s PDS didn't grant what an agent needs (writing its own records and blobs). Nothing was set up.`)
        const next = returnPath(await this.linkAgent({ did: result.did, handle: l.handle, ...(result.pds ? { pds: result.pds } : {}) }, l.owner, l.setup)) ?? '/'
        return { status: 303, headers: { location: `${this.origin}${next}`, 'set-cookie': clearFlow, 'cache-control': 'no-store' }, body: '' }
      } catch (e: unknown) {
        // The agent's account isn't kept signed in when nothing was made of it.
        await this.protocol.forget(result.did).catch((e) => console.warn(`oauth forget(${result.did}) failed: ${e instanceof Error ? e.message : e}`))
        const page = Logins.errorPage(e instanceof LoginError ? e : new LoginError(400, `couldn't run ${l.handle} as your agent: ${e instanceof Error ? e.message : String(e)}`))
        return { ...page, headers: { ...page.headers, 'set-cookie': clearFlow } }
      }
    }
    // An agent's own account signing in as an owner: turned away, and its sign-in kept, since the agent works through it.
    const ownedBy = this.agentOwner?.(result.did)
    if (ownedBy) {
      l.did = result.did
      this.fail(l, `${result.did} is ${ownedBy.owner}'s agent ${ownedBy.agent}`)
      const message = `${l.handle} is ${ownedBy.owner}'s agent. Sign in as ${ownedBy.owner} to talk to ${l.handle}.`
      if (l.kind === 'cli') throw new LoginError(403, message)
      this.pending.delete(l.id)
      this.save()
      return agentAccountPage({ handle: l.handle, owner: ownedBy.owner }, { 'set-cookie': clearFlow })
    }
    if (!this.allowed(result.did) && !(l.kind === 'web' && this.admit?.({ did: result.did, handle: l.handle }))) {
      l.did = result.did
      this.fail(l, `${result.did} is not invited to this Languid service`)
      if (l.kind === 'cli') throw new LoginError(403, this.admit ? `${l.handle} has no Languid account yet. Sign in on the web first: ${this.origin}` : l.reason!)
      this.pending.delete(l.id)
      this.save()
      return notInvitedPage({ handle: l.handle, did: result.did }, { 'set-cookie': clearFlow })
    }
    l.did = result.did
    this.emit({ type: 'signed-in', kind: l.kind, handle: l.handle, did: l.did })
    if (l.kind === 'web') {
      this.pending.delete(l.id)
      this.save()
      let next = l.next
      // The signed-in owner gives one of their agents to this account. Only once it has moved does this account sign in here.
      if (l.intent === 'move-agent') {
        try {
          if (!this.moveAgent || !l.owner || !l.move) throw new LoginError(400, "this service can't move agents")
          next = returnPath(await this.moveAgent({ did: l.did, handle: l.handle }, l.owner, l.move)) ?? next
        } catch (e: unknown) {
          if (!this.kept(l.did)) await this.protocol.forget(l.did).catch((x: unknown) => console.warn(`move-agent: couldn't drop ${l.did}'s sign-in: ${x instanceof Error ? x.message : String(x)}`))
          const page = Logins.errorPage(e instanceof LoginError ? e : new LoginError(400, `couldn't move the agent to ${l.handle}: ${e instanceof Error ? e.message : String(e)}`))
          return { ...page, headers: { ...page.headers, 'set-cookie': clearFlow } }
        }
      }
      if (l.intent === 'self-agent') {
        try {
          if (!this.selfAgent) throw new LoginError(400, "this service can't run an account as an agent")
          if (result.scope !== undefined && !grantsSelfAgent(result.scope)) throw new LoginError(403, `${l.handle}'s PDS didn't grant what an agent needs (writing its own records and blobs). Nothing was set up.`)
          next = returnPath(await this.selfAgent({ did: l.did, handle: l.handle, ...(result.pds ? { pds: result.pds } : {}) }, l.setup)) ?? next
        } catch (e: unknown) {
          const page = Logins.errorPage(e instanceof LoginError ? e : new LoginError(400, `couldn't run ${l.handle} as an agent: ${e instanceof Error ? e.message : String(e)}`))
          // Still signed in: the agent wasn't made, the sign-in itself went through.
          const kept = this.keep?.(cookieHeader, l.did) ?? []
          const { token, expiresAt } = this.mint(l.did, l.handle, 'web')
          const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000))
          return { ...page, headers: { ...page.headers, 'set-cookie': [clearFlow, this.sessionCookie(token, maxAge), ...kept] } }
        }
      }
      // The account signed in before (adding another) stays signed in, behind the new one.
      const kept = this.keep?.(cookieHeader, l.did) ?? []
      const { token, expiresAt } = this.mint(l.did, l.handle, 'web')
      const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000))
      return { status: 303, headers: { location: `${this.origin}${next ?? '/'}`, 'set-cookie': [clearFlow, this.sessionCookie(token, maxAge), ...kept], 'cache-control': 'no-store' }, body: '' }
    }
    l.status = 'signed-in'
    this.save()
    return this.confirm(l, false)
  }

  /** The owner's decision, from the form on the confirmation page (same browser, by cookie). */
  decide(form: URLSearchParams, cookieHeader: string | undefined, originHeader: string | undefined): Page {
    const l = this.get(form.get('flow'))
    const browser = cookie(cookieHeader, FLOW_COOKIE)
    if (l.kind !== 'cli' || !this.sameOrigin(originHeader) || !browser || !l.browser || !same(browser, l.browser) || l.status !== 'signed-in') {
      throw new LoginError(403, 'this approval did not come from the browser that signed in')
    }
    const clear = { 'set-cookie': this.setCookie('', 0) }
    if (form.get('decision') !== 'approve') {
      this.fail(l, 'the sign-in was denied in the browser')
      return terminalDonePage(false, clear)
    }
    l.status = 'approved'
    this.save()
    return terminalDonePage(true, clear, l.desktop)
  }

  /** The CLI's poll: pending until the owner approves, then the session token (once). */
  poll(id: unknown, secret: unknown) {
    const l = this.get(id, POLL_GONE)
    if (l.kind !== 'cli' || typeof secret !== 'string' || !same(sha(secret), l.secretHash)) throw new LoginError(403, 'wrong login secret')
    if (l.status === 'denied') {
      this.pending.delete(l.id)
      this.save()
      return { status: 'denied' as const, message: l.reason ?? 'denied' }
    }
    if (l.status !== 'approved' || !l.did) return { status: 'pending' as const }
    this.pending.delete(l.id)
    this.save()
    return { status: 'done' as const, did: l.did, handle: l.handle, ...this.mint(l.did, l.handle, 'cli') }
  }

  /** A page for a failed browser step. */
  static errorPage(e: LoginError): Page {
    const gone = e.message === LINK_GONE
    return simplePage(e.status, gone ? 'This link timed out' : 'Sign-in failed', `<p>${esc(sentence(e.message))}</p><p><a href="/">${gone ? 'Sign in on the web' : 'Sign in again'}</a></p>`)
  }
}
