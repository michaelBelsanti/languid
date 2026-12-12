// answerCheck (docs/evals.md "Answer checks"): a reply's final answer against reference answers, declared rather than
// coded, so it needs no script sandbox and no trust. Imported eval packs (src/eval-import.ts) grade with it: a math
// problem's number, a multiple-choice letter, a short exact answer. It's a pure function of the reply, so training
// can use the same check as a reward (gradeAnswer) without running a trial.

export type AnswerMatch = 'exact' | 'number' | 'choice' | 'regex' | 'contains'
export type AnswerExtract = 'answer' | 'all' | 'last-number' | 'choice' | 'last-line'

/** An ai.languid.eval.defs#answerCheck, less its $type. */
export interface AnswerCheck {
  /** Reference answers; the reply passes when its answer matches any of them. Patterns, for `regex`. */
  expected: string[]
  /** How the answer is compared. Default `exact` (after normalizing). */
  match?: AnswerMatch
  /** Which part of the reply is its answer. Default: `choice` for choice, else `answer`. */
  extract?: AnswerExtract
  caseSensitive?: boolean
  /** For `number`: the relative tolerance, as a decimal string ("0.01"); default 1e-6. */
  tolerance?: string
}

export interface AnswerGrade {
  verdict: 'pass' | 'fail' | 'unscored'
  score?: number
  reason: string
}

const clip = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** The contents of the last \boxed{…} in s, braces balanced. */
function lastBoxed(s: string): string | undefined {
  const at = s.lastIndexOf('\\boxed{')
  if (at < 0) return undefined
  let depth = 0
  for (let i = at + 6; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) return s.slice(at + 7, i)
  }
  return undefined
}

const lastLine = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1) ?? ''

/**
 * The reply's final answer: the last \boxed{…}; else what follows the last "answer is" / "answer:" / "####" on its
 * line; else the last non-empty line.
 */
export function finalAnswer(reply: string): string {
  const boxed = lastBoxed(reply)
  if (boxed !== undefined) return boxed.trim()
  const markers = [...reply.matchAll(/(?:\banswer\b(?:\s+is)?\s*[:：]?|####)[ \t]*([^\n]*)/gi)]
  for (const m of markers.reverse()) {
    const text = m[1]!.trim()
    if (text) return text
  }
  return lastLine(reply)
}

const NUMBER = /-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][-+]?\d+)?|-?\.\d+/g

/** Every number in s, as written (commas kept). */
const numbersIn = (s: string) => s.match(NUMBER) ?? []

export function parseNumber(s: string): number | undefined {
  const t = s.replace(/[$€£\s]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(/%$/, '')
  const frac = /^(-?\d+)\/(\d+)$/.exec(t)
  if (frac) return Number(frac[2]) === 0 ? undefined : Number(frac[1]) / Number(frac[2])
  const n = Number(t)
  if (t !== '' && Number.isFinite(n)) return n
  const all = numbersIn(s)
  return all.length ? Number(all.at(-1)!.replace(/,/g, '')) : undefined
}

/** A choice letter A to Z: "(B)", "B.", "answer is C", or a lone letter. */
export function choiceOf(s: string): string | undefined {
  const t = s.trim()
  const marked = [...t.matchAll(/\banswer\b(?:\s+is)?\s*[:：]?\s*\**\(?([A-Z])\)?(?![A-Za-z])/gi)].at(-1)
  if (marked) return marked[1]!.toUpperCase()
  const boxed = lastBoxed(t)
  if (boxed && /^\s*\(?[A-Z]\)?\s*$/i.test(boxed)) return boxed.replace(/[^A-Za-z]/g, '').toUpperCase()
  const lone = /^\**\(?([A-Z])\)?[.:)]?\**(?:\s|$)/.exec(lastLine(t))
  if (lone) return lone[1]!
  const paren = [...t.matchAll(/\(([A-Z])\)/g)].at(-1)
  return paren?.[1]
}

/** Trim, drop markdown emphasis, LaTeX text wrappers, wrapping quotes and a final period, squeeze spaces. */
export function normalize(s: string, caseSensitive = false): string {
  let t = s
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  t = t.replace(/^["'“‘(]+|["'”’)]+$/g, '').replace(/[.!]+$/, '').trim()
  return caseSensitive ? t : t.toLowerCase()
}

function extracted(reply: string, how: AnswerExtract): string | undefined {
  if (how === 'all') return reply
  if (how === 'last-line') return lastLine(reply)
  if (how === 'last-number') return numbersIn(reply).at(-1)
  if (how === 'choice') return choiceOf(reply)
  return finalAnswer(reply)
}

/** Grade a reply against an answer check. Never throws: a bad check is unscored. */
export function gradeAnswer(g: Partial<AnswerCheck> & Record<string, unknown>, reply: string): AnswerGrade {
  const expected = Array.isArray(g.expected) ? g.expected.filter((e) => typeof e === 'string') : []
  if (!expected.length) return { verdict: 'unscored', reason: 'answerCheck has no expected answers' }
  const match = g.match ?? 'exact'
  const how = g.extract ?? (match === 'choice' ? 'choice' : 'answer')
  const got = extracted(reply, how)
  const verdict = (ok: boolean, why: string): AnswerGrade => ({ verdict: ok ? 'pass' : 'fail', score: ok ? 1000 : 0, reason: why })
  if (got === undefined || got.trim() === '') return verdict(false, `no answer found (${how})`)
  const shown = clip(got.trim())
  const want = clip(expected.join(' | '))
  if (match === 'number') {
    const tol = g.tolerance !== undefined ? Number(g.tolerance) : 1e-6
    if (!Number.isFinite(tol) || tol < 0) return { verdict: 'unscored', reason: `bad tolerance ${clip(String(g.tolerance), 40)}` }
    const n = parseNumber(got)
    if (n === undefined) return verdict(false, `no number in the answer "${shown}"`)
    const ok = expected.some((e) => {
      const x = parseNumber(e)
      return x !== undefined && Math.abs(n - x) <= tol * Math.max(1, Math.abs(x))
    })
    return verdict(ok, `${n} ${ok ? '=' : '≠'} ${want}`)
  }
  if (match === 'choice') {
    const c = choiceOf(got) ?? got.trim().toUpperCase()
    const ok = expected.some((e) => e.trim().toUpperCase() === c)
    return verdict(ok, `chose ${clip(c, 20)}, expected ${want}`)
  }
  if (match === 'regex') {
    for (const e of expected) {
      let re: RegExp
      try {
        re = new RegExp(e, g.caseSensitive ? 'u' : 'iu')
      } catch {
        return { verdict: 'unscored', reason: `bad pattern ${clip(e, 60)}` }
      }
      if (re.test(got)) return verdict(true, `"${shown}" matches ${clip(e, 60)}`)
    }
    return verdict(false, `"${shown}" matches none of ${want}`)
  }
  const a = normalize(got, g.caseSensitive)
  const ok = expected.some((e) => (match === 'contains' ? a.includes(normalize(e, g.caseSensitive)) : a === normalize(e, g.caseSensitive)))
  return verdict(ok, `"${shown}" ${ok ? 'matches' : 'is not'} ${want}`)
}
