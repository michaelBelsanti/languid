// Builds a session's turns from a stream of pieces, as most sources write them: a user turn, then the parts of a reply
// (reasoning, text, tool calls) possibly spread over several lines, then tool results. A reply is one model call, so
// a result arriving closes it: the next piece of the agent's starts the next call.

import { linkResults, type ImportedCall, type ImportedTurn } from './types.ts'

type Assistant = Extract<ImportedTurn, { role: 'assistant' }>

export class TurnBuilder {
  readonly turns: ImportedTurn[] = []
  private open?: Assistant
  private results: { callId: string; output: string; isError: boolean; at?: string }[] = []
  orphans = 0

  user(text: string, at?: string, id?: string, images = 0) {
    this.open = undefined
    if (!text.trim() && !images) return
    this.turns.push({ role: 'user', text, ...(at ? { at } : {}), ...(id ? { id } : {}), ...(images ? { images } : {}) })
  }

  summary(text: string, at?: string, id?: string) {
    this.open = undefined
    if (text.trim()) this.turns.push({ role: 'summary', text, ...(at ? { at } : {}), ...(id ? { id } : {}) })
  }

  /** The reply being built, or a new one. `key`: a source id for the call (a response or message id); a different key starts a new reply. */
  reply(o: { at?: string; id?: string; model?: string; provider?: string; key?: string } = {}): Assistant {
    if (this.open && o.key !== undefined && this.open.id !== undefined && this.open.id !== o.key) this.open = undefined
    if (!this.open) {
      this.open = { role: 'assistant', text: '', calls: [], ...(o.at ? { at: o.at } : {}), ...((o.key ?? o.id) ? { id: o.key ?? o.id } : {}), ...(o.model ? { model: o.model } : {}), ...(o.provider ? { provider: o.provider } : {}) }
      this.turns.push(this.open)
    }
    if (o.model && !this.open.model) this.open.model = o.model
    return this.open
  }

  text(text: string, o: Parameters<TurnBuilder['reply']>[0] = {}) {
    if (!text) return
    const r = this.reply(o)
    r.text = r.text ? `${r.text}\n\n${text}` : text
  }

  thinking(text: string, o: Parameters<TurnBuilder['reply']>[0] = {}) {
    const r = this.reply(o)
    if (text) (r.thinking ??= []).push(text)
    else r.hiddenThinking = true
  }

  private callIds = new Set<string>()
  call(c: ImportedCall, o: Parameters<TurnBuilder['reply']>[0] = {}) {
    // A call written twice (a source repeating a line) is one call.
    if (this.callIds.has(c.id)) return
    this.callIds.add(c.id)
    this.reply(o).calls.push(c)
  }

  /** A tool's result: linked to its call by id at the end, and it closes the reply that made the call. */
  result(callId: string, output: string, isError: boolean, at?: string) {
    this.results.push({ callId, output, isError, ...(at ? { at } : {}) })
    this.open = undefined
  }

  /** Close the reply being built (a new model call starts with the next piece). */
  close() {
    this.open = undefined
  }

  done(): ImportedTurn[] {
    this.orphans += linkResults(this.turns, this.results)
    this.results = []
    // Replies with nothing in them (a call's bookkeeping lines only) are dropped.
    return this.turns.filter((t) => t.role !== 'assistant' || t.text || t.calls.length || t.thinking?.length || t.hiddenThinking || t.error)
  }
}
