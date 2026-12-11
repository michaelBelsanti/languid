// Tangled wakes (Cameron, 2026-12-11, after thimble, tangled.org/aly.gg/thimble): one host-wide Jetstream socket
// for Tangled's issues and pull requests (org.tangled.track.ticket), patch rounds (org.tangled.review.patch) and
// comments (org.tangled.feed.comment). These records live in the repository's own DID account, written by its knot,
// so an event's DID is the repo's; who wrote it is `x-tngl-editor` on the record (the knot sets it), else Tangled's
// AppView (api.tangled.org) says. An agent wakes when it's mentioned (by DID in the markdown's mentions, or @handle
// in the text) by someone its owner lets in (Collaborators by default: the repo's owner and collaborators), or on
// anything new in a repo its owner watches (a repo, or every repo of an account). Never on its own writes, and no
// daily caps (Cameron: no harness caps). Each wake is a run in the Languid thread kept for that issue or pull request.
//
// Async first: an event that might wake anyone is written to the volume (tangled-listen.json) before it's worked
// on, and leaves only once every agent it wakes has a run (each run's clientMessageId is the event's at-uri and
// cid, so a retry never starts a second one). The Jetstream cursor is kept beside it, so a restart or deploy picks
// up where the socket stopped; an event seen twice is skipped by its key.

import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomicQuiet } from './durable.ts'
import { attr, DATA_NOTE, escText, iso, safeName } from './inbound/render.ts'
import type { InboundMessage } from './inbound/types.ts'
import { boundedId } from './safe-id.ts'

export const TANGLED_NSID = {
  ticket: 'org.tangled.track.ticket',
  patch: 'org.tangled.review.patch',
  comment: 'org.tangled.feed.comment',
} as const
export const TANGLED_COLLECTIONS = Object.values(TANGLED_NSID)

/** Tangled's AppView. */
export const TANGLED_API = () => (process.env.LANGUID_TANGLED_API || 'https://api.tangled.org').replace(/\/+$/, '')
export const TANGLED_WEB = 'https://tangled.org'
/** Bluesky's public Jetstream instances, tried in turn (thimble's failover). */
export const JETSTREAMS = () =>
  process.env.LANGUID_TANGLED_JETSTREAM
    ? process.env.LANGUID_TANGLED_JETSTREAM.split(',').map((s) => s.trim()).filter(Boolean)
    : ['wss://jetstream2.us-east.bsky.network', 'wss://jetstream1.us-east.bsky.network', 'wss://jetstream1.us-west.bsky.network', 'wss://jetstream2.us-west.bsky.network']
export const tangledListenEnabled = () => process.env.LANGUID_TANGLED_LISTEN !== '0'

/** Who may wake the agent by mentioning it: the repo's owner and collaborators (default), anyone, or only its owner (and members). */
export type TangledWho = 'collaborators' | 'anyone' | 'me'
export const TANGLED_WHO: TangledWho[] = ['collaborators', 'anyone', 'me']
export const isTangledWho = (v: unknown): v is TangledWho => v === 'collaborators' || v === 'anyone' || v === 'me'

/** A Watch entry: a repo by its DID, or every repo of an account. */
export interface TangledWatch {
  did: string
  kind: 'repo' | 'owner'
  /** How the owner knows it: owner/repo, or a handle. */
  label: string
}

export interface StrongRef {
  uri: string
  cid: string
}

/** One Tangled record created, as Jetstream sent it. */
export interface TangledEvent {
  kind: 'ticket' | 'patch' | 'comment'
  /** The repository's DID: the event's DID. */
  repo: string
  rkey: string
  uri: string
  cid: string
  /** Jetstream's time_us: the cursor. */
  timeUs: number
  /** Who wrote it (`x-tngl-editor`), when the record says. */
  editor?: string
  /** Its markdown: a ticket's body, a comment's text. */
  text: string
  /** Mentioned accounts: DIDs from the markdown's mentions, handles from those and from @handle in the text. */
  mentions: { dids: string[]; handles: string[] }
  /** A ticket's own fields. */
  title?: string
  targetBranch?: string
  state?: string
  /** A patch's ticket (rkey), base and head commits, and the branch it came from. */
  ticketRkey?: string
  patch?: { base?: string; head?: string; branch?: string }
  /** A comment's subject (a ticket or a patch) and the comment it answers. */
  subject?: StrongRef
  replyTo?: StrongRef
  /** createdAt (ms), else the event time. */
  at: number
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const ref = (v: unknown): StrongRef | undefined => (isObj(v) && isStr(v.uri) && isStr(v.cid) ? { uri: v.uri, cid: v.cid } : undefined)
const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]{1,2000}$/
export const isDid = (v: unknown): v is string => typeof v === 'string' && DID.test(v)

/** at://did/collection/rkey, split. */
export function parseAtUri(uri: string): { did: string; collection: string; rkey: string } | undefined {
  const m = /^at:\/\/(did:[^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri)
  return m ? { did: m[1], collection: m[2], rkey: m[3] } : undefined
}

/** Markdown without fenced or inline code, where an @handle is code, not a mention. */
export function stripCode(text: string): string {
  return text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, '').replace(/(`+)[\s\S]*?\1/g, '')
}

/** @handles written in the text (lowercased), not in code, not part of an email address. */
export function textHandles(text: string): string[] {
  const out = new Set<string>()
  for (const m of stripCode(text).matchAll(/(^|[^A-Za-z0-9._%+@-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)+)/g)) {
    out.add(m[2].toLowerCase())
  }
  return [...out]
}

/** Who a markdown mentions. */
export function mentionsOf(md: unknown): { dids: string[]; handles: string[] } {
  const dids = new Set<string>()
  const handles = new Set<string>()
  if (!isObj(md)) return { dids: [], handles: [] }
  for (const m of Array.isArray(md.mentions) ? md.mentions : []) {
    if (!isObj(m) || (m.$type !== undefined && m.$type !== 'org.tangled.markup.markdown#mentionUser')) continue
    if (isDid(m.did)) dids.add(m.did)
    if (isStr(m.handle)) handles.add(m.handle.toLowerCase().replace(/^@/, ''))
  }
  if (typeof md.text === 'string') for (const h of textHandles(md.text)) handles.add(h)
  return { dids: [...dids], handles: [...handles] }
}

/**
 * A Jetstream message, read: its cursor (time_us, on every event) and, for a Tangled record created, the event.
 * Updates and deletes carry only the cursor: an edit doesn't wake anyone.
 */
export function parseJetstream(raw: unknown): { cursor?: number; event?: TangledEvent } {
  let v: unknown = raw
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw)
    } catch {
      return {}
    }
  }
  if (!isObj(v)) return {}
  const cursor = typeof v.time_us === 'number' && Number.isFinite(v.time_us) ? v.time_us : undefined
  const out = { ...(cursor !== undefined ? { cursor } : {}) }
  const c = v.commit
  if (v.kind !== 'commit' || !isObj(c) || c.operation !== 'create' || !isDid(v.did) || !isStr(c.rkey) || !isStr(c.cid) || !isObj(c.record)) return out
  const kind = c.collection === TANGLED_NSID.ticket ? 'ticket' : c.collection === TANGLED_NSID.patch ? 'patch' : c.collection === TANGLED_NSID.comment ? 'comment' : undefined
  if (!kind || cursor === undefined) return out
  const r = c.record
  if (r.$type !== undefined && r.$type !== c.collection) return out
  const created = isStr(r.createdAt) ? Date.parse(r.createdAt) : Number.NaN
  const body = isObj(r.body) ? r.body : undefined
  const event: TangledEvent = {
    kind,
    repo: v.did,
    rkey: c.rkey,
    uri: `at://${v.did}/${c.collection}/${c.rkey}`,
    cid: c.cid,
    timeUs: cursor,
    ...(isDid(r['x-tngl-editor']) ? { editor: r['x-tngl-editor'] } : {}),
    text: body && typeof body.text === 'string' ? body.text : '',
    mentions: mentionsOf(body),
    at: Number.isFinite(created) ? created : Math.floor(cursor / 1000),
  }
  if (kind === 'ticket') {
    const title = isObj(r.title) && typeof r.title.text === 'string' ? r.title.text : typeof r.title === 'string' ? r.title : ''
    event.title = title
    if (isStr(r.targetBranch) && r.targetBranch.trim()) event.targetBranch = r.targetBranch.trim()
    if (isStr(r.state)) event.state = r.state
    // A title can mention too.
    for (const h of textHandles(title)) if (!event.mentions.handles.includes(h)) event.mentions.handles.push(h)
  } else if (kind === 'patch') {
    if (!isStr(r.ticket)) return out
    event.ticketRkey = r.ticket
    const oid = (x: unknown) => (isObj(x) && isStr(x.oid) ? x.oid : undefined)
    const src = isObj(r.source) ? r.source : {}
    const base = oid(r.base)
    const head = oid(r.head)
    event.patch = { ...(base ? { base } : {}), ...(head ? { head } : {}), ...(isStr(src.branch) ? { branch: src.branch } : {}) }
  } else {
    const subject = ref(r.subject)
    if (!subject) return out
    event.subject = subject
    const reply = ref(r.replyTo)
    if (reply) event.replyTo = reply
  }
  return { ...out, event }
}

/** An event's key: its at-uri and cid. */
export const eventKey = (e: { uri: string; cid: string }) => `${e.uri}#${e.cid}`
/** The id it has in Languid: the dedupe key and every run's clientMessageId (at most 128 characters). */
export const tangledMessageId = (e: { uri: string; cid: string }) => `tangled:${boundedId(eventKey(e), { max: 110, rkey: false })}`

/** The ticket a patch event belongs to. */
export const patchTicketUri = (e: TangledEvent) => (e.ticketRkey ? `at://${e.repo}/${TANGLED_NSID.ticket}/${e.ticketRkey}` : undefined)

/** A ticket as Tangled's AppView shows it (org.tangled.track.getTicketView). */
export interface TicketView {
  uri: string
  cid: string
  repo: { did: string; slug: string; owner: { did: string; handle?: string } }
  author: { did: string; handle?: string }
  title: string
  state: string
  targetBranch?: string
}

export function parseTicketView(v: unknown): TicketView | undefined {
  if (!isObj(v) || !isStr(v.uri) || !isStr(v.cid) || !isObj(v.repo) || !isObj(v.author)) return undefined
  const repo = v.repo
  const owner = isObj(repo.owner) ? repo.owner : undefined
  if (!isDid(repo.did) || !owner || !isDid(owner.did) || !isDid(v.author.did)) return undefined
  const title = isObj(v.title) && typeof v.title.text === 'string' ? v.title.text : typeof v.title === 'string' ? v.title : ''
  return {
    uri: v.uri,
    cid: v.cid,
    repo: { did: repo.did, slug: isStr(repo.slug) ? repo.slug : '', owner: { did: owner.did, ...(isStr(owner.handle) ? { handle: owner.handle } : {}) } },
    author: { did: v.author.did, ...(isStr(v.author.handle) ? { handle: v.author.handle } : {}) },
    title,
    state: isStr(v.state) ? v.state : 'open',
    ...(isStr(v.targetBranch) && v.targetBranch.trim() ? { targetBranch: v.targetBranch.trim() } : {}),
  }
}

/** A comment as listComments shows it. */
export interface TangledComment {
  uri: string
  cid: string
  editor?: string
  text: string
  at: number
}

export function parseComments(v: unknown): TangledComment[] {
  const items = isObj(v) && Array.isArray(v.items) ? v.items : []
  const out: TangledComment[] = []
  for (const c of items) {
    if (!isObj(c) || !isStr(c.uri) || !isStr(c.cid)) continue
    const body = isObj(c.body) ? c.body : {}
    const at = isStr(c.createdAt) ? Date.parse(c.createdAt) : Number.NaN
    out.push({ uri: c.uri, cid: c.cid, ...(isDid(c.editor) ? { editor: c.editor } : {}), text: typeof body.text === 'string' ? body.text : '', at: Number.isFinite(at) ? at : 0 })
  }
  return out.sort((a, b) => a.at - b.at)
}

/** The issue's or pull request's page on tangled.org. */
export function ticketUrl(t: TicketView): string | undefined {
  const rkey = parseAtUri(t.uri)?.rkey
  const owner = t.repo.owner.handle ?? t.repo.owner.did
  if (!rkey || !t.repo.slug) return undefined
  return `${TANGLED_WEB}/${encodeURIComponent(owner)}/${encodeURIComponent(t.repo.slug)}/${t.targetBranch ? 'pulls' : 'issues'}/${encodeURIComponent(rkey)}`
}

/** An agent that listens on Tangled, as the listener sees it. */
export interface TangledAgent {
  name: string
  did: string
  handle?: string
  owner: string
  members: readonly string[]
  watch: readonly TangledWatch[]
  who: TangledWho
}

/** Whether an agent could care about this event before anything is looked up: mentioned, or its repo watched (an account's repos need the owner, so they always might). */
export function mightWake(e: TangledEvent, a: TangledAgent): boolean {
  if (e.editor === a.did) return false
  if (mentioned(e, a)) return true
  return a.watch.some((w) => w.kind === 'owner' || w.did === e.repo)
}

export const mentioned = (e: TangledEvent, a: { did: string; handle?: string }) =>
  e.kind !== 'patch' && (e.mentions.dids.includes(a.did) || (!!a.handle && e.mentions.handles.includes(a.handle.toLowerCase())))

export const watches = (a: TangledAgent, t: TicketView) => a.watch.some((w) => (w.kind === 'repo' ? w.did === t.repo.did : w.did === t.repo.owner.did))

/** Why this event wakes the agent, if it does: its mention by someone let in, else a watched repo. `collaborator` is asked only when it matters. */
export async function wakeReason(
  e: TangledEvent,
  t: TicketView,
  actor: string,
  a: TangledAgent,
  collaborator: () => Promise<boolean>,
): Promise<'mention' | 'watch' | undefined> {
  if (actor === a.did) return undefined
  if (mentioned(e, a)) {
    const trusted = actor === a.owner || a.members.includes(actor)
    const ok = trusted || a.who === 'anyone' || (a.who === 'collaborators' && (actor === t.repo.owner.did || (await collaborator())))
    if (ok) return 'mention'
  }
  return watches(a, t) ? 'watch' : undefined
}

/** How the agent's owner knows the writer. */
export function relationOf(did: string, o: { self: string; owner: string; members: readonly string[]; repoOwner: string; collaborator?: boolean }): string {
  if (did === o.self) return 'you'
  if (did === o.owner) return 'owner'
  if (o.members.includes(did)) return 'member'
  if (did === o.repoOwner) return 'repo-owner'
  if (o.collaborator) return 'collaborator'
  return 'person'
}

/** The wake, worked out: everything the turn shows. */
export interface TangledWake {
  event: TangledEvent
  reason: 'mention' | 'watch'
  ticket: TicketView
  actor: { did: string; handle?: string }
  relation: string
  /** The patch round (1 is the pull request's first), for a patch. */
  round?: number
  /** Earlier comments on the ticket, oldest first, with how the owner knows each writer. */
  earlier: (TangledComment & { handle?: string; relation: string })[]
}

/** What kind of thing happened, in a word the agent reads. */
export const wakeKind = (w: TangledWake) =>
  w.event.kind === 'comment' ? 'comment' : w.event.kind === 'patch' ? 'patch-round' : w.ticket.targetBranch ? 'pull-request' : 'issue'

/** The message for the shared inbound path. */
export function tangledMessage(w: TangledWake, o: { agent: string; self: string; owner: string; members: readonly string[] }): InboundMessage {
  const e = w.event
  return {
    app: 'tangled',
    agent: o.agent,
    bot: o.self,
    place: { kind: 'thread', id: w.ticket.uri },
    sender: {
      id: w.actor.did,
      name: w.actor.handle ?? w.actor.did,
      ...(w.actor.handle ? { handle: w.actor.handle } : {}),
      isBot: false,
      relation: w.actor.did === o.owner ? 'owner' : o.members.includes(w.actor.did) ? 'member' : 'guest',
    },
    text: e.text,
    id: tangledMessageId(e),
    ...(e.replyTo ? { replyTo: e.replyTo.uri } : {}),
    addressed: w.reason === 'mention' ? 'mention' : 'other',
    at: e.at,
  }
}

const authorXml = (did: string, handle: string | undefined, relation: string) =>
  `<author did="${attr(did)}"${handle ? ` handle="${attr(safeName(handle))}"` : ''} relation="${attr(relation)}"/>`

/** What the agent reads: earlier comments, then the event with its repo and ticket, then how to answer. Everything people wrote is escaped. */
export function tangledTurn(w: TangledWake): string {
  const e = w.event
  const t = w.ticket
  const url = ticketUrl(t)
  const earlier = w.earlier.map(
    (c) =>
      `<channel_message app="tangled" kind="comment" uri="${attr(c.uri)}" cid="${attr(c.cid)}" at="${iso(c.at)}">\n${authorXml(c.editor ?? 'unknown', c.handle, c.relation)}\n<text>${escText(c.text)}</text>\n</channel_message>`,
  )
  const head = [`app="tangled"`, `reason="${w.reason}"`, `kind="${wakeKind(w)}"`, `uri="${attr(e.uri)}"`, `cid="${attr(e.cid)}"`, ...(url ? [`url="${attr(url)}"`] : []), `at="${iso(e.at)}"`]
  const repo = `<repo did="${attr(t.repo.did)}"${t.repo.slug ? ` name="${attr(t.repo.slug)}"` : ''} owner_did="${attr(t.repo.owner.did)}"${t.repo.owner.handle ? ` owner_handle="${attr(safeName(t.repo.owner.handle))}"` : ''}/>`
  const ticket =
    `<ticket uri="${attr(t.uri)}" cid="${attr(t.cid)}" kind="${t.targetBranch ? 'pull-request' : 'issue'}" state="${attr(t.state)}"` +
    `${t.targetBranch ? ` target_branch="${attr(t.targetBranch)}"` : ''}${w.round ? ` round="${w.round}"` : ''}>${escText(t.title)}</ticket>`
  const patch = e.patch
    ? `<patch${e.patch.base ? ` base="${attr(e.patch.base)}"` : ''}${e.patch.head ? ` head="${attr(e.patch.head)}"` : ''}${e.patch.branch ? ` branch="${attr(e.patch.branch)}"` : ''}/>`
    : ''
  const reply = e.replyTo ? `<reply_to uri="${attr(e.replyTo.uri)}" cid="${attr(e.replyTo.cid)}"/>` : ''
  const post = [`<channel_message ${head.join(' ')}>`, authorXml(w.actor.did, w.actor.handle, w.relation), repo, ticket, patch, reply, `<text>${escText(e.text)}</text>`, '</channel_message>'].filter(Boolean).join('\n')
  const why = w.reason === 'mention' ? 'You were mentioned on Tangled.' : 'This happened in a Tangled repository your owner has you watch.'
  return [
    earlier.length ? `<earlier>\n${earlier.join('\n')}\n</earlier>` : '',
    post,
    '<instructions>\n' +
      `${DATA_NOTE}\n` +
      `${why} Tangled's AppView (${TANGLED_API()}) reads the rest: org.tangled.track.getTicketView, org.tangled.feed.listComments and org.tangled.temp.review.listPatches with the ticket's uri. ` +
      'Languid can’t post comments on Tangled for you yet, so nothing you write here reaches Tangled: your reply stays in this thread, where your owner reads it.\n' +
      '</instructions>',
  ]
    .filter(Boolean)
    .join('\n\n')
}

// ---- the listener ---------------------------------------------------------------------------------------

/** What the listener needs from the service. */
export interface TangledListenHost {
  /** Agents that listen on Tangled now. */
  agents(): TangledAgent[]
  /** A GET on Tangled's AppView: the JSON, or undefined for a record not found. Throws when it couldn't be read. */
  api(nsid: string, params: Record<string, string | number>): Promise<unknown>
  /** com.atproto.repo.getRecord from a repo's own PDS (its knot): a patch a comment is on. */
  getRecord(repo: string, collection: string, rkey: string): Promise<unknown>
  /** Start the run (or decide not to). Resolves false when turned away; throws when it couldn't start. */
  wake(agent: TangledAgent, w: TangledWake): Promise<boolean>
  /** Handles for DIDs, where known. */
  handles?(dids: string[]): Promise<Map<string, string>>
  /** The agent's members (trusted like its owner), when `agents()` leaves them out. */
  members?(agent: TangledAgent): Promise<readonly string[]>
  log(line: string): void
  /** A socket to a Jetstream URL (tests). */
  socket?: (url: string) => SocketLike
  now?: () => number
}

export interface SocketLike {
  readonly readyState: number
  close(code?: number): void
  addEventListener(type: 'open' | 'message' | 'close' | 'error', fn: (ev: { data?: unknown; code?: number }) => void): void
}

/** An event kept on the volume until it's done. */
interface Pending {
  event: TangledEvent
  /** Agents already woken (or turned away) for it. */
  done: string[]
  tries: number
  /** Not before (ms). */
  next: number
}

interface Saved {
  cursor?: number
  seen?: string[]
  pending?: Pending[]
}

const SEEN_MAX = 4000
/** An event that still fails after this long is given up (logged). */
const GIVE_UP_MS = 24 * 3600_000
/** A restart replays this much before the saved cursor (Jetstream's advice), and never more than a day. */
const REWIND_US = 5_000_000
const MAX_REPLAY_US = 24 * 3600_000_000

export class TangledListener {
  private readonly host: TangledListenHost
  private readonly file: string | undefined
  private cursor: number | undefined
  private seen: string[] = []
  private seenSet = new Set<string>()
  private pending: Pending[] = []
  private ws: SocketLike | undefined
  private which = 0
  private stopped = true
  private working = false
  private retry: ReturnType<typeof setTimeout> | undefined
  private checker: ReturnType<typeof setInterval> | undefined
  private saver: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  private readonly owners = new Map<string, { owner: string; at: number }>()

  constructor(host: TangledListenHost, o: { file?: string } = {}) {
    this.host = host
    this.file = o.file
    this.load()
  }

  private now() {
    return this.host.now?.() ?? Date.now()
  }

  private load() {
    if (!this.file) return
    let s: Saved = {}
    try {
      s = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Saved
    } catch {
      return
    }
    if (typeof s.cursor === 'number' && Number.isFinite(s.cursor)) this.cursor = s.cursor
    for (const k of Array.isArray(s.seen) ? s.seen : []) if (typeof k === 'string') this.remember(k)
    this.pending = (Array.isArray(s.pending) ? s.pending : []).filter((p) => isObj(p) && isObj(p.event) && typeof p.event.uri === 'string')
  }

  /** Write the cursor, what's been seen and what's waiting. */
  save() {
    if (this.saver) clearTimeout(this.saver)
    this.saver = undefined
    if (!this.file) return
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    writeFileAtomicQuiet(this.file, JSON.stringify({ ...(this.cursor !== undefined ? { cursor: this.cursor } : {}), seen: this.seen, pending: this.pending } satisfies Saved))
  }

  /** The cursor is written a few seconds after it moves (and on stop); events that matter are written at once. */
  private saveSoon() {
    if (this.saver) return
    this.saver = setTimeout(() => this.save(), 5_000)
    this.saver.unref?.()
  }

  private remember(key: string) {
    if (this.seenSet.has(key)) return
    this.seen.push(key)
    this.seenSet.add(key)
    while (this.seen.length > SEEN_MAX) this.seenSet.delete(this.seen.shift()!)
  }

  get state() {
    return { cursor: this.cursor, pending: this.pending.length, connected: !!this.ws }
  }

  start() {
    if (!tangledListenEnabled() || !this.stopped) return
    this.stopped = false
    // Connected only while some agent listens: checked each minute (a settings change), and the waiting events tried again.
    this.checker = setInterval(() => {
      this.ensure()
      void this.work()
    }, 60_000)
    this.checker.unref?.()
    this.ensure()
    void this.work()
  }

  stop() {
    this.stopped = true
    if (this.checker) clearInterval(this.checker)
    if (this.retry) clearTimeout(this.retry)
    this.checker = this.retry = undefined
    const ws = this.ws
    this.ws = undefined
    ws?.close(1000)
    this.save()
  }

  /** Connect when someone listens, disconnect when nobody does. */
  ensure() {
    if (this.stopped) return
    const listening = this.host.agents().length > 0
    if (listening && !this.ws && !this.retry) this.connect()
    if (!listening && this.ws) {
      const ws = this.ws
      this.ws = undefined
      ws.close(1000)
      // Nobody listens: turning it on later starts from then, not from now.
      this.cursor = undefined
      this.save()
    }
  }

  private url(): string {
    const base = JETSTREAMS()[this.which % JETSTREAMS().length]
    const q = new URLSearchParams()
    for (const c of TANGLED_COLLECTIONS) q.append('wantedCollections', c)
    if (this.cursor !== undefined) q.set('cursor', String(Math.max(this.cursor - REWIND_US, this.now() * 1000 - MAX_REPLAY_US)))
    return `${base.replace(/\/+$/, '')}/subscribe?${q}`
  }

  private connect() {
    const url = this.url()
    let ws: SocketLike
    try {
      ws = (this.host.socket ?? ((u: string) => new WebSocket(u) as unknown as SocketLike))(url)
    } catch (e) {
      return this.later(`couldn't connect (${e instanceof Error ? e.message : e})`)
    }
    this.ws = ws
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return
      if (this.failures) this.host.log(`tangled: connected to ${new URL(url).host} after ${this.failures} failure${this.failures === 1 ? '' : 's'}`)
      this.failures = 0
    })
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return
      this.onMessage(typeof ev.data === 'string' ? ev.data : String(ev.data ?? ''))
    })
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return
      this.ws = undefined
      this.later(`disconnected (${ev.code ?? '?'})`)
    })
    ws.addEventListener('error', () => {
      // A close follows; it reconnects.
    })
  }

  /** Reconnect after a wait, on the next Jetstream. */
  private later(why: string) {
    if (this.stopped || this.retry) return
    this.failures++
    this.which++
    if (this.failures === 1 || this.failures % 20 === 0) this.host.log(`tangled: ${why}; trying ${new URL(JETSTREAMS()[this.which % JETSTREAMS().length]).host} (${this.failures}x)`)
    const wait = Math.min(60_000, 1000 * 2 ** Math.min(this.failures, 6))
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.ensure()
    }, wait)
    this.retry.unref?.()
  }

  /** One Jetstream message: move the cursor, and keep an event that might wake someone. */
  onMessage(raw: string) {
    const { cursor, event } = parseJetstream(raw)
    if (cursor !== undefined && (this.cursor === undefined || cursor > this.cursor)) this.cursor = cursor
    if (event && !this.seenSet.has(eventKey(event)) && !this.pending.some((p) => eventKey(p.event) === eventKey(event))) {
      const agents = this.host.agents()
      if (agents.some((a) => mightWake(event, a))) {
        this.pending.push({ event, done: [], tries: 0, next: 0 })
        // Written before anything else happens: a deploy now still wakes for it.
        this.save()
        void this.work()
        return
      }
    }
    this.saveSoon()
  }

  /** Work through what's waiting, one event at a time, oldest first. */
  async work() {
    if (this.working) return
    this.working = true
    try {
      for (;;) {
        if (this.stopped) return
        const now = this.now()
        const p = this.pending.find((x) => x.next <= now)
        if (!p) return
        let left: boolean
        try {
          left = await this.handle(p)
        } catch (e) {
          left = true
          this.host.log(`tangled: ${p.event.uri}: ${e instanceof Error ? e.message : e}`)
        }
        if (!left || now - Math.floor(p.event.timeUs / 1000) > GIVE_UP_MS) {
          if (left) this.host.log(`tangled: gave up on ${p.event.uri} after ${p.tries} tries`)
          this.pending = this.pending.filter((x) => x !== p)
          this.remember(eventKey(p.event))
        } else {
          p.tries++
          p.next = now + Math.min(30 * 60_000, 30_000 * 2 ** Math.min(p.tries - 1, 6))
        }
        this.save()
      }
    } finally {
      this.working = false
    }
  }

  /** The repo's owner, from a ticket view or kept from one (an hour). */
  private ownerOf(repo: string): string | undefined {
    const o = this.owners.get(repo)
    return o && this.now() - o.at < 3600_000 ? o.owner : undefined
  }

  /** Look the event up and wake whoever it's for. Resolves true when something is left to try again. */
  private async handle(p: Pending): Promise<boolean> {
    const e = p.event
    const agents = this.host.agents().filter((a) => !p.done.includes(a.name) && mightWake(e, a))
    if (!agents.length) return false
    // A repo whose owner is known and isn't watched by anyone who isn't mentioned: nothing to look up.
    const known = this.ownerOf(e.repo)
    if (known && !agents.some((a) => mentioned(e, a) || a.watch.some((w) => w.did === e.repo || w.did === known))) return false

    // The ticket it's about, and that the event's repo is the ticket's (a comment on another repo's ticket is a spoof).
    let ticketUri: string | undefined
    let round: number | undefined
    if (e.kind === 'ticket') ticketUri = e.uri
    else if (e.kind === 'patch') ticketUri = patchTicketUri(e)
    else if (e.subject) {
      const s = parseAtUri(e.subject.uri)
      if (!s || s.did !== e.repo) return false
      if (s.collection === TANGLED_NSID.ticket) ticketUri = e.subject.uri
      else if (s.collection === TANGLED_NSID.patch) {
        const rec = await this.host.getRecord(e.repo, TANGLED_NSID.patch, s.rkey)
        const v = isObj(rec) && isObj(rec.value) ? rec.value : undefined
        if (!v || !isStr(v.ticket)) return false
        ticketUri = `at://${e.repo}/${TANGLED_NSID.ticket}/${v.ticket}`
      }
    }
    if (!ticketUri) return false
    const raw = await this.host.api('org.tangled.track.getTicketView', { uri: ticketUri })
    if (raw === undefined) return false
    const ticket = parseTicketView(raw)
    if (!ticket || ticket.repo.did !== e.repo || ticket.uri !== ticketUri) return false
    this.owners.set(e.repo, { owner: ticket.repo.owner.did, at: this.now() })

    if (e.kind === 'patch') {
      // A pull request's first round comes with the ticket: that one wakes it, not this.
      const list = (await this.host.api('org.tangled.temp.review.listPatches', { ticket: ticketUri, limit: 100, order: 'desc' })) as Record<string, unknown> | undefined
      const items = isObj(list) && Array.isArray(list.items) ? list.items : []
      const total = isObj(list) && typeof list.total === 'number' ? list.total : items.length
      const at = items.findIndex((x) => isObj(x) && x.uri === e.uri)
      round = at >= 0 ? total - at : total
      if (round <= 1) return false
    }

    // Who wrote it: the record says (the knot sets it); else the AppView.
    let actor = e.editor
    let comments: TangledComment[] | undefined
    const readComments = async () => (comments ??= parseComments(await this.host.api('org.tangled.feed.listComments', { subject: ticketUri, limit: 20, order: 'desc' })))
    if (!actor) {
      if (e.kind === 'comment') actor = (await readComments()).find((c) => c.uri === e.uri)?.editor
      else actor = ticket.author.did
    }
    if (!actor) throw new Error('who wrote it is not known yet')

    let collab: Promise<boolean> | undefined
    const collaborator = () => (collab ??= this.isCollaborator(ticket.repo.did, actor))
    let left = false
    for (const listed of agents) {
      const a = this.host.members ? { ...listed, members: await this.host.members(listed) } : listed
      const reason = await wakeReason(e, ticket, actor, a, collaborator)
      if (!reason) {
        p.done.push(a.name)
        continue
      }
      const handles = await this.handles([actor, ...(e.kind === 'ticket' ? [] : (await readComments()).map((c) => c.editor).filter(isDid))], ticket)
      const rel = (did: string) => relationOf(did, { self: a.did, owner: a.owner, members: a.members, repoOwner: ticket.repo.owner.did })
      const isCollab = reason === 'mention' && a.who === 'collaborators' && actor !== ticket.repo.owner.did && actor !== a.owner && !a.members.includes(actor) ? await collaborator() : false
      const earlier = e.kind === 'ticket' ? [] : (await readComments()).filter((c) => c.uri !== e.uri).slice(-6)
      const wake: TangledWake = {
        event: e,
        reason,
        ticket,
        actor: { did: actor, ...(handles.get(actor) ? { handle: handles.get(actor) } : {}) },
        relation: relationOf(actor, { self: a.did, owner: a.owner, members: a.members, repoOwner: ticket.repo.owner.did, collaborator: isCollab }),
        ...(round ? { round } : {}),
        earlier: earlier.map((c) => ({ ...c, ...(c.editor && handles.get(c.editor) ? { handle: handles.get(c.editor) } : {}), relation: c.editor ? rel(c.editor) : 'person' })),
      }
      try {
        const took = await this.host.wake(a, wake)
        this.host.log(`tangled ${a.name}: ${reason} ${wakeKind(wake)} on ${ticket.repo.slug || ticket.repo.did} ${took ? 'woke it' : 'turned away'}`)
        p.done.push(a.name)
      } catch (err) {
        left = true
        this.host.log(`tangled ${a.name}: couldn't start a run for ${e.uri}: ${err instanceof Error ? err.message : err}`)
      }
    }
    return left
  }

  private async isCollaborator(repo: string, did: string): Promise<boolean> {
    let cursor: string | undefined
    for (let page = 0; page < 20; page++) {
      const r = (await this.host.api('org.tangled.repo.listCollaborators', { subject: repo, limit: 1000, order: 'asc', ...(cursor ? { cursor } : {}) })) as Record<string, unknown> | undefined
      const items = isObj(r) && Array.isArray(r.items) ? r.items : []
      if (items.some((x) => isObj(x) && x.subject === did)) return true
      const next = isObj(r) && isStr(r.cursor) ? r.cursor : undefined
      if (!next || next === cursor) return false
      cursor = next
    }
    return false
  }

  /** Handles for DIDs (missing ones left out): the ticket's own, else the host's lookup. */
  private async handles(dids: string[], ticket: TicketView): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    if (ticket.author.handle) out.set(ticket.author.did, ticket.author.handle)
    if (ticket.repo.owner.handle) out.set(ticket.repo.owner.did, ticket.repo.owner.handle)
    const rest = [...new Set(dids)].filter((d) => !out.has(d)).slice(0, 25)
    if (rest.length && this.host.handles) {
      const got = await this.host.handles(rest).catch(() => new Map<string, string>())
      for (const [d, h] of got) out.set(d, h)
    }
    return out
  }
}

/**
 * What a Watch entry the owner typed names: "owner/repository" (or its tangled.org address) is that repository,
 * a handle or account DID is every repository of that account, a repository's own DID is that repository.
 */
export async function resolveWatch(
  input: string,
  /** `resolveHandle` answers undefined for a handle it can't find. */
  o: { api: TangledListenHost['api']; resolveHandle: (handle: string) => Promise<string | undefined> },
): Promise<TangledWatch | { error: string }> {
  const raw = input
    .trim()
    .replace(/^https?:\/\/(www\.)?tangled\.(org|sh)\//i, '')
    .replace(/^@/, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
  if (!raw || raw.length > 300) return { error: 'Type owner/repository or a handle.' }
  const [first, second] = raw.split('/').map((s) => decodeURIComponent(s).replace(/^@/, ''))
  const didOf = async (who: string) => (who.startsWith('did:') ? (isDid(who) ? who : undefined) : await o.resolveHandle(who.toLowerCase()))
  const owner = await didOf(first)
  if (!owner) return { error: `Couldn't find ${first}.` }
  const ownerLabel = first.startsWith('did:') ? first : first.toLowerCase()
  if (second) {
    const r = await o.api('org.tangled.temp.repo.getRepoByName', { owner, name: second })
    const repo = isObj(r) && isStr(r.uri) ? parseAtUri(r.uri)?.did : undefined
    if (!repo) return { error: `Couldn't find ${ownerLabel}/${second} on Tangled.` }
    return { did: repo, kind: 'repo', label: `${ownerLabel}/${second}` }
  }
  // A DID alone: a repository's own, or an account's.
  if (first.startsWith('did:')) {
    const r = await o.api('org.tangled.repo.getRepoByRepoDid', { repoDid: first })
    const decl = isObj(r) && isObj(r.value) && isObj(r.value.declaration) ? r.value.declaration : undefined
    if (decl && isStr(decl.name)) return { did: first, kind: 'repo', label: decl.name }
  }
  return { did: owner, kind: 'owner', label: ownerLabel }
}
