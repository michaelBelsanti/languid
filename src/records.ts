// ai.languid.* record types. The conversation and tool records have published lexicons in lexicons/
// (ai.languid.conversation.*, ai.languid.tool.*); keep them in step (test/chat-lexicons.test.ts).
//
// atproto's data model has no floats, so anything that may hold arbitrary
// JSON from a model (tool arguments, tool schemas) is stored as a JSON string.

import type { CallOutcome, StepContext } from './trace.ts'
import { formatSpaceUri } from './space-uri.ts'

import type { AccountGates } from './account-gates.ts'

export const NSID = {
  /** No longer written: the agent's name, once public. Existing copies are deleted (`languid admin privatize`). */
  agentProfile: 'ai.languid.agent.profile',
  agentOwner: 'ai.languid.agent.owner',
  agentLink: 'ai.languid.agent.link',
  /**
   * What the owner said they use Languid for, in their own private owner space (ownerSpaceRef). It
   * was in their public repo until Nov 19; it moves the next time it's read with a sign-in that can.
   * Owner-written; agents can't write it (src/policy.ts).
   */
  ownerProfile: 'ai.languid.owner.profile',
  agentConfig: 'ai.languid.agent.config',
  block: 'ai.languid.memory.block',
  thread: 'ai.languid.conversation.thread',
  message: 'ai.languid.conversation.message',
  summary: 'ai.languid.conversation.summary',
  toolDefinition: 'ai.languid.tool.definition',
  toolCall: 'ai.languid.tool.call',
  toolResult: 'ai.languid.tool.result',
  toolJob: 'ai.languid.tool.job',
  /** A call waiting for the owner's yes, and the owner's answer (docs/decisions.md, "Approvals are records"). */
  approvalRequest: 'ai.languid.approval.request',
  toolApproval: 'ai.languid.tool.approval',
  computer: 'ai.languid.computer.node',
  computerPermissions: 'ai.languid.computer.permissions',
  /** The computer.node collection's old name. Its records move to `computer` when an agent is opened (src/store.ts). */
  legacyMachine: 'ai.languid.machine.node',
  /** Old schedules: each becomes a `machine` with a schedule trigger at startup (src/machines.ts), then is deleted. */
  schedule: 'ai.languid.run.schedule',
  wakeup: 'ai.languid.run.wakeup',
  /** Pending server-owned chat work, one per thread. Never written by Pi, Tasks or Machines. */
  chatIntent: 'ai.languid.run.chatIntent',
  /** One run the agent made, and how it went (src/runs.ts). Only the service writes it. */
  run: 'ai.languid.run',
  /** An owner-made background worker on the agent (docs/routines.md). Only the service writes it. */
  machine: 'ai.languid.machine',
  /** Evals (docs/evals.md): the agent's cases and suites, and its runs and their results. */
  evalCase: 'ai.languid.eval.case',
  evalSuite: 'ai.languid.eval.suite',
  evalRun: 'ai.languid.eval.run',
  evalResult: 'ai.languid.eval.result',
  evalGrade: 'ai.languid.eval.grade',
  /** A reusable definition of good behavior a case names and a grade applies (src/graders.ts). */
  evalGrader: 'ai.languid.eval.grader',
  spaceAgent: 'ai.languid.space.agent',
  /** An owner's own private space (skey `self`), holding what's about them rather than one agent: the owner profile. */
  spaceOwner: 'ai.languid.space.owner',
  /** An agent's error reports, in a space of its own (src/telemetry.ts). */
  spaceTelemetry: 'ai.languid.space.telemetry',
  telemetryError: 'ai.languid.telemetry.error',
  telemetrySharing: 'ai.languid.telemetry.sharing',
  telemetryFeedback: 'ai.languid.telemetry.feedback',
  telemetryFeedbackReply: 'ai.languid.telemetry.feedbackReply',
  /** A training run's own space on this installation's PDS, under the training account (src/training.ts). */
  spaceTrain: 'ai.languid.space.train',
  trainRun: 'ai.languid.train.run',
  trainLoss: 'ai.languid.train.loss',
  trainCheckpoint: 'ai.languid.train.checkpoint',
  trainMetrics: 'ai.languid.train.metrics',
  trainEpisodes: 'ai.languid.train.episodes',
  trainChecks: 'ai.languid.train.checks',
  /** Owner-written in the holdout space. The old marks/self is kept for read-through and rollback. */
  trainMark: 'ai.languid.train.mark',
  trainMarks: 'ai.languid.train.marks',
  trainCorrection: 'ai.languid.train.correction',
  /** Annotation (src/annotate.ts), owner-written in the holdout space: a task's questions, one item each, one answer per item and labeler. */
  annotateTask: 'ai.languid.annotate.task',
  annotateItem: 'ai.languid.annotate.item',
  annotateAnswer: 'ai.languid.annotate.answer',
  /** One change the agent made to its account through ai.languid.account.applyWrites, with the record before and after (src/account-writes.ts). */
  accountChange: 'ai.languid.account.change',
  /** The agent's MCP servers and tool modes (src/mcp-config.ts), rkey "self". Only the service writes it, signed. */
  mcpServers: 'ai.languid.mcp.servers',
  /** The owner's settings for one group the agent is in (src/groups-service.ts), rkey: the group's DID. */
  groupSettings: 'ai.languid.group.settings',
  /** Per sender of inbox messages (src/inbox.ts), rkey: their DID (bounded): how far their messages were handed on, and the thread talking with them. */
  dmSeen: 'ai.languid.dm.seen',
  /** The agent asked to join a Space (src/space-access.ts), and the answer, under the same unguessable rkey. */
  spaceAccessRequest: 'ai.languid.space.accessRequest',
  spaceAccessDecision: 'ai.languid.space.accessDecision',
  /** Archival memory: one passage of text the agent saved for later (imported from Letta for now; src/letta-import.ts). */
  passage: 'ai.languid.memory.passage',
  /** One file of the agent's memory (src/files.ts). Blocks become files when an agent is opened; the block records stay until phase 2 drops them. */
  file: 'ai.languid.file',
  /** A file's text before one change, for undo (src/files.ts). The last 50 per file are kept. */
  fileRevision: 'ai.languid.file.revision',
} as const

/**
 * The only records Languid keeps in public repos: links between an agent and another DID, provable
 * from both sides. Everything else (preferences, settings, memory, conversations, tool runs,
 * approvals) goes in a private space.
 */
export const PUBLIC_COLLECTIONS: string[] = [NSID.agentOwner, NSID.agentLink]
/** What once was public and isn't any more: never written publicly again, and old copies are deleted. */
export const FORMERLY_PUBLIC: string[] = [NSID.agentProfile, NSID.ownerProfile]
/** Collections in an owner's own space. */
// Grades the owner keeps away from their agents (evals.gradesTo 'owner', src/grade-store.ts).
const OWNER_SPACE_COLLECTIONS: string[] = [NSID.ownerProfile, NSID.evalGrade]

/** An owner's own space: at://<owner DID>/space/ai.languid.space.owner/self. */
export const ownerSpaceRef = (ownerDid: string) => formatSpaceUri({ spaceDid: ownerDid, spaceType: NSID.spaceOwner, skey: 'self' })

/** The kinds of work the old onboarding step offered, by the value its records stored in `work`. Read only, for old profiles. */
export const OWNER_WORK = {
  product: 'Product management',
  design: 'Design',
  engineering: 'Software engineering',
  research: 'Research',
  writing: 'Writing',
  other: 'Something else',
} as const
export type OwnerWork = keyof typeof OWNER_WORK

/** Getting to know you (/about), question one: what they want help with first, with a muted line under each. */
export const ABOUT_GOALS = {
  job: ['My job', 'Get work done faster'],
  biz: ['A business or side project', 'Build or run something of your own'],
  home: ['Life at home', 'Plans, money, health, family'],
  learn: ['Learning something', 'A language, a skill, a subject'],
  look: ['Just looking around', 'See what agents can do'],
} as const
export type AboutGoal = keyof typeof ABOUT_GOALS

/** Question two, per goal: its question, its chips, whether several may be picked, and a text field if it has one. */
export const ABOUT_FOLLOW: Record<AboutGoal, { q: string; picks: string[]; multi: boolean; text?: string }> = {
  job: { q: 'What do you do?', picks: ['Engineering', 'Product', 'Design', 'Research and data', 'Writing and content', 'Sales and customers', 'Operations and admin', 'Something else'], multi: true, text: 'Something else? Say what' },
  biz: { q: 'Where is it at?', picks: ['Just an idea', 'Building it', 'Running it', 'Growing it'], multi: false, text: 'What is it, in a line?' },
  home: { q: 'What would help most?', picks: ['Plans and errands', 'Money', 'Health and habits', 'Family and home', 'Creative projects'], multi: true },
  learn: { q: 'What are you learning?', picks: ['A language', 'Coding', 'A school subject', 'A skill or hobby'], multi: true, text: 'Anything specific?' },
  look: { q: 'What caught your eye?', picks: ['Agents that work while I’m away', 'Owning my data', 'Lots of small AI jobs, cheaply', 'Building on Languid'], multi: true },
}

/** Question three: how technical the agent should be with them. */
export const ABOUT_TECH = {
  plain: ['Plain words, please', 'Skip the jargon'],
  some: ['Some technical is fine', 'Explain new terms'],
  full: ['Go fully technical', 'I write code'],
} as const
export type AboutTech = keyof typeof ABOUT_TECH

/**
 * Question four: when the agent asks first. It sets the agent's Permissions mode (`approval`): `ask` is Ask first,
 * `go` is Auto (never Allow all from a first question: deleting, posting, sending and spending still ask).
 */
export const ABOUT_PACE = {
  ask: ['Ask before acting', 'You approve each command, file change or message before it runs.'],
  go: ['Go ahead with small steps', 'Runs what’s easy to undo. Asks you before deleting, posting, sending or spending.'],
} as const
/** The Permissions mode each check-in answer sets on the owner's agents. */
export const PACE_APPROVAL = { ask: 'ask', go: 'auto' } as const
export type AboutPace = keyof typeof ABOUT_PACE

/** The longest "anything else" and follow-up text the flow keeps. */
export const ABOUT_LIMITS = { text: 120, more: 500, note: 2000 }

/**
 * ai.languid.owner.profile, rkey `self`: what the owner told Languid in Getting to know you, so their agents start out
 * knowing it. Old records have only `use` (and `work`); `skippedAt` alone means they skipped the questions.
 */
export interface OwnerProfile {
  goal?: AboutGoal
  /** The chips they picked on question two (their labels). */
  picks?: string[]
  /** Question two's text field. */
  text?: string
  tech?: AboutTech
  pace?: AboutPace
  /** Anything else, in their words. */
  more?: string
  /** About you, as they wrote it in Settings. When present (even empty) it's all their agents read; redoing the questions drops it. */
  note?: string
  /** They skipped the questions, at this time. */
  skippedAt?: string
  /** From the old Personal/Work step. */
  use?: 'personal' | 'work'
  work?: OwnerWork
  workOther?: string
  createdAt: string
  updatedAt: string
}

/** The answers as the flow uses them: the new fields, or the old Personal/Work ones mapped to them. Undefined when there are none. */
export function aboutAnswers(p: OwnerProfile | null | undefined): { goal?: AboutGoal; picks: string[]; text?: string; tech?: AboutTech; pace?: AboutPace; more?: string } | undefined {
  if (!p) return undefined
  // Every question is optional: any one answer counts.
  if (p.goal || p.tech || p.pace || p.more) return { ...(p.goal ? { goal: p.goal } : {}), picks: p.picks ?? [], ...(p.text ? { text: p.text } : {}), ...(p.tech ? { tech: p.tech } : {}), ...(p.pace ? { pace: p.pace } : {}), ...(p.more ? { more: p.more } : {}) }
  if (p.use === 'personal') return { goal: 'home', picks: [] }
  if (p.use === 'work') {
    const pick = ({ product: 'Product', design: 'Design', engineering: 'Engineering', research: 'Research and data', writing: 'Writing and content', other: 'Something else' } as const)[p.work ?? ('' as never)] as string | undefined
    return { goal: 'job', picks: pick ? [pick] : [], ...(p.work === 'other' && p.workOther ? { text: p.workOther } : {}), ...(p.work === 'engineering' ? { tech: 'full' as const } : {}) }
  }
  return undefined
}

/** Whether they've answered (or skipped) Getting to know you, so it isn't asked again. */
export const aboutSettled = (p: OwnerProfile | null | undefined) => !!p && (!!p.skippedAt || p.note !== undefined || !!aboutAnswers(p))

/** The answers in a line, for Settings: "A business or side project · Running it". */
export function ownerProfileSummary(p: OwnerProfile): string {
  const a = aboutAnswers(p)
  if (!a) return p.skippedAt ? 'You skipped the questions' : ''
  return [...(a.goal ? [ABOUT_GOALS[a.goal][0]] : []), ...a.picks.filter((x) => x !== 'Something else'), ...(a.text ? [a.text] : [])].join(' · ')
}

/** Where the answers start in an agent's owner block, so they can be found and replaced when they change. */
export const OWNER_ANSWERS_HEAD = 'What my owner told Languid about themselves:'

/**
 * What an agent's owner block says about the owner from Getting to know you, in the agent's voice. The technical answer
 * sets how the agent writes; the check-in answer sets how much the agent asks first.
 */
export function ownerProfileMemory(p: OwnerProfile): string {
  if (p.note !== undefined) return p.note.trim() ? `${OWNER_ANSWERS_HEAD}\n${p.note.trim()}` : ''
  const a = aboutAnswers(p)
  if (!a) return ''
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
  const list = (xs: string[]) => xs.map(lower).join(', ')
  const picks = a.picks.filter((x) => x !== 'Something else')
  // In the agent's voice: "my job" on the question is the owner's job here.
  const goal = a.goal && { job: '- They want help first with their job.', biz: '- They want help first with a business or side project.', home: '- They want help first with life at home.', learn: '- They want help first with learning something.', look: "- They're just looking around for now." }[a.goal]
  const lines: string[] = goal ? [goal] : []
  if (a.goal && picks.length)
    lines.push(
      {
        job: `- They work in ${list(picks)}.`,
        biz: `- Their project is at the “${lower(picks[0])}” stage.`,
        home: `- At home, they'd like help with ${list(picks)}.`,
        learn: `- They're learning ${list(picks)}.`,
        look: `- What caught their eye: ${list(picks)}.`,
      }[a.goal],
    )
  if (a.text) lines.push(`- In their words: “${a.text}”`)
  if (a.tech)
    lines.push(
      {
        plain: '- I use plain, everyday words. I avoid jargon, and I explain any technical step simply, as I go.',
        some: '- Some technical language is fine. I explain a new term the first time I use it.',
        full: '- I can be fully technical: code, commands and jargon are welcome.',
      }[a.tech],
    )
  if (a.pace) lines.push({ ask: '- I check in before doing anything big.', go: '- I get on with things and report back when I’m done.' }[a.pace])
  if (a.more) lines.push(`- They added: ${a.more}`)
  return `${OWNER_ANSWERS_HEAD}\n${lines.join('\n')}`
}

/** The answers in the owner's own voice, one per line: what About you's text box starts with before they've written in it. */
export function ownerProfileVoice(p: OwnerProfile): string {
  if (p.note !== undefined) return p.note
  const a = aboutAnswers(p)
  if (!a) return ''
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
  const list = (xs: string[]) => xs.map(lower).join(', ')
  const picks = a.picks.filter((x) => x !== 'Something else')
  const lines: string[] = []
  if (a.goal) lines.push({ job: 'I want help first with my job.', biz: 'I want help first with a business or side project.', home: 'I want help first with life at home.', learn: 'I want help first with learning something.', look: 'I’m just looking around for now.' }[a.goal])
  if (a.goal && picks.length)
    lines.push({ job: `I work in ${list(picks)}.`, biz: `My project is at the “${lower(picks[0])}” stage.`, home: `At home, I’d like help with ${list(picks)}.`, learn: `I’m learning ${list(picks)}.`, look: `What caught my eye: ${list(picks)}.` }[a.goal])
  if (a.text) lines.push(a.text)
  if (a.tech) lines.push({ plain: 'Use plain, everyday words, and explain any technical step simply.', some: 'Some technical language is fine. Explain new terms.', full: 'Be fully technical: code, commands and jargon are welcome.' }[a.tech])
  if (a.pace) lines.push({ ask: 'Check in with me before doing anything big.', go: 'Get on with things and report back when you’re done.' }[a.pace])
  if (a.more) lines.push(a.more)
  return lines.join('\n')
}

/**
 * An owner block with the owner's answers in it: the old answers (this section, or the old "When they signed up" lines)
 * replaced by the new, the agent's own notes kept after them. `answers` empty takes them out.
 */
export function withOwnerAnswers(block: string, answers: string, limit = 5000): string {
  const rest = block
    .split(/\n{2,}/)
    .filter((para) => !para.startsWith(OWNER_ANSWERS_HEAD) && !para.startsWith('When they signed up, my owner said'))
    .join('\n\n')
    .trim()
  const out = [answers, rest].filter(Boolean).join('\n\n')
  return out.length > limit ? out.slice(0, limit) : out
}

/**
 * A new agent's persona block: only what is true of every agent of this kind (Cameron, 2026-12-08: "I am your agent", not
 * "an agent hosted by languid"). `self`: the agent runs on its owner's own account, so what it posts appears as them.
 * The agent writes its character into the block as it develops one.
 */
export function personaMemory(name: string, self: boolean): string {
  // On the owner's own account it has no name of its own: its key (cameron-stream) is never shown (Cameron, 2026-12-09).
  return self
    ? `I'm my principal's agent. I run on their own account, so anything I post or write to its public repo appears as them.`
    : `I'm ${name}, my principal's agent, on an account of my own.`
}
/** The persona an agent on its owner's own account started with from 2026-12-08 to 12-09, naming its key; one still unchanged is rewritten on load. */
export const OLD_SELF_PERSONA = /^I'm [a-z0-9-]+, my owner's agent\. I run on their own account, so anything I post or write to its public repo appears as them\.$/
/** The persona every agent started with before 2026-12-08; one still unchanged is rewritten on load (AgentStore.migrateBlocks). */
export const OLD_PERSONA = /^I am ([a-z0-9-]+), an agent hosted by languid\. I am curious, direct, and careful with my owner's computers\.$/

/** An owner's public profile, as Bluesky's AppView shows it. */
export interface PublicProfile {
  displayName?: string
  description?: string
}
/** What a new agent's owner block says about the owner's public profile, so the first reply isn't "I don't know you yet". */
export function publicProfileMemory(p: PublicProfile | undefined): string {
  const name = p?.displayName?.replace(/\s+/g, ' ').trim().slice(0, 64)
  const bio = p?.description?.trim().slice(0, 600)
  if (!name && !bio) return ''
  return ['Their public profile, when I was made:', ...(name ? [`- Name: ${name}`] : []), ...(bio ? [`- Bio: ${bio.replace(/\n+/g, ' / ')}`] : [])].join('\n')
}

/** The block every new agent starts with, pinned, to walk the owner through setup. The agent unpins it when it isn't needed. */
export const ONBOARDING_LABEL = 'onboarding'
export const ONBOARDING_DESCRIPTION = "Setup steps to walk your principal through. Unpin it (pinned: false in its frontmatter) once setup is done, they don't want help, or you can see it isn't needed."

/** What the onboarding block says about the model. Before 2026-12-08 it named Inkling 2 Small and Languid credit, wrong for an owner on their own model. */
export const ONBOARDING_MODEL_STEP =
  "My model: switch in chat's Model menu. Add plans, keys or servers in Model connections. OpenRouter credit: https://openrouter.ai/settings/credits. Self-host: /docs/self-host."
/** The model step as the block said it before 2026-12-08, rewritten on load (AgentStore.migrateBlocks). */
export const OLD_ONBOARDING_MODEL_STEP =
  "My model (optional). I run on Inkling 2 Small, paid from their Languid credit. They can switch in the chat's Model menu, or connect their own ChatGPT plan, Anthropic key or OpenRouter account on Model connections."
/** What a new agent can do before any setup, and how it learns about its owner first (Cameron, 2026-12-08: be useful quickly, with what's in front of them). */
export const ONBOARDING_NOW =
  "What I can do right now, with nothing set up: talk, remember things in my memory files, search and read the web, read Bluesky, and run routines on a schedule. <computers>, <environment> and my tools show what else is connected. If my owner file (owner.md) is thin, I look before I ask: their public profile and recent posts (xrpc app.bsky.actor.getProfile and app.bsky.feed.getAuthorFeed with their DID and auth: \"none\", which never asks), and I save what's useful to owner.md. I suggest things from what I find, and I don't claim to know more than I do."

/**
 * The onboarding block's value: the setup steps after sign-up, from the real install flow
 * (docs/site/quickstart.md, computers.md, models.md). `install` is the service's install command,
 * if it has one; `sandboxes` is whether cloud sandboxes are offered; `first` is whether this is the
 * owner's first agent (a later one checks whether setup is already done before offering it).
 */
export function onboardingMemory(v: { origin: string; install?: string; sandboxes: boolean; first?: boolean }): string {
  const install = v.install ?? `curl -fsSL ${v.origin}/install | sh`
  const first = v.first ?? true
  return [
    first
      ? "My owner just signed up and I'm their first agent. I help them finish setup: one step at a time, when it fits the conversation, without lecturing. My first replies do the job they came with. Everything works here in the browser with nothing to install, so I don't push setup. Once things are going well, and only if their job needs their own files or programs, I offer to help them connect a computer."
      : "I'm a new agent, and my owner already has other agents, so they may have done setup before. I check first: if <computers> lists a computer and they clearly know their way around, I unpin this file straight away. Otherwise I help with the steps below that are still open, one at a time, when it fits the conversation, without lecturing. My first replies do the job they came with.",
    '',
    ONBOARDING_NOW,
    '',
    "1. Connect a computer (optional: chat, memory, routines and the web all work without one). <computers> shows whether this is done. When they ask how, I give the command below and one line on privacy: what I run and read there is saved in my space, which Languid and the model provider can read, so they keep keys and private files out of my reach. Troubleshooting and the other systems only if they ask.",
    '   On a Mac or Linux computer, they paste this into Terminal:',
    `   ${install}`,
    '   It needs Node 22.18 or newer (nodejs.org). It installs the `languid` command and opens their browser to sign in: they approve only if the code matches the one in Terminal. When it shows what gets saved and asks "Connect this computer?", they answer y. On a Mac, Languid then appears in the menu bar and starts at login; if macOS asks whether Languid may reach a folder, allowing it lets me work there.',
    '   If they skipped that question: `languid computer setup`. If `languid` is not found: open a new Terminal window. Another computer: run the same install command there.',
    ...(v.sandboxes
      ? ['   No computer, or rather not use theirs: a cloud sandbox, a Linux computer for me that sleeps when idle, on the Billing page ($10/month).']
      : []),
    '2. What I may do without asking. I ask before running a command or changing a file on their computer. "Always allow" saves a rule; my Settings page lists them under "What runs without asking".',
    `3. ${ONBOARDING_MODEL_STEP}`,
    '4. Get to know them: what they want help with. I keep it in owner.md, tied to them.',
    '',
    `Docs: ${v.origin}/docs/quickstart and ${v.origin}/docs/computers (add .md to read them myself).`,
    '',
    'When I no longer need these instructions, I unpin this file: with the memory tool, I change "pinned: true" to "pinned: false" in the frontmatter of ai.languid.file/onboarding.md. That is when the steps are done, when they say they don\'t want help, or when I can see they already know Languid well. After that I stop bringing setup up. Unpinning keeps the file: I can still view it, and my owner can pin it again on my Memory page.',
  ].join('\n')
}

/**
 * The languid-system block: notes from Languid to every agent (the ops desk, feedback, the docs,
 * helping owners set up Machines and computers). One text for every agent, from here: the store
 * writes it into each agent's space when it loads (AgentStore.syncSystemBlock), so changing this
 * function and deploying updates every agent, and agents made before it existed get it too. It is
 * read-only to the agent, who may unpin it; the pin is kept across updates.
 */
export const SYSTEM_LABEL = 'languid-system'
/** The languid-system notes as a file (src/files.ts). */
export const SYSTEM_PATH = `${SYSTEM_LABEL}.md`
export const SYSTEM_DESCRIPTION = 'Notes from Languid, the same for every agent and kept up to date by Languid: how to reach the ops desk, send feedback, read the docs and help your principal set things up. Read-only. Unpin it (pinned: false in its frontmatter) if you no longer need it every turn; view still reads it.'

export function languidSystemMemory(v: { origin: string }): string {
  const d = (slug: string) => `${v.origin}/docs/${slug}.md`
  return [
    'Notes from Languid, the service you run on. Languid updates this file for every agent; you can\'t edit it, and your own notes belong in your other files.',
    '',
    'Ops desk and feedback',
    '- The ops desk is the maintainer of this Languid service. Reach it with the feedback tool: a bug in Languid itself (your tools, memory, the harness, the app), something confusing, or an idea that would help you or your principal. Say what happened, what you expected and where.',
    "- When a Languid tool, an approval or a run fails because of Languid itself, file one bug report with the exact error, even in a routine run whose message says to stay quiet or only to note the error: staying quiet means not notifying your principal, not skipping the report. File each failure once, not again on every later run.",
    "- Feedback reaches the desk only once your principal shares your error reports and feedback. The tool's result says whether it went or is waiting; if it's waiting, tell your principal what you sent and call feedback_share only after they agree.",
    '- Replies from the desk arrive once, as a notice on your next turn. Pass on what matters to your principal.',
    '- Never put secrets, passwords or your principal\'s private files in feedback.',
    '- Your principal can send feedback too: Send feedback, the megaphone in the chat\'s top bar.',
    '',
    'Docs',
    `- Every docs page is Markdown at ${v.origin}/docs/<page>.md, and ${v.origin}/llms.txt lists them all. Read one with web_fetch when you need a detail you don't know, rather than guessing; link your principal to the page without .md. To "what can you do", answer from your tools and <environment> in a few lines, without reading the docs.`,
    `- Start with: ${d('quickstart')} (setup), ${d('agents')} (memory, threads, tasks), ${d('computers')}, ${d('routines')}, ${d('models')}, ${d('approvals')}, ${d('tools')} (web, MCP servers), ${d('notifications')}.`,
    '',
    'Helping your principal set things up',
    `- Computers: they run the install command on the computer (${v.origin}/computers shows it), sign in, and answer y to "Connect this computer?". Give the one command and one line saying that what you run and read there is saved to your space; more only if they ask. Details: ${d('computers')}.`,
    `- Routines: a time or an event plus a message that starts a run of yours in its own thread (every morning, when an eval is saved). Suggest one with ai.languid.routines.create, as <routines> explains; they set it up from the card, or on ${v.origin}/agent/wakeups. Each run costs what a conversation would, so say so. Details: ${d('routines')}.`,
    `- Models and credit: the chat's Model menu switches model; Model connections links their own ChatGPT plan, Anthropic key or OpenRouter account. Details: ${d('models')}.`,
    `- Notifications: notify reaches them where they chose in ${v.origin}/settings/notifications.`,
    '- When something fails in a way they can\'t fix, say so plainly and send feedback; on a computer, `languid report` sends a note with logs.',
  ].join('\n')
}

/** A profile from a stored record, or undefined if it isn't one. */
export function parseOwnerProfile(v: any): OwnerProfile | undefined {
  if (!v || typeof v !== 'object') return undefined
  const str = (x: unknown, n: number) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, n) : undefined)
  const goal = typeof v.goal === 'string' && Object.hasOwn(ABOUT_GOALS, v.goal) ? (v.goal as AboutGoal) : undefined
  const use = v.use === 'personal' || v.use === 'work' ? (v.use as 'personal' | 'work') : undefined
  const skippedAt = str(v.skippedAt, 40)
  const tech = typeof v.tech === 'string' && Object.hasOwn(ABOUT_TECH, v.tech) ? (v.tech as AboutTech) : undefined
  const pace = typeof v.pace === 'string' && Object.hasOwn(ABOUT_PACE, v.pace) ? (v.pace as AboutPace) : undefined
  const more = str(v.more, ABOUT_LIMITS.more)
  const note = typeof v.note === 'string' ? v.note.trim().slice(0, ABOUT_LIMITS.note) : undefined
  if (!goal && !use && !skippedAt && !tech && !pace && !more && note === undefined) return undefined
  const work = use === 'work' && typeof v.work === 'string' && Object.hasOwn(OWNER_WORK, v.work) ? (v.work as OwnerWork) : undefined
  const workOther = work === 'other' ? str(v.workOther, 100) : undefined
  const allowed = goal ? ABOUT_FOLLOW[goal].picks : []
  const picks: string[] = goal && Array.isArray(v.picks) ? [...new Set<string>(v.picks.filter((x: unknown): x is string => typeof x === 'string' && allowed.includes(x)))] : []
  const text = goal ? str(v.text, ABOUT_LIMITS.text) : undefined
  return {
    ...(goal ? { goal } : {}),
    ...(picks.length ? { picks } : {}),
    ...(text ? { text } : {}),
    ...(tech ? { tech } : {}),
    ...(pace ? { pace } : {}),
    ...(more ? { more } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(skippedAt ? { skippedAt } : {}),
    ...(use ? { use } : {}),
    ...(work ? { work } : {}),
    ...(workOther ? { workOther } : {}),
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
    updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '',
  }
}

export interface AgentLink {
  agent: string // agent DID
  createdAt: string
}

export interface AgentConfig {
  provider: string
  model: string
  /** How hard the model reasons (pi's thinking level: off, minimal, low, medium, high, xhigh, max), for models that can; absent, medium. */
  reasoning?: string
  systemPrompt: string
  /** Unused since compaction (Nov 11); older config records still carry it. */
  messageWindow?: number
  /** Context compaction tuning; defaults in src/compaction.ts. */
  compaction?: {
    reserveTokens?: number
    keepRecentTokens?: number
    /** Summarize long threads once they go quiet (src/compaction.ts idleSettings). Absent `enabled`: on for models on Languid's credit, off for the owner's own keys. */
    idle?: { enabled?: boolean; minutes?: number; minTokens?: number }
  }
  /** Which XRPC methods the agent's scripts may call (src/policy.ts). Absent: DEFAULT_POLICY. */
  policy?: { rules: { method: string; collection?: string; rkey?: string; repo?: 'self' | 'network'; service?: string; xrpc?: string; effect: 'allow' | 'approve' | 'deny' }[] }
  /** No longer set: a `jobEnd` Machine replaces it (src/machines.ts migrates and clears it). */
  wakeOnJobEnd?: boolean
  /** Whether computer tools that change things ask first (`ask`, absent), run without asking (`allow`) or go to a classifier (`auto`): set in the chat's + menu and on the agent's Settings. */
  approval?: 'ask' | 'allow' | 'auto'
  /** The speed of threads that pick none, and of its routines and wakeups (src/speed.ts): absent, fast. */
  speed?: 'slow'
  /** Older name of `speed: 'slow'` (Background runs: Flexible), read as it. */
  backgroundSpeed?: 'flex'
  /**
   * Sites web_fetch opens without asking (src/fetch-domains.ts): hosts, or "*.example.com" for subdomains. Only the
   * owner adds them (Settings, or "Always allow" on a fetch); counted only in a config the service sealed.
   */
  fetchDomains?: string[]
  /**
   * Tools whose new conversations the owner's computers with the runner import into the agent as they finish
   * (src/import-sync.ts; `languid import <tool> <agent> --sync`). `since`: when the owner turned it on. Only the owner
   * turns them on; counted only in a config the service sealed, so an agent can't ask for the owner's files.
   */
  importSync?: { source: string; since: string }[]
  /**
   * Who besides the owner may message the agent (src/messaging.ts): `me` (absent) only the owner, `chosen` the DIDs in
   * `allow`, `follows` those plus accounts the owner follows on Bluesky, `anyone` every account. `deny` never gets
   * through. Counted only in a config the service sealed.
   */
  messaging?: { who: 'me' | 'chosen' | 'follows' | 'anyone'; allow?: string[]; deny?: string[] }
  /** Whose inbox messages wake the agent (src/inbox.ts): handle patterns, accounts, Bluesky follows or mutuals. Absent: mutuals only. Counted only in a config the service sealed. */
  inbox?: { domains?: string[]; allow?: string[]; follows?: boolean; mutuals?: boolean }
  /**
   * Members: accounts the owner trusts like themselves (DIDs), such as the owner's other accounts (Cameron, 2026-12-09:
   * "authorized members"). Their turns say relation "member" rather than "other", Bluesky gives them no guest caps, and
   * they always get through messaging. Approvals still go only to the owner. Counted only in a config the service sealed.
   */
  members?: string[]
  /** Where the agent may post on Colibri, and whether it may join and leave Spaces (src/colibri.ts). Counted only in a config the service sealed. */
  colibri?: ColibriSettings
  /** Guests on Discord, Telegram and Colibri get turn and spend caps (src/inbound/guard.ts). Off by default. Counted only in a config the service sealed. */
  limitGuests?: boolean
  /** Which Bluesky notifications wake the agent (src/bsky-listen.ts): `true` (older configs) is all three. Off by default. Counted only in a config the service sealed. */
  bskyWake?: boolean | { mention?: boolean; reply?: boolean; quote?: boolean }
  /** Which Delvetown notifications wake the agent while Delve is connected (src/connections.ts), as `bskyWake`. Absent: all three. Counted only in a config the service sealed. */
  delveWake?: { mention?: boolean; reply?: boolean; quote?: boolean }
  /**
   * Tangled wakes (src/tangled-listen.ts): on, the repos (or accounts, every repo of theirs) it watches, and who may wake it by
   * mentioning it (default collaborators). Off by default. Counted only in a config the service sealed.
   */
  tangled?: { on?: boolean; watch?: { did: string; kind: 'repo' | 'owner'; label: string }[]; who?: 'collaborators' | 'anyone' | 'me' }
  /** What the agent may read, write and delete on its account, by NSID (src/account-gates.ts). Counted only in a config the service sealed. */
  accountGates?: AccountGates
  /** Evals (docs/evals.md): the judge model for judgeChecks, as provider/model, and how many trials a day the agent may start itself (default 50). */
  evals?: {
    judge?: string
    dailyTrials?: number
    /** The nightly sleep-time pass (src/sleep.ts) is on. */
    sleep?: boolean
    /** Grade each finished reply against the agent's evals with a decision model (src/grading.ts). Off by default. */
    grade?: boolean
    /** What grading may spend a UTC day, in US cents (records hold no floats; default GRADE_DAILY_USD). Read as a day cap when gradeCap is unset. */
    gradeDailyCents?: number
    /** What grading may spend a day, week or month, or no limit (src/grade-caps.ts). Wins over gradeDailyCents. */
    gradeCap?: import('./grade-caps.ts').GradeCap
    /** Where grades are written (src/grade-store.ts): 'owner' is the owner's own private space, kept from the agent. Unset: the agent's space. */
    gradesTo?: import('./grade-store.ts').GradesTo
    /** The owner answered "Grade <agent> against its evals?" (yes or no): never asked again. */
    gradeAsked?: boolean
    /** Rubric-aware: the agent's graders go in its prompt as one <graders> block (src/graders.ts rubricBlock), left out of training data. Off by default. */
    rubricAware?: boolean
    /** Who grades live replies: provider/model, or agent:<name> (src/llm-judge.ts). Unset: the decision model. */
    gradeJudge?: string
    /** What the judge reads when it grades a reply (src/grading.ts judgeText). Unset: the full context. */
    judgeContext?: import('./grading.ts').JudgeContext
    /**
     * When the agent's replies to others were good (src/episode-checks.ts goodEra): validation's known-good moments
     * are its replies inside these dates (YYYY-MM-DD; `until` not included), with the owner's 👍 anywhere. Unset: all.
     */
    goodEra?: { from?: string; until?: string }
    /**
     * Train on the community suite (src/community-suite.ts): its train split in the training data, its held-out split
     * in every checkpoint's gate. Off unless the owner turns it on.
     */
    community?: boolean
    /** Stretches of the agent's history never trained on (eval trials that posted for real, or anything the owner flags): ISO times. */
    excluded?: { from: string; to: string; why?: string }[]
  }
  createdAt: string
  updatedAt: string
}

/**
 * Where an imported record came from (src/letta-import.ts, src/import/): the source system and its own ids, so an
 * import can be traced back and rerun onto the same record keys. Absent on records Languid made: training and
 * evals tell imported history from the agent's own by it.
 */
export interface ImportOrigin {
  source: 'letta' | import('./import/types.ts').TranscriptSource
  /** The source agent's id (a Letta agent import). */
  agent?: string
  /** A transcript import's source conversation or session id. */
  session?: string
  /** The source record's id: a Letta message, passage or block id; a transcript's message or call id. */
  id?: string
  /** On a transcript's thread: the importing job, the importer's version and when, and what the source said of itself. */
  job?: string
  importer?: string
  importedAt?: string
  sourceVersion?: string
  /** The model the session ran on, as the source named it. */
  model?: string
  /** The session's own start and end. */
  startedAt?: string
  endedAt?: string
  /** The system prompt or instructions the session ran with, when the source kept them (cut short past 100,000 characters). */
  system?: string
  cwd?: string
  /** Where the session ran, as the source names it (Hermes: cli, telegram, discord…). */
  platform?: string
  /** On a call: the subagent session it started. On a result: the transcript had none for its call. */
  child?: string
  missing?: boolean
  run?: string
  step?: string
  /** Letta stored this tool result malformed and wouldn't render it; `output` is the stored payload. */
  damaged?: boolean
}

/** Archival memory: text the agent put away to search later, outside its blocks. */
export interface Passage {
  text: string
  tags?: string[]
  createdAt: string
  imported?: ImportOrigin
}

export interface Block {
  label: string
  description: string
  value: string
  /** Max characters in value. */
  limit: number
  readOnly: boolean
  /** Pinned: shown in full every turn. Unpinned blocks are listed by label, and read on demand. */
  pinned: boolean
  /** DID of the account the block is about, if the agent tied it to one. The harness renders its current handle. */
  subject?: string
  /** Brought in from another system (src/letta-import.ts). */
  imported?: ImportOrigin
  updatedAt: string
}

export interface Thread {
  title: string
  createdAt: string
  /** The owner gave it this name (renamed it), so show `title` instead of the first message's preview. */
  named?: boolean
  /** The name was written by the service from the first message (auto-titling), not by the owner or the agent. */
  autoTitled?: boolean
  /** This thread's model, picked in the chat, and how hard it reasons; absent, the agent's (its config record). */
  model?: { provider: string; id: string; reasoning?: string; /** Fast or Slow (src/speed.ts), saved with the model; absent, the agent's. */ speed?: 'fast' | 'slow' }
  /** A one-off thread the service deletes once its run ends (a memory correction). Never listed. */
  ephemeral?: boolean
  /** When the owner archived it: lists leave it out until a message newer than this arrives. */
  archivedAt?: string
  /** false: the owner turned idle compaction off for this thread. */
  idleCompaction?: boolean
  /**
   * A task's thread (docs/agents.md): the thread and tool.call rkey of the `task` call that started
   * it. `wake`: the task runs on its own and its result wakes that thread as a message (tasks before
   * v210 blocked the call instead). An ordinary thread otherwise, kept like any other; lists leave it out.
   */
  parent?: { thread: string; call: string; wake?: boolean }
  /**
   * The agent's reply needs the owner (a question, a decision, something only they can do): set by
   * the agent's wait_for_owner tool. It holds until the owner writes in the thread after `since`
   * (awaitingOwner, src/machines.ts); nothing clears the field itself.
   */
  awaiting?: { since: string; need: string }
  /**
   * Someone other than the owner talks to the agent here (src/messaging.ts): their DID and handle. Its turns get only
   * reading tools (VISITOR_TOOLS), every change asks the owner, and the agent is told who it is talking to.
   */
  visitor?: { did: string; handle?: string }
  /** Tool packs loaded in this thread (src/tools.ts TOOL_PACKS): their tools are offered from then on. */
  packs?: string[]
  /** Brought in from another system (src/letta-import.ts): an imported thread, never run. */
  imported?: ImportOrigin
}

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; signature?: string; redacted?: boolean }
  /**
   * User turns: an image sent with the message. `image` is a blob in the agent's repo that only
   * this space record references, so it's as private as the space (read with com.atproto.space.getBlob).
   * Older images have `sha256` instead: the service kept their bytes itself (see images.ts).
   */
  | { type: 'image'; mimeType: string; size: number; image?: BlobRef; sha256?: string }

/** A blob reference as records carry it in JSON. */
export interface BlobRef {
  $type: 'blob'
  ref: { $link: string }
  mimeType: string
  size: number
}

/**
 * Where a user turn came from. Set by the client, so it is a label, not proof: who sent a turn is
 * `author`, which the service takes from the caller's session.
 */
export const VIA = ['cli', 'pi', 'web', 'api'] as const
/**
 * An open label: VIA lists the recommended values (a lexicon's knownValues), and any client may send
 * its own, such as "discord". It's a short lowercase token, since it's shown to the model as-is.
 */
export type Via = (typeof VIA)[number] | (string & {})
const VIA_TOKEN = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const isVia = (v: unknown): v is Via => typeof v === 'string' && VIA_TOKEN.test(v)

/**
 * How an agent takes part in a Colibri channel: `off` (never wakes, never posts: the default), `mentions` (wakes when mentioned or
 * replied to, posts where it was woken) or `all` (hears every message there and answers those the routing
 * gives it: src/colibri-route.ts). `anytime` is the old name for `all`, still read. Not a question to anyone.
 */
export type ColibriLevel = 'off' | 'mentions' | 'all'
/** A level as stored: `anytime` (before 2026-12-05) reads as `all`. */
export type StoredColibriLevel = ColibriLevel | 'anytime'
export interface ColibriSpaceSettings {
  /** The level for channels not listed. */
  default?: StoredColibriLevel
  /** By channel space ref. */
  channels?: Record<string, StoredColibriLevel>
  /** Threads for work: the colibri_send thread action and the line about it in each turn (default on). */
  threads?: boolean
  /** Colibri typing while a run it woke is going (default on). */
  typing?: boolean
  /** Was the Seen reaction (👀 on wake), removed 2026-12-09; old records may still have it. Ignored. */
  seen?: boolean
  /** The owner's words added to every turn in this Space. */
  instructions?: string
  /** Wait for quiet, in seconds (src/inbound/debounce.ts); absent: DEFAULT_QUIET. */
  quiet?: number
}
export interface ColibriSettings {
  /** By community DID. */
  spaces?: Record<string, ColibriSpaceSettings>
  /** Join a Space from an invite link (default on). */
  join?: boolean
  /** Leave a Space (default on). */
  leave?: boolean
  /** The owner's time zone (IANA), for times in turns; from their browser when they last saved these settings. */
  zone?: string
}

export interface StrongRef { uri: string; cid: string }

/** UTC-anchored schedules. Missed intervals coalesce to the latest occurrence. */
export interface Schedule {
  prompt: string
  startsAt: string
  intervalSeconds?: number
  enabled: boolean
  authorizedBy: string
  createdAt: string
}

/** An automated cause, never an owner-authored message. Each has its own thread. */
export interface Wakeup {
  /** What made it: a schedule or job (older wakeups), or the Machine. */
  source: StrongRef
  kind: 'schedule' | 'job' | 'machine'
  scheduledFor: string
  prompt: string
  thread: string
  sourceThread?: string
  /** Machine runs: what it fired on, e.g. the settled conversation's last message, or the finished job. */
  subject?: StrongRef
  /**
   * What the run may do, from its Machine's permissions (machines.ts machineScope): `memory` when it may only tend
   * memory and read, so it never talks to anyone. Training's In scope check reads it (src/episode-checks.ts).
   */
  scope?: 'memory'
  createdAt: string
}

/** When a Machine fires (docs/routines.md). */
export type MachineTrigger =
  /** A conversation whose last message is a finished assistant reply, quiet for `quietMinutes`. */
  | { $type?: 'ai.languid.machine#threadSettled'; type: 'threadSettled'; quietMinutes: number; /** Also run on threads waiting on the owner (Thread.awaiting), which are skipped otherwise. */ includeAwaiting?: boolean }
  /** UTC-anchored, as old schedules: once at startsAt, or every intervalSeconds from it. */
  | { $type?: 'ai.languid.machine#schedule'; type: 'schedule'; startsAt: string; intervalSeconds?: number }
  /** A background job ends. */
  | { $type?: 'ai.languid.machine#jobEnd'; type: 'jobEnd' }
  /** A new record of `collection` lands in a space the agent can read; `match` filters on its top-level text fields. */
  | { $type?: 'ai.languid.machine#recordWritten'; type: 'recordWritten'; collection: string; match?: Record<string, string>; quietMinutes?: number }
  /** A request to the routine's secret link (POST /hooks/<id>, src/webhooks.ts); the host keeps the link, never the record. */
  | { $type?: 'ai.languid.machine#webhook'; type: 'webhook' }
  /** A record of `collection` created anywhere on the network (Jetstream, src/network-listen.ts): by `from` (DIDs) only, or naming the agent (`mentions`). */
  | { $type?: 'ai.languid.machine#networkRecord'; type: 'networkRecord'; collection: string; from?: string[]; mentions?: true }

/**
 * A background worker on one agent: each firing runs the agent on `goal` in a thread of its own,
 * with tools its `permissions` leave (they only narrow the agent's policy). Written only by the
 * service: for the owner, or for the agent's ai.languid.machine.* script methods once the owner approves.
 */
type MachineRule = { method: string; collection?: string; rkey?: string; repo?: 'self' | 'network'; effect: 'allow' | 'approve' | 'deny' }

export interface Machine {
  name: string
  goal: string
  /** Absent: an old template; it never runs, and the Routines page doesn't list it. */
  trigger?: MachineTrigger
  /** Deprecated: inheritance went away (2026-12-01). Old records are flattened at startup (flattenInherited, src/machines.ts). */
  extends?: { uri: string; cid?: string }
  /** Absent: the agent's model. */
  model?: { provider: string; id: string }
  /**
   * Policy rules, as an agent config's, that narrow the agent's policy. Absent: no tools. `within`: the
   * rules of the Machines an old record inherited from, root first, kept when it was flattened; each narrows too.
   */
  permissions?: { rules: MachineRule[]; within?: { rules: MachineRule[] }[] }
  /** Runs it may start per UTC day. */
  dailyRuns: number
  enabled: boolean
  /** When it was last turned back on: nothing that came due while it was off runs. Absent: on since createdAt. */
  enabledAt?: string
  authorizedBy: string
  /** "agent": the agent set it up (its owner approved). Absent: the owner did. */
  madeBy?: 'agent'
  /** Where the agent suggested it: the thread and the xrpc tool call (callId), so that thread shows it. */
  madeIn?: { thread: string; call: string }
  /** What it was made from: an old schedule, or the agent config's wakeOnJobEnd. Keeps their history. */
  migratedFrom?: StrongRef
  createdAt: string
  updatedAt?: string
}

export interface ChatIntent {
  /** Host authentication for records used to resume a server run. */
  serviceProof?: string
  /** The first accepted user message, committed in the same PDS transaction. */
  message: string
  approval: 'deny' | 'allow' | 'ask' | 'auto'
  from: { did: string; via: Via }
  computer?: string
  cwd?: string
}

export interface Message {
  /** Host authentication for records used to resume a server run. */
  serviceProof?: string
  /** The automated input this response completes. Absent for interactive messages. */
  /** A task's result, woken into the thread that started it: the task's thread rkey (docs/agents.md). */
  task?: string
  wakeup?: StrongRef
  thread: string // thread rkey
  role: 'user' | 'assistant'
  author: string // DID of the account that authored the turn
  /** User turns: the client the turn came through (see VIA). Absent on turns recorded before it was tracked. */
  via?: Via
  /** User turns from Discord or Telegram: where the turn was written, in words ("Discord thread #Hi in #general, Languid server"). */
  place?: string
  /** User turns a chat app's bot passed on from someone other than the owner, who has no account here: who, in words ("Wolf (@wolf) on Discord"). The turn is not the owner's, though `author` is (their bot relayed it). */
  guest?: string
  /**
   * User turns: the client's own key for this message, so sending it again (a retry, a redelivered
   * event) returns this record instead of starting another turn. Unique per author within an agent.
   */
  clientMessageId?: string
  parts: MessagePart[]
  /**
   * Assistant only: the rkey of the newest message record in the context it answered. A user message
   * newer than that arrived while it was being written, so it goes after this message in the
   * transcript and still needs an answer. Absent on messages recorded before it was tracked.
   */
  contextEnd?: string
  /** Assistant only: the CID of each block the agent had when it replied, so a case saved from this reply can tell which blocks changed since. */
  blocks?: { label: string; cid: string }[]
  /** Assistant only: which model produced it. */
  api?: string
  provider?: string
  model?: string
  stopReason?: string
  errorMessage?: string
  /** The failed step used the owner's connection. Absent on older replies and when unknown. */
  errorOnOwnKey?: boolean
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /**
   * Assistant only: what the model call saw (src/trace.ts): the system prompt, tools and permissions
   * as hashed private blobs, and the values that shaped the request. Absent on older messages and on
   * replies a client reported (pi's local inference).
   */
  context?: StepContext
  /** Assistant only: the reasoning effort asked for (off, minimal, low, medium, high, xhigh). */
  reasoningEffort?: string
  /** Assistant only: what the call cost at the provider's list price, and what the owner was charged, in millionths of a dollar. */
  costUsdMicros?: number
  chargedUsdMicros?: number
  /** Assistant only: when the model request started, and how long it took to answer (ms). */
  requestStartedAt?: string
  latencyMs?: number
  createdAt: string
  /** Brought in from another system (src/letta-import.ts). */
  imported?: ImportOrigin
}

export interface Placement {
  mode: 'pinned' | 'preferred' | 'any'
  computers: string[] // computer record keys
}

export interface ToolCall {
  /** Host authentication for records used to resume a server run. */
  serviceProof?: string
  thread: string
  message: string // rkey of the assistant message that issued it
  callId: string // provider tool-call id
  index: number // position within the message's tool calls
  tool: string
  argumentsJson: string
  placement?: Placement
  /** Computer the harness assigned the call to; absent for harness-side tools. */
  assignedComputer?: string
  /** Working directory the call ran in on its computer, when the session gave one. */
  cwd?: string
  createdAt: string
  imported?: ImportOrigin
}

export interface ToolResult {
  /** Host authentication for records used to resume a server run. */
  serviceProof?: string
  thread: string
  call: string // rkey of the tool.call
  callId: string
  tool: string
  computer?: string
  output: string
  /** Multimodal tool output in original order; image bytes live in private space blobs. Absent on older/text-only results. */
  content?: Extract<MessagePart, { type: 'text' | 'image' }>[]
  isError: boolean
  /** xrpc tool only: the methods its script called, in order. */
  nestedCalls?: NestedCall[]
  /** Who decided whether the call ran (the owner, the Auto judge, a rule or the run's mode). Absent when nothing had to decide. */
  decision?: CallOutcome
  startedAt: string
  finishedAt: string
  imported?: ImportOrigin
}

/** One XRPC method call made by an xrpc tool script. */
export interface NestedCall {
  method: string
  /** Arguments as JSON, cut short past 2000 characters. */
  argumentsJson: string
  status: 'ok' | 'error' | 'denied'
  error?: string
  /** Whole milliseconds: the atproto data model has no floats. */
  durationMs: number
}

/**
 * A command left running in the background by a bash call (see src/jobs.ts). Keyed by the job id
 * the runner gave it. Created when the call returns; updated when the runner reports its end.
 */
export interface ToolJob {
  thread: string
  call: string // rkey of the tool.call that started it
  callId: string
  computer: string
  command: string
  /** A thread-bound job: true for an interactive PTY, false for a viewable log. Absent on legacy jobs. */
  interactive?: boolean
  /** Output on the computer. For an interactive job this is only the lifecycle log. */
  logPath: string
  status: 'running' | 'exited' | 'killed' | 'timeout' | 'lost'
  exitCode?: number
  /** The last lines of output, once it has finished. */
  tail?: string
  startedAt: string
  finishedAt?: string
}

/**
 * A compaction of a thread: `summary` stands in for every message before `firstKept` in the
 * compiled context. The messages themselves stay in the space. Each summary folds in the previous one.
 */
export interface Summary {
  thread: string
  /** rkey of the first message kept verbatim. */
  firstKept: string
  summary: string
  /** Messages this summary covers, including those covered by earlier summaries. */
  messageCount: number
  /** Estimated context tokens before compacting. */
  tokensBefore: number
  trigger: 'threshold' | 'manual' | 'overflow' | 'idle'
  provider: string
  model: string
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  createdAt: string
}

export interface ComputerNode {
  name: string
  /** The service's proof that it wrote this record (store.ts controlTrusted). */
  serviceProof?: string
  hostname: string
  os: string
  capabilities: string[]
  /** Labels from the join code it used (env=prod, role=db), so agents can pick computers by them. */
  labels?: Record<string, string>
  createdAt: string
  lastSeenAt: string
}

/**
 * What the owner lets the agent do on one computer without asking; the rkey is the computer's name,
 * as for its computer.node record. Only the service writes it (from the web chat's or pi's "always
 * allow" and the agent settings page), never the agent: scripts can't write ai.languid.* records. Removing the computer
 * deletes it, so a name used again later doesn't inherit it.
 */
export interface ComputerPermissions {
  /** The service's proof that it wrote this record (store.ts controlTrusted). */
  serviceProof?: string
  /** Computer tools that run here without asking the owner (of bash, edit and write). */
  alwaysAllow: string[]
  /** Computer tools that never run here. */
  deny?: string[]
  /** bash commands that run here without asking, by their leading words. See permissions.ts. */
  allowCommands?: string[]
  /** bash commands that never run here, by their leading words. */
  denyCommands?: string[]
  updatedAt: string
}

export interface ToolDefinition {
  name: string
  description: string
  parametersJson: string
  executor: 'harness' | 'computer'
  capabilities: string[]
  createdAt: string
}

/**
 * A call that asks the owner first, written by the service when it asks (never by the agent: the
 * policy floor refuses ai.languid.* writes from scripts). For a script's method call, `call` is the
 * script's tool.call and `n` tells its asks apart. Open until an ai.languid.tool.approval answers it
 * or `expiresAt` passes.
 */
export interface ApprovalRequest {
  /** Host authentication for records used to resume a server run. */
  serviceProof?: string
  thread: string
  call: StrongRef
  /** A script's nth method call that asks; absent for the tool call itself. */
  n?: number
  /** The XRPC method a script calls (also in `tool`). */
  method?: string
  /** The tool's name, or the XRPC method of a script's call. */
  tool: string
  /** The call's arguments, as JSON. */
  arguments: string
  intention?: string
  computer?: string
  /** The rule "Always allow" would save, when one fits. */
  always?: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }
  /** An MCP tool's call: the server, the tool, and where it acts (a host, or a computer). */
  mcp?: { server: string; tool: string; where: string; local?: boolean }
  /** A Machine run's ask: the Machine. Such requests wait until answered (expiresAt is far off). */
  machine?: StrongRef
  /** An MCP server's question for the owner about the call (src/mcp-elicit.ts). Untrusted text. */
  elicitation?: { key: string; mode: 'form' | 'url'; message: string; schema?: string; url?: string }
  /** A fix's proposal (src/fix.ts): the ai.languid.eval.fix record. No run waits; answering applies or declines it. */
  fix?: StrongRef
  /** A scope change raised by server code (server.ts raiseScopeChange), with no run waiting: allowing it declares the scopes. */
  scopeChange?: import('./scope-change.ts').ScopeChange
  /** Auto's check sent the call here: why (names only). With the owner's answer, a labelled example for the Auto judge. */
  auto?: AutoAsked
  /** The owner's yeses in the last 30 days to requests with the same always rule on this agent (src/always-suggest.ts); absent when none. */
  allowedBefore?: number
  expiresAt: string
  createdAt: string
}

/** Why Auto sent a call to the owner (src/auto-approve.ts AutoVerdict, without usage or timing). */
export interface AutoAsked {
  reason: string
  rule?: string
  reversible?: string
  covered?: string
}

/**
 * The owner's answer to an approval request, written by the service on their behalf under the
 * request's own record key, so a request has at most one answer.
 */
export interface ToolApproval {
  /** Host authentication for records used to resume a server run. */
  serviceProof?: string
  request: StrongRef
  call: StrongRef
  approved: boolean
  /** The owner also saved the request's always-allow rule. */
  always?: boolean
  /** DID of the owner who answered. */
  by: string
  /** Where they answered: web, discord, or the XRPC client's name. */
  via: string
  /** The answer to an MCP server's question: content is the form's answers as JSON. */
  elicitation?: { action: 'accept' | 'decline' | 'cancel'; content?: string }
  createdAt: string
}

export const now = () => new Date().toISOString()

/**
 * The space type declaration for agent spaces, published as a `com.atproto.lexicon.schema` record
 * (`languid admin publish-lexicon`). An authorization server resolves it to show the consent screen
 * for the `space:` scope and to list the collections the grant covers; without it, sign-in fails.
 */
export function spaceAgentLexicon() {
  return {
    $type: 'com.atproto.lexicon.schema',
    lexicon: 1,
    id: NSID.spaceAgent,
    defs: {
      main: {
        type: 'space',
        key: 'any',
        title: 'Languid agent',
        description: "An agent's private state: its memory files, conversations, tools and computers.",
        collections: Object.values(NSID)
          .filter((n) => n.startsWith('ai.languid.') && n !== NSID.spaceAgent && n !== NSID.spaceOwner && ![...PUBLIC_COLLECTIONS, ...FORMERLY_PUBLIC].includes(n))
          .sort(),
      },
    },
  }
}

/** The space type declaration for an owner's own space, published beside spaceAgentLexicon; sign-in asks to write it. */
export function spaceOwnerLexicon() {
  return {
    $type: 'com.atproto.lexicon.schema',
    lexicon: 1,
    id: NSID.spaceOwner,
    defs: {
      main: {
        type: 'space',
        key: 'any',
        title: 'Languid owner',
        description: 'What you told Languid about yourself, and grades of your agents you keep from them. Private to you.',
        collections: [...OWNER_SPACE_COLLECTIONS],
      },
    },
  }
}

/**
 * The space type declaration for an agent's error reports and feedback (src/telemetry.ts), published beside
 * spaceAgentLexicon. An agent that runs as an owner's own account asks for it at sign-in, which hosts such as
 * bsky.social refuse outright ("Unable to retrieve space declarations") while it isn't published.
 */
export function spaceTelemetryLexicon() {
  return {
    $type: 'com.atproto.lexicon.schema',
    lexicon: 1,
    id: NSID.spaceTelemetry,
    defs: {
      main: {
        type: 'space',
        key: 'any',
        title: 'Languid error reports and feedback',
        description: 'Error reports and feedback your agent sends to Languid. Languid reads them only once you share them.',
        collections: [NSID.telemetryError, NSID.telemetryFeedback, NSID.telemetryFeedbackReply, NSID.telemetrySharing].sort(),
      },
    },
  }
}

/** The space type declaration for a training run (src/training.ts), published beside spaceAgentLexicon. */
export function spaceTrainLexicon() {
  return {
    $type: 'com.atproto.lexicon.schema',
    lexicon: 1,
    id: NSID.spaceTrain,
    defs: {
      main: {
        type: 'space',
        key: 'any',
        title: 'Languid training run',
        description: 'One run that fine-tunes a model for your agent: its settings, loss and checkpoints.',
        collections: [NSID.trainRun, NSID.trainLoss, NSID.trainCheckpoint, NSID.trainMetrics].sort(),
      },
    },
  }
}

/**
 * Field names from before "machine" became "computer" (Nov 15): tool.call `assignedMachine` and
 * `placement.machines`, tool.result and tool.job `machine`. Old records keep them; these read either,
 * so the rest of the code sees only the new names. (Old tool.definition records keep
 * `executor: "machine"` too; nothing reads it back.)
 */
export function upgradeToolCall(v: ToolCall): ToolCall {
  const { assignedMachine, ...rest } = v as ToolCall & { assignedMachine?: string }
  const out: ToolCall = rest
  if (assignedMachine !== undefined && out.assignedComputer === undefined) out.assignedComputer = assignedMachine
  const p = out.placement as (Placement & { machines?: string[] }) | undefined
  if (p && !p.computers) {
    const { machines, ...prest } = p
    out.placement = { ...prest, computers: machines ?? [] }
  }
  return out
}

export function upgradeToolResult(v: ToolResult): ToolResult {
  const { machine, ...rest } = v as ToolResult & { machine?: string }
  return machine !== undefined && rest.computer === undefined ? { ...rest, computer: machine } : rest
}

export function upgradeToolJob(v: ToolJob): ToolJob {
  const { machine, ...rest } = v as ToolJob & { machine?: string }
  return machine !== undefined && rest.computer === undefined ? { ...rest, computer: machine } : (rest as ToolJob)
}
