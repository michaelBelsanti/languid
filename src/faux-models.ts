// A scripted model for a dev stack: `LANGUID_MODEL=faux:<fixture.json> languid serve`, and `just see`.
// No provider, key or network: every call answers from the fixture, so a page, a run or an approval
// can be reached and looked at the same way every time. Refused on the hosted service (FLY_APP_NAME).
//
// A fixture is a list of turns; each turn is the replies to one owner message, in order:
//
//   { "turns": [ [ { "text": "Looking.", "tools": [{ "name": "memory_search", "args": { "query": "x" } }] },
//                  { "text": "Found nothing about x." } ] ] }
//
// Which turn answers is the count of owner messages so far (wrapping round); which reply is the
// count of model replies since the last owner message. A reply past a turn's end repeats its last.

import fs from 'node:fs'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall, type FauxContentBlock, type JsonObject, type Models } from '@earendil-works/pi-ai'
import { processEnv } from './config.ts'

export interface FauxReply {
  text?: string
  thinking?: string
  tools?: { name: string; args?: JsonObject }[]
}
export interface FauxFixture {
  turns: FauxReply[][]
}

/** The provider and model id agents use to run the scripted model. */
export const FAUX_PROVIDER = 'faux'
export const FAUX_MODEL = 'faux-1'

/** LANGUID_MODEL=faux:<path>: the fixture's path, or undefined when LANGUID_MODEL asks for no scripted model. */
export function fauxSpec(env: NodeJS.ProcessEnv = processEnv()): string | undefined {
  const v = env.LANGUID_MODEL?.trim()
  if (!v?.startsWith('faux:')) return undefined
  if (env.FLY_APP_NAME) throw new Error('LANGUID_MODEL=faux:… is a scripted model for dev stacks; the hosted service refuses it')
  const file = v.slice('faux:'.length)
  if (!file) throw new Error('LANGUID_MODEL=faux:<fixture.json> needs a fixture file')
  return file
}

export function readFixture(file: string): FauxFixture {
  const f = JSON.parse(fs.readFileSync(file, 'utf8')) as FauxFixture
  if (!Array.isArray(f.turns) || !f.turns.length || f.turns.some((t) => !Array.isArray(t) || !t.length)) throw new Error(`${file}: a fixture is { "turns": [[reply, …], …] } with at least one reply`)
  return f
}

type Msg = { role: string }

/** The reply a fixture gives to a conversation. */
export function replyFor(fixture: FauxFixture, messages: readonly Msg[]): FauxReply {
  const owner = messages.filter((m) => m.role === 'user').length
  let lastUser = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { lastUser = i; break }
  const since = messages.slice(lastUser + 1).filter((m) => m.role === 'assistant').length
  const turn = fixture.turns[Math.max(0, owner - 1) % fixture.turns.length]
  return turn[Math.min(since, turn.length - 1)]
}

let ids = 0

/** Models with only the scripted provider, for createService({ models }). */
export function fauxModels(fixture: FauxFixture): Models {
  const faux = fauxProvider({ provider: FAUX_PROVIDER, models: [{ id: FAUX_MODEL, name: 'Scripted model', contextWindow: 200_000 }] })
  const step = (context: { messages: readonly Msg[] }) => {
    faux.appendResponses([step])
    const r = replyFor(fixture, context.messages)
    const blocks: FauxContentBlock[] = []
    if (r.thinking) blocks.push(fauxThinking(r.thinking))
    if (r.text) blocks.push(fauxText(r.text))
    for (const t of r.tools ?? []) blocks.push(fauxToolCall(t.name, t.args ?? {}, { id: `faux_${++ids}` }))
    return fauxAssistantMessage(blocks.length ? blocks : [fauxText('')], { stopReason: r.tools?.length ? 'toolUse' : 'stop' })
  }
  faux.setResponses([step])
  const models = createModels()
  models.setProvider(faux.provider)
  return models
}
