// Annotation: people marking an agent's outputs, the primitive every human-judgment consumer reads (Cameron,
// 2026-12-14: "we should have infrastructure for that -- we may often want users to label data").
//
// A task asks questions of items. v1 items: a reply in its context (one candidate), or two replies to the same message
// (a pair: two candidates). v1 questions: pass / fail (n/a allowed), or a pick of A, B or tie. A pass/fail question may
// name one of the agent's checks (`grounded`, `eval:<name>`): the owner's answers to it are what judge validation
// measures that check's judge against (src/episode-checks.ts validateChecks `labeled`).
//
// Three records, all in the agent's holdout space, which only the owner can read (never a public repo):
// ai.languid.annotate.task (the questions), ai.languid.annotate.item (one per item: its context and candidates) and
// ai.languid.annotate.answer (one per item and labeler). Not "label": com.atproto.label is moderation labels.
// Labelers are the owner for now; `labelers` is kept for invited members later.

import crypto from 'node:crypto'
import { SpaceRepo, type Actor, type SpaceWrite } from './atproto/space.ts'
import { XrpcError } from './atproto/xrpc.ts'
import type { Criterion } from './episode-checks.ts'
import type { Episode } from './episodes.ts'
import { NSID } from './records.ts'
import { boundedId } from './safe-id.ts'

export type ItemKind = 'reply' | 'pair'
export type QuestionKind = 'passFail' | 'pick'
export type AnswerValue = 'pass' | 'fail' | 'na' | 'a' | 'b' | 'tie'

export interface Question {
  /** Stable within the task: the check's name when it names one, else `q:` and a slug. */
  id: string
  text: string
  kind: QuestionKind
  /** A pass/fail question may be answered n/a. */
  allowNa?: boolean
  /** The agent's check this question is (grounded, eval:<name>): its answers validate that check's judge. */
  check?: string
  /** A few words, for tables. */
  title?: string
}

export interface Task {
  name: string
  itemKind: ItemKind
  questions: Question[]
  /** replies: the agent's own replies; import: a file. */
  source: 'replies' | 'import'
  count: number
  /** The distinct sources candidates name (models, checkpoints); labeling hides them when there are several. */
  sources?: string[]
  /** DIDs who may label it besides the owner (not used yet). */
  labelers?: string[]
  createdAt: string
}

export interface Candidate {
  text: string
  /** The calls made on the way to it, by name. */
  calls?: string[]
  /** What wrote it (a model or checkpoint). */
  source?: string
}

export interface Item {
  /** The task's record key, in the same space. */
  task: string
  /** The message the candidates answer: who wrote it, the turns before it (oldest first), the channel. */
  context: { message: string; from?: string; earlier?: string[]; channel?: string }
  /** One (a reply) or two (a pair). */
  candidates: Candidate[]
  /** Where it came from: an episode id, or the importer's own id. */
  ref?: string
  at?: string
  createdAt: string
}

export interface Answer {
  task: string
  item: string
  labeler: string
  answers: { question: string; value: AnswerValue }[]
  note?: string
  createdAt: string
}

export const MAX_ITEMS = 2000
export const MAX_TEXT = 4000
export const MAX_QUESTIONS = 24
const MAX_EARLIER = 3

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
const missing = (e: unknown) => e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'RepoNotFound' || e.error === 'RecordNotFound')

/** A question's id from its words: `q:` and a short slug with a hash, so two questions never share one. */
export const questionId = (text: string) =>
  `q:${text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 6)}`

/** The pick question every pair task asks. */
export const PICK: Question = { id: 'pick', text: 'Which reply is better?', kind: 'pick', title: 'Better reply' }

/** Questions from the agent's judge checks (episode-checks.ts criteriaFor), corrections left out: each validates its check. */
export function checkQuestions(criteria: Criterion[]): Question[] {
  return criteria
    .filter((c) => !c.code && !c.from && !c.onlyThread)
    .slice(0, MAX_QUESTIONS)
    .map((c) => ({ id: c.name, kind: 'passFail' as const, allowNa: true, check: c.name, title: clip(c.title ?? c.name, 80), text: clip((/«([\s\S]*)»/.exec(c.question)?.[1] ?? c.question).trim(), 1000) }))
}

/** Questions written for this task, one per line of text (bullets and numbers dropped): no check. */
export function ownQuestions(texts: string[]): Question[] {
  const seen = new Set<string>()
  const out: Question[] = []
  for (const raw of texts) {
    const text = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push({ id: questionId(text), text: clip(text, 1000), kind: 'passFail', allowNa: true, title: clip(text, 80) })
  }
  return out.slice(0, MAX_QUESTIONS)
}

const text = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : typeof (p as { text?: unknown })?.text === 'string' ? (p as { text: string }).text : '')).join('') : '')
const str = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? clip(v.trim(), n) : undefined)

function candidateOf(v: unknown, source?: unknown): Candidate | undefined {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  const t = o ? text(o.text ?? o.reply ?? o.content) : text(v)
  if (!t.trim()) return undefined
  const s = str(o?.source ?? o?.model ?? source, 200)
  return { text: clip(t.trim(), MAX_TEXT), ...(s ? { source: s } : {}) }
}

/** An imported item before it is stored: its id (part of the record key) and its record less the task. */
export type NewItem = { id: string; kind: ItemKind; value: Omit<Item, 'task' | 'createdAt'> }

/**
 * Items from JSONL, one per line. A reply: `{ message, reply, model?, from?, earlier?, channel?, at?, id? }`, or a chat
 * example `{ messages }` (the last user message and the assistant's reply after it). A pair: `{ message, a, b }`, each
 * a reply's text or `{ text, model }`. Throws a sentence naming the line on anything malformed.
 */
export function itemsFrom(jsonl: string): NewItem[] {
  const out = new Map<string, NewItem>()
  jsonl.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line)
    } catch {
      throw new Error(`line ${i + 1}: not JSON`)
    }
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`line ${i + 1}: not an object`)
    let message = text(o.message ?? o.context ?? o.prompt)
    let reply = candidateOf(o.reply ?? o.completion, o.model ?? o.source)
    let earlier = Array.isArray(o.earlier) ? o.earlier.map((x) => text(x)).filter((x) => x.trim()) : []
    if (Array.isArray(o.messages)) {
      const ms = o.messages as { role?: string; content?: unknown }[]
      const a = ms.map((m) => m?.role).lastIndexOf('assistant')
      const u = ms.slice(0, a < 0 ? ms.length : a).map((m) => m?.role).lastIndexOf('user')
      if (a >= 0 && !reply) reply = candidateOf(text(ms[a].content), o.model ?? o.source)
      if (u >= 0) {
        message = text(ms[u].content)
        if (!earlier.length) earlier = ms.slice(0, u).filter((m) => m?.role === 'user' || m?.role === 'assistant').map((m) => text(m.content)).filter((x) => x.trim())
      }
    }
    const a = candidateOf(o.a, o.model_a)
    const b = candidateOf(o.b, o.model_b)
    if (!message.trim()) throw new Error(`line ${i + 1}: needs a message`)
    const pair = o.a !== undefined || o.b !== undefined
    if (pair && !(a && b)) throw new Error(`line ${i + 1}: a pair needs both a and b`)
    if (!pair && !reply) throw new Error(`line ${i + 1}: needs a reply, or a and b`)
    const own = str(o.id, 200)
    const id = boundedId(`i:${own ?? crypto.createHash('sha256').update(JSON.stringify([message, reply?.text, a?.text, b?.text])).digest('hex').slice(0, 16)}`, { max: 60 })
    const atRaw = o.at ?? o.date ?? o.createdAt
    const at = typeof atRaw === 'string' && Number.isFinite(Date.parse(atRaw)) ? new Date(Date.parse(atRaw)).toISOString() : undefined
    const from = str(o.from ?? o.author, 200)
    const channel = str(o.channel, 40)
    out.set(id, {
      id,
      kind: pair ? 'pair' : 'reply',
      value: {
        context: { message: clip(message.trim(), MAX_TEXT), ...(from ? { from } : {}), ...(earlier.length ? { earlier: earlier.slice(-MAX_EARLIER).map((x) => clip(x.trim(), 1000)) } : {}), ...(channel ? { channel } : {}) },
        candidates: pair ? [a!, b!] : [reply!],
        ...(own ? { ref: own } : {}),
        ...(at ? { at } : {}),
      },
    })
    if (out.size > MAX_ITEMS) throw new Error(`at most ${MAX_ITEMS} items in a task`)
  })
  if (!out.size) throw new Error('the file has no items')
  if (new Set([...out.values()].map((x) => x.kind)).size > 1) throw new Error('a task is all replies or all pairs: put pairs in their own file')
  return [...out.values()]
}

/** The sources candidates name, distinct, in order. */
export const sourcesOf = (items: { value: Pick<Item, 'candidates'> }[]) => [...new Set(items.flatMap((i) => i.value.candidates.map((c) => c.source)).filter((m): m is string => !!m))]

/** Whether labeling hides where candidates came from: when they come from more than one source. */
export const blind = (task: Pick<Task, 'sources'>) => (task.sources?.length ?? 0) > 1

/** A new task's record key: time-ordered. */
export const taskKey = () => `t${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`
/** An item's record key: its task's, then its own id. */
export const itemKey = (task: string, id: string) => boundedId(`${task}-${id}`, { max: 100 })
/** An answer's record key: one per task, item and labeler. */
export const answerKey = (task: string, item: string, labeler: string) => boundedId(`a:${JSON.stringify([task, item, labeler])}`, { max: 80 })

/** Answers checked against the task's questions: only those questions, only values their kind allows. Throws a sentence. */
export function checkedAnswers(task: Pick<Task, 'questions'>, raw: { question: string; value: string }[]): Answer['answers'] {
  const qs = new Map(task.questions.map((q) => [q.id, q]))
  const out: Answer['answers'] = []
  for (const { question: id, value } of raw) {
    const q = qs.get(id)
    if (!q) throw new Error(`no question ${id} in this task`)
    const ok = q.kind === 'pick' ? ['a', 'b', 'tie'].includes(value) : ['pass', 'fail', ...(q.allowNa ? ['na'] : [])].includes(value)
    if (!ok) throw new Error(`${q.kind === 'pick' ? 'a, b or tie' : q.allowNa ? 'pass, fail or na' : 'pass or fail'} for ${id}`)
    if (!out.some((x) => x.question === id)) out.push({ question: id, value: value as AnswerValue })
  }
  return out
}

// Storage: the agent's holdout space, through the owner's session.

export interface Stored<T> {
  key: string
  value: T
}

const listOf = async <T>(owner: Actor, space: string, collection: string): Promise<Stored<T>[]> =>
  (
    await new SpaceRepo(owner, space, owner.did).list<T>(collection).catch((e: unknown) => {
      if (missing(e)) return []
      throw e
    })
  ).map((r) => ({ key: r.rkey, value: r.value }))

export async function listTasks(owner: Actor, space: string): Promise<Stored<Task>[]> {
  return (await listOf<Task>(owner, space, NSID.annotateTask)).sort((a, b) => b.value.createdAt.localeCompare(a.value.createdAt))
}

export async function getTask(owner: Actor, space: string, key: string): Promise<Task | undefined> {
  const r = await new SpaceRepo(owner, space, owner.did).get<Task>(NSID.annotateTask, key).catch((e: unknown) => {
    if (missing(e)) return null
    throw e
  })
  return r?.value
}

/** Every item, or one task's, in the order they were added. */
export async function listItems(owner: Actor, space: string, task?: string): Promise<Stored<Item>[]> {
  return (await listOf<Item>(owner, space, NSID.annotateItem)).filter((i) => !task || i.value.task === task).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt) || a.key.localeCompare(b.key))
}

/** Every answer, or one task's. */
export async function listAnswers(owner: Actor, space: string, task?: string): Promise<Stored<Answer>[]> {
  return (await listOf<Answer>(owner, space, NSID.annotateAnswer)).filter((a) => !task || a.value.task === task)
}

/** Write a task and its items, many to a transaction: the task record last, so it exists only once every item does. */
export async function saveTask(owner: Actor, space: string, key: string, o: { name: string; source: Task['source']; questions: Question[]; items: NewItem[] }): Promise<Task> {
  if (!o.items.length) throw new Error('a task needs items')
  const itemKind = o.items[0].kind
  const questions = itemKind === 'pair' ? [PICK, ...o.questions.filter((q) => q.kind === 'passFail')] : o.questions.filter((q) => q.kind === 'passFail')
  if (itemKind === 'reply' && !questions.length) throw new Error('replies need at least one question')
  const sources = sourcesOf(o.items)
  const now = Date.now()
  const task: Task = { name: clip(o.name.trim() || 'Labels', 120), itemKind, questions, source: o.source, count: o.items.length, ...(sources.length ? { sources: sources.slice(0, 20) } : {}), createdAt: new Date(now).toISOString() }
  const repo = new SpaceRepo(owner, space, owner.did)
  // A millisecond apart, so items list in the file's order.
  const writes: SpaceWrite[] = o.items.map((it, i) => ({ op: 'create', collection: NSID.annotateItem, rkey: itemKey(key, it.id), value: { $type: NSID.annotateItem, task: key, ...it.value, createdAt: new Date(now + i).toISOString() } }))
  await repo.applyWritesChunked(writes)
  await repo.put(NSID.annotateTask, key, { $type: NSID.annotateTask, ...task } as unknown as Record<string, unknown>)
  return task
}

export async function putAnswer(owner: Actor, space: string, answer: Answer): Promise<void> {
  await new SpaceRepo(owner, space, owner.did).put(NSID.annotateAnswer, answerKey(answer.task, answer.item, answer.labeler), { $type: NSID.annotateAnswer, ...answer } as unknown as Record<string, unknown>)
}

/** A task, its items and every answer to them. */
export async function deleteTask(owner: Actor, space: string, key: string): Promise<void> {
  const repo = new SpaceRepo(owner, space, owner.did)
  const [items, answers] = await Promise.all([listItems(owner, space, key), listAnswers(owner, space, key)])
  const writes: SpaceWrite[] = [...answers.map((a) => ({ op: 'delete' as const, collection: NSID.annotateAnswer, rkey: a.key })), ...items.map((i) => ({ op: 'delete' as const, collection: NSID.annotateItem, rkey: i.key }))]
  if (writes.length) await repo.applyWritesChunked(writes)
  await repo.delete(NSID.annotateTask, key).catch((e: unknown) => {
    if (!missing(e)) throw e
  })
}

// Reading answers.

/** The next item without an answer from `labeler`, after `after` when given (Skip), wrapping; undefined when all have one. */
export function nextItem<T extends { key: string }>(items: T[], answers: Stored<Answer>[], labeler: string, after?: string): T | undefined {
  const done = new Set(answers.filter((a) => a.value.labeler === labeler).map((a) => a.value.item))
  const start = after ? items.findIndex((i) => i.key === after) + 1 : 0
  for (let k = 0; k < items.length; k++) {
    const i = items[(start + k) % items.length]
    if (!done.has(i.key) && i.key !== after) return i
  }
  return undefined
}

/** One step of labeling: one question about one item. A task's steps go item by item, each item's questions in order. */
export interface Step {
  item: string
  question: string
}

export const stepsOf = (task: Pick<Task, 'questions'>, items: { key: string }[]): Step[] => items.flatMap((i) => task.questions.map((q) => ({ item: i.key, question: q.id })))

/** The labeler's value for each step they answered, by `item question`. */
export function valuesOf(answers: Stored<Answer>[], labeler: string): Map<string, AnswerValue> {
  const out = new Map<string, AnswerValue>()
  for (const a of answers) if (a.value.labeler === labeler) for (const x of a.value.answers) out.set(`${a.value.item} ${x.question}`, x.value)
  return out
}

/** The first step without the labeler's answer at or after `from` (0-based), wrapping; -1 when every step has one. */
export function nextOpen(steps: Step[], values: Map<string, AnswerValue>, from = 0): number {
  for (let k = 0; k < steps.length; k++) {
    const i = (from + k) % steps.length
    if (!values.has(`${steps[i].item} ${steps[i].question}`)) return i
  }
  return -1
}

/** Per question: how many items got each answer. */
export function tally(task: Pick<Task, 'questions'>, answers: Stored<Answer>[]): Record<string, Partial<Record<AnswerValue, number>>> {
  const out: Record<string, Partial<Record<AnswerValue, number>>> = Object.fromEntries(task.questions.map((q) => [q.id, {}]))
  for (const a of answers) for (const x of a.value.answers) if (out[x.question]) out[x.question][x.value] = (out[x.question][x.value] ?? 0) + 1
  return out
}

/** A digest of answers, for a validation's version: new answers validate again. */
export const answersDigest = (answers: Stored<Answer>[]) =>
  crypto.createHash('sha256').update(answers.map((a) => `${a.key}:${a.value.answers.map((x) => `${x.question}=${x.value}`).sort().join(',')}`).sort().join('\n')).digest('hex').slice(0, 16)

/** A moment validation asks the judge about, and the owner's verdict on it per check. */
export interface Labeled {
  moment: Episode
  verdicts: Record<string, 'pass' | 'fail'>
}

/**
 * The owner's pass/fail answers on reply items, as moments validation can ask a judge about: each reply as an episode,
 * with the verdict per check its task's questions name. N/A, and questions naming no check, are left out.
 */
export function labeledMoments(tasks: Stored<Task>[], items: Stored<Item>[], answers: Stored<Answer>[], owner: string, context: string): Labeled[] {
  const checks = new Map(tasks.map((t) => [t.key, new Map(t.value.questions.filter((q) => q.check && q.kind === 'passFail').map((q) => [q.id, q.check!]))]))
  const byKey = new Map(items.map((i) => [i.key, i.value]))
  const out: Labeled[] = []
  for (const { value: a } of answers) {
    const checkOf = checks.get(a.task)
    const item = byKey.get(a.item)
    if (!checkOf?.size || a.labeler !== owner || !item || item.task !== a.task || item.candidates.length !== 1) continue
    const verdicts: Record<string, 'pass' | 'fail'> = {}
    for (const x of a.answers) {
      const check = checkOf.get(x.question)
      if (check && (x.value === 'pass' || x.value === 'fail')) verdicts[check] = x.value
    }
    if (!Object.keys(verdicts).length) continue
    const reply = item.candidates[0].text
    out.push({
      verdicts,
      moment: {
        id: `annotate:${a.item}`,
        kind: 'inbound',
        source: { kind: 'imported', ref: 'annotate' },
        channel: (['colibri', 'bluesky', 'discord', 'telegram', 'group', 'chat'] as const).find((c) => c === item.context.channel) ?? 'other',
        context,
        messages: [...(item.context.earlier ?? []).map((t) => ({ role: 'user' as const, text: t })), { role: 'user', text: item.context.from ? `${item.context.from}: ${item.context.message}` : item.context.message }],
        maxSends: 1,
        maxSteps: 1,
        recorded: [{ name: 'send_message', args: { text: reply }, text: '{}' }],
        recordedReply: reply,
        ...(item.at ? { at: item.at } : {}),
        holdout: true,
      },
    })
  }
  return out
}

/** A task with its items and every answer, for export: what labeling produced, as one JSON value. */
export function exported(key: string, task: Task, items: Stored<Item>[], answers: Stored<Answer>[]) {
  const by = new Map<string, Answer[]>()
  for (const { value: a } of answers) if (a.task === key) by.set(a.item, [...(by.get(a.item) ?? []), a])
  return {
    key,
    ...task,
    items: items.map((i) => {
      const { task: _t, ...rest } = i.value
      return { key: i.key, ...rest, answers: (by.get(i.key) ?? []).map((a) => ({ labeler: a.labeler, at: a.createdAt, ...(a.note ? { note: a.note } : {}), values: Object.fromEntries(a.answers.map((x) => [x.question, x.value])) })) }
    }),
  }
}
