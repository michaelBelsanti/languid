// The owner's Inbox notice for a maintainer reply to their agent's feedback (Cameron, 2026-12-14:
// "notifying people that we have looked at their item, what we did, and what they can do if
// applicable. It should show up in their inbox."). The agent hears the reply on its next turn
// (src/telemetry.ts takeReplies); this tells the person who owns the agent, as an ops message.

import { createHash } from 'node:crypto'
import type { Feedback, FeedbackReply } from './telemetry.ts'
import { getEnv } from './config.ts'

/**
 * The maintainer's own accounts besides the installation owner (LANGUID_MAINTAINER_DIDS, comma- or
 * space-separated): their agents' feedback gets no Inbox notice, since the maintainer wrote the reply.
 * Grants nothing else.
 */
export function maintainerAccountDids(env: string | undefined = getEnv('LANGUID_MAINTAINER_DIDS')): string[] {
  return [...new Set((env ?? '').split(/[\s,]+/).filter((d) => d.startsWith('did:')))]
}

/** A short line of the feedback for the title: its first line, cut at a word near 60 characters. */
export function feedbackSummary(text: string, max = 60): string {
  const line = (text.split('\n').find((l) => l.trim()) ?? '').replace(/\s+/g, ' ').trim()
  if (line.length <= max) return line
  const cut = line.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, '')}…`
}

/** What we did, in plain words. */
function outcome(reply: Pick<FeedbackReply, 'status' | 'version'>): string {
  switch (reply.status) {
    case 'fixed':
      return reply.version ? `Fixed in ${reply.version}.` : 'Fixed.'
    case 'wontfix':
      return "We decided not to change this."
    case 'needs-info':
      return 'We need more detail before we can act on this.'
    default:
      return reply.version ? `We noted this. Related changes are in ${reply.version}.` : 'We noted this.'
  }
}

const TITLE_LEAD: Record<FeedbackReply['status'], string> = {
  fixed: 'Fixed',
  wontfix: 'Not changing',
  'needs-info': 'Need more detail',
  noted: 'Noted',
}

/** A blockquote of the feedback, cut at 400 characters. */
function quote(text: string): string {
  const t = text.trim()
  const cut = t.length > 400 ? `${t.slice(0, 400).trimEnd()}…` : t
  return cut
    .split('\n')
    .map((l) => `> ${l}`.trimEnd())
    .join('\n')
}

export interface FeedbackNoticeInput {
  /** The agent's name, as the owner sees it. */
  agent: string
  feedback: Pick<Feedback, 'text' | 'source'>
  reply: Pick<FeedbackReply, 'status' | 'text' | 'version'>
  /** What the owner can do now, such as "Run `languid update`." Its own paragraph. */
  action?: string
  /** The agent's page on this service, to link. */
  agentUrl?: string
}

/** The notice's title and Markdown body. */
export function feedbackNotice(v: FeedbackNoticeInput): { title: string; body: string } {
  const summary = feedbackSummary(v.feedback.text) || `${v.agent}'s feedback`
  const who = v.feedback.source === 'owner' ? `You sent this feedback about ${v.agent}:` : `${v.agent} sent this feedback:`
  const parts = [who, quote(v.feedback.text), `**${outcome(v.reply)}**`, v.reply.text.trim()]
  const action = v.action?.trim()
  if (action) parts.push(`**What you can do:** ${action}`)
  if (v.agentUrl) parts.push(`[Open ${v.agent}](${v.agentUrl})`)
  return { title: `${TITLE_LEAD[v.reply.status] ?? 'We looked at your feedback'}: ${summary}`, body: parts.join('\n\n') }
}

/** The notice's record key: the same for one reply every time, so a retry or a backfill doesn't send it twice. */
export function feedbackNoticeKey(agentDid: string, feedbackRkey: string, replyRkey: string): string {
  return `fbr-${createHash('sha256').update(`${agentDid}\u0000${feedbackRkey}\u0000${replyRkey}`).digest('hex').slice(0, 32)}`
}

/** Whether a reply's notice reached the agent's owner: what replyFeedback and notifyFeedbackOwner return as `owner`. */
export interface FeedbackOwnerNotice {
  did?: string
  handle?: string
  notified: boolean
  /** Why not: the installation owner's own agent, no ops account to send from, the feedback is gone, or sending failed. */
  reason?: 'own' | 'no-ops' | 'no-feedback' | 'failed'
  /** Sent before, so nothing new was sent. */
  existing?: boolean
  title?: string
  body?: string
}
