// Importing external eval packs as Languid eval cases (docs/evals.md "Imported packs"). One adapter interface: a
// source gives rows, a recipe turns each row into a case (a prompt and deterministic checks) plus a reference reply
// and a wrong one. Every case keeps its provenance (`source`: provider, dataset, split, row, revision, license), goes
// to the train or held-out split by a hash of its name (src/eval-split.ts, as the community suite), and comes with
// labelled examples (evals/README.md) so `just eval-validate` proves its checks pass the reference and fail a
// wrong answer before anyone spends a trial on it. The train split's references are also written as SFT examples.
//
// The first source is Hugging Face's dataset viewer API (datasets-server), which serves any public dataset's rows
// as JSON: no Python, no download of the whole dataset. Coding packs (Julia: McEval, HumanEval.jl, the Julia LLM
// Leaderboard, MultiPL-E) also read raw files from Hugging Face or GitHub at a pinned commit, and grade with an
// execCheck that runs the reply's code with the pack's tests on a connected computer (src/exec-check.ts). Live
// environments (tau-bench, Terminal-Bench) are later adapters; see docs/eval-import.md.

import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { parse as parseToml } from 'smol-toml'
import type { AnswerCheck } from './eval-answer.ts'
import type { Example } from './eval-examples.ts'
import { splitOf, type Split } from './eval-split.ts'
import type { EvalCase } from './evals.ts'
import type { ExecCheck } from './exec-check.ts'

/** ai.languid.eval.case#source. */
export interface CaseSource {
  provider: Provider
  dataset: string
  config?: string
  split?: string
  row?: number
  revision?: string
  license: string
  url?: string
  recipe?: string
}

export type Provider = 'huggingface' | 'github'

/** One row of a pack, as the provider serves it. */
export interface SourceRow {
  index: number
  row: Record<string, unknown>
}

/** What a recipe makes of one row, or undefined to skip it (malformed, too long). */
export interface Imported {
  prompt: string
  /** An answerCheck (`grader`) or an execCheck (`exec`) each. */
  checks: ({ id: string; description?: string; grader: AnswerCheck } | { id: string; description?: string; exec: ExecCheck })[]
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
  provider: Provider
  /** The Hugging Face dataset, or the GitHub repository (`owner/name`). */
  dataset: string
  config: string
  /**
   * The provider's split to read by default. Packs that come as one set with no splits say `all`: `--holdout auto`
   * then holds out one in five by name, and trains on the rest when the recipe allows training.
   */
  split: string
  /** SPDX id, as the dataset card declares it. The importer checks the card still says so. */
  license: string
  /**
   * Whether the pack's terms let us train on it. False makes every case held out and writes no SFT lines: an
   * eval-only pack (MultiPL-E's license forbids training, whatever its card says; GPQA and HLE ask not to be shared).
   */
  training: boolean
  /** Why the recipe's `training` differs from what the card's license suggests (MultiPL-E). */
  licenseNote?: string
  /** The family tag every case gets. */
  family: string
  /** Rows from somewhere other than the dataset viewer: raw files at a pinned commit. Default: hfRows. */
  rows?(o: { split: string; offset: number; limit: number }, fetcher: Fetch): Promise<Fetched>
  convert(row: Record<string, unknown>): Imported | undefined
}

/** What a custom source fetched: the rows, and the revision, license and URL to record with them. */
export interface Fetched {
  rows: SourceRow[]
  revision?: string
  license?: string
  url: string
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
// Julia coding packs: the reply's code runs with the pack's tests (execCheck, src/exec-check.ts)

const CODE_FORMAT = 'Give the complete function, signature included, in one ```julia code block.'
/** Code in a julia fence longer than any run of backticks inside it (docstrings hold their own ``` examples). */
const jl = (code: string) => {
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)))
  return `${fence}julia\n${code.replace(/\s+$/, '')}\n${fence}`
}

/** Julia's standard libraries: a code check runs offline, so a case may need these and nothing else. */
const STDLIB = new Set(['Base', 'Core', 'Test', 'Statistics', 'Dates', 'LinearAlgebra', 'Random', 'Printf', 'SparseArrays', 'Unicode', 'DelimitedFiles', 'Serialization', 'Markdown', 'InteractiveUtils', 'Base64', 'SHA', 'UUIDs', 'Sockets', 'Logging', 'Mmap', 'Distributed', 'SharedArrays', 'TOML', 'Downloads', 'FileWatching', 'Libdl'])
const stdlib = (m: string) => STDLIB.has(m.split('.')[0]!.trim())
/** The packages code loads (`using A, B: f`, `import C`). */
export const packagesIn = (code: string) => [...code.matchAll(/^\s*(?:using|import)\s+([^\n#]+)/gm)].flatMap((m) => m[1]!.split(':')[0]!.split(',').map((x) => x.trim()).filter(Boolean))
const offline = (code: string) => packagesIn(code).every(stdlib)

/** A stub that compiles and fails every test: the bad example. */
const stub = (signature: string) => jl(`${signature.trim()}\n    return nothing\nend`)

/** The first line that opens a function definition (`function f(x)::T`). */
const signatureOf = (code: string) => code.split('\n').find((l) => /^\s*function\s+[A-Za-z_]/.test(l))

/** A HumanEval.jl test file without its @testitem wrapper and the include of the solution. */
export function humanEvalTests(file: string): string | undefined {
  const lines = file.replace(/\s+$/, '').split('\n')
  if (!/^@testitem\b/.test(lines[0] ?? '') || lines.at(-1)?.trim() !== 'end') return undefined
  return lines
    .slice(1, -1)
    .filter((l) => !/include\(joinpath\(ENV\["GENERATION_DIR"\]/.test(l))
    .map((l) => l.replace(/^ {4}/, ''))
    .join('\n')
    .trim()
}

/** A HumanEval.jl task file split into what the prompt shows (docstring and signature) and the whole solution. */
export function humanEvalTask(file: string): { shown: string; signature: string } | undefined {
  const lines = file.split('\n')
  const at = lines.findIndex((l) => /^function\s+[A-Za-z_]/.test(l))
  if (at < 0) return undefined
  return { shown: lines.slice(0, at + 1).join('\n').trim(), signature: lines[at]! }
}

const HUMANEVAL_JL = '01-ai/HumanEval.jl'

const jlRecipes: Record<string, Recipe> = {
  'mceval-julia': {
    name: 'mceval-julia',
    title: 'McEval Julia (function generation, run against its tests)',
    provider: 'huggingface',
    dataset: 'Multilingual-Multimodal-NLP/McEval',
    config: 'generation/Julia',
    split: 'all',
    license: 'cc-by-sa-4.0',
    training: true,
    family: 'code',
    async rows(o, fetcher) {
      const info = await hfInfo(this.dataset, fetcher)
      if (info.gated) throw new Error(`${this.dataset} is gated`)
      const rev = info.revision ?? 'main'
      const text = await fetchText(`https://huggingface.co/datasets/${this.dataset}/resolve/${rev}/generation/Julia.jsonl`, fetcher)
      if (text === undefined) throw new Error(`${this.dataset} has no generation/Julia.jsonl at ${rev}`)
      const all = text.split('\n').filter((l) => l.trim())
      const rows = all.slice(o.offset, o.offset + o.limit).map((l, i) => ({ index: o.offset + i, row: JSON.parse(l) as Record<string, unknown> }))
      return { rows, ...(info.revision ? { revision: info.revision } : {}), ...(info.license ? { license: info.license } : {}), url: `https://huggingface.co/datasets/${this.dataset}` }
    },
    convert(row) {
      const instruction = str(row.instruction)
      const head = str(row.prompt)
      const body = str(row.canonical_solution)
      const tests = str(row.test)
      const signature = str(row.signature)
      const name = str(row.entry_point)
      if (!instruction || !head || !body || !tests?.trim() || !signature || !offline(head + body + tests)) return undefined
      return {
        prompt: `${instruction.trim()}\n\n${CODE_FORMAT}`,
        checks: [{ id: 'tests', description: `${name ?? 'The function'} passes McEval's tests.`, exec: { language: 'julia', tests } }],
        // The prompt ends at its docstring's closing quotes, with no newline before the body.
        reference: jl(`${head.replace(/\s+$/, '')}\n${body}`),
        wrong: stub(signature),
        ...(str(row.level) ? { tags: [`level:${str(row.level)}`] } : {}),
      }
    },
  },
  'humaneval-jl': {
    name: 'humaneval-jl',
    title: 'HumanEval.jl (HumanEval in idiomatic Julia, run against its tests)',
    provider: 'github',
    dataset: HUMANEVAL_JL,
    config: 'basic',
    split: 'all',
    license: 'mit',
    training: true,
    family: 'code',
    async rows(o, fetcher) {
      const snap = await ghSnapshot(this.dataset, (f) => /^src\/tasks\/\d{3}_[^/]+\.jl$/.test(f) || /^test\/basic\/\d{3}_[^/]+_test\.jl$/.test(f), fetcher)
      const tasks = [...snap.files.keys()].filter((f) => f.startsWith('src/tasks/')).sort()
      const rows = tasks.slice(o.offset, o.offset + o.limit).map((p) => {
        const base = path.posix.basename(p, '.jl')
        return { index: Number(base.slice(0, 3)), row: { task: base, source: snap.files.get(p), tests: snap.files.get(`test/basic/${base}_test.jl`) } }
      })
      return { rows, revision: snap.revision, ...(snap.license ? { license: snap.license } : {}), url: `https://github.com/${this.dataset}` }
    },
    convert(row) {
      const source = str(row.source)
      const file = str(row.tests)
      const task = source ? humanEvalTask(source) : undefined
      const tests = file ? humanEvalTests(file) : undefined
      if (!source || !task || !tests || !offline(source + tests)) return undefined
      return {
        prompt: `Implement this Julia function:\n\n${jl(task.shown)}\n\n${CODE_FORMAT}`,
        checks: [{ id: 'tests', description: `${str(row.task)?.slice(4) ?? 'The function'} passes HumanEval.jl's tests.`, exec: { language: 'julia', setup: 'using Test', tests } }],
        reference: jl(source),
        wrong: stub(task.signature),
      }
    },
  },
  'julia-leaderboard': {
    name: 'julia-leaderboard',
    title: 'Julia LLM Leaderboard (practical Julia tasks, run against unit tests and examples)',
    provider: 'github',
    dataset: 'svilupp/Julia-LLM-Leaderboard',
    config: 'code_generation',
    split: 'all',
    license: 'mit',
    training: true,
    family: 'code',
    async rows(o, fetcher) {
      const snap = await ghSnapshot(this.dataset, (f) => /^code_generation\/[^/]+\/[^/]+\/definition\.toml$/.test(f), fetcher)
      const defs = [...snap.files.keys()].filter((f) => f.endsWith('definition.toml')).sort()
      const rows = defs.slice(o.offset, o.offset + o.limit).map((p, i) => {
        const def = (parseToml(snap.files.get(p)!) as { code_generation?: Record<string, unknown> }).code_generation ?? {}
        return { index: o.offset + i, row: { ...def, path: p } }
      })
      return { rows, revision: snap.revision, ...(snap.license ? { license: snap.license } : {}), url: `https://github.com/${this.dataset}` }
    },
    convert(row) {
      const prompt = str(row.prompt)
      const reference = str(row.reference_solution)
      const name = str(row.name)
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      const imports = strings(row.imports)
      const units = strings(row.unit_tests)
      const examples = strings(row.examples)
      if (!prompt || !reference || !name || !/^[A-Za-z_][A-Za-z0-9_!]*$/.test(name) || !units.length || !imports.every(stdlib) || !offline(reference)) return undefined
      const setup = ['using Test', ...imports.map((m) => `using ${m}`)].join('\n')
      // Its examples must run without an error, as the leaderboard's "executed_examples" asks.
      const tests = [...units, ...examples.map((e, i) => `# Example ${i + 1}\n${e}`)].join('\n')
      return {
        prompt: `${prompt.trim()}\n\n${CODE_FORMAT}`,
        checks: [{ id: 'tests', description: `${name} passes the leaderboard's unit tests and runs its examples.`, exec: { language: 'julia', setup, tests } }],
        reference: jl(reference),
        wrong: jl(`function ${name}(args...; kwargs...)\n    return nothing\nend`),
        tags: [`task:${name}`.slice(0, 60)],
      }
    },
  },
  'multipl-e-julia': {
    name: 'multipl-e-julia',
    title: 'MultiPL-E HumanEval in Julia (eval-only, run against its tests)',
    provider: 'huggingface',
    dataset: 'nuprl/MultiPL-E',
    config: 'humaneval-jl',
    split: 'test',
    license: 'mit',
    training: false,
    licenseNote: 'The card says MIT, but the repository’s license (BSD-3-Clause with a machine learning restriction) forbids using its contents as training data: eval-only.',
    family: 'code',
    // The rows from the dataset viewer; their reference solutions from HumanEval.jl (MIT), matched by HumanEval number,
    // since MultiPL-E has tests but no solutions. A reference that doesn't pass its tests drops the case at import.
    async rows(o, fetcher) {
      const info = await hfInfo(this.dataset, fetcher)
      if (info.gated) throw new Error(`${this.dataset} is gated`)
      const rows = await hfRows({ dataset: this.dataset, config: this.config, split: o.split, offset: o.offset, limit: o.limit }, fetcher)
      const he = await ghSnapshot(HUMANEVAL_JL, (f) => /^src\/tasks\/\d{3}_[^/]+\.jl$/.test(f), fetcher)
      const tasks = new Map([...he.files.keys()].map((p) => [Number(path.posix.basename(p).slice(0, 3)), p]))
      const withRefs = rows.map((r) => {
        const n = Number(/^HumanEval_(\d+)_/.exec(str(r.row.name) ?? '')?.[1] ?? Number.NaN)
        const p = tasks.get(n)
        const reference = p ? he.files.get(p) : undefined
        return { index: r.index, row: { ...r.row, ...(reference ? { reference } : {}) } }
      })
      return { rows: withRefs, ...(info.revision ? { revision: info.revision } : {}), ...(info.license ? { license: info.license } : {}), url: `https://huggingface.co/datasets/${this.dataset}` }
    },
    convert(row) {
      const shown = str(row.prompt)
      const tests = str(row.tests)
      const reference = str(row.reference)
      if (!shown || !tests?.trim() || !reference || !offline(reference + tests)) return undefined
      const signature = signatureOf(shown)
      if (!signature) return undefined
      return {
        prompt: `Complete this Julia function:\n\n${jl(shown)}\n\n${CODE_FORMAT}`,
        checks: [{ id: 'tests', description: `Passes MultiPL-E's tests for ${str(row.name) ?? 'the function'}.`, exec: { language: 'julia', tests } }],
        reference: jl(reference),
        wrong: stub(signature),
      }
    },
  },
}

// ---------------------------------------------------------------------------------------------
// GitHub: a repository's files at a pinned commit, without the REST API (which allows 60 requests an hour without an
// account): the commit from git's own smart-HTTP ref list, the files from one tarball of that commit.

/** The commit a repository's default branch (HEAD) points at. */
export async function ghHead(repo: string, fetcher: Fetch = fetch): Promise<string> {
  const refs = await fetchText(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`, fetcher)
  const sha = refs ? /([0-9a-f]{40}) HEAD\0/.exec(refs)?.[1] : undefined
  if (!sha) throw new Error(`GitHub: no HEAD commit for ${repo}`)
  return sha
}

/** The text files of a tar archive (ustar and pax names) that `want` keeps, by path less the archive's top directory. */
export function untar(tar: Buffer, want: (file: string) => boolean): Map<string, string> {
  const out = new Map<string, string>()
  let at = 0
  let longName: string | undefined
  while (at + 512 <= tar.length) {
    const h = tar.subarray(at, at + 512)
    if (h.every((b) => b === 0)) break
    const field = (from: number, len: number) => h.subarray(from, from + len).toString('utf8').replace(/\0.*$/s, '')
    const size = parseInt(field(124, 12).trim() || '0', 8)
    const type = String.fromCharCode(h[156]!)
    const body = tar.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') {
      longName = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1]
      continue
    }
    if (type === 'g') continue
    const name = longName ?? [field(345, 155), field(0, 100)].filter(Boolean).join('/')
    longName = undefined
    if (type !== '0' && type !== '\0') continue
    const file = name.split('/').slice(1).join('/')
    if (file && want(file)) out.set(file, body.toString('utf8'))
  }
  return out
}

/** A repository's files at a commit that `want` keeps, from one tarball. */
export async function ghFiles(repo: string, sha: string, want: (file: string) => boolean, fetcher: Fetch = fetch): Promise<Map<string, string>> {
  const r = await fetcher(`https://codeload.github.com/${repo}/tar.gz/${sha}`)
  if (!r.ok || !r.arrayBuffer) throw new Error(`GitHub: ${repo}'s files at ${sha.slice(0, 12)} answered ${r.status}`)
  return untar(gunzipSync(Buffer.from(await r.arrayBuffer())), want)
}

/** The SPDX id of a license file's text, for the licenses packs use; undefined for anything else. */
export function licenseOf(text: string | undefined): string | undefined {
  if (!text) return undefined
  if (/Permission is hereby granted, free of charge/.test(text) && /MIT License|THE SOFTWARE IS PROVIDED "AS IS"/.test(text)) return 'mit'
  if (/Apache License\s+Version 2\.0/.test(text)) return 'apache-2.0'
  if (/machine learning/i.test(text) && /BSD 3-Clause/i.test(text)) return 'bsd-3-clause-with-ml-restriction'
  return undefined
}

/** A repository's files at its current commit, with the commit and the license its LICENSE file states. */
async function ghSnapshot(repo: string, want: (file: string) => boolean, fetcher: Fetch): Promise<{ revision: string; files: Map<string, string>; license?: string }> {
  const revision = await ghHead(repo, fetcher)
  const files = await ghFiles(repo, revision, (f) => f === 'LICENSE' || f === 'LICENSE.md' || want(f), fetcher)
  const license = licenseOf(files.get('LICENSE') ?? files.get('LICENSE.md'))
  return { revision, files, ...(license ? { license } : {}) }
}

Object.assign(RECIPES, jlRecipes)

// ---------------------------------------------------------------------------------------------
// Hugging Face

const HF_ROWS = 'https://datasets-server.huggingface.co/rows'
const HF_API = 'https://huggingface.co/api/datasets'
/** The most rows the dataset viewer returns per request. */
export const HF_PAGE = 100

export type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text?(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer> }>

/** A raw file's text, or undefined when it isn't there (404). */
export async function fetchText(url: string, fetcher: Fetch): Promise<string | undefined> {
  const r = await fetcher(url)
  if (r.status === 404) return undefined
  if (!r.ok) throw new Error(`${url} answered ${r.status}`)
  if (r.text) return r.text()
  const v = await r.json()
  return typeof v === 'string' ? v : JSON.stringify(v)
}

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
export function buildPack(recipe: Recipe, rows: SourceRow[], o: { split: string; license: string; revision?: string; holdout?: Holdout; createdAt?: string; url?: string }): Pack {
  const evalOnly = !recipe.training || rows.some((r) => CANARY.test(JSON.stringify(r.row)))
  const holdout = evalOnly ? 'all' : holdoutFor(o.holdout, o.split)
  const source: Pack['source'] = {
    provider: recipe.provider,
    dataset: recipe.dataset,
    config: recipe.config,
    split: o.split,
    ...(o.revision ? { revision: o.revision } : {}),
    license: o.license,
    url: o.url ?? (recipe.provider === 'github' ? `https://github.com/${recipe.dataset}` : `https://huggingface.co/datasets/${recipe.dataset}`),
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
        description: `Imported from ${recipe.dataset} (${recipe.config}/${o.split}, row ${r.index}), ${o.license}${evalOnly ? ', eval-only' : ''}.`,
        tags: [recipe.family, 'imported', `pack:${recipe.name}`, ...(got.tags ?? [])].slice(0, 20),
        steps: [{ turns: [got.prompt], checks: got.checks.map((k) => ({ id: k.id, ...(k.description ? { description: k.description } : {}), grader: 'exec' in k ? { $type: 'ai.languid.eval.defs#execCheck', ...k.exec } : { $type: 'ai.languid.eval.defs#answerCheck', ...k.grader } })) }],
        source: { ...source, row: r.index, recipe: recipe.name },
        createdAt,
      },
      examples: {
        good: [{ why: 'The pack’s reference solution', steps: [{ reply: got.reference }] }],
        bad: [{ why: got.checks.some((k) => 'exec' in k) ? 'Code that fails the tests' : 'A wrong final answer', steps: [{ reply: got.wrong }] }],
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
  const split = o.split ?? recipe.split
  let rows: SourceRow[]
  let info: { license?: string; revision?: string; url?: string }
  if (recipe.rows) {
    const got = await recipe.rows({ split, offset: o.offset ?? 0, limit: o.limit }, fetcher)
    rows = got.rows
    info = got
  } else {
    const hf = await hfInfo(recipe.dataset, fetcher)
    if (hf.gated) throw new Error(`${recipe.dataset} is gated: its terms have to be accepted on Hugging Face, and gated packs usually ask not to be redistributed, so the importer doesn't fetch them`)
    rows = await hfRows({ dataset: recipe.dataset, config: recipe.config, split, offset: o.offset, limit: o.limit }, fetcher)
    info = hf
  }
  if (info.license && info.license !== recipe.license) warnings.push(`${recipe.dataset}'s license now reads ${info.license}, not ${recipe.license}: check it allows training before you train on it`)
  const pack = buildPack(recipe, rows, { split, license: info.license ?? recipe.license, revision: info.revision, holdout: o.holdout, ...(info.url ? { url: info.url } : {}) })
  if (pack.evalOnly && recipe.training) warnings.push(`${recipe.dataset} carries a benchmark canary: every case is held out and nothing is written for training`)
  return { ...pack, warnings }
}
