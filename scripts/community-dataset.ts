// The community suite's train split as training data (src/community-suite.ts), one JSON object a line:
//
//   just community-dataset > sft.jsonl            # good examples as { messages, tools }
//   just community-dataset --pairs > pairs.jsonl  # { prompt, chosen, rejected, tools } for preference training
//   just community-dataset --system "<prompt>"    # after this system prompt (default: a new agent's)
//
// Never a held-out case: those are the gate.

import { parseArgs } from 'node:util'
import { communityExamples, communityPairs } from '../src/community-suite.ts'
import { DEFAULT_SYSTEM_PROMPT } from '../src/tools.ts'

const { values } = parseArgs({ options: { pairs: { type: 'boolean', default: false }, system: { type: 'string' } } })
const system = values.system ?? DEFAULT_SYSTEM_PROMPT
const rows = values.pairs ? communityPairs(system) : communityExamples(system).map((e) => ({ messages: e.messages, tools: e.tools }))
for (const r of rows) process.stdout.write(`${JSON.stringify(r)}\n`)
console.error(`${rows.length} ${values.pairs ? 'pairs' : 'examples'} from the train split`)
