// The agent filter on account pages that span agents (Usage, Inbox): `?agent=` text, matched against each agent's
// name, handle and display name without regard to case (Cameron, 2026-12-16: owners may have thousands of agents, so
// these pages filter with a search box, never a row of agent pills). Reads only what state already holds.

/** What the filter reads of an agent. */
export interface FilterableAgent {
  name: string
  displayName?: string
  agent?: { handle?: string }
}

/** The filter's text from a URL: trimmed, without a leading @, at most 100 characters; '' when unset. */
export const agentFilterText = (url: URL) => (url.searchParams.get('agent') ?? '').trim().replace(/^@/, '').slice(0, 100)

/**
 * The names of the agents `text` picks out: those whose name, handle or display name equals it, or when none does,
 * those where any of them contains it. Names with no entry (a deleted agent's usage) match on the name alone.
 */
export function matchAgents(names: Iterable<string>, entry: (name: string) => FilterableAgent | undefined, text: string): string[] {
  const q = text.trim().replace(/^@/, '').toLowerCase()
  if (!q) return [...names]
  const exact: string[] = []
  const partial: string[] = []
  for (const name of new Set(names)) {
    const e = entry(name)
    const keys = [name, e?.displayName?.trim(), e?.agent?.handle].filter((k): k is string => !!k).map((k) => k.toLowerCase())
    if (keys.includes(q)) exact.push(name)
    else if (keys.some((k) => k.includes(q))) partial.push(name)
  }
  return exact.length ? exact : partial
}
