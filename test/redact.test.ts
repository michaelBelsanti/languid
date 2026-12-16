// No key reaches a log, the ops log, a trajectory or a training set (src/redact.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installConsoleRedaction, redactDeep, redactSecrets, resetSecretValues } from '../src/redact.ts'
import { scrub } from '../src/telemetry.ts'

const r = (n: number, chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') => Array.from({ length: n }, (_, i) => chars[(i * 7 + 3) % chars.length]).join('')

// Every shape below must vanish whole from the output.
const KEYS: Record<string, string> = {
  openai: `sk-proj-${r(48)}`,
  anthropic: `sk-ant-api03-${r(80)}`,
  openrouter: `sk-or-v1-${r(64)}`,
  stripeLive: `sk_live_${r(40)}`,
  stripeRestricted: `rk_live_${r(40)}`,
  stripeWebhook: `whsec_${r(32)}`,
  groq: `gsk_${r(52)}`,
  xai: `xai-${r(80)}`,
  huggingface: `hf_${r(34)}`,
  replicate: `r8_${r(37)}`,
  fireworks: `fw_${r(24)}`,
  modalId: `ak-${r(22)}`,
  modalSecret: `as-${r(22)}`,
  flyAccess: `fo1_${r(43)}`,
  flyMacaroon: `FlyV1 fm2_lJPE${r(40)}+${r(20)}/${r(12)}==,fm2_${r(40)}`,
  google: `AIza${r(35)}`,
  googleOauth: `ya29.${r(60)}`,
  github: `ghp_${r(36)}`,
  githubPat: `github_pat_${r(22)}_${r(59)}`,
  slack: `xoxb-${r(12)}-${r(24)}`,
  aws: `AKIA${r(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')}`,
  languid: `lgs_${r(43)}`,
  jwt: `eyJ${r(20)}.eyJ${r(40)}.${r(43)}`,
  telegram: `123456789:${r(35)}`,
  appPassword: 'abcd-ef23-ghij-kl45',
}

test('every known key shape is redacted, in prose, JSON, headers and URLs', () => {
  for (const [name, key] of Object.entries(KEYS)) {
    for (const text of [`failed with ${key} ok`, JSON.stringify({ note: key }), `Authorization: Bearer ${key}`, `https://api.example.com/v1?key=${key}&x=1`]) {
      const out = redactSecrets(text)
      assert.ok(!out.includes(key), `${name} leaked from: ${out}`)
      // Not even a tail: a long fragment of the key would still be most of it.
      assert.ok(!out.includes(key.slice(-12)), `${name} tail leaked from: ${out}`)
    }
  }
})

test('named fields are redacted whatever the value looks like', () => {
  for (const text of ['api_key=hunter2hunter2', '"apiKey":"plainvalue99"', 'x-api-key: abcdefgh', 'ACCESS_TOKEN=whatever123', "password: 'correct horse'", '"client_secret": "zzzzzz"', 'refresh_token=tok3n']) {
    const out = redactSecrets(text)
    assert.match(out, /\[redacted\]/, text)
    assert.doesNotMatch(out, /hunter2|plainvalue|abcdefgh|whatever123|correct|zzzzzz|tok3n/, text)
  }
})

test('PEM private keys and credentials in URLs go whole', () => {
  const pem = `-----BEGIN PRIVATE KEY-----\nMIIEv${r(64)}\n${r(64)}\n-----END PRIVATE KEY-----`
  assert.equal(redactSecrets(`key:\n${pem}\nafter`), 'key:\n[private key]\nafter')
  assert.equal(redactSecrets('postgres://user:s3cretpass@db.internal:5432/x'), 'postgres://[redacted]@db.internal:5432/x')
})

test("ordinary text is left alone: DIDs, CIDs, token counts, model names, commit hashes", () => {
  for (const text of [
    'did:plc:abcdefghijklmnopqrstuvwx sent 3 messages',
    'max_tokens: 4096, inputTokens=120',
    'model anthropic/claude-sonnet-5-5 at openrouter',
    'commit 428757ac on main',
    'at://did:plc:abc/app.bsky.feed.post/3lk2abcdefg2x',
    'Ask the owner for a token before you call it.',
    'A basic understanding of bearer authentication helps.',
  ]) assert.equal(redactSecrets(text), text)
})

test("this process's own secret values are redacted exactly, even with no known shape", () => {
  const was = process.env.LANGUID_TEST_ODD_SECRET
  process.env.LANGUID_TEST_ODD_SECRET = 'q9!plain-looking-value'
  resetSecretValues()
  try {
    assert.equal(redactSecrets('connect q9!plain-looking-value now'), 'connect [secret] now')
    assert.equal(redactSecrets(`url ${encodeURIComponent('q9!plain-looking-value')}`), 'url [secret]')
  } finally {
    if (was === undefined) delete process.env.LANGUID_TEST_ODD_SECRET
    else process.env.LANGUID_TEST_ODD_SECRET = was
    resetSecretValues()
  }
})

test('redactDeep drops secret-named fields and redacts every string, leaving numbers and shape', () => {
  const out = redactDeep({ headers: { Authorization: 'Bearer abcdefghijkl', 'x-api-key': 'k' }, args: [{ text: `use ${KEYS.anthropic}` }], usage: { prompt_tokens: 12 }, token: 'opaque' })
  assert.deepEqual(out, { headers: { Authorization: '[redacted]', 'x-api-key': '[redacted]' }, args: [{ text: 'use [key]' }], usage: { prompt_tokens: 12 }, token: '[redacted]' })
})

test('scrub (ops log, error reports, feedback) redacts the new shapes too', () => {
  const out = scrub(`Stripe said no to ${KEYS.stripeLive} and ${KEYS.groq}`, 2000)
  assert.ok(!out.includes(KEYS.stripeLive) && !out.includes(KEYS.groq), out)
})

test('console output is redacted once installed', () => {
  const lines: string[] = []
  const origLog = console.log
  // The wrapper calls whatever console.log was when it was installed: capture that.
  console.log = (...a: unknown[]) => lines.push(a.join(' '))
  try {
    installConsoleRedaction()
    console.log('provider error', { body: `invalid key ${KEYS.openai}` })
  } finally {
    console.log = origLog
  }
  assert.equal(lines.length, 1)
  assert.ok(!lines[0].includes(KEYS.openai), lines[0])
})
