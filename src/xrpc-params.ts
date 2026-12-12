// Parameters as XRPC delivers them: a query's arrive as strings (URL search params), a procedure's as JSON.

import type { Where } from './file-index.ts'
import { invalid } from './xrpc-error.ts'

/** An integer query parameter: absent (or empty) is undefined; anything but a whole number in range is InvalidRequest. */
export function intParam(v: unknown, name: string, min: number, max: number): number | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v.trim()) : NaN
  if (!Number.isInteger(n) || n < min || n > max) throw invalid(`${name} must be a whole number from ${min} to ${max}`)
  return n
}

/** A boolean query parameter: true or "true"; false, "false", absent or empty is false; anything else is InvalidRequest. */
export function boolParam(v: unknown, name: string): boolean {
  if (v === true || v === 'true') return true
  if (v === undefined || v === null || v === '' || v === false || v === 'false') return false
  throw invalid(`${name} must be true or false`)
}

/** file.query's `where`: JSON text over GET (a query has no object parameters), or an object; it must be a JSON object. */
export function whereParam(v: unknown): Where | undefined {
  if (v === undefined || v === null || v === '') return undefined
  let w: unknown = v
  if (typeof v === 'string') {
    try {
      w = JSON.parse(v)
    } catch {
      throw invalid('where must be a JSON object, e.g. {"status":"open"}')
    }
  }
  if (typeof w !== 'object' || w === null || Array.isArray(w)) throw invalid('where must be a JSON object of frontmatter keys and the values they must have')
  // Each key is a subquery on the synchronous SQLite index: a few dozen is plenty, thousands would stall the host.
  const entries = Object.entries(w)
  if (entries.length > 20) throw invalid('where takes at most 20 keys')
  if (entries.some(([k, x]) => k.length > 200 || (Array.isArray(x) && x.length > 50) || (typeof x === 'string' && x.length > 1000))) throw invalid('where keys are at most 200 characters, lists at most 50 values, text at most 1000 characters')
  return w as Where
}

/** Keys of XRPC input that only the service sets (a training job's `__job`): never taken from a request. */
export function withoutInternalKeys<T>(input: T): T {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input
  for (const k of Object.keys(input)) if (k.startsWith('__')) delete (input as Record<string, unknown>)[k]
  return input
}
