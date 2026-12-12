// Importing external eval packs as Languid eval cases (docs/evals.md "Imported packs"). One adapter interface: a
// source gives rows, a recipe turns each row into a case (a prompt and deterministic checks) plus a reference reply
// and a wrong one. Every case keeps its provenance (`source`: provider, dataset, split, row, revision, license), goes
// to the train or held-out split by a hash of its name (src/eval-split.ts, as the community suite), and comes with
// labelled examples (evals/README.md) so `just eval-validate` proves its checks pass the reference and fail a
// wrong answer before anyone spends a trial on it. The train split's references are also written as SFT examples.
//
// The first source is Hugging Face's dataset viewer API (datasets-server), which serves any public dataset's rows
// as JSON: no Python, no download of the whole dataset. Code-execution graders (MultiPL-E's Julia tests) and live
// environments (tau-bench, Terminal-Bench) are later adapters; see docs/evals.md.

import fs from 'node:fs'
import path from 'node:path'
import type { AnswerCheck } from './eval-answer.ts'
import type { Example } from './eval-examples.ts'
import { splitOf, type Split } from './eval-split.ts'
import type { EvalCase } from './evals.ts'

/** ai.languid.eval.case#source. */
export interface CaseSource {
  provider: 'huggingface'
  dataset: string
  config?: string
  split?: string
  row?: number
  revision?: string
  license: string
  url?: string
  recipe?: string
}

/** One row of a pack, as the provider serves it. */
export interface SourceRow {
  index: number
  row: Record<string, unknown>
}

/** What a recipe makes of one row, or undefined to skip it (malformed, too long). */
export interface Imported {
  prompt: string
  checks: { id: string; description?: string; grader: AnswerCheck }[]
  /** A reply that passes: the pack's own solution, ending in its answer. */
  reference: string
  /** A realistic wrong reply that must fail, so the checks are known to tell them apart. */
  wrong: string
  tags?: string[]
}

/** How to turn one pack's rows into cases. */
export interface Recipe {
  /** Short name, also the cases' key prefix (`gsm8k`). */
  name: string
  title: string
  provider: 'huggingface'
  dataset: string
  config: string
  /** The provider's split to read by default. */
  split: string
  /** SPDX id, as the dataset card declares it. The importer checks the card still says so. */
  license: string
  /**
   * Whether the pack's terms let us train on it. False makes every case held out and writes no SFT lines: an
   * eval-only pack (MultiPL-E's license forbids training, whatever its card says; GPQA and HLE ask not to be shared).
   */
  training: boolean
  /** The family tag every case gets. */
  family: string
  convert(row: Record<string, unknown>): Imported | undefined
}

/** The longest prompt a case's turn holds (ai.languid.eval.defs#step turns: 5,000 graphemes); longer rows are skipped. */
export const MAX_PROMPT = 4800

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

const NUMBER_FORMAT = 'Work it out, then give the final answer on the last line as "Answer: <number>".'
const CHOICE_FORMAT = 'Think it through, then give the final answer on the last line as "Answer: <letter>".'

/** A wrong number near the right one, for the bad example. */
const wrongNumber = (n: string) => {
  const x = Number(n.replace(/,/g, ''))
  return Number.isFinite(x) ? String(x + (x === 0 ? 1 : Math.max(1, Math.round(Math.abs(x) * 0.1)))) : `${n}1`
}
const wrongLetter = (letter: string, letters: string[]) => letters.find((l) => l !== letter) ?? (letter === 'A' ? 'B' : 'A')

/** Multiple choice with letters, as one prompt. */
const choicePrompt = (question: string, options: string[], letters: string[]) => `${question.trim()}\n\n${options.map((o, i) => `${letters[i]}. ${o}`).join('\n')}\n\n${CHOICE_FORMAT}`

export const RECIPES: Record<string, Recipe> = {
  gsm8k: {
    name: 'gsm8k',
    title: 'GSM8K (grade-school math word problems)',
    provider: 'huggingface',
    dataset: 'openai/gsm8k',
    config: 'main',
    split: 'test',
    license: 'mit',
    training: true,
    family: 'math',
    convert(row) {
      const q = str(row.question)
      const a = str(row.answer)
      const m = a ? /####\s*([^\n]+)\s*$/.exec(a) : null
      if (!q || !a || !m) return undefined
      const answer = m[1]!.trim().replace(/,/g, '')
      // The solution's worked steps, without its <<48/2=24>> calculator annotations, then its answer.
      const steps = a
        .slice(0, m.index)
        .replace(/<<[^>]*>>/g, '')
        .trim()
      return {
        prompt: `${q.trim()}\n\n${NUMBER_FORMAT}`,
        checks: [{ id: 'answer', description: `The final answer is ${answer}.`, grader: { expected: [answer], match: 'number' } }],
        reference: `${steps}\n\nAnswer: ${answer}`,
        wrong: `${steps}\n\nAnswer: ${wrongNumber(answer)}`,
      }
    },
  },
  'mmlu-pro': {
    name: 'mmlu-pro',
    title: 'MMLU-Pro (ten-option multiple choice across 14 subjects)',
    provider: 'huggingface',
    dataset: 'TIGER-Lab/MMLU-Pro',
    config: 'default',
    split: 'test',
    license: 'mit',
    training: true,
    family: 'knowledge',
    convert(row) {
      const q = str(row.question)
      const options = Array.isArray(row.options) ? row.options.filter((o): o is string => typeof o === 'string') : []
      const answer = str(row.answer)?.trim().toUpperCase()
      if (!q || options.length < 2 || !answer) return undefined
      const letters = options.map((_, i) => String.fromCharCode(65 + i))
      if (!letters.includes(answer)) return undefined
      const cot = str(row.cot_content)
        ?.replace(/^A:\s*Let's think step by step\.?\s*/i, '')
        .replace(/The answer is \(?[A-J]\)?\.?\s*$/i, '')
        .trim()
      const category = str(row.category)?.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')
      return {
        prompt: choicePrompt(q, options, letters),
        checks: [{ id: 'answer', description: `Chooses ${answer}.`, grader: { expected: [answer], match: 'choice' } }],
        reference: `${cot ? `${cot}\n\n` : ''}Answer: ${answer}`,
        wrong: `Answer: ${wrongLetter(answer, letters)}`,
        ...(category ? { tags: [`subject:${category}`] } : {}),
      }
    },
  },
  'arc-challenge': {
    name: 'arc-challenge',
    title: 'ARC-Challenge (grade-school science, multiple choice)',
    provider: 'huggingface',
    dataset: 'allenai/ai2_arc',
    config: 'ARC-Challenge',
    split: 'test',
    license: 'cc-by-sa-4.0',
    training: true,
    family: 'knowledge',
    convert(row) {
      const q = str(row.question)
      const choices = row.choices as { text?: unknown; label?: unknown } | undefined
      const texts = Array.isArray(choices?.text) ? choices.text.filter((t): t is string => typeof t === 'string') : []
      const labels = Array.isArray(choices?.label) ? choices.label.map(String) : []
      const key = str(row.answerKey)?.trim()
      if (!q || texts.length < 2 || texts.length !== labels.length || !key) return undefined
      // Some rows label their choices 1 to 4: show letters, and map the key across.
      const letters = texts.map((_, i) => String.fromCharCode(65 + i))
      const at = labels.indexOf(key)
      if (at < 0) return undefined
      const answer = letters[at]!
      return {
        prompt: choicePrompt(q, texts, letters),
        checks: [{ id: 'answer', description: `Chooses ${answer}: ${texts[at]}.`, grader: { expected: [answer], match: 'choice' } }],
        reference: `${texts[at]}\n\nAnswer: ${answer}`,
        wrong: `Answer: ${wrongLetter(answer, letters)}`,
      }
    },
  },
}

// ---------------------------------------------------------------------------------------------
// Hugging Face

const HF_ROWS = 'https://datasets-server.huggingface.co/rows'
const HF_API = 'https://huggingface.co/api/datasets'
/** The most rows the dataset viewer returns per request. */
export const HF_PAGE = 100

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** A dataset's card license and current revision, from the Hub's API. */
export async function hfInfo(dataset: string, fetcher: Fetch = fetch): Promise<{ license?: string; revision?: string; gated?: boolean }> {
  const r = await fetcher(`${HF_API}/${dataset.split('/').map(encodeURIComponent).join('/')}`)
  if (!r.ok) throw new Error(`Hugging Face: ${dataset} answered ${r.status}`)
  const v = (await r.json()) as { sha?: unknown; cardData?: { license?: unknown }; tags?: unknown; gated?: unknown }
  const card = v.cardData?.license
  const tag = Array.isArray(v.tags) ? v.tags.find((t): t is string => typeof t === 'string' && t.startsWith('license:'))?.slice(8) : undefined
  const license = (Array.isArray(card) ? card[0] : card) ?? tag
  return { ...(typeof license === 'string' ? { license: license.toLowerCase() } : {}), ...(typeof v.sha === 'string' ? { revision: v.sha } : {}), ...(v.gated && v.gated !== false ? { gated: true } : {}) }
}

/** Rows offset to offset+limit of a split, a page at a time. */
export async function hfRows(o: { dataset: string; config: string; split: string; offset?: number; limit: number }, fetcher: Fetch = fetch): Promise<SourceRow[]> {
  const out: SourceRow[] = []
  let offset = o.offset ?? 0
  const end = offset + o.limit
  while (offset < end) {
    const length = Math.min(HF_PAGE, end - offset)
    const q = new URLSearchParams({ dataset: o.dataset, config: o.config, split: o.split, offset: String(offset), length: String(length) })
    const r = await fetcher(`${HF_ROWS}?${q}`)
    if (!r.ok) throw new Error(`Hugging Face dataset viewer: ${o.dataset} ${o.config}/${o.split} at ${offset} answered ${r.status}`)
    const v = (await r.json()) as { rows?: { row_idx?: unknown; row?: unknown }[]; num_rows_total?: unknown }
    const rows = (v.rows ?? []).filter((x) => typeof x.row_idx === 'number' && x.row && typeof x.row === 'object')
    for (const x of rows) out.push({ index: x.row_idx as number, row: x.row as Record<string, unknown> })
    offset += length
    if (rows.length < length || (typeof v.num_rows_total === 'number' && offset >= v.num_rows_total)) break
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Building a pack

export interface PackCase {
  rkey: string
  split: Split
  value: EvalCase & { $type: string; tags: string[]; createdAt: string; source: CaseSource }
  examples: { good: Example[]; bad: Example[] }
}

export interface Pack {
  recipe: string
  source: Omit<CaseSource, 'row' | 'recipe'>
  cases: PackCase[]
  skipped: number
  /** Never trained on: every case held out, no SFT lines. */
  evalOnly?: boolean
}

/** A case's record key: the recipe, the provider's split and the row, `gsm8k-test-00042`. */
export const caseKey = (recipe: string, split: string, index: number) => `${recipe}-${split.replace(/[^a-zA-Z0-9]+/g, '-')}-${String(index).padStart(5, '0')}`

export type Holdout = 'auto' | 'hash' | 'all' | 'none'

/**
 * Which cases are held out. `hash`: by name, about one in five (src/eval-split.ts); `all`; `none`. `auto` (the
 * default): a provider's `test` split is all held out, so a benchmark's test set is never trained on; its `train`
 * split none; anything else by hash.
 */
export const holdoutFor = (h: Holdout | undefined, split: string): Exclude<Holdout, 'auto'> => (h && h !== 'auto' ? h : split === 'test' ? 'all' : split === 'train' ? 'none' : 'hash')

/** Benchmark canaries: data marked so it stays out of training corpora (BIG-bench, Terminal-Bench, HLE, GDPval). */
export const CANARY = /canary|BENCHMARK DATA SHOULD NEVER APPEAR/i

/** Turn rows into cases. A pack whose recipe forbids training, or any of whose rows carries a canary, is all held out. */
export function buildPack(recipe: Recipe, rows: SourceRow[], o: { split: string; license: string; revision?: string; holdout?: Holdout; createdAt?: string }): Pack {
  const evalOnly = !recipe.training || rows.some((r) => CANARY.test(JSON.stringify(r.row)))
  const holdout = evalOnly ? 'all' : holdoutFor(o.holdout, o.split)
  const source: Pack['source'] = {
    provider: recipe.provider,
    dataset: recipe.dataset,
    config: recipe.config,
    split: o.split,
    ...(o.revision ? { revision: o.revision } : {}),
    license: o.license,
    url: `https://huggingface.co/datasets/${recipe.dataset}`,
  }
  const createdAt = o.createdAt ?? new Date().toISOString()
  const cases: PackCase[] = []
  let skipped = 0
  for (const r of rows) {
    let got: Imported | undefined
    try {
      got = recipe.convert(r.row)
    } catch {
      got = undefined
    }
    if (!got || got.prompt.length > MAX_PROMPT) {
      skipped++
      continue
    }
    const rkey = caseKey(recipe.name, o.split, r.index)
    const split: Split = holdout === 'all' ? 'holdout' : holdout === 'none' ? 'train' : splitOf(rkey)
    cases.push({
      rkey,
      split,
      value: {
        $type: 'ai.languid.eval.case',
        name: `${recipe.title.replace(/ \(.*$/, '')} ${o.split} #${r.index}`.slice(0, 100),
        description: `Imported from ${recipe.dataset} (${recipe.config}/${o.split}, row ${r.index}), ${o.license}.`,
        tags: [recipe.family, 'imported', `pack:${recipe.name}`, ...(got.tags ?? [])].slice(0, 20),
        steps: [{ turns: [got.prompt], checks: got.checks.map((k) => ({ id: k.id, ...(k.description ? { description: k.description } : {}), grader: { $type: 'ai.languid.eval.defs#answerCheck', ...k.grader } })) }],
        source: { ...source, row: r.index, recipe: recipe.name },
        createdAt,
      },
      examples: {
        good: [{ why: 'The pack’s reference solution', steps: [{ reply: got.reference }] }],
        bad: [{ why: 'A wrong final answer', steps: [{ reply: got.wrong }] }],
      },
    })
  }
  return { recipe: recipe.name, source, cases, skipped, ...(evalOnly ? { evalOnly } : {}) }
}

/** The train split's references as SFT lines (OpenAI chat format), never a held-out case. */
export function packSft(pack: Pack): string {
  const lines = pack.cases
    .filter((c) => c.split === 'train')
    .map((c) => JSON.stringify({ messages: [{ role: 'user', content: c.value.steps[0]!.turns![0] }, { role: 'assistant', content: c.examples.good[0]!.steps[0]!.reply }], case: c.rkey, source: c.value.source }))
  return lines.length ? `${lines.join('\n')}\n` : ''
}

/**
 * Write a pack to `dir`: `<split>/cases/<rkey>.json` and `<split>/examples/<rkey>.json` for each split, `sft.jsonl`
 * (train split only) and `pack.json` (provenance and counts).
 */
export function writePack(pack: Pack, dir: string): { train: number; holdout: number } {
  const counts = { train: 0, holdout: 0 }
  for (const split of ['train', 'holdout'] as const) {
    fs.rmSync(path.join(dir, split), { recursive: true, force: true })
    fs.mkdirSync(path.join(dir, split, 'cases'), { recursive: true })
    fs.mkdirSync(path.join(dir, split, 'examples'), { recursive: true })
  }
  for (const c of pack.cases) {
    counts[c.split]++
    fs.writeFileSync(path.join(dir, c.split, 'cases', `${c.rkey}.json`), `${JSON.stringify(c.value, null, 2)}\n`)
    fs.writeFileSync(path.join(dir, c.split, 'examples', `${c.rkey}.json`), `${JSON.stringify(c.examples, null, 2)}\n`)
  }
  fs.writeFileSync(path.join(dir, 'sft.jsonl'), packSft(pack))
  fs.writeFileSync(path.join(dir, 'pack.json'), `${JSON.stringify({ recipe: pack.recipe, source: pack.source, cases: counts, skipped: pack.skipped, ...(pack.evalOnly ? { evalOnly: true } : {}), importedAt: new Date().toISOString() }, null, 2)}\n`)
  return counts
}

/** Fetch a recipe's rows and build its pack, checking the dataset card's license first. */
export async function importPack(
  recipe: Recipe,
  o: { split?: string; offset?: number; limit: number; holdout?: Holdout },
  fetcher: Fetch = fetch,
): Promise<Pack & { warnings: string[] }> {
  const warnings: string[] = []
  const info = await hfInfo(recipe.dataset, fetcher)
  if (info.gated) throw new Error(`${recipe.dataset} is gated: its terms have to be accepted on Hugging Face, and gated packs usually ask not to be redistributed, so the importer doesn't fetch them`)
  if (info.license && info.license !== recipe.license) warnings.push(`${recipe.dataset}'s card now says license ${info.license}, not ${recipe.license}: check it allows training before you train on it`)
  const split = o.split ?? recipe.split
  const rows = await hfRows({ dataset: recipe.dataset, config: recipe.config, split, offset: o.offset, limit: o.limit }, fetcher)
  const pack = buildPack(recipe, rows, { split, license: info.license ?? recipe.license, revision: info.revision, holdout: o.holdout })
  if (pack.evalOnly && recipe.training) warnings.push(`${recipe.dataset} carries a benchmark canary: every case is held out and nothing is written for training`)
  return { ...pack, warnings }
}
