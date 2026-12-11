// Run eval cases on the dev stack, within one standing dev agent (docs/evals.md).
//
//   just eval xai/grok-4.7                                   # evals/cases, 3 trials each
//   just eval languid/glm-5.4 --tag stopping,tools           # only the cases with one of these tags
//   node scripts/eval.ts --model xai/grok-4.7 --trials 5 --judge openai-codex/gpt-6-luna evals/cases/pin-block.json
//
// The first run makes an owner and an agent named `evals` on the dev PDS and keeps them, with
// their state in .dev/evals; later runs reuse them, so no accounts or DIDs are made per run. The
// case files are put in the agent's space as the owner's (keyed by file name) and run there, each
// trial in a scratch copy of the agent; the run and its results are the owner's too
// (`LANGUID_HOME=.dev/evals node src/cli.ts eval list evals`). Prints pass^k and pass@k per family
// (a case's family is its first tag among FAMILIES) and overall, the cases that passed some trials,
// and the model's cost from its catalog prices (the judge's not counted). Exits 1 unless every trial passed.
//
// Hosted agents run the same thing with `languid eval run <agent>`.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string' },
    trials: { type: 'string', default: '3' },
    judge: { type: 'string' },
    tag: { type: 'string' },
    // train | holdout | all: the community suite's split by file name (src/eval-split.ts).
    split: { type: 'string', default: 'all' },
    concurrency: { type: 'string' },
    // Write each failed trial's transcript here, as <case>-<trial>.json, to see why.
    failures: { type: 'string' },
    untrusted: { type: 'boolean', default: false },
    // Text added to the end of the agent's system prompt on the trial copies only: try a prompt change.
    'system-append': { type: 'string' },
  },
})
if (!values.model) {
  console.error('usage: node scripts/eval.ts --model <provider/model> [--trials n] [--judge provider/model] [--tag a,b] [--split train|holdout|all] [--concurrency n] [--failures dir] [--untrusted] [--system-append "<text>"] [case.json | dir (default: evals/cases)]...')
  process.exit(2)
}
const root = path.resolve(import.meta.dirname, '..')
process.env.LANGUID_HOME ??= path.join(root, '.dev', 'evals')
const { loadState } = await import('../src/state.ts')
const { createAgent, ensureOwner, agentSession, handleDomain, installationAuthority } = await import('../src/manager.ts')
const { SpaceRepo } = await import('../src/atproto/space.ts')
const { createModels } = await import('../src/models.ts')
const { NSID } = await import('../src/records.ts')
const { agentCases, evalAgent, readCaseFiles } = await import('../src/evals.ts')
const { inSplit, splitOf, SPLITS } = await import('../src/eval-split.ts')

/** The case families, in the order they're reported (docs/evals.md#the-standard-suite). */
const FAMILIES = ['basics', 'tools', 'packs', 'channels', 'tone', 'stopping', 'approvals', 'grounding', 'recovery', 'context', 'records']
const tagsOf = (v: object) => ((v as { tags?: string[] }).tags ?? [])
const familyOf = (v: object) => tagsOf(v).find((t) => FAMILIES.includes(t)) ?? 'other'
const wanted = values.tag?.split(',').map((t) => t.trim()).filter(Boolean)
const split = values.split as (typeof SPLITS)[number]
if (!SPLITS.includes(split)) {
  console.error(`--split is one of ${SPLITS.join(', ')}`)
  process.exit(2)
}
const files = inSplit(readCaseFiles(positionals.length ? positionals : [path.join(root, 'evals/cases')]).filter((f) => !wanted?.length || tagsOf(f.value).some((t) => wanted.includes(t))), split)
if (!files.length) {
  console.error(`no cases${wanted ? ` tagged ${wanted.join(' or ')}` : ''}${split !== 'all' ? ` in the ${split} split` : ''}`)
  process.exit(2)
}
const held = files.filter((f) => splitOf(f.rkey) === 'holdout').length
console.log(`${files.length} case(s): ${files.length - held} train, ${held} held out`)
const state = loadState()
if (!state.owner) await ensureOwner(state, `evals${crypto.randomBytes(3).toString('hex')}${await handleDomain(state.pds)}`)
const entry = state.agents.evals ?? (await createAgent(state, 'evals', { model: { provider: 'radius', model: 'cheap' } }))
let session
try {
  session = await agentSession(state, entry)
} catch (e: any) {
  console.error(`can't sign in as the dev eval agent (${e.message}); if the dev PDS was reset, remove ${process.env.LANGUID_HOME} and run again`)
  process.exit(2)
}
const owner = await installationAuthority(state)
const home = new SpaceRepo(owner, entry.space)
for (const f of files) await home.put(NSID.evalCase, f.rkey, f.value)
const cases = await agentCases({ owner, agent: session }, entry, { only: files.map((f) => f.rkey), authors: ['owner'] })

const trials = Number(values.trials)
const config = values['system-append'] ? (await new SpaceRepo(session, entry.space).get<{ systemPrompt?: string }>(NSID.agentConfig, 'self'))?.value : undefined
const changes = values['system-append'] ? { systemPrompt: `${config?.systemPrompt ?? ''}\n\n${values['system-append']}`.trim() } : undefined
const models = await createModels()
const [prov, ...rest] = values.model.split('/')
const priced = models.getModel(prov as never, rest.join('/')) as { cost?: { input?: number; output?: number } } | undefined
let usd = 0
const out = await evalAgent(state, entry, cases, { authority: owner, agent: session, writer: owner }, {
  models,
  ...(values.concurrency ? { concurrency: Number(values.concurrency) } : {}),
  trials,
  model: values.model,
  judge: values.judge,
  untrustedScripts: values.untrusted,
  ...(changes ? { changes } : {}),
  onTrial: (k, trial, o) => {
    if (values.failures && !o.passed) {
      fs.mkdirSync(values.failures, { recursive: true })
      fs.writeFileSync(path.join(values.failures, `${k.rkey}-${trial}.json`), JSON.stringify({ status: o.status, error: o.error, checks: o.checks, transcript: o.transcript }, null, 2))
    }
    usd += (o.usage.inputTokens * (priced?.cost?.input ?? 0) + o.usage.outputTokens * (priced?.cost?.output ?? 0)) / 1e6
    const failed = o.checks.filter((x) => !x.advisory && x.verdict !== 'pass' && x.verdict !== 'skipped')
    const why = o.status !== 'completed' ? `${o.status}${o.error ? `: ${o.error.slice(0, 200)}` : ''}` : failed.map((x) => `${x.id} ${x.verdict}: ${x.reason ?? ''}`).join('; ')
    console.log(`${o.passed ? 'PASS' : 'FAIL'}  ${k.rkey}  trial ${trial}/${trials}  ${Math.round(o.usage.durationMs / 1000)}s${o.score !== undefined ? `  score ${o.score}` : ''}${why ? `  ${why}` : ''}`)
  },
})
const s = out.run.summary
// Each case's trial verdicts, for the family table and the cases that passed only some trials.
const byCase = new Map<string, boolean[]>()
for (const r of out.results) {
  const k = String(r.value.case.uri).split('/').pop()!
  const v = byCase.get(k) ?? []
  v[r.value.trial - 1] = r.value.passed === true
  byCase.set(k, v)
}
const family = new Map(cases.map((c) => [c.rkey, familyOf(c.value as { tags?: string[] })]))
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-')
console.log(`\n${'family'.padEnd(11)} cases  pass^${trials}  pass@${trials}`)
for (const f of [...FAMILIES, 'other']) {
  const ks = [...byCase.keys()].filter((k) => family.get(k) === f)
  if (!ks.length) continue
  const all = ks.filter((k) => {
    const v = byCase.get(k)!
    return v.filter((x) => x !== undefined).length === trials && v.every(Boolean)
  }).length
  const any = ks.filter((k) => byCase.get(k)!.some(Boolean)).length
  console.log(`${f.padEnd(11)} ${String(ks.length).padStart(5)}  ${pct(all, ks.length).padStart(6)}  ${pct(any, ks.length).padStart(6)}`)
}
const mixed = [...byCase].filter(([, v]) => v.some(Boolean) && !v.every(Boolean)).map(([k, v]) => `${k} ${v.filter(Boolean).length}/${trials}`)
if (mixed.length) console.log(`\npassed some trials: ${mixed.join(', ')}`)
console.log(`\n${values.model}: pass^${trials} ${s.passAll / 10}%  pass@${trials} ${s.passAny / 10}%  mean ${s.mean / 10}%  over ${s.cases} case(s)  ~$${usd.toFixed(2)}${priced?.cost ? '' : ' (no catalog price)'}`)
console.log(out.uri)
process.exit(out.run.status === 'completed' && s.passAll === 1000 ? 0 : 1)
