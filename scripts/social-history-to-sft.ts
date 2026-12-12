// An agent's past social replies as SFT examples in Languid's current format (src/social-sft.ts has the format and
// the input rows' schema):
//
//   just social-sft <in.jsonl> <outdir> --context <thread.atif.json> [--owner-did did] [--owner-handle h]… [--score <meta key> [--min-score 0.7]] [--final "…"] [--train-final]
//
// --context is a thread of the agent's own, exported with `languid thread export <agent> <thread> --format atif`
// (or a line of an SFT file): its system prompt and tools are the examples'. Writes <outdir>/train.jsonl and
// validation.jsonl ({ messages, tools, id, rows } a line, one conversation: the trainer reads messages and tools) and
// stats.json. --score names a meta key (a style score): stats count the rows at 0.5, 0.7 and 0.9, and --min-score leaves
// out rows under it.
// Reads and writes local files only.

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { socialContext, socialDataset, type SocialRow } from '../src/social-sft.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    context: { type: 'string' },
    'owner-did': { type: 'string' },
    'owner-handle': { type: 'string', multiple: true },
    'agent-did': { type: 'string' },
    final: { type: 'string' },
    'train-final': { type: 'boolean', default: false },
    parents: { type: 'string' },
    score: { type: 'string' },
    'min-score': { type: 'string' },
    show: { type: 'boolean', default: false },
  },
})
const [input, outdir] = positionals
if (!input || !outdir || !values.context) {
  console.error('use: just social-sft <in.jsonl> <outdir> --context <thread.atif.json> [--owner-did did] [--owner-handle h]… [--agent-did did] [--score key [--min-score n]] [--final "…"] [--train-final] [--parents 40] [--show]')
  process.exit(2)
}

const raw = fs.readFileSync(values.context, 'utf8').trim()
const ctx = socialContext(JSON.parse(values.context.endsWith('.jsonl') ? raw.split('\n')[0] : raw))
if (values['agent-did']) ctx.did = values['agent-did']

function* rows(): Generator<SocialRow | undefined> {
  for (const line of fs.readFileSync(input, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      yield JSON.parse(line) as SocialRow
    } catch {
      yield undefined
    }
  }
}

const parents = values.parents === undefined ? undefined : Number(values.parents)
const { examples, stats } = socialDataset(rows(), ctx, {
  ...(values['owner-did'] ? { ownerDid: values['owner-did'] } : {}),
  ...(values['owner-handle']?.length ? { ownerHandles: values['owner-handle'] } : {}),
  ...(values.final !== undefined ? { final: values.final } : {}),
  ...(values['train-final'] ? { trainFinal: true } : {}),
  ...(parents !== undefined && Number.isInteger(parents) && parents >= 0 ? { maxParents: parents } : {}),
  ...(values.score ? { minScore: { key: values.score, ...(values['min-score'] !== undefined ? { min: Number(values['min-score']) } : {}) } } : {}),
})

fs.mkdirSync(outdir, { recursive: true })
for (const split of ['train', 'validation'] as const) {
  const lines = examples.filter((e) => e.split === split).map((e) => JSON.stringify({ messages: e.messages, tools: e.tools, id: e.id, rows: e.rows }))
  fs.writeFileSync(path.join(outdir, `${split}.jsonl`), lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 })
}
fs.writeFileSync(path.join(outdir, 'stats.json'), `${JSON.stringify({ input: path.basename(input), context: path.basename(values.context), ...stats }, null, 1)}\n`, { mode: 0o600 })

console.log(JSON.stringify({ ...stats, skippedRows: stats.skippedRows.length }, null, 1))
if (values.show && examples[0]) console.log(JSON.stringify(examples[0], null, 1))
