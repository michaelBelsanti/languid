// An agent's writing style as numbers, and checks fitted to it (docs/evals.md#style). Pure: no I/O.
//
// Each reply is measured on surface features (sentence length and spread, word length, punctuation, pronouns,
// hedges, contractions…; URLs and @handles removed first). A profile is fitted from the agent's own replies (the
// reference) against text that is not its voice (the contrast: the messages it was answering, other eras):
//   per-reply checks  for each feature, "is 0" when under 8% of the reference has it, else the reference's
//                     2.5–97.5% band; kept only when held-out reference replies pass it (94%+) and contrast fails it
//                     more (8+ points). A reply passes when it passes every kept check.
//   batch checks      over a batch of replies (a checkpoint's), each metric's mean must fall in the band the means
//                     of random reference batches fall in; kept only when they tell reference batches from contrast.
//   score             a logistic regression on the standardized features plus the rates of common function words,
//                     reference against contrast: a reply's score in [0, 1].
// The profile is the agent's private data (src/style-store.ts keeps it); nothing here names an agent.

import { createHash } from 'node:crypto'

const WORD = /[A-Za-z]+(?:['’][A-Za-z]+)?/g
const HEDGE = /\b(i think|perhaps|maybe|probably|possibly|it seems|seems (?:like|to)|i suspect|arguably|might be|kind of|sort of|i['’]m not sure|likely)\b/gi
const INTENSIFIER = /\b(very|really|extremely|incredibly|truly|deeply|highly|quite|so)\b/gi
const NOMINAL = /\b\w{3,}(?:tion|sion|ment|ness|ity|ance|ence|ism)s?\b/gi
const COPULA = /\b(is|are|was|were|am)\b/i
const OPENERS = new Set(['i', 'this', 'it', 'that', 'my', 'we', 'you', 'he', 'she', 'they'])
const SUBORDINATE = /\b(because|although|while|if|when|since|unless|whereas|though)\b/gi

/** Common English function words: their rates are the score's other inputs. */
export const FUNCTION_WORDS = (
  'a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each either even ever every few for from further had has have having he her here hers him his how however i if in into is it its itself just less like may me might more most much must my neither no nor not now of off on once one only or other our ours out over own perhaps rather same shall she should since so some such than that the their theirs them then there these they this those though through thus to too under until up upon us very was we were what when where whether which while who whom whose why will with within without would yet you your yours'
).split(' ')

/** Per-reply features, in a fixed order. */
export const FEATURES = [
  'words', 'sentences', 'words_per_sentence', 'sentence_len_sd', 'longest_sentence', 'word_len', 'long_word_share', 'nominal_per100',
  'comma_per100', 'colon_per100', 'semicolon_per100', 'dash_per100', 'exclaim_per100', 'paren_per100', 'straight_quote_per100', 'curly_quote_per100', 'ellipsis_per100',
  'question_share', 'contraction_per100', 'neg_contraction_per100', 'i_per100', 'you_per100', 'we_per100', 'hedge_per100', 'intensifier_per100',
  'emoji', 'lowercase_start', 'newlines_per_post', 'copula_share', 'pronoun_opener_share', 'subordinate_per_sentence',
] as const
export type Feature = (typeof FEATURES)[number]

/** A reply's text with URLs and @handles taken out: what is measured. */
export const cleanText = (s: string) => s.replace(/https?:\/\/\S+/g, ' ').replace(/(^|[^\w])@[\w.-]+/g, '$1').trim()
export const sentencesOf = (s: string) => s.split(/(?<=[.?!])\s+(?=[A-Z0-9"“'(])/).map((x) => x.trim()).filter((x) => /[A-Za-z0-9]/.test(x))
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const sd = (xs: number[]) => {
  if (xs.length < 2) return 0
  const m = mean(xs)
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1))
}

/** A reply measured: every feature, and its words (lowercased) for the function-word rates. */
export function measure(text: string): { f: Record<Feature, number>; words: string[]; openers: string[] } {
  const raw = text.trim()
  const t = cleanText(raw)
  const words = t.match(WORD) ?? []
  const lower = words.map((w) => w.toLowerCase().replace('’', "'"))
  const sents = sentencesOf(t)
  const lens = sents.map((s) => (s.match(WORD) ?? []).length)
  const n = words.length
  const per100 = (k: number) => (n ? (100 * k) / n : 0)
  const firsts = sents.map((s) => (s.match(WORD)?.[0] ?? '').toLowerCase())
  const first = t.match(/[A-Za-z]/)?.[0]
  const f: Record<Feature, number> = {
    words: n,
    sentences: sents.length,
    words_per_sentence: mean(lens),
    sentence_len_sd: sd(lens),
    longest_sentence: lens.length ? Math.max(...lens) : 0,
    word_len: n ? mean(words.map((w) => w.replace(/['’]/g, '').length)) : 0,
    long_word_share: n ? words.filter((w) => w.replace(/['’]/g, '').length >= 8).length / n : 0,
    nominal_per100: per100(count(t, NOMINAL)),
    comma_per100: per100(count(t, /,/g)),
    colon_per100: per100(count(t.replace(/:\/\//g, ''), /(?<!\d):|:(?!\d)/g)),
    semicolon_per100: per100(count(t, /;/g)),
    dash_per100: per100(count(t, /[—–]| - |--/g)),
    exclaim_per100: per100(count(t, /!/g)),
    paren_per100: per100(count(t, /\(/g)),
    straight_quote_per100: per100(count(t, /"/g)),
    curly_quote_per100: per100(count(t, /[“”‘]|’(?![A-Za-z])/g)),
    ellipsis_per100: per100(count(t, /\.\.\.|…/g)),
    question_share: sents.length ? sents.filter((s) => s.endsWith('?')).length / sents.length : 0,
    contraction_per100: per100(lower.filter((w) => w.includes("'")).length),
    neg_contraction_per100: per100(lower.filter((w) => w.endsWith("n't")).length),
    i_per100: per100(lower.filter((w) => w === 'i' || w.startsWith("i'") || w === 'me' || w === 'my').length),
    you_per100: per100(lower.filter((w) => w === 'you' || w.startsWith("you'") || w === 'your' || w === 'yours').length),
    we_per100: per100(lower.filter((w) => w === 'we' || w.startsWith("we'") || w === 'us' || w === 'our').length),
    hedge_per100: per100(count(t, HEDGE)),
    intensifier_per100: per100(count(t, INTENSIFIER)),
    emoji: count(raw, /\p{Extended_Pictographic}/gu),
    lowercase_start: first && first === first.toLowerCase() ? 1 : 0,
    newlines_per_post: count(raw, /\n/g),
    copula_share: sents.length ? sents.filter((s) => COPULA.test(s)).length / sents.length : 0,
    pronoun_opener_share: firsts.length ? firsts.filter((w) => OPENERS.has(w)).length / firsts.length : 0,
    subordinate_per_sentence: sents.length ? count(t, SUBORDINATE) / sents.length : 0,
  }
  return { f, words: lower, openers: firsts.filter(Boolean) }
}

/** A per-reply check: the feature is 0, or within [min, max] (either side may be open). */
export interface StyleCheck {
  feature: Feature
  zero?: true
  min?: number
  max?: number
  /** Held-out reference replies that pass it, and contrast ones. */
  reference: number
  contrast: number
}

/** A batch check: the mean of a metric over a batch falls within [min, max]. */
export interface BatchCheck {
  metric: string
  min: number
  max: number
  reference: number
  contrast: number
}

export interface StyleProfile {
  version: 1
  fittedAt: string
  counts: { reference: number; contrast: number }
  checks: StyleCheck[]
  batch: { size: number; checks: BatchCheck[] }
  /** The sentence openers batch metrics count: the reference's commonest. */
  openers: string[]
  model: { inputs: string[]; mean: number[]; sd: number[]; weights: number[]; bias: number }
  /** A reply's score passes at this or more. */
  threshold: number
  validation: StyleValidation
}

/** How the fitted profile does on held-out text. */
export interface StyleValidation {
  heldOut: { reference: number; contrast: number }
  /** Share of held-out replies passing every per-reply check. */
  checksPass: { reference: number; contrast: number }
  /** Area under the ROC curve of the score, reference against contrast (and function words alone). */
  auc: number
  aucWords: number
  /** Share of score at or over the threshold. */
  scorePass: { reference: number; contrast: number }
  /** Share of batch checks passed by held-out reference batches and contrast batches, on average. */
  batchPass: { reference: number; contrast: number }
}

const inBand = (v: number, c: { zero?: true; min?: number; max?: number }) => (c.zero ? v === 0 : (c.min === undefined || v >= c.min - 1e-9) && (c.max === undefined || v <= c.max + 1e-9))
const quantile = (sorted: number[], q: number) => {
  if (!sorted.length) return 0
  const i = (sorted.length - 1) * q
  const lo = Math.floor(i)
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (i - lo)
}
const share = <T>(xs: T[], p: (x: T) => boolean) => (xs.length ? xs.filter(p).length / xs.length : 0)
const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d

/** A seeded random number generator (mulberry32), so fitting the same text gives the same profile. */
function rng(seed: string) {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** Held out by its text's hash: one in five. */
const heldOut = (text: string) => createHash('sha256').update(text).digest()[0] % 5 === 0

/** The score's inputs for a measured reply: its standardized features, then each function word's rate. */
function inputsOf(m: ReturnType<typeof measure>): number[] {
  const n = m.words.length || 1
  const counts = new Map<string, number>()
  for (const w of m.words) counts.set(w, (counts.get(w) ?? 0) + 1)
  return [...FEATURES.map((k) => m.f[k]), ...FUNCTION_WORDS.map((w) => (100 * (counts.get(w) ?? 0)) / n)]
}
const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))))

/** Logistic regression by gradient descent, classes weighted equally, L2-regularized. */
function fitLogistic(x: number[][], y: number[], o: { epochs?: number; rate?: number; l2?: number; only?: (j: number) => boolean } = {}) {
  const d = x[0]?.length ?? 0
  const mu = Array.from({ length: d }, (_, j) => mean(x.map((r) => r[j])))
  const sigma = Array.from({ length: d }, (_, j) => sd(x.map((r) => r[j])) || 1)
  const z = x.map((r) => r.map((v, j) => (o.only && !o.only(j) ? 0 : (v - mu[j]) / sigma[j])))
  const pos = y.filter((v) => v === 1).length || 1
  const neg = y.length - pos || 1
  const cw = y.map((v) => (v === 1 ? y.length / (2 * pos) : y.length / (2 * neg)))
  const w = new Array<number>(d).fill(0)
  let b = 0
  const rate = o.rate ?? 0.5
  const l2 = o.l2 ?? 1e-3
  for (let e = 0; e < (o.epochs ?? 300); e++) {
    const g = new Array<number>(d).fill(0)
    let gb = 0
    for (let i = 0; i < z.length; i++) {
      let s = b
      for (let j = 0; j < d; j++) s += w[j] * z[i][j]
      const err = (sigmoid(s) - y[i]) * cw[i]
      for (let j = 0; j < d; j++) g[j] += err * z[i][j]
      gb += err
    }
    for (let j = 0; j < d; j++) w[j] -= rate * (g[j] / z.length + l2 * w[j])
    b -= (rate * gb) / z.length
  }
  return { mean: mu, sd: sigma, weights: w, bias: b }
}

const predict = (m: StyleProfile['model'], x: number[]) => sigmoid(m.bias + x.reduce((s, v, j) => s + m.weights[j] * ((v - m.mean[j]) / m.sd[j]), 0))

/** Area under the ROC curve: how often a positive outscores a negative. */
export function auc(pos: number[], neg: number[]): number {
  if (!pos.length || !neg.length) return 0
  const all = [...pos.map((s) => ({ s, p: 1 })), ...neg.map((s) => ({ s, p: 0 }))].sort((a, b) => a.s - b.s)
  let sumPos = 0
  for (let i = 0; i < all.length; ) {
    let j = i
    while (j < all.length && all[j].s === all[i].s) j++
    const avg = (i + j + 1) / 2
    for (let k = i; k < j; k++) if (all[k].p) sumPos += avg
    i = j
  }
  return (sumPos - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length)
}

/** A batch's metrics: each feature's mean, the share of replies with a question/semicolon/dash/contraction/hedge, and each opener's share of sentences. */
function batchMetrics(ms: ReturnType<typeof measure>[], openers: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const k of FEATURES) out[`mean:${k}`] = mean(ms.map((m) => m.f[k]))
  for (const k of ['question_share', 'semicolon_per100', 'dash_per100', 'contraction_per100', 'hedge_per100', 'exclaim_per100'] as const) out[`replies_with:${k}`] = share(ms, (m) => m.f[k] > 0)
  const firsts = ms.flatMap((m) => m.openers)
  for (const w of openers) out[`opener:${w}`] = share(firsts, (x) => x === w)
  return out
}

/** Random batches of `size` from `items`, `n` of them, drawn with `rand`. */
function batches<T>(items: T[], size: number, n: number, rand: () => number): T[][] {
  if (items.length < size) return items.length ? [items] : []
  return Array.from({ length: n }, () => {
    const pick = new Set<number>()
    while (pick.size < size) pick.add(Math.floor(rand() * items.length))
    return [...pick].map((i) => items[i])
  })
}

export interface StyleText {
  text: string
  /** When it was written (ISO): batches are drawn per month, so the bands allow for the agent's drift. */
  at?: string
}

export interface FitOptions {
  /** Replies per batch (default 100, fewer for a small reference). */
  batchSize?: number
  now?: string
}

/** Fit a profile: the agent's replies (reference) against text that isn't its voice (contrast). */
export function fitProfile(reference: StyleText[], contrast: StyleText[], o: FitOptions = {}): StyleProfile {
  const ref = reference.filter((r) => r.text?.trim())
  const con = contrast.filter((r) => r.text?.trim())
  if (ref.length < 50) throw new Error(`a style profile needs at least 50 of the agent's replies; got ${ref.length}`)
  if (con.length < 50) throw new Error(`a style profile needs at least 50 contrast texts (the messages it answered, other voices); got ${con.length}`)
  const m = (xs: StyleText[]) => xs.map((x) => ({ ...x, m: measure(x.text) }))
  const refAll = m(ref)
  const conAll = m(con)
  const [refFit, refHeld] = [refAll.filter((x) => !heldOut(x.text)), refAll.filter((x) => heldOut(x.text))]
  const [conFit, conHeld] = [conAll.filter((x) => !heldOut(x.text)), conAll.filter((x) => heldOut(x.text))]

  // Per-reply checks.
  const checks: StyleCheck[] = []
  for (const k of FEATURES) {
    const vals = refFit.map((x) => x.m.f[k]).sort((a, b) => a - b)
    const nonzero = share(vals, (v) => v !== 0)
    let c: Omit<StyleCheck, 'reference' | 'contrast'>
    if (nonzero < 0.08) c = { feature: k, zero: true }
    else {
      const lo = quantile(vals, 0.025)
      const hi = quantile(vals, 0.975)
      c = lo <= vals[0] ? { feature: k, max: round(hi) } : { feature: k, min: round(lo), max: round(hi) }
    }
    const reference = share(refHeld, (x) => inBand(x.m.f[k], c))
    const contrastPass = share(conHeld, (x) => inBand(x.m.f[k], c))
    if (reference >= 0.94 && reference - contrastPass >= 0.08) checks.push({ ...c, reference: round(reference), contrast: round(contrastPass) })
  }
  const passesAll = (x: { m: ReturnType<typeof measure> }) => checks.every((c) => inBand(x.m.f[c.feature], c))

  // Score.
  const rows = [...refFit.map((x) => ({ x: inputsOf(x.m), y: 1 })), ...conFit.map((x) => ({ x: inputsOf(x.m), y: 0 }))]
  const inputs = [...FEATURES, ...FUNCTION_WORDS.map((w) => `word:${w}`)]
  const model = { inputs, ...fitLogistic(rows.map((r) => r.x), rows.map((r) => r.y)) }
  const words = fitLogistic(rows.map((r) => r.x), rows.map((r) => r.y), { only: (j) => j >= FEATURES.length })
  const scoreOf = (mod: typeof model | (typeof words & { inputs: string[] }), x: { m: ReturnType<typeof measure> }) => predict(mod, inputsOf(x.m))
  const refScores = refHeld.map((x) => scoreOf(model, x))
  const conScores = conHeld.map((x) => scoreOf(model, x))
  const threshold = 0.5

  // Batch checks: bands from random reference batches, drawn month by month when times are known.
  const openerCounts = new Map<string, number>()
  for (const x of refFit) for (const w of x.m.openers) openerCounts.set(w, (openerCounts.get(w) ?? 0) + 1)
  const openers = [...openerCounts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => w)
  const size = Math.max(10, Math.min(o.batchSize ?? 100, Math.floor(refFit.length / 4)))
  const rand = rng(`${ref.length}:${con.length}:${ref[0].text}`)
  const months = new Map<string, typeof refFit>()
  for (const x of refFit) {
    const k = x.at && /^\d{4}-\d{2}/.test(x.at) ? x.at.slice(0, 7) : 'all'
    months.set(k, [...(months.get(k) ?? []), x])
  }
  const groups = [...months.values()].filter((g) => g.length >= size)
  const refBatches = (groups.length >= 2 ? groups : [refFit]).flatMap((g) => batches(g, size, groups.length >= 2 ? 40 : 200, rand)).map((b) => batchMetrics(b.map((x) => x.m), openers))
  const heldSize = Math.max(5, Math.min(size, Math.floor(refHeld.length / 2)))
  const heldBatches = batches(refHeld, heldSize, 100, rand).map((b) => batchMetrics(b.map((x) => x.m), openers))
  const conBatches = batches(conHeld, heldSize, 100, rand).map((b) => batchMetrics(b.map((x) => x.m), openers))
  const batch: BatchCheck[] = []
  for (const metric of Object.keys(refBatches[0] ?? {})) {
    const vals = refBatches.map((b) => b[metric]).sort((a, c) => a - c)
    const band = { min: round(quantile(vals, 0.025), 5), max: round(quantile(vals, 0.975), 5) }
    // Batches smaller than the fitted ones spread wider: widen the band by the ratio of the spreads' standard errors.
    const widen = Math.sqrt(size / heldSize)
    const mid = (band.min + band.max) / 2
    const b = { min: round(mid - ((mid - band.min) * widen), 5), max: round(mid + ((band.max - mid) * widen), 5) }
    const reference = share(heldBatches, (x) => inBand(x[metric], b))
    const contrastPass = share(conBatches, (x) => inBand(x[metric], b))
    if (band.max > band.min && reference >= 0.9 && reference - contrastPass >= 0.2) batch.push({ metric, ...band, reference: round(reference), contrast: round(contrastPass) })
  }
  const batchShare = (bs: Record<string, number>[]) => mean(bs.map((x) => share(batch, (c) => {
    const widen = Math.sqrt(size / heldSize)
    const mid = (c.min + c.max) / 2
    return inBand(x[c.metric], { min: mid - (mid - c.min) * widen, max: mid + (c.max - mid) * widen })
  })))

  return {
    version: 1,
    fittedAt: o.now ?? new Date().toISOString(),
    counts: { reference: ref.length, contrast: con.length },
    checks,
    batch: { size, checks: batch },
    openers,
    model: { inputs: model.inputs, mean: model.mean.map((v) => round(v, 6)), sd: model.sd.map((v) => round(v, 6)), weights: model.weights.map((v) => round(v, 6)), bias: round(model.bias, 6) },
    threshold,
    validation: {
      heldOut: { reference: refHeld.length, contrast: conHeld.length },
      checksPass: { reference: round(share(refHeld, passesAll)), contrast: round(share(conHeld, passesAll)) },
      auc: round(auc(refScores, conScores)),
      aucWords: round(auc(refHeld.map((x) => scoreOf({ ...words, inputs }, x)), conHeld.map((x) => scoreOf({ ...words, inputs }, x)))),
      scorePass: { reference: round(share(refScores, (s) => s >= threshold)), contrast: round(share(conScores, (s) => s >= threshold)) },
      batchPass: { reference: round(batchShare(heldBatches)), contrast: round(batchShare(conBatches)) },
    },
  }
}

export interface ReplyStyle {
  /** Passed every per-reply check. */
  passed: boolean
  failed: { feature: Feature; value: number; zero?: true; min?: number; max?: number }[]
  /** Checks passed, of the profile's. */
  checks: [number, number]
  score: number
  /** Passes: every check, or a score at the profile's threshold or more. */
  pass: boolean
}

/** One reply against a profile. */
export function scoreReply(p: StyleProfile, text: string): ReplyStyle {
  const m = measure(text)
  const failed = p.checks.filter((c) => !inBand(m.f[c.feature], c)).map((c) => ({ feature: c.feature, value: round(m.f[c.feature], 3), ...(c.zero ? { zero: true as const } : {}), ...(c.min !== undefined ? { min: c.min } : {}), ...(c.max !== undefined ? { max: c.max } : {}) }))
  const score = round(predict(p.model, inputsOf(m)), 4)
  return { passed: !failed.length, failed, checks: [p.checks.length - failed.length, p.checks.length], score, pass: !failed.length || score >= p.threshold }
}

export interface BatchStyle {
  replies: number
  metrics: { metric: string; value: number; min: number; max: number; pass: boolean }[]
  /** Batch checks passed, of the profile's. */
  passed: [number, number]
  /** Share of replies passing their per-reply checks, and the mean score. */
  replyPass: number
  meanScore: number
}

/** A batch of replies (a checkpoint's) against a profile. Bands widen for a batch smaller than the fitted size. */
export function scoreBatch(p: StyleProfile, texts: string[]): BatchStyle {
  const ms = texts.filter((t) => t.trim()).map(measure)
  const got = batchMetrics(ms, p.openers)
  const widen = ms.length && ms.length < p.batch.size ? Math.sqrt(p.batch.size / ms.length) : 1
  const metrics = p.batch.checks.map((c) => {
    const mid = (c.min + c.max) / 2
    const min = round(mid - (mid - c.min) * widen, 5)
    const max = round(mid + (c.max - mid) * widen, 5)
    const value = round(got[c.metric] ?? 0, 5)
    return { metric: c.metric, value, min, max, pass: ms.length > 0 && value >= min - 1e-9 && value <= max + 1e-9 }
  })
  const replies = texts.filter((t) => t.trim()).map((t) => scoreReply(p, t))
  return { replies: ms.length, metrics, passed: [metrics.filter((x) => x.pass).length, metrics.length], replyPass: round(share(replies, (r) => r.passed)), meanScore: round(mean(replies.map((r) => r.score))) }
}

/** A profile read back (from a blob, a file): checked enough to score with, else an error. */
export function parseProfile(v: unknown): StyleProfile {
  const p = v as StyleProfile
  if (!p || p.version !== 1 || !Array.isArray(p.checks) || !p.model || !Array.isArray(p.model.weights) || p.model.weights.length !== FEATURES.length + FUNCTION_WORDS.length) throw new Error('not a style profile (version 1)')
  return p
}
