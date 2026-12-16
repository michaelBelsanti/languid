// Delvetown (delve.town) through its records: a fork of Bluesky's app with the same records under town.delve.*. Languid
// reads them from the authors' own PDSes and Jetstream, never Delvetown's MCP server (Cameron, 2026-12-16: "The MCP server
// is bad and we just need to go to the jetstream"). Its AppView is used only to join with an invite.

import { resolveRepo } from './atproto/identity.ts'
import { callAuthenticatedXrpc, parseServiceTarget } from './atproto/service-proxy.ts'
import { XrpcError } from './atproto/xrpc.ts'
import { SETTINGS_LIMITS } from './agent-settings.ts'
import { connection, DELVE_APPVIEW } from './connections.ts'
import type { Harness } from './harness.ts'
import { isXrpcRule, xrpcRule } from './policy.ts'

/** Whether a repo holds any town.delve.* collection (a post, a like, a profile): the account is in Delvetown. */
export async function delveInRepo(did: string, pds: string): Promise<boolean> {
  const where = await resolveRepo(did, pds, AbortSignal.timeout(8000))
  const r = await fetch(`${where.pds.replace(/\/+$/, '')}/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error(`describeRepo answered ${r.status}`)
  const v = (await r.json()) as { collections?: unknown }
  return Array.isArray(v.collections) && v.collections.some((c) => typeof c === 'string' && c.startsWith('town.delve.'))
}

/** A record by its at-uri, from its author's own PDS (public; no session), or undefined when it isn't there. */
export async function repoRecord(uri: string, pds: string): Promise<Record<string, unknown> | undefined> {
  const m = /^at:\/\/(did:[^/]+)\/([^/]+)\/([^/]+)$/.exec(uri)
  if (!m) return undefined
  const where = await resolveRepo(m[1], pds, AbortSignal.timeout(8000))
  const q = new URLSearchParams({ repo: m[1], collection: m[2], rkey: m[3] })
  const r = await fetch(`${where.pds.replace(/\/+$/, '')}/xrpc/com.atproto.repo.getRecord?${q}`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) return undefined
  const v = ((await r.json()) as { value?: unknown }).value
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
}

/**
 * Connect an agent to Delvetown: join with an invite (Delvetown's own membership.join, the one AppView call), or, with
 * none, check it joined already (its repo holds Delvetown records); then let it read Delvetown without asking and wake
 * on its posts there. Settings → Apps → Delvetown and fleet files (ai.languid.agent.apply) both come here.
 */
export async function connectDelvetown(
  h: Harness,
  invite: string,
  o: { pds: string; selfOrigins: string[]; withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>; log: (line: string) => void },
): Promise<{ text: string; error?: boolean }> {
  const c = connection('delve')!
  const why = (e: unknown) => (e instanceof XrpcError ? e.detail || e.error || `HTTP ${e.status}` : String((e as Error)?.message ?? e)).replace(/\.$/, '')
  try {
    if (invite)
      await callAuthenticatedXrpc({
        session: h.session,
        localPds: o.pds,
        nsid: 'town.delve.membership.join',
        target: parseServiceTarget(DELVE_APPVIEW),
        method: 'POST',
        body: { inviteCode: invite.slice(0, 200), participation: 'aiSystem' },
        selfOrigins: o.selfOrigins,
        signal: AbortSignal.timeout(20_000),
      })
    else if (!(await delveInRepo(h.entry.agent.did, o.pds))) return { text: `${h.entry.agent.handle} isn’t in ${c.name} yet. Paste an invite to join.`, error: true }
  } catch (e) {
    if (!invite) return { text: `${h.entry.agent.handle} isn’t in ${c.name} yet. Paste an invite to join.`, error: true }
    o.log(`${h.entry.name}: ${c.name} join failed: ${why(e)}`)
    return { text: `${c.name} didn’t take the invite: ${why(e)}.`, error: true }
  }
  const saved = await o
    .withLock(h.entry.name, async () => {
      const rules = h.policy().rules.filter((r) => !(isXrpcRule(r) && c.reads!.includes(r.xrpc!)))
      rules.unshift(...c.reads!.map((n) => xrpcRule(n, 'allow')))
      if (rules.length > SETTINGS_LIMITS.policyRules) throw new Error(`at most ${SETTINGS_LIMITS.policyRules} rules`)
      await h.updateConfig({ policy: { rules } })
    })
    .then(
      () => undefined,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    )
  if (saved) return { text: `${h.entry.agent.handle} joined ${c.name}, but its permissions weren’t saved: ${saved.replace(/\.$/, '')}.`, error: true }
  h.setDelveListen(true)
  o.log(`${h.entry.name}: connected ${c.name}${invite ? ' (joined with an invite)' : ''}`)
  return { text: `${h.entry.agent.handle} is in ${c.name}, reading without asking. Posts and likes ask you first.` }
}
