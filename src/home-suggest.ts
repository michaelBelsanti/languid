// Home's three suggestions: what the owner might ask their agent next, written once a day per agent by the house model from
// the agent's memory and recent thread titles, billed to the owner's credit like auto-titling (src/auto-title.ts). Exactly
// one is a Machine (background work on a schedule). They're derived and kept in memory only, so a restart just writes them
// again; when the call can't be made, Home shows static ones.

import type { Models } from '@earendil-works/pi-ai'
import { TITLE_MODEL } from './auto-title.ts'
import type { AboutGoal } from './records.ts'

export interface Suggestion {
  /** One line, in the owner's words to the agent: "I" is the owner, "you" the agent. */
  text: string
  /** A muted line under it. */
  sub: string
  /** Opens this thread (its rkey) instead of filling the box: picking up where the owner left off. */
  thread?: string
  /** Set up as a Machine instead of asked in a thread: its name, goal and schedule. */
  machine?: { name: string; goal: string; every: 'hour' | 'day' | 'week'; hour?: number; weekday?: number }
}

const MAX_TEXT = 100
/** A suggestion that talks about the owner instead of as them ("your owner's timeline"): Home shows a static one instead. */
const WRONG_VOICE = /\byour (owner|human)\b/i
const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t
}

/** The Machine Home suggests first, by what they want help with (Getting to know you). */
export const GOAL_MACHINES: Record<AboutGoal, Suggestion> = {
  job: {
    text: 'Every weekday morning, brief me on my day',
    sub: 'Set up as a routine',
    machine: { name: 'Morning brief', goal: 'Write me a short brief for the workday ahead: what I asked you to keep track of, what’s due, and anything waiting on me. Keep it to a few lines.', every: 'day', hour: 8 },
  },
  biz: {
    text: 'Every Monday at 9, check in on how my project is going',
    sub: 'Set up as a routine',
    machine: { name: 'Weekly progress check', goal: 'Look back at the past week of my project with me: what moved, what’s stuck, and the one next step that matters most. Ask me what changed if you don’t know.', every: 'week', hour: 9, weekday: 1 },
  },
  home: {
    text: 'Every Sunday evening, plan the week ahead with me',
    sub: 'Set up as a routine',
    machine: { name: 'Week ahead', goal: 'Help me plan the week ahead: what’s coming up, errands, bills and anything I asked you to remember. Keep it short and practical.', every: 'week', hour: 18, weekday: 0 },
  },
  learn: {
    text: 'Every evening, give me something short to practice',
    sub: 'Set up as a routine',
    machine: { name: 'Daily practice', goal: 'Give me one short practice exercise for what I’m learning, a little harder than last time, and tell me how yesterday’s went if I answered.', every: 'day', hour: 19 },
  },
  look: {
    text: 'Every morning, tell me what you did overnight',
    sub: 'Set up as a routine',
    machine: { name: 'Overnight report', goal: 'Write me a short note on what you did since yesterday morning: threads, routines and anything waiting on me.', every: 'day', hour: 8 },
  },
}

/** A first idea for each goal, when there's no thread to pick up yet. */
const GOAL_STARTERS: Record<AboutGoal, Suggestion> = {
  job: { text: 'Here’s what I’m working on this week…', sub: 'Start with your week' },
  biz: { text: 'Here’s my project and where it’s at…', sub: 'Start with your project' },
  home: { text: 'Help me plan this week', sub: 'Errands, money, family' },
  learn: { text: 'Make me a short study plan', sub: 'For what you’re learning' },
  look: { text: 'What can you do that I might not expect?', sub: 'A quick tour' },
}

/**
 * The static ones: picking up the latest thread (or a starter for what they want help with), a Machine for their goal,
 * and telling the agent about a project. Starters with no threads. An empty `name` is the owner's own unnamed account.
 */
export function staticSuggestions(o: { name: string; latest?: { rkey: string; name: string; ago: string }; goal?: AboutGoal }): Suggestion[] {
  const machine: Suggestion = GOAL_MACHINES[o.goal ?? 'look']
  const project: Suggestion = { text: 'Here’s a project I’m working on…', sub: o.name ? `Tell ${o.name} what you’re up to` : 'Start with your project' }
  const first: Suggestion = { text: 'What can you help me with?', sub: o.name ? `A good first question for ${o.name}` : 'A good first question' }
  if (!o.latest) return [o.goal ? GOAL_STARTERS[o.goal] : first, machine, o.goal ? first : project]
  return [{ text: `Pick up “${clip(o.latest.name, 60)}”`, sub: `From ${o.latest.ago}`, thread: o.latest.rkey }, machine, o.goal ? GOAL_STARTERS[o.goal] : project]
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
    if (!text || WRONG_VOICE.test(text)) continue
    const m = s.machine
    if (m && typeof m === 'object' && typeof m.goal === 'string' && m.goal.trim()) {
      if (WRONG_VOICE.test(m.goal)) continue
      const every = m.every === 'hour' || m.every === 'week' ? m.every : 'day'
      const hour = Number.isInteger(m.hour) && m.hour >= 0 && m.hour <= 23 ? m.hour : 9
      const weekday = Number.isInteger(m.weekday) && m.weekday >= 0 && m.weekday <= 6 ? m.weekday : 1
      out.push({
        text,
        sub: 'Set up as a routine',
        machine: { name: clip(typeof m.name === 'string' && m.name.trim() ? m.name : text, 60), goal: clip(m.goal, 2000), every, ...(every === 'hour' ? {} : { hour }), ...(every === 'week' ? { weekday } : {}) },
      })
    } else out.push({ text, sub: clip(typeof s.sub === 'string' ? s.sub : '', 50) })
  }
  return out.length ? out : undefined
}

const SYSTEM =
  'You suggest what someone might ask their AI agent to do next. Reply with only a JSON array of 3 objects. ' +
  'Each has "text": one short line the person sends to the agent (under 90 characters), and "sub": a muted hint under it (under 40 characters), such as where the idea came from. ' +
  'Exactly one of the three also has "machine": recurring background work, as {"name": a 2-4 word name, "goal": the message the agent gets each run, "every": "hour", "day" or "week", "hour": 0-23, "weekday": 0-6 (0 is Sunday, for "week")}; its "text" says the schedule, like "Every Monday at 9, …". ' +
  'Write every "text" and "goal" as the person speaking to their agent: "I", "me" and "my" are the person, "you" is the agent. ' +
  'Right: "Add the alphaXiv MCP server and test it with a real paper search", "Scan my Bluesky timeline and send me the three best posts". ' +
  'Wrong: "Attach the alphaXiv MCP server to me", "Scan your owner’s timeline". Never write "your owner" or "your principal", or refer to the person in the third person. ' +
  'Base them on what the agent remembers and the recent threads; be specific, never generic. No markdown, no emoji.'

/** Three suggestions from the agent's memory and recent thread titles, or undefined when there's no model, no credit, or the call fails. Never throws. */
export async function writeSuggestions(models: Models, o: { agent: string; memory: string; titles: string[]; owner?: string }, timeoutMs = 25_000): Promise<Suggestion[] | undefined> {
  if (!o.memory.trim() && !o.titles.length && !o.owner) return undefined
  try {
    const slash = TITLE_MODEL.indexOf('/')
    const model = models.getModel(TITLE_MODEL.slice(0, slash) as any, TITLE_MODEL.slice(slash + 1))
    if (!model) return undefined
    const auth = await models.getAuth(model.provider as any).catch((e) => {
      console.warn(`home-suggest: getAuth(${model.provider}) failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (!auth) return undefined
    const prompt =
      `The agent is called ${o.agent}.\n\n${o.owner ? `What the owner told Languid about themselves (match their goal, and their technical level in the wording):\n${o.owner}\n\n` : ''}What the agent remembers:\n${o.memory.slice(0, 4000) || '(nothing yet)'}\n\n` +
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
