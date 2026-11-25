// src/lexicon-input.ts: XRPC input types follow the lexicon JSON. Checked by tsc (just check); the
// test itself only pins that the lexicons still name the fields the handlers read.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { ApprovalAnswerInput, VoiceTranscribeInput, WebSearchParams } from '../src/lexicon-input.ts'

const answer: ApprovalAnswerInput = { agent: 'a', request: 'at://x', approved: true, always: false, via: 'web' }
const voice: VoiceTranscribeInput = { agent: 'a', audio: '', mimeType: 'audio/webm', seconds: 3 }
const search: WebSearchParams = { q: 'snails', count: 3, agent: 'a' }
// @ts-expect-error a field ai.languid.approval.answer doesn't name
const stray: ApprovalAnswerInput = { approve: true }

function props(nsid: string): string[] {
  const main = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'lexicons', `${nsid}.json`), 'utf8')).defs.main
  return Object.keys((main.input?.schema ?? main.parameters).properties).sort()
}

test('the typed inputs cover each lexicon’s fields', () => {
  assert.deepEqual(Object.keys(answer).sort(), props('ai.languid.approval.answer'))
  assert.deepEqual(Object.keys(voice).sort(), props('ai.languid.voice.transcribe'))
  assert.deepEqual(Object.keys(search).sort(), props('ai.languid.web.search'))
  assert.ok(stray)
})
