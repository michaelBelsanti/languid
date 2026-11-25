// Inputs of Languid's own XRPC methods, typed from their lexicons (lexicons/*.json): a key for each
// property the lexicon names, each `unknown`, since a handler still checks every value it gets. A
// handler that reads a field its lexicon doesn't name fails to typecheck.
import type approvalAnswer from '../lexicons/ai.languid.approval.answer.json'
import type approvalList from '../lexicons/ai.languid.approval.list.json'
import type getCompletion from '../lexicons/ai.languid.model.getCompletion.json'
import type voiceTranscribe from '../lexicons/ai.languid.voice.transcribe.json'
import type webFetch from '../lexicons/ai.languid.web.fetch.json'
import type webSearch from '../lexicons/ai.languid.web.search.json'

type Main<L> = L extends { defs: { main: infer M } } ? M : never
type Props<M> = M extends { input: { schema: { properties: infer P } } } ? P : M extends { parameters: { properties: infer P } } ? P : Record<never, never>

/** A procedure's input or a query's parameters, from its lexicon JSON. */
export type LexiconInput<L> = { [K in keyof Props<Main<L>>]?: unknown }

export type ApprovalAnswerInput = LexiconInput<typeof approvalAnswer>
export type ApprovalListParams = LexiconInput<typeof approvalList>
export type GetCompletionParams = LexiconInput<typeof getCompletion>
export type VoiceTranscribeInput = LexiconInput<typeof voiceTranscribe>
export type WebFetchParams = LexiconInput<typeof webFetch>
export type WebSearchParams = LexiconInput<typeof webSearch>
