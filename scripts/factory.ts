// Run the product factory's specs on the dev stack (docs/factory.md).
//
//   just factory anthropic/claude-sonnet-5-5 --judge openai-codex/gpt-6-luna
//   node scripts/factory.ts --model anthropic/claude-sonnet-5-5 --trials 3 evals/factory/wordfreq
//
// Trials run at once: --concurrency auto (the default) starts at 4 and adapts to the machine and to
// the provider's rate limits (src/pool.ts); --concurrency n fixes it.
//
// The first run makes an owner and an agent named `factory` on the dev PDS and keeps them, with
// their state in .dev/factory; later runs reuse them. Each trial forks that agent, gives the fork an
// empty workspace confined to one directory, sends the brief, and grades what it left. The report
// and every trial's files go in .dev/factory/runs/<time>/. Exits 1 unless every trial passed.
//
// --home and --agent run the factory on another agent of an installation you own instead.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string' },
    trials: { type: 'string', default: '1' },
    judge: { type: 'string' },
    home: { type: 'string' },
    agent: { type: 'string', default: 'factory' },
    concurrency: { type: 'string', default: 'auto' },
  },
})
const root = path.resolve(import.meta.dirname, '..')
process.env.LANGUID_HOME = values.home ? path.resolve(values.home) : (process.env.LANGUID_HOME ?? path.join(root, '.dev', 'factory'))
const { loadState } = await import('../src/state.ts')
const { createAgent, ensureOwner, agentSession, handleDomain, installationAuthority } = await import('../src/manager.ts')
const { createModels } = await import('../src/models.ts')
const { summarize, splitModel } = await import('../src/evals.ts')
const { readSpecs, runFactoryTrial, isolation } = await import('../src/factory.ts')
const { Limiter, runPool } = await import('../src/pool.ts')

const how = isolation()
if (!how) {
  console.error('the factory needs sandbox-exec (macOS) or bwrap (Linux) to confine what the agent runs; neither is available here')
  process.exit(2)
}
const specs = readSpecs(positionals.length ? positionals : [path.join(root, 'evals/factory')])
const state = loadState()
if (!values.home && !state.owner) await ensureOwner(state, `factory${crypto.randomBytes(3).toString('hex')}${await handleDomain(state.pds)}`)
if (!state.owner) throw new Error('no installation owner in this home')
const entry = state.agents[values.agent!] ?? (values.home ? undefined : await createAgent(state, values.agent!, { model: { provider: 'anthropic', model: 'claude-haiku-5-5' } }))
if (!entry) throw new Error(`no agent named ${values.agent} in ${process.env.LANGUID_HOME}`)
if (entry.owner !== state.owner.did) throw new Error(`${entry.name} belongs to another owner`)
const session = await agentSession(state, entry).catch((e) => {
  console.error(`can't sign in as ${entry.name} (${e.message}); if the dev PDS was reset, remove ${process.env.LANGUID_HOME} and run again`)
  process.exit(2)
})
const authority = await installationAuthority(state)
const models = await createModels()
const model = values.model ? splitModel(values.model) : undefined
if (model && !models.getModel(model.provider as any, model.model)) throw new Error(`unknown model ${values.model}`)
let judge: ReturnType<typeof models.getModel> | undefined
if (values.judge) {
  if (values.judge === values.model) throw new Error('the judge must not be the model under test')
  const j = splitModel(values.judge)
  judge = models.getModel(j.provider as any, j.model)
  if (!judge) throw new Error(`unknown judge model ${values.judge}`)
}

const trials = Number(values.trials)
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const out = path.join(root, '.dev', 'factory', 'runs', stamp)
const report: any = { model: values.model ?? 'the agent\'s own', judge: values.judge, agent: entry.name, isolation: how, trials, startedAt: new Date().toISOString() }
const concurrency = values.concurrency === 'auto' ? 'auto' : Number(values.concurrency)
if (concurrency !== 'auto' && !(Number.isInteger(concurrency) && concurrency >= 1)) throw new Error('--concurrency must be a number of trials, or auto')
const verdicts: boolean[][] = specs.map(() => [])
const entries = specs.map((s) => ({ slug: s.slug, name: s.spec.name, trials: [] as any[] }))
report.specs = entries
let spent = 0
const jobs = specs.flatMap((s, i) => Array.from({ length: trials }, (_, k) => ({ s, i, trial: k + 1 })))
const limiter = new Limiter({ concurrency, onLimit: (n, why) => console.log(`  ${n} trial(s) at once (${why.slice(0, 80)})`) })
console.log(`${jobs.length} trial(s), ${concurrency === 'auto' ? `starting at ${limiter.limit} at once, up to ${limiter.max}` : `${concurrency} at once`}`)
await runPool(jobs, async ({ s, i, trial }, slowDown) => {
  const o = await runFactoryTrial(state, authority, entry, session, s, `factory-${stamp.slice(0, 19)}-${s.slug}-${trial}`, {
    models,
    model,
    judge,
    how,
    artifact: path.join(out, `${s.slug}-${trial}`),
    onRateLimit: slowDown,
  })
  verdicts[i][trial - 1] = o.passed
  spent += o.cost ?? 0
  entries[i].trials[trial - 1] = o
  const failed = o.checks.filter((x) => !x.advisory && x.verdict !== 'pass')
  const why = o.status !== 'completed' ? `${o.status}${o.error ? `: ${o.error.slice(0, 200)}` : ''}` : failed.map((x) => `${x.id} ${x.verdict}: ${x.reason ?? ''}`).join('; ')
  const cost = o.cost !== undefined ? `  $${o.cost.toFixed(3)}` : ''
  console.log(`${o.passed ? 'PASS' : 'FAIL'}  ${s.slug}  trial ${trial}/${trials}  ${Math.round(o.usage.durationMs / 1000)}s  ${o.usage.toolCalls} calls${cost}${o.score !== undefined ? `  score ${o.score}` : ''}${why ? `  ${why}` : ''}`)
}, limiter)
const sum = summarize(verdicts, trials)
const passes = verdicts.flat().filter(Boolean).length
report.summary = { ...sum, cost: spent, costPerPass: passes ? spent / passes : undefined, wallMs: Date.now() - Date.parse(report.startedAt) }
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
console.log(`\n${report.model}: pass^${trials} ${sum.passAll / 10}%  pass@${trials} ${sum.passAny / 10}%  mean ${sum.mean / 10}%  over ${sum.cases} spec(s)  $${spent.toFixed(3)}${passes ? `  ($${(spent / passes).toFixed(3)} per passing product)` : ''}`)
console.log(out)
process.exit(sum.passAll === 1000 ? 0 : 1)
