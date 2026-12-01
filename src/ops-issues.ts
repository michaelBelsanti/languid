// Issues: what the maintainer's agents make of shared feedback and ops errors. One record
// (ai.languid.ops.issue) per problem in the private ops space (src/ops.ts), with strong refs to the
// feedback and ops events it came from, how serious it is, which part of Languid it belongs to, and
// the issue it duplicates. Only the maintainer's agents write them, through the ops_issue tool; the
// first writer is the Triage Machine on ops.languid.ai (docs/machines.md).

import type { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { now } from './records.ts'

export const ISSUE_COLLECTION = 'ai.languid.ops.issue'
export const ISSUE_AREAS = ['chat', 'machines', 'memory', 'models', 'billing', 'computers', 'cli', 'onboarding', 'web', 'docs', 'ops', 'other'] as const
export const ISSUE_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const
export const ISSUE_STATUSES = ['open', 'duplicate', 'fixed', 'wontfix'] as const

export interface OpsIssue {
  title: string
  area: string
  severity: (typeof ISSUE_SEVERITIES)[number]
  summary: string
  /** The shared feedback and ops events it came from. */
  sources: { uri: string; cid: string }[]
  /** The issue this one repeats (status duplicate). */
  duplicateOf?: string
  status: (typeof ISSUE_STATUSES)[number]
  /** The agent that wrote it. */
  by: string
  createdAt: string
  updatedAt?: string
}

const text = (v: unknown, name: string, max: number, required = true): string | undefined => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error(`${name} is required`)
    return undefined
  }
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`${name} must be text, 1-${max} characters`)
  return v.trim()
}
const oneOf = <T extends string>(v: unknown, name: string, values: readonly T[]): T => {
  if (typeof v !== 'string' || !values.includes(v as T)) throw new Error(`${name} must be one of ${values.join(', ')}`)
  return v as T
}
const atUri = (v: string, name: string) => {
  if (!/^at:(\/\/|space\/)\S+$/.test(v) || v.length > 1000) throw new Error(`${name} must be an at:// or at:space/ URI`)
  return v
}

/** An issue from input (create), or `existing` with input's fields changed (update). Throws a sentence on anything off. */
export function validateIssue(input: any, by: string, existing?: OpsIssue): OpsIssue {
  const has = (k: string) => input?.[k] !== undefined
  const base: any = existing ? { ...existing } : { status: 'open' }
  if (!existing || has('title')) base.title = text(input?.title, 'title', 200)
  if (!existing || has('area')) base.area = oneOf(input?.area, 'area', ISSUE_AREAS)
  if (!existing || has('severity')) base.severity = oneOf(input?.severity, 'severity', ISSUE_SEVERITIES)
  if (!existing || has('summary')) base.summary = text(input?.summary, 'summary', 4000)
  if (!existing || has('sources')) {
    const s = input?.sources ?? []
    if (!Array.isArray(s) || s.length > 50) throw new Error('sources must be a list of at most 50 { uri, cid }')
    base.sources = s.map((r: any, i: number) => {
      if (typeof r?.uri !== 'string' || typeof r?.cid !== 'string' || !/^[a-z0-9]{8,128}$/.test(r.cid)) throw new Error(`sources[${i}] must be { uri, cid } of a feedback or ops event`)
      return { uri: atUri(r.uri, `sources[${i}].uri`), cid: r.cid }
    })
  }
  if (has('duplicateOf')) {
    if (input.duplicateOf === null || input.duplicateOf === '') delete base.duplicateOf
    else base.duplicateOf = atUri(String(text(input.duplicateOf, 'duplicateOf', 1000)), 'duplicateOf')
  }
  if (has('status')) base.status = oneOf(input.status, 'status', ISSUE_STATUSES)
  if (base.duplicateOf && !has('status') && !existing) base.status = 'duplicate'
  if (base.status === 'duplicate' && !base.duplicateOf) throw new Error('a duplicate needs duplicateOf: the issue it repeats')
  const t = now()
  return { ...base, by: existing?.by ?? by, createdAt: existing?.createdAt ?? t, ...(existing ? { updatedAt: t } : {}) }
}

/** The ops_issue tool's three actions over the ops space: list, create, update. Returns text for the agent. */
export async function issueAction(repo: SpaceRepo, by: string, input: any): Promise<string> {
  const action = input?.action ?? 'list'
  if (action === 'list') {
    const status = input?.status === undefined || input.status === 'all' ? undefined : oneOf(input.status, 'status', ISSUE_STATUSES)
    const n = Math.min(200, Math.max(1, Number(input?.limit) || 50))
    const rows = (await repo.list<OpsIssue>(ISSUE_COLLECTION)).filter((r) => !status || r.value.status === status).sort((a, b) => b.rkey.localeCompare(a.rkey)).slice(0, n)
    if (!rows.length) return `No ${status ?? ''} issues yet.`.replace('  ', ' ')
    return rows
      .map((r) => `## ${r.value.title}\nURI: ${r.uri}\nrkey: ${r.rkey}\n${r.value.status} · ${r.value.severity} · ${r.value.area} · ${r.value.sources.length} source(s)${r.value.duplicateOf ? ` · duplicate of ${r.value.duplicateOf}` : ''}\n${r.value.summary}`)
      .join('\n\n')
  }
  if (action === 'create') {
    const value = validateIssue(input, by)
    const key = tid()
    const ref = await repo.create(ISSUE_COLLECTION, { $type: ISSUE_COLLECTION, ...value }, key)
    return `Issue saved: ${ref.uri} (rkey ${key}).`
  }
  if (action === 'update') {
    const rkey = text(input?.rkey, 'rkey', 64)!
    const existing = await repo.get<OpsIssue>(ISSUE_COLLECTION, rkey)
    if (!existing) throw new Error(`no issue ${rkey}`)
    const value = validateIssue(input, by, existing.value)
    const ref = await repo.put(ISSUE_COLLECTION, rkey, { $type: ISSUE_COLLECTION, ...value })
    return `Issue updated: ${ref.uri}.`
  }
  throw new Error('action must be list, create or update')
}
