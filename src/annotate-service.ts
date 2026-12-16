// Annotation for every client (src/annotate.ts): the service decides what a task asks, which item is next, what is
// hidden and what the owner's answers mean; the web page, the CLI and XRPC only show it and relay answers.

import type { Actor } from './atproto/space.ts'
import * as an from './annotate.ts'
import type { Criterion, Validation } from './episode-checks.ts'
import type { Episode } from './episodes.ts'

/** One agent's annotation, opened for its owner (server.ts). */
export interface Opened {
  name: string
  handle: string
  owner: Actor
  /** The holdout space, for reads. */
  space: string
  /** Opens the holdout space if it isn't yet and runs a write there, asking for a sign-in when the grant is missing. */
  write: <T>(fn: (space: string) => Promise<T>) => Promise<T>
  /** The agent's judge checks (episode-checks.ts criteriaFor): what a new task asks by default. */
  criteria: () => Promise<Criterion[]>
  /** The agent's episodes: where Add replies takes its replies from. */
  episodes: () => Promise<Episode[]>
  /** The agent's last validation, for each check's agreement with the owner's answers. */
  validation: () => Promise<Validation | undefined>
}

export interface AnnotateDeps {
  open: (agent: unknown, caller: { did: string; handle?: string }) => Promise<Opened>
  log: (s: string) => void
  /** Validation reads answers: called after an answer, so it runs again with them next time. */
  changed?: (agent: string) => void
}

export class AnnotateError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
const bad = (m: string) => new AnnotateError(400, m)
const notFound = (m: string) => new AnnotateError(404, m)

/** Replies Add replies takes at a time. */
export const REPLIES_AT_ONCE = 50

/** What an item shows: its context, and its candidates with their sources only when the task isn't blind. */
export function shownItem(task: an.Task, item: an.Stored<an.Item>) {
  const hide = an.blind(task)
  return {
    key: item.key,
    context: item.value.context,
    candidates: item.value.candidates.map((c) => ({ text: c.text, ...(c.calls?.length ? { calls: c.calls } : {}), ...(c.source && !hide ? { source: c.source } : {}) })),
    ...(item.value.at ? { at: item.value.at } : {}),
  }
}

/** The agent's replies, newest first, as items: the moment's message, up to two turns before it, the reply and its calls. */
export function replyItems(episodes: Episode[], had: ReadonlySet<string>, limit: number, replyOf: (calls: { name: string; args: Record<string, unknown> }[], final: string) => string, messageOf: (t: string) => string, sends: (name: string, args: Record<string, unknown>) => number): an.NewItem[] {
  const out: an.NewItem[] = []
  const eligible = episodes.filter((e) => e.kind === 'inbound' && !e.synthetic && !had.has(e.id) && (e.recorded?.length || e.recordedReply)).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
  for (const e of eligible) {
    if (out.length >= limit) break
    const reply = replyOf(e.recorded ?? [], e.recordedReply ?? '').trim()
    const at = e.messages.map((m) => m.role).lastIndexOf('user')
    const last = e.messages[at]
    if (!reply || !last || last.role !== 'user') continue
    const earlier = e.messages.slice(Math.max(0, at - 2), at).map((m) => (m.role === 'user' ? messageOf(m.text) : m.text)).filter((t) => t.trim())
    const calls = (e.recorded ?? []).filter((c) => !sends(c.name, c.args)).map((c) => c.name).slice(0, 40)
    out.push({
      id: e.id,
      kind: 'reply',
      value: {
        context: { message: messageOf(last.text).slice(0, an.MAX_TEXT), ...(earlier.length ? { earlier: earlier.map((t) => t.slice(0, 1000)) } : {}), channel: e.channel },
        candidates: [{ text: reply.slice(0, an.MAX_TEXT), ...(calls.length ? { calls } : {}), ...(e.model ? { source: e.model } : {}) }],
        ref: e.id,
        ...(e.at ? { at: e.at } : {}),
      },
    })
  }
  return out
}

export function annotateService(deps: AnnotateDeps, helpers: { replyOf: Parameters<typeof replyItems>[3]; messageOf: Parameters<typeof replyItems>[4]; sends: Parameters<typeof replyItems>[5] }) {
  const taskOf = async (o: Opened, key: unknown) => {
    if (typeof key !== 'string' || !/^[\w.:~-]{1,100}$/.test(key)) throw bad('task is a task key')
    const task = await an.getTask(o.owner, o.space, key)
    if (!task) throw notFound(`no task ${key}`)
    return task
  }

  /** The agent's tasks, newest first: counts, the caller's progress, and per question the answers and the judge's agreement. */
  async function list(agent: unknown, caller: { did: string; handle?: string }) {
    const o = await deps.open(agent, caller)
    const [tasks, answers, validation] = await Promise.all([an.listTasks(o.owner, o.space), an.listAnswers(o.owner, o.space), o.validation().catch((e: unknown) => void deps.log(`annotate: ${o.name}'s validation not read: ${e instanceof Error ? e.message : e}`))])
    return {
      agent: o.handle,
      tasks: tasks.map(({ key, value: t }) => {
        const mine = answers.filter((a) => a.value.task === key)
        const counts = an.tally(t, mine)
        return {
          key,
          name: t.name,
          itemKind: t.itemKind,
          source: t.source,
          count: t.count,
          answered: new Set(mine.filter((a) => a.value.labeler === caller.did).map((a) => a.value.item)).size,
          blind: an.blind(t),
          createdAt: t.createdAt,
          questions: t.questions.map((q) => {
            const v = q.check ? validation?.[q.check] : undefined
            return { ...q, counts: counts[q.id] ?? {}, ...(v?.labels ? { agreement: { agreed: v.labels[0], of: v.labels[1], validated: !v.flagged } } : {}) }
          }),
        }
      }),
    }
  }

  /** A task from a file's items or the agent's newest replies, asking the agent's checks or the questions given. */
  async function create(agent: unknown, caller: { did: string; handle?: string }, input: { name?: unknown; items?: unknown; replies?: unknown; questions?: unknown }) {
    const o = await deps.open(agent, caller)
    let items: an.NewItem[]
    let source: an.Task['source']
    if (typeof input.items === 'string') {
      if (input.items.length > 8_000_000) throw bad('at most 8 MB of items at a time')
      try {
        items = an.itemsFrom(input.items)
      } catch (e) {
        throw bad(e instanceof Error ? e.message : 'bad items')
      }
      source = 'import'
    } else {
      const n = input.replies === undefined || input.replies === true ? REPLIES_AT_ONCE : Number(input.replies)
      if (!Number.isInteger(n) || n < 1 || n > 500) throw bad('replies is 1 to 500')
      const had = new Set((await an.listItems(o.owner, o.space)).map((i) => i.value.ref).filter((r): r is string => !!r))
      items = replyItems(await o.episodes(), had, n, helpers.replyOf, helpers.messageOf, helpers.sends)
      if (!items.length) throw bad(`${o.handle} has no replies to label that aren't in a task already`)
      source = 'replies'
    }
    const given = Array.isArray(input.questions) ? input.questions.filter((q): q is string => typeof q === 'string') : typeof input.questions === 'string' ? input.questions.split('\n') : []
    const questions = given.length ? an.ownQuestions(given) : an.checkQuestions(await o.criteria())
    if (items[0].kind === 'reply' && !questions.length) throw bad(`${o.handle} has no graders to ask: write some on its Evals page, or give the questions`)
    const name = typeof input.name === 'string' && input.name.trim() ? input.name : source === 'replies' ? `Replies, ${new Date().toISOString().slice(0, 10)}` : 'Imported'
    const key = an.taskKey()
    const task = await o.write((space) => an.saveTask(o.owner, space, key, { name, source, questions, items }))
    deps.log(`annotate: ${caller.handle ?? caller.did} made task ${key} for ${o.name}: ${task.count} ${task.itemKind === 'pair' ? 'pairs' : 'replies'}, ${task.questions.length} questions`)
    return { key, agent: o.name, name: task.name, count: task.count, questions: task.questions.length, says: `${task.count} ${task.itemKind === 'pair' ? 'pairs' : 'replies'} to label, ${task.questions.length} question${task.questions.length === 1 ? '' : 's'} each` }
  }

  /**
   * One step to label: one question about one item, with the item's context. The step at `at` (1-based) when given,
   * else the first the caller hasn't answered (resuming where they left off); none when every step has an answer.
   */
  async function item(agent: unknown, caller: { did: string; handle?: string }, input: { task?: unknown; at?: unknown }) {
    const o = await deps.open(agent, caller)
    const task = await taskOf(o, input.task)
    const key = input.task as string
    const [items, answers] = await Promise.all([an.listItems(o.owner, o.space, key), an.listAnswers(o.owner, o.space, key)])
    const steps = an.stepsOf(task, items)
    const values = an.valuesOf(answers, caller.did)
    const asked = input.at === undefined || input.at === null || input.at === '' ? undefined : Number(input.at)
    if (asked !== undefined && !(Number.isInteger(asked) && asked >= 1 && asked <= steps.length)) throw bad(`at is 1 to ${steps.length}`)
    const idx = asked !== undefined ? asked - 1 : an.nextOpen(steps, values)
    const step = idx >= 0 ? steps[idx] : undefined
    const it = step ? items.find((i) => i.key === step.item) : undefined
    const q = step ? task.questions.find((x) => x.id === step.question) : undefined
    const value = step ? values.get(`${step.item} ${step.question}`) : undefined
    return {
      agent: o.handle,
      task: { key, name: task.name, itemKind: task.itemKind, count: items.length, questions: task.questions.length, blind: an.blind(task) },
      steps: steps.length,
      answered: [...values.keys()].filter((k) => steps.some((s) => `${s.item} ${s.question}` === k)).length,
      ...(step && it && q ? { at: idx + 1, item: { ...shownItem(task, it), index: items.indexOf(it) + 1 }, question: q, ...(value ? { value } : {}) } : {}),
    }
  }

  /**
   * The caller's answers to one item: they join the caller's earlier answers to its other questions (one record per item
   * and labeler); answering a question again replaces that answer. Says which step is next: the first unanswered one
   * after this item's last answered question, wrapping.
   */
  async function answer(agent: unknown, caller: { did: string; handle?: string }, input: { task?: unknown; item?: unknown; answers?: unknown; note?: unknown }) {
    const o = await deps.open(agent, caller)
    const task = await taskOf(o, input.task)
    const key = input.task as string
    if (typeof input.item !== 'string') throw bad('item is an item key')
    const [items, before] = await Promise.all([an.listItems(o.owner, o.space, key), an.listAnswers(o.owner, o.space, key)])
    if (!items.some((i) => i.key === input.item)) throw notFound(`no item ${input.item}`)
    const raw = Array.isArray(input.answers) ? input.answers.filter((x): x is { question: string; value: string } => !!x && typeof x.question === 'string' && typeof x.value === 'string') : []
    let answers: an.Answer['answers']
    try {
      answers = an.checkedAnswers(task, raw)
    } catch (e) {
      throw bad(e instanceof Error ? e.message : 'bad answers')
    }
    if (!answers.length) throw bad('answer at least one question')
    const had = before.find((a) => a.value.item === input.item && a.value.labeler === caller.did)?.value
    const merged = [...(had?.answers ?? []).filter((x) => !answers.some((y) => y.question === x.question)), ...answers].filter((x) => task.questions.some((q) => q.id === x.question))
    merged.sort((a, b) => task.questions.findIndex((q) => q.id === a.question) - task.questions.findIndex((q) => q.id === b.question))
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) || undefined : had?.note
    await o.write((space) => an.putAnswer(o.owner, space, { task: key, item: input.item as string, labeler: caller.did, answers: merged, ...(note ? { note } : {}), createdAt: new Date().toISOString() }))
    deps.changed?.(o.name)
    const steps = an.stepsOf(task, items)
    const values = an.valuesOf(before, caller.did)
    for (const x of merged) values.set(`${input.item} ${x.question}`, x.value)
    const last = Math.max(...answers.map((x) => steps.findIndex((s) => s.item === input.item && s.question === x.question)))
    const next = an.nextOpen(steps, values, last + 1)
    return { answered: values.size, steps: steps.length, count: items.length, ...(next >= 0 ? { next: next + 1, nextItem: steps[next].item } : {}) }
  }

  /** One task, or every task, with items and answers: what labeling produced. */
  async function exportTasks(agent: unknown, caller: { did: string; handle?: string }, input: { task?: unknown }) {
    const o = await deps.open(agent, caller)
    const tasks = typeof input.task === 'string' ? [{ key: input.task, value: await taskOf(o, input.task) }] : await an.listTasks(o.owner, o.space)
    const [items, answers] = await Promise.all([an.listItems(o.owner, o.space), an.listAnswers(o.owner, o.space)])
    return { agent: o.handle, tasks: tasks.map((t) => an.exported(t.key, t.value, items.filter((i) => i.value.task === t.key), answers)) }
  }

  async function remove(agent: unknown, caller: { did: string; handle?: string }, input: { task?: unknown }) {
    const o = await deps.open(agent, caller)
    await taskOf(o, input.task)
    await o.write((space) => an.deleteTask(o.owner, space, input.task as string))
    deps.changed?.(o.name)
    deps.log(`annotate: ${caller.handle ?? caller.did} deleted task ${input.task} of ${o.name}`)
    return { deleted: input.task as string }
  }

  return { list, create, item, answer, exportTasks, remove }
}

export type AnnotateService = ReturnType<typeof annotateService>
