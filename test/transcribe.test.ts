import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioType, chargeTranscription, PRICE_PER_MINUTE, TRANSCRIBE_MODEL, transcribe, transcribeEndpoints, transcribeRefusal } from '../src/transcribe.ts'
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

test('without an OpenRouter key, transcribe posts the audio to Together and returns its text and length', async () => {
  let sent: FormData | undefined
  const fake = (async (_url: string, init: RequestInit) => {
    sent = init.body as FormData
    return new Response(JSON.stringify({ text: ' hello there ', duration: 2.5 }), { status: 200 })
  }) as unknown as typeof fetch
  const r = await transcribe(Buffer.from('abc'), 'audio/webm', { TOGETHER_API_KEY: 'k' }, fake)
  assert.deepEqual(r, { text: 'hello there', seconds: 2.5, model: 'together/openai/whisper-large-v3' })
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
  assert.deepEqual(await transcribe(Buffer.from('x'), 'audio/webm', env, fake), { text: 'hi', seconds: 3, model: 'local/Systran/faster-whisper-small' })
  assert.equal(url, 'http://192.168.1.20:8000/v1/audio/transcriptions')
  assert.equal(auth, undefined)
  assert.equal(model, 'Systran/faster-whisper-small')
  const state = { agents: {}, owners: { 'did:plc:a': { budgetUsd: 0, spentUsd: 0 } } } as unknown as State
  assert.equal(transcribeRefusal(state, 'did:plc:a', env), undefined)
  assert.equal(chargeTranscription(state, 'did:plc:a', 'scout', 60, new Date(), env), 0)
  assert.equal(state.owners!['did:plc:a'].spentUsd, 0)
})

test('heardNote: one line with the transcript, or why there is none', async () => {
  const { heardNote } = await import('../src/inbound/heard.ts')
  assert.equal(heardNote('voice message', { text: ' hi\n there ' }, 4.6), '[voice message, 5s, transcript: "hi there"]')
  assert.equal(heardNote('voice message', { text: '' }, 2), '[voice message, 2s: no speech in it]')
  assert.equal(heardNote('audio: a.mp3', { error: 'it was empty' }, undefined, 'https://x/a.mp3'), "[audio: a.mp3, https://x/a.mp3: couldn't be transcribed (it was empty)]")
  assert.equal(audioType('audio/x-m4a'), 'audio/x-m4a')
  assert.equal(audioType('audio/flac'), 'audio/flac')
})

test('Scribe v2 on OpenRouter first, billed at the cost it reports; Together when OpenRouter refuses', async () => {
  const env = { OPENROUTER_API_KEY: 'ok', TOGETHER_API_KEY: 'tk' }
  assert.deepEqual(transcribeEndpoints(env).map((e) => e.usage), [TRANSCRIBE_MODEL, 'together/openai/whisper-large-v3'])
  const asked: { url: string; model: unknown; auth: string }[] = []
  let refuse = false
  const fake = (async (url: string, init: RequestInit) => {
    asked.push({ url, model: (init.body as FormData).get('model'), auth: (init.headers as Record<string, string>).authorization })
    if (url.startsWith('https://openrouter.ai/')) {
      if (refuse) return new Response(JSON.stringify({ error: { message: 'This request requires at least $0.50 in balance for audio.' } }), { status: 402 })
      return new Response(JSON.stringify({ text: ' hi ', usage: { seconds: 6.4, cost: 0.000391 } }), { status: 200 })
    }
    return new Response(JSON.stringify({ text: 'hi', duration: 6.4 }), { status: 200 })
  }) as unknown as typeof fetch
  const r = await transcribe(Buffer.from('x'), 'audio/ogg', env, fake)
  assert.deepEqual(r, { text: 'hi', seconds: 6.4, model: TRANSCRIBE_MODEL, cost: 0.000391 })
  assert.deepEqual(asked, [{ url: 'https://openrouter.ai/api/v1/audio/transcriptions', model: 'elevenlabs/scribe-v2', auth: 'Bearer ok' }])
  const state = { agents: {}, owners: { 'did:plc:a': { budgetUsd: 1, spentUsd: 0 } } } as unknown as State
  const charged = chargeTranscription(state, 'did:plc:a', 'scout', r.seconds, new Date(), env, r)
  assert.ok(Math.abs(charged - 0.000391 * 1.05) < 1e-12)

  refuse = true
  const fell = await transcribe(Buffer.from('x'), 'audio/ogg', env, fake)
  assert.deepEqual(fell, { text: 'hi', seconds: 6.4, model: 'together/openai/whisper-large-v3' })
  // Billed at Together's price, shown as Whisper.
  const again = chargeTranscription(state, 'did:plc:a', 'scout', fell.seconds, new Date(), env, fell)
  assert.ok(Math.abs(again - (7 / 60) * 0.0015 * 1.05) < 1e-12)
  assert.equal(state.usage!['did:plc:a'].recent[0].model, 'together/openai/whisper-large-v3')
  // Both refusing: one error naming each.
  await assert.rejects(transcribe(Buffer.from('x'), 'audio/ogg', { OPENROUTER_API_KEY: 'ok' }, fake), /openrouter\/elevenlabs\/scribe-v2: transcription failed \(402/)
})
