// The languid-system block's text, editable live from /admin/system (records.ts languidSystemMemory is
// the built-in text). Every save is a new record in the ops space, which is private (the ops account
// writes, the installation owner reads), so the history is kept and the PDS stays the source of truth:
//   ai.languid.ops.systemNote   one version: the text, or `builtIn: true` to go back to the code's text
// The newest record wins. The service keeps a copy in memory, read once before any agent loads and
// again after each save, and pushes a save to the agents already loaded; the rest pick it up on load.

import type { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'

export const SYSTEM_NOTE_COLLECTION = 'ai.languid.ops.systemNote'
/** Most characters in an edited text. */
export const SYSTEM_NOTE_LIMIT = 8000

/** ai.languid.ops.systemNote */
export interface SystemNoteRecord {
  /** The block's text. Absent when `builtIn`. */
  text?: string
  /** Go back to the built-in text (records.ts languidSystemMemory). */
  builtIn?: boolean
  /** Who saved it (a DID). */
  by?: string
  createdAt: string
}

export interface SystemNoteVersion extends SystemNoteRecord {
  rkey: string
}

export class SystemNote {
  private versions: SystemNoteVersion[] = []
  private loaded = false
  private loading?: Promise<void>
  private space: () => Promise<SpaceRepo>
  private builtIn: () => string
  private log: (line: string) => void

  constructor(space: () => Promise<SpaceRepo>, builtIn: () => string, log: (line: string) => void = () => undefined) {
    this.space = space
    this.builtIn = builtIn
    this.log = log
  }

  /** Read the versions from the PDS, once (or again with `force`). Never throws; on failure the built-in text stands until the next try. */
  load(force = false): Promise<void> {
    if (this.loaded && !force) return Promise.resolve()
    this.loading ??= (async () => {
      try {
        const repo = await this.space()
        const recs = await repo.list<SystemNoteRecord>(SYSTEM_NOTE_COLLECTION)
        this.versions = recs
          .filter((r) => r.value && typeof r.value.createdAt === 'string' && (r.value.builtIn === true || typeof r.value.text === 'string'))
          .map((r) => ({ rkey: r.rkey, ...r.value }))
          .sort((a, b) => (a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0))
        this.loaded = true
      } catch (e) {
        // Agents load with the built-in text; a later load (next agent, next save) tries again. An ops space that's
        // off for good (OpsSpaceOff) was logged once: the built-in text is all there is.
        if ((e as { permanent?: boolean } | undefined)?.permanent) {
          this.loaded = true
          return
        }
        this.log(`system note: couldn't read: ${e instanceof Error ? e.message : e}`)
      } finally {
        this.loading = undefined
      }
    })()
    return this.loading
  }

  /** Every version, newest first. */
  history(): SystemNoteVersion[] {
    return this.versions
  }

  /** Whether the text in force is the built-in one. */
  isBuiltIn(): boolean {
    const v = this.versions[0]
    return !v || v.builtIn === true
  }

  /** The text every agent's languid-system block holds now. */
  current(): string {
    const v = this.versions[0]
    return v && !v.builtIn && v.text ? v.text : this.builtIn()
  }

  /** Save a new version: `text`, or the built-in text when `text` is undefined. Returns the text now in force. */
  async save(text: string | undefined, by?: string): Promise<string> {
    if (text !== undefined) {
      text = text.replace(/\r\n/g, '\n').trim()
      if (!text) throw new Error('Write the text, or go back to the built-in text.')
      if (text.length > SYSTEM_NOTE_LIMIT) throw new Error(`The text is ${text.length} characters; the most is ${SYSTEM_NOTE_LIMIT}.`)
    }
    const rec: SystemNoteRecord = { ...(text === undefined ? { builtIn: true } : { text }), ...(by ? { by } : {}), createdAt: new Date().toISOString() }
    const repo = await this.space()
    const rkey = tid()
    await repo.put(SYSTEM_NOTE_COLLECTION, rkey, { $type: SYSTEM_NOTE_COLLECTION, ...rec })
    this.versions = [{ rkey, ...rec }, ...this.versions.filter((v) => v.rkey !== rkey)]
    this.loaded = true
    return this.current()
  }
}
