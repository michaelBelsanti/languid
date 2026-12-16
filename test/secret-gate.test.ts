// Keys never reach an agent (src/redact.ts gateSecrets): not the model, not the thread's records,
// not memory, not imports. Keys come in only by the blessed paths (Settings → Models, Apps, MCP
// sign-in, app passwords), none of which go through a thread.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { gateSecrets, gateText, removedNote, resetSecretValues } from '../src/redact.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const r = (n: number, chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') => Array.from({ length: n }, (_, i) => chars[(i * 7 + 3) % chars.length]).join('')
const OPENAI = `sk-proj-${crypto.randomBytes(36).toString('base64url').replace(/[-_]/g, 'x')}9`
const ANTHROPIC = `sk-ant-api03-${r(80)}`

const KEYS: [string, string][] = [
  [OPENAI, 'API key'],
  [ANTHROPIC, 'Anthropic key'],
  [`sk-or-v1-${r(64)}`, 'OpenRouter key'],
  [`sk_live_${r(40)}`, 'Stripe key'],
  [`gsk_${r(52)}`, 'Groq key'],
  [`xai-${r(80)}`, 'xAI key'],
  [`hf_${r(34)}`, 'Hugging Face token'],
  [`AIza${r(35)}`, 'Google key'],
  [`ghp_${r(36)}`, 'GitHub token'],
  [`fo1_${r(43)}`, 'Fly.io token'],
  [`FlyV1 fm2_lJPE${r(40)}+${r(20)}/${r(12)}==,fm2_${r(40)}`, 'Fly.io token'],
  [`AKIA${r(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')}`, 'AWS key'],
  [`lgs_${r(43)}`, 'Languid API key'],
  [`eyJ${r(20)}.eyJ${r(40)}.${r(43)}`, 'access token'],
  [`123456789:${r(35)}`, 'Telegram bot token'],
  ['abcd-ef23-ghij-kl45', 'app password'],
  [`-----BEGIN RSA PRIVATE KEY-----\n${r(64)}\n-----END RSA PRIVATE KEY-----`, 'private key'],
]

test('every key shape is replaced with a placeholder naming its kind', () => {
  for (const [key, kind] of KEYS) {
    const g = gateSecrets(`here: ${key} done`)
    assert.equal(g.text, `here: [secret removed: ${kind}] done`, kind)
    assert.deepEqual(g.removed, [kind])
  }
})

test('ordinary text passes: hashes, ids, CSS classes, prose, model names, commit hashes', () => {
  for (const text of [
    'sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    'did:plc:abcdefghijklmnopqrstuvwx and at://did:plc:abc/app.bsky.feed.post/3lk2abcdefg2x',
    'class="sk-loading-spinner-container"',
    'keep-your-eyes-open and this-that-with-from',
    'anthropic/claude-sonnet-5-5 via openrouter, commit 428757ac',
    'Set OPENAI_API_KEY in your environment, then run it.',
    'uuid 123e4567-e89b-12d3-a456-426614174000',
  ]) assert.equal(gateText(text), text)
})

test("this process's own secret values are removed too", () => {
  const was = process.env.LANGUID_TEST_GATE_SECRET
  process.env.LANGUID_TEST_GATE_SECRET = 'plain-looking!value-42'
  resetSecretValues()
  try {
    assert.equal(gateText('x plain-looking!value-42 y'), 'x [secret removed: Languid secret] y')
  } finally {
    if (was === undefined) delete process.env.LANGUID_TEST_GATE_SECRET
    else process.env.LANGUID_TEST_GATE_SECRET = was
    resetSecretValues()
  }
})

test('the owner is told where keys go instead', () => {
  assert.match(removedNote(['Anthropic key']), /removed an Anthropic key /)
  assert.match(removedNote(['Groq key']), /removed a Groq key /)
  assert.match(removedNote(['API key', 'API key']), /2 secrets \(API key\)/)
  assert.match(removedNote(['API key']), /Settings → Models/)
})

test('transcript imports are gated', async () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '../src/import/write.ts'), 'utf8')
  // Every imported text goes through `cut`, and `cut` gates first.
  assert.match(src, /const cut = \(raw: string[^\n]*\n\s*const s = gateText\(raw\)/)
})

test("a key in the owner's message, a tool's result or a memory write never reaches the model or the records", { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-gate-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } = await import('@earendil-works/pi-ai')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `g${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const h = new Harness(state, entry, await agentSession(state, entry), models as never, { approve: async () => true })
  await h.load()
  const thread = (await h.newThread('gate')).rkey
  const seen: string[] = []
  faux.setResponses([
    (context) => {
      seen.push(JSON.stringify(context))
      // The agent tries to write a key into memory (as it might copy one from a page).
      return fauxAssistantMessage([fauxToolCall('memory', { call_intention: 'note', command: 'create', path: 'ai.languid.file/keys.md', file_text: `anthropic ${ANTHROPIC}` })], { stopReason: 'toolUse' })
    },
    (context) => {
      seen.push(JSON.stringify(context))
      return fauxAssistantMessage([fauxText('ok')])
    },
  ])
  await h.prompt(thread, `use my key ${OPENAI} please`, { from: { did: entry.owner, via: 'api' } })

  for (const s of seen) {
    assert.ok(!s.includes(OPENAI), "the model never saw the owner's key")
    assert.ok(!s.includes(OPENAI.slice(-20)))
  }
  assert.match(seen[0], /\[secret removed: API key\]/)
  assert.match(seen[0], /Settings → Models/, 'the owner is told where keys go')
  // Records: the message holds only the placeholder.
  const user = h.messages.find((m) => m.value.thread === thread && m.value.role === 'user')!
  const text = JSON.stringify(user.value)
  assert.ok(!text.includes(OPENAI) && text.includes('[secret removed: API key]'), text)
  // Memory: the file holds only the placeholder.
  const file = [...h.files.values()].find((f) => f.value.path.endsWith('keys.md'))
  assert.ok(file, `the memory file was written: ${[...h.files.keys()].join(', ')} / ${JSON.stringify(h.results.map((x) => x.value.output))}`)
  assert.ok(!JSON.stringify(file.value).includes(ANTHROPIC), 'no key in memory')
  assert.match(String(file.value.text), /\[secret removed: Anthropic key\]/)

  // A tool's result: a command's output, a page, an MCP answer. Gated as it's written, and so in every later prompt.
  const callId = 'gate-call'
  await h.persistToolResult(thread, { role: 'toolResult', toolCallId: callId, toolName: 'bash', content: [{ type: 'text', text: `OPENAI_API_KEY=${OPENAI}` }], isError: false, timestamp: Date.now() } as never)
  const result = h.results.find((x) => x.value.callId === callId)!
  assert.equal(result.value.output, 'OPENAI_API_KEY=[secret removed: API key]')
})

test('Letta imports are gated: message text and tool returns', async () => {
  const { contentText } = await import('../src/letta-import.ts')
  assert.equal(contentText(`key ${ANTHROPIC}`), 'key [secret removed: Anthropic key]')
  assert.equal(contentText([{ type: 'text', text: OPENAI }]), '[secret removed: API key]')
})

test('gateMessages: the last stop before the model gates old text, thinking and tool results, and leaves the rest alone', async () => {
  const { gateMessages } = await import('../src/redact.ts')
  const msgs = [
    { role: 'system', content: `memory: ${OPENAI}` },
    { role: 'user', content: [{ type: 'text', text: `old ${ANTHROPIC}` }, { type: 'image', data: 'x' }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: OPENAI }, { type: 'toolCall', arguments: { a: 1 } }] },
    { role: 'toolResult', content: [{ type: 'text', text: 'plain' }] },
  ]
  const out = gateMessages(msgs)
  assert.ok(!JSON.stringify(out).includes(OPENAI) && !JSON.stringify(out).includes(ANTHROPIC))
  assert.equal(out[3], msgs[3], 'untouched messages are the same objects')
  assert.deepEqual((out[2].content as unknown[])[1], { type: 'toolCall', arguments: { a: 1 } })
})
