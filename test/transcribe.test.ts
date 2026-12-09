import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioType, chargeTranscription, PRICE_PER_MINUTE, TRANSCRIBE_MODEL, transcribe, transcribeRefusal } from '../src/transcribe.ts'
import type { State } from '../src/state.ts'

test('audioType takes the recorders browsers use, without codecs', () => {
  assert.equal(audioType('audio/webm;codecs=opus'), 'audio/webm')
  assert.equal(audioType('audio/mp4'), 'audio/mp4')
  assert.equal(audioType('video/webm'), undefined)
  assert.equal(audioType(3), undefined)
})

test('a transcription is charged at cost plus the markup and shows in usage', () => {
  const state = { agents: {}, owners: { 'did:plc:a': { budgetUsd: 1, spentUsd: 0 } } } as unknown as State
  const charged = chargeTranscription(state, 'did:plc:a', 'scout', 60)
  assert.ok(Math.abs(charged - PRICE_PER_MINUTE * 1.05) < 1e-12)
  assert.equal(state.owners!['did:plc:a'].spentUsd, charged)
  assert.equal(state.usage!['did:plc:a'].recent[0].model, TRANSCRIBE_MODEL)
})

test('an owner out of credit may not transcribe', () => {
  const state = { agents: {}, owners: { 'did:plc:a': { budgetUsd: 1, spentUsd: 1 } } } as unknown as State
  assert.match(transcribeRefusal(state, 'did:plc:a') ?? '', /credit/)
  assert.equal(transcribeRefusal(state, 'did:plc:b'), undefined)
})

test('transcribe posts the audio to Together and returns its text and length', async () => {
  let sent: FormData | undefined
  const fake = (async (_url: string, init: RequestInit) => {
    sent = init.body as FormData
    return new Response(JSON.stringify({ text: ' hello there ', duration: 2.5 }), { status: 200 })
  }) as unknown as typeof fetch
  const r = await transcribe(Buffer.from('abc'), 'audio/webm', { TOGETHER_API_KEY: 'k' }, fake)
  assert.deepEqual(r, { text: 'hello there', seconds: 2.5 })
  assert.equal(sent!.get('model'), 'openai/whisper-large-v3')
  assert.equal((sent!.get('file') as File).name, 'voice.webm')
})

test("LANGUID_TRANSCRIBE_URL sends voice to the operator's own server, free and without credit", async () => {
  const env = { LANGUID_TRANSCRIBE_URL: 'http://192.168.1.20:8000/v1/', LANGUID_TRANSCRIBE_MODEL: 'Systran/faster-whisper-small', TOGETHER_API_KEY: 'tk' }
  let url = ''
  let auth: string | undefined
  let model: unknown
  const fake = (async (u: string, init: RequestInit) => {
    url = u
    auth = (init.headers as Record<string, string>).authorization
    model = (init.body as FormData).get('model')
    return new Response(JSON.stringify({ text: ' hi ', duration: 3 }), { status: 200 })
  }) as unknown as typeof fetch
  assert.deepEqual(await transcribe(Buffer.from('x'), 'audio/webm', env, fake), { text: 'hi', seconds: 3 })
  assert.equal(url, 'http://192.168.1.20:8000/v1/audio/transcriptions')
  assert.equal(auth, undefined)
  assert.equal(model, 'Systran/faster-whisper-small')
  const state = { agents: {}, owners: { 'did:plc:a': { budgetUsd: 0, spentUsd: 0 } } } as unknown as State
  assert.equal(transcribeRefusal(state, 'did:plc:a', env), undefined)
  assert.equal(chargeTranscription(state, 'did:plc:a', 'scout', 60, new Date(), env), 0)
  assert.equal(state.owners!['did:plc:a'].spentUsd, 0)
})
