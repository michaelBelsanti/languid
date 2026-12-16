// What an agent spent is its owner's to know, never the agent's (2026-12-15: agents told their spend posted
// "$1.68 of $5 used today" publicly; docs/site/fleet.md). The service keeps cost on the records it writes in the agent's
// space (a reply's costUsdMicros and chargedUsdMicros, a run's, an eval run's costUsd), for the owner's pages and
// exports. Every method an agent calls hands back its answer through withoutSpend (src/codemode.ts), so none of those
// fields reaches the agent: record reads, record search, eval runs, and xrpc calls to its own PDS.

/** A field that says what something cost: Languid names them `…Usd` or `…UsdMicros`, plus the meter's own. */
export const isSpendField = (key: string) => /^[a-z][A-Za-z]*Usd(?:Micros)?$/.test(key) || key === 'usd' || key === 'spent' || key === 'maxCost' || key === 'languidCharge'

/** `value` with every spend field taken out, at any depth. The original is left as it was. */
export function withoutSpend<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutSpend) as T
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) if (!isSpendField(k)) out[k] = withoutSpend(v)
    return out as T
  }
  return value
}
