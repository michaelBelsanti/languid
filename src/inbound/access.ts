// Who may start a turn: the bot's policy against one message. History never comes here: only the
// message being delivered can start a turn.

import type { InboundMessage, Policy } from './types.ts'

export type Decision = { take: true; overheard: boolean } | { take: false; why: string }

const no = (why: string): Decision => ({ take: false, why })

/**
 * Whether `m` starts (or joins) a turn under `p`, and whether it was only overheard (not addressed:
 * the agent may stay silent). A reply to the agent's message counts as a mention; a message for
 * another agent or bot is left to it, whoever wrote it.
 */
export function decide(m: InboundMessage, p: Policy): Decision {
  if (m.sender.isBot && !p.bots) return no('written by a bot')
  if (m.addressed === 'other') return no('addressed to another agent or bot')
  const known = m.sender.relation === 'owner' || m.sender.relation === 'member' || m.sender.relation === 'paired'
  if (m.place.kind === 'dm') {
    if (p.dm === 'off') return no('direct messages are off')
    if (m.sender.relation === 'owner') return { take: true, overheard: false }
    if ((m.sender.relation === 'paired' || m.sender.relation === 'member') && p.dm !== 'owner') return { take: true, overheard: false }
    return p.dm === 'anyone' ? { take: true, overheard: false } : no('a direct message from someone it does not answer')
  }
  if (p.place === 'off') return no('this place is off')
  if (p.decided) return { take: true, overheard: m.addressed === 'none' }
  const addressed = m.addressed === 'mention' || m.addressed === 'reply' || m.addressed === 'name'
  if (!known) {
    if (!p.guests) return no('from someone other than its owner')
    return addressed ? { take: true, overheard: false } : no('from a guest, not addressed to it')
  }
  if (addressed || m.ownPlace) return { take: true, overheard: false }
  if (p.place === 'anytime') return { take: true, overheard: true }
  return no('not addressed to it')
}
