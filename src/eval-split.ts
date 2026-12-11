// The community suite's held-out split (evals/README.md): a case is held out iff the first byte of
// the SHA-256 of its file name is 0 mod 5, about one in five. It depends only on the name, so a
// contributor can't move a case between splits without renaming it, and everyone gets the same split.
// Training learns from the train split; the held-out split is the gate a trained model must pass.

import crypto from 'node:crypto'

export type Split = 'train' | 'holdout'
export const SPLITS = ['train', 'holdout', 'all'] as const

/** The split of a case, by its file name without `.json` (its record key). */
export function splitOf(name: string): Split {
  const base = name.endsWith('.json') ? name.slice(0, -5) : name
  return crypto.createHash('sha256').update(base).digest()[0]! % 5 === 0 ? 'holdout' : 'train'
}

/** Keep the cases in a split ('all' keeps every one). */
export const inSplit = <T extends { rkey: string }>(cases: T[], split: Split | 'all') => (split === 'all' ? cases : cases.filter((c) => splitOf(c.rkey) === split))
