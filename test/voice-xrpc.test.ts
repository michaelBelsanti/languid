// ai.languid.voice.transcribe: outside clients (with the owner's bearer token) turn a recording
// into text, billed like the chat's mic. Offline: a fake state and a fake transcriber.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ownerUsage } from '../src/usage.ts'

test('ai.languid.voice.transcribe', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-voice-'))
  process.env.LANGUID_HOME = home
  // Every variable that turns transcription on (src/transcribe.ts transcribeEndpoints), as the machine running the tests has them.
  const VOICE_ENV = ['LANGUID_TRANSCRIBE_URL', 'OPENROUTER_API_KEY', 'TOGETHER_API_KEY'] as const
  const saved = Object.fromEntries(VOICE_ENV.map((k) => [k, process.env[k]]))
  const voiceOff = () => {
    for (const k of VOICE_ENV) delete process.env[k]
  }
  const { createService } = await import('../src/server.ts')
  const { TRANSCRIBE_MODEL } = await import('../src/transcribe.ts')
  const me = 'did:plc:owner'
  const state: any = {
    owner: { did: me, handle: 'owner.test' },
    agents: {
      scout: { name: 'scout', owner: me, agent: { did: 'did:plc:scout', handle: 'scout.test' } },
      theirs: { name: 'theirs', owner: 'did:plc:someone', agent: { did: 'did:plc:theirs', handle: 'theirs.test' } },
    },
    runners: {},
    owners: { [me]: { handle: 'owner.test', createdAt: '', budgetUsd: 5, spentUsd: 0 } },
  }
  let fail = false
  const heard: { bytes: number; type: string }[] = []
  const token = 'tok'
  const svc = createService({
    host: '127.0.0.1',
    port: 0,
    token,
    state: () => state,
    discord: false,
    wakeups: false,
    telemetry: false,
    limits: { buckets: { model: { burst: 16, perMinute: 1 } } },
    transcribe: async (audio, type) => {
      if (fail) throw new Error('boom')
      heard.push({ bytes: audio.length, type })
      return { text: 'hello there', seconds: 30, model: TRANSCRIBE_MODEL, cost: 0.002 }
    },
  })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  t.after(async () => {
    await svc.close()
    for (const k of VOICE_ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(home, { recursive: true, force: true })
  })
  const call = async (body: unknown, auth = token) => {
    const r = await fetch(`${url}/xrpc/ai.languid.voice.transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      body: JSON.stringify(body),
    })
    return { status: r.status, body: (await r.json()) as any }
  }
  const audio = Buffer.from('some opus bytes').toString('base64')
  const ok = { agent: 'scout', audio, mimeType: 'audio/webm;codecs=opus' }

  // Needs a bearer token.
  assert.equal((await call(ok, '')).status, 401)
  assert.equal((await call(ok, 'wrong')).status, 401)

  voiceOff()
  assert.deepEqual([(await call(ok)).status, (await call(ok)).body.error], [501, 'NotConfigured'])
  process.env.TOGETHER_API_KEY = 'k'

  // Bad requests.
  const bad = async (body: unknown) => {
    const r = await call(body)
    assert.equal(r.status, 400, JSON.stringify(r.body))
    assert.equal(r.body.error, 'InvalidRequest')
  }
  await bad({ ...ok, agent: undefined })
  await bad({ ...ok, mimeType: 'video/webm' })
  await bad({ ...ok, audio: '' })
  await bad({ ...ok, audio: '!!!!' }) // decodes to nothing
  await bad({ ...ok, audio: Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64') })
  assert.equal(heard.length, 0, 'nothing reached the transcriber')

  // Only the caller's own agents.
  const other = await call({ ...ok, agent: 'theirs' })
  assert.deepEqual([other.status, other.body.error], [404, 'AgentNotFound'])
  assert.equal((await call({ ...ok, agent: 'nope' })).status, 404)

  // Success: the text, charged at what the provider said it cost plus 5%, in usage under the agent.
  const r = await call(ok)
  assert.deepEqual([r.status, r.body], [200, { text: 'hello there' }])
  assert.deepEqual(heard, [{ bytes: Buffer.from('some opus bytes').length, type: 'audio/webm' }])
  const charged = 0.002 * 1.05
  assert.ok(Math.abs(state.owners[me].spentUsd - charged) < 1e-12)
  const used = ownerUsage(state, me)!.recent[0]
  assert.equal(used.agent, 'scout')
  assert.equal(used.model, TRANSCRIBE_MODEL)

  fail = true
  const failed = await call(ok)
  assert.deepEqual([failed.status, failed.body.error], [502, 'TranscriptionFailed'])
  fail = false

  state.owners[me].spentUsd = 5
  const broke = await call(ok)
  assert.deepEqual([broke.status, broke.body.error], [402, 'BudgetExhausted'])
  state.owners[me].spentUsd = 0

  // The model rate limit applies, before the body is read.
  let limited
  for (let i = 0; i < 20 && !limited; i++) if ((await call(ok)).status === 429) limited = true
  assert.ok(limited, 'rate limited')
})
