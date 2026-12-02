// One owner XRPC call through the signed-in client, for the Blip fine-tuning scripts:
//   node scripts/blip-ft/call.ts <agent> <method> '<json args>' | @args.json
// Methods: examineCase, putCases, runCases, runResults, resultTrajectory, listThreads, exportTrajectory.
import fs from 'node:fs'
import { LanguidClient } from '../../src/client.ts'
import { loadState } from '../../src/state.ts'

const [agent, method, json] = process.argv.slice(2)
const client = LanguidClient.fromState(loadState(), agent) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
if (typeof client[method] !== 'function') throw new Error(`no client method ${method}`)
const args = json ? JSON.parse(json.startsWith('@') ? fs.readFileSync(json.slice(1), 'utf8') : json) : undefined
const out = await client[method](...(Array.isArray(args) ? args : args === undefined ? [] : [args]))
process.stdout.write(`${JSON.stringify(out)}\n`)
