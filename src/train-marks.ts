// Owner-written records in the agent's holdout space. Episode marks and trace endorsements share a
// collection, but not keys or readers: endorsing a prefix doesn't endorse the rest of the thread.

import { APPLY_WRITES_CHUNK, SpaceRepo, type Actor, type SpaceWrite } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { renamedCheck } from './episode-checks.ts'
import { NSID, type StrongRef } from './records.ts'
import { boundedId } from './safe-id.ts'

type Mark = {
  ref: string
  /** bad (default); silent: silence was right; good: the owner confirmed a reply a check had failed. */
  kind?: 'bad' | 'silent' | 'good'
  eval?: string
  note?: string
  at: string
}

export interface Marks { marks: Mark[] }
export type TraceMark = { ref: string; kind: 'good'; through: StrongRef; at: string; note?: string }
type StoredMark = Mark & { standard?: string; through?: StrongRef }
type Legacy = { marks: StoredMark[]; migratedCount?: number }

// JSON tuples have unambiguous boundaries even if a ref contains ':eval:'. Their quotes force
// boundedId to hash the whole identity, including anything beyond the readable part of the key.
const markKey = (m: Mark) => boundedId(`mark:${JSON.stringify([m.ref, m.eval])}`, { max: 80 })
const traceKey = (thread: string) => boundedId(`trace:${JSON.stringify(thread)}`, { max: 80 })
const missing = (e: unknown) => e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'RepoNotFound' || e.error === 'RecordNotFound')
const noteOf = (note?: string) => note ? { note: note.slice(0, 500) } : {}

// Spaces have no compare-and-swap. Order the read/modify/write of the migration cursor and repeat
// clicks for this owner and holdout only. A failed write doesn't block the next one.
const tails = new Map<string, Promise<unknown>>()
async function serial<T>(repo: SpaceRepo, fn: () => Promise<T>): Promise<T> {
  const id = `${repo.space}/${repo.repo}`
  const next = (tails.get(id) ?? Promise.resolve()).then(fn, fn)
  tails.set(id, next)
  try {
    return await next
  } finally {
    if (tails.get(id) === next) tails.delete(id)
  }
}

/** Project just the episode fields. Before Standards became Evals the check was `standard:...` in `standard`. */
function episodeMark(m: StoredMark): Mark {
  const check = m.eval ?? m.standard
  return { ref: m.ref, ...(m.kind ? { kind: m.kind } : {}), ...(check ? { eval: renamedCheck(check) } : {}), ...(m.note !== undefined ? { note: m.note } : {}), at: m.at }
}

/** Read through the unmoved part of marks/self. Only a training write moves it, never a GET or a trace click. */
async function episodeMarks(repo: SpaceRepo, migrate: boolean) {
  // Read the cursor first: a migration concurrent with this read can add duplicates, never leave a gap.
  const legacy = (await repo.get<Legacy>(NSID.trainMarks, 'self').catch((e: unknown) => {
    if (missing(e)) return null
    throw e
  }))?.value
  const rows = await repo.list<StoredMark>(NSID.trainMark).catch((e: unknown) => {
    if (missing(e)) return []
    // An older grant can still read the intact singleton. Never hide missing access on writes (the
    // service asks for a new sign-in), or mistake a stale snapshot for the marks after migration.
    if (!migrate && legacy?.marks.length && !legacy.migratedCount && e instanceof XrpcError && (e.error === 'ScopeMissingError' || /missing required scope/i.test(e.message))) return []
    throw e
  })
  const marks = new Map<string, Mark>()
  for (const { value } of rows) {
    if (value.through !== undefined) continue
    const mark = episodeMark(value)
    marks.set(markKey(mark), mark)
  }
  if (!legacy || legacy.migratedCount === legacy.marks.length) return marks

  // Distinct identities in original order; the last rating wins. Keep the original array for rollback.
  const old = new Map<string, Mark>()
  for (const value of legacy.marks) {
    if (value.through !== undefined) continue
    const mark = episodeMark(value)
    old.set(markKey(mark), mark)
  }
  const entries = [...old]
  const moved = legacy.migratedCount ?? 0
  if (!Number.isSafeInteger(moved) || moved < 0 || moved > entries.length) throw new Error('Invalid marks/self migration cursor')
  for (let i = moved; i < entries.length;) {
    const batch = entries.slice(i, i + APPLY_WRITES_CHUNK - 1)
    const writes: SpaceWrite[] = []
    for (const [rkey, mark] of batch) {
      if (marks.has(rkey)) continue // A newer individual record always wins.
      marks.set(rkey, mark)
      if (migrate) writes.push({ op: 'create', collection: NSID.trainMark, rkey, value: { $type: NSID.trainMark, ...mark } })
    }
    i += batch.length
    // Advance in the same transaction as the creates. Even after a lost response, a retry won't
    // overwrite a newer mark or restore one deleted since that batch committed.
    if (migrate) await repo.applyWrites([...writes, { op: 'update', collection: NSID.trainMarks, rkey: 'self', value: { ...legacy, $type: NSID.trainMarks, migratedCount: i } }])
  }
  return marks
}

export async function loadMarks(owner: Actor, space: string): Promise<Marks['marks']> {
  const marks = await episodeMarks(new SpaceRepo(owner, space, owner.did), false)
  return [...marks.values()].sort((a, b) => a.at.localeCompare(b.at))
}

export async function addMark(owner: Actor, space: string, ref: string, note?: string, kind: 'bad' | 'silent' | 'good' = 'bad', check?: string) {
  const repo = new SpaceRepo(owner, space, owner.did)
  return serial(repo, async () => {
    const marks = await episodeMarks(repo, true)
    const mark = { ref, ...(kind !== 'bad' ? { kind } : {}), ...(check ? { eval: renamedCheck(check) } : {}), ...noteOf(note), at: new Date().toISOString() }
    const key = markKey(mark)
    await repo.put(NSID.trainMark, key, mark)
    return marks.set(key, mark).size
  })
}

/** One direct lookup, with no access to the legacy collection or episode data. */
export async function getTraceMark(owner: Actor, space: string, thread: string): Promise<TraceMark | undefined> {
  const row = await new SpaceRepo(owner, space, owner.did).get<StoredMark>(NSID.trainMark, traceKey(thread)).catch((e: unknown) => {
    if (missing(e)) return null
    throw e
  })
  const m = row?.value
  if (!m || m.ref !== thread || m.kind !== 'good' || m.eval !== undefined || m.standard !== undefined) return undefined
  if (typeof m.through?.uri !== 'string' || !m.through.uri || typeof m.through.cid !== 'string' || !m.through.cid) return undefined
  if (typeof m.at !== 'string' || (m.note !== undefined && typeof m.note !== 'string')) return undefined
  return { ref: thread, kind: 'good', through: { uri: m.through.uri, cid: m.through.cid }, at: m.at, ...noteOf(m.note) }
}

export async function setTraceMark(owner: Actor, space: string, thread: string, through: StrongRef | null, note?: string): Promise<TraceMark | undefined> {
  const repo = new SpaceRepo(owner, space, owner.did)
  return serial(repo, async () => {
    const before = await getTraceMark(owner, space, thread)
    const key = traceKey(thread)
    if (!through) {
      if (before) await repo.delete(NSID.trainMark, key).catch((e: unknown) => {
        if (!missing(e)) throw e
      })
      return undefined
    }
    const mark: TraceMark = { ref: thread, kind: 'good', through: { uri: through.uri, cid: through.cid }, at: new Date().toISOString(), ...noteOf(note) }
    if (before && before.through.uri === through.uri && before.through.cid === through.cid && before.note === mark.note) return before
    if (before) await repo.put(NSID.trainMark, key, mark)
    else await repo.create(NSID.trainMark, mark, key)
    return mark
  })
}
