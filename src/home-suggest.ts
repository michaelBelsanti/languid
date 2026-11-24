// Home's three suggestions: what the owner might ask their agent next, written once a day per agent by the house model from
// the agent's memory and recent thread titles, billed to the owner's credit like auto-titling (src/auto-title.ts). Exactly
// one is a Machine (background work on a schedule). They're derived and kept in memory only, so a restart just writes them
// again; when the call can't be made, Home shows static ones.

import type { Models } from '@earendil-works/pi-ai'
import { TITLE_MODEL } from './auto-title.ts'

export interface Suggestion {
  /** One line, in the owner's words to the agent. */
  text: string
  /** A muted line under it. */
  sub: string
  /** Set up as a Machine instead of asked in a thread: its name, goal and schedule. */
  machine?: { name: string; goal: string; every: 'hour' | 'day' | 'week'; hour?: number; weekday?: number }
}

const MAX_TEXT = 100
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t
}

/** The static ones: picking up the latest thread, a morning Machine, and telling the agent about a project. Starters with no threads. */
export function staticSuggestions(o: { name: string; latest?: { name: string; ago: string } }): Suggestion[] {
  const machine: Suggestion = {
    text: 'Every morning, tell me what you did overnight',
    sub: 'Set up as a Machine',
    machine: { name: 'Morning note', goal: 'Write me a short note on what you did since yesterday morning: threads, Machine runs and anything waiting on me.', every: 'day', hour: 8 },
  }
  if (!o.latest)
    return [
      { text: 'What can you help me with?', sub: `A good first question for ${o.name}` },
      machine,
      { text: 'Here’s a project I’m working on…', sub: `Tell ${o.name} what you’re up to` },
    ]
  return [
    { text: `Pick up “${clip(o.latest.name, 60)}”`, sub: `From ${o.latest.ago}` },
    machine,
    { text: 'Here’s a project I’m working on…', sub: `Tell ${o.name} what you’re up to` },
  ]
}

/** Three suggestions with exactly one Machine, filled from `fallback` where the model's are missing or malformed. */
export function settle(written: Suggestion[] | undefined, fallback: Suggestion[]): Suggestion[] {
  const ok = (written ?? []).filter((s) => s.text)
  const machine = ok.find((s) => s.machine) ?? fallback.find((s) => s.machine)!
  const plain = [...ok.filter((s) => !s.machine), ...fallback.filter((s) => !s.machine)].slice(0, 2)
  return [plain[0], machine, plain[1]].filter(Boolean) as Suggestion[]
}

/** The model's answer as suggestions, or undefined when it isn't usable. */
export function parseSuggestions(raw: string): Suggestion[] | undefined {
  const json = /\[[\s\S]*\]/.exec(raw.replace(/<think>[\s\S]*?<\/think>/gi, ''))?.[0]
  if (!json) return undefined
  let list: unknown
  try {
    list = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(list)) return undefined
  const out: Suggestion[] = []
  for (const x of list.slice(0, 5)) {
    if (!x || typeof x !== 'object' || typeof (x as any).text !== 'string') continue
    const s = x as any
    const text = clip(s.text, MAX_TEXT)
    if (!text) continue
    const m = s.machine
    if (m && typeof m === 'object' && typeof m.goal === 'string' && m.goal.trim()) {
      const every = m.every === 'hour' || m.every === 'week' ? m.every : 'day'
      const hour = Number.isInteger(m.hour) && m.hour >= 0 && m.hour <= 23 ? m.hour : 9
      const weekday = Number.isInteger(m.weekday) && m.weekday >= 0 && m.weekday <= 6 ? m.weekday : 1
      out.push({
        text,
        sub: 'Set up as a Machine',
        machine: { name: clip(typeof m.name === 'string' && m.name.trim() ? m.name : text, 60), goal: clip(m.goal, 2000), every, ...(every === 'hour' ? {} : { hour }), ...(every === 'week' ? { weekday } : {}) },
      })
    } else out.push({ text, sub: clip(typeof s.sub === 'string' ? s.sub : '', 50) })
  }
  return out.length ? out : undefined
}

const SYSTEM =
  'You suggest what someone might ask their AI agent to do next. Reply with only a JSON array of 3 objects. ' +
  'Each has "text": one short line in the person’s own voice, addressed to the agent (under 90 characters), and "sub": a muted hint under it (under 40 characters), such as where the idea came from. ' +
  'Exactly one of the three also has "machine": recurring background work, as {"name": a 2-4 word name, "goal": what to do each run, in the second person, "every": "hour", "day" or "week", "hour": 0-23, "weekday": 0-6 (0 is Sunday, for "week")}; its "text" says the schedule, like "Every Monday at 9, …". ' +
  'Base them on what the agent remembers and the recent threads; be specific, never generic. No markdown, no emoji.'

/** Three suggestions from the agent's memory and recent thread titles, or undefined when there's no model, no credit, or the call fails. Never throws. */
export async function writeSuggestions(models: Models, o: { agent: string; memory: string; titles: string[] }, timeoutMs = 25_000): Promise<Suggestion[] | undefined> {
  if (!o.memory.trim() && !o.titles.length) return undefined
  try {
    const slash = TITLE_MODEL.indexOf('/')
    const model = models.getModel(TITLE_MODEL.slice(0, slash) as any, TITLE_MODEL.slice(slash + 1))
    if (!model) return undefined
    if (!(await models.getAuth(model.provider as any).catch(() => undefined))) return undefined
    const prompt =
      `The agent is called ${o.agent}.\n\nWhat the agent remembers:\n${o.memory.slice(0, 4000) || '(nothing yet)'}\n\n` +
      `Recent threads, newest first:\n${o.titles.slice(0, 12).map((t) => `- ${t}`).join('\n') || '(none yet)'}`
    const res = await models
      .streamSimple(model, { systemPrompt: SYSTEM, messages: [{ role: 'user', content: prompt, timestamp: Date.now() }] } as any, { maxTokens: 600, reasoning: 'off', signal: AbortSignal.timeout(timeoutMs) } as any)
      .result()
    if (res.stopReason === 'error' || res.stopReason === 'aborted') return undefined
    return parseSuggestions(res.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join(''))
  } catch {
    return undefined
  }
}
