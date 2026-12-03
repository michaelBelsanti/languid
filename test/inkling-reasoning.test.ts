import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { inklingEntry } from '../src/models.ts'

// What pi sends to the house Inkling for a reasoning level (undefined is Off), caught before it leaves.
async function payloadFor(entry: Record<string, unknown>, level: string | undefined) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkling-reasoning-'))
  const file = path.join(dir, 'models.json')
  fs.writeFileSync(file, JSON.stringify({ providers: { together: { models: [entry] } } }))
  try {
    const models = await ModelRuntime.create({ modelsPath: file })
    const model = models.getModel('together' as never, 'thinkingmachines/Inkling-2-Small')
    assert.ok(model)
    let sent: Record<string, unknown> | undefined
    const stream = models.streamSimple(model, { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] } as never, {
      apiKey: 'test', reasoning: level,
      onPayload: (p: Record<string, unknown>) => { sent = p; throw new Error('stop') },
    } as never)
    await stream.result().catch(() => undefined)
    return sent
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('Inkling on our vLLM gets its reasoning level as reasoning_effort, and Off as none', async () => {
  const entry = inklingEntry({ LANGUID_MODAL_INFERENCE_URL: 'http://127.0.0.1:1/v1', MODAL_INFERENCE_API_KEY: 'k' })
  assert.equal((await payloadFor(entry, 'high'))?.reasoning_effort, 'high')
  assert.equal((await payloadFor(entry, 'low'))?.reasoning_effort, 'low')
  assert.equal((await payloadFor(entry, undefined))?.reasoning_effort, 'none')
  // Together (no endpoint of ours) keeps pi's own Together format.
  const together = inklingEntry({})
  assert.equal(together.compat, undefined)
  assert.equal(together.baseUrl, undefined)
})
