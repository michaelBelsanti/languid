// Named seeds: the accounts, agent, thread and approval a page needs before there's anything to look at.
// `just see` (scripts/see.ts) and test/seeds.test.ts use them, on this checkout's dev stack, with the
// scripted model in test/seeds/faux.json (src/faux-models.ts). Each seed includes the ones before it:
//
//   owner     the installation owner and one agent on the scripted model
//   thread    + a finished conversation with a tool call (block_read) and a reply
//   approval  + an open approval: a record write the agent asks about (Ask first), left unanswered

import crypto from 'node:crypto'
import path from 'node:path'
import { FAUX_MODEL, FAUX_PROVIDER } from '../../src/faux-models.ts'
import { waitFor } from '../wait.ts'

export const SEED_NAMES = ['owner', 'thread', 'approval'] as const
export type SeedName = (typeof SEED_NAMES)[number]
export const FAUX_FIXTURE = path.join(import.meta.dirname, 'faux.json')

export interface Seeded {
  owner: { did: string; handle: string }
  agent: { name: string; handle: string; did: string }
  thread?: string
  /** The open approval's request URI. */
  approval?: string
  /** The installation token, for calls as the owner. */
  token: string
}

/** The owner and agent, before the service starts: the first owner made here is the installation owner. */
export async function seedAccounts(): Promise<{ owner: { did: string; handle: string }; agent: { name: string; handle: string; did: string } }> {
  const { loadState } = await import('../../src/state.ts')
  const { createAgent, ensureOwner } = await import('../../src/manager.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `see${sfx}.test`)
  const entry = await createAgent(state, `scout${sfx}`, { model: { provider: FAUX_PROVIDER, model: FAUX_MODEL } })
  return { owner: { did: state.owner!.did, handle: state.owner!.handle }, agent: { name: entry.name, handle: entry.agent.handle, did: entry.agent.did } }
}

/** The rest of a seed, once the service (with the scripted model) listens at `url`. */
export async function seed(name: SeedName, url: string, token: string, accounts: Awaited<ReturnType<typeof seedAccounts>>): Promise<Seeded> {
  const { LanguidClient } = await import('../../src/client.ts')
  const client = new LanguidClient(url, token, accounts.agent.name)
  await client.setModel(FAUX_PROVIDER, FAUX_MODEL)
  const out: Seeded = { ...accounts, token }
  if (name === 'owner') return out
  const done = await client.runToCompletion('Do we have a launch checklist?', { approval: 'allow' })
  out.thread = (done as { thread?: string }).thread
  if (name === 'thread') return out
  await client.setApproval('ask')
  const started = await client.run('Keep it in memory please.', { thread: out.thread })
  const got = await waitFor(async () => {
    const [open] = await client.listApprovals(out.thread)
    if (open) return { open }
    const st = await client.getRun(started.run)
    return st.status !== 'running' && { ended: st.status }
  }, { label: 'the approval seed to ask', everyMs: 200 })
  if (!('open' in got) || !got.open) throw new Error(`the approval seed's run ended ${'ended' in got ? got.ended : '?'} without asking`)
  out.approval = got.open.uri
  return out
}
