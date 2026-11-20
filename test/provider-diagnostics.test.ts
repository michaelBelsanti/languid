import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diagnosticFetch, type ProviderDiagnostic } from '../src/provider-diagnostics.ts'

const tools = [{ type: 'function', function: { name: 'bash', strict: true, parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } } }]
const event = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\r\n\r\n`
async function probe(body: string, chunkSize = 1, reportThrows = false) {
  const bytes = new TextEncoder().encode(body)
  let pos = 0
  let summary: ProviderDiagnostic | undefined
  const original = new Response(new ReadableStream({ pull(c) { if (pos >= bytes.length) { c.close(); return }; c.enqueue(bytes.slice(pos, pos += chunkSize)) } }), { headers: { 'content-type': 'text/event-stream', 'x-test': 'retained' } })
  const wrapped = diagnosticFetch(async () => original, (s) => { summary = s; if (reportThrows) throw new Error('diagnostic sink down') })
  const response = await wrapped('https://api.together.xyz/v1/chat/completions', { body: JSON.stringify({ tools, messages: [{ content: 'PRIVATE request text' }] }), headers: { Authorization: 'Bearer PRIVATE credential' } })
  assert.equal(response.headers.get('x-test'), 'retained')
  assert.equal(await response.text(), body, 'the original bytes pass through untouched')
  return summary!
}

test('raw SSE catches fragmented marker and wrong-name argument shape without exposing content', async () => {
  const body = event({ content: '<|end_' }) + event({ content: 'message|> quoted <|end_message|> PRIVATE 🐈' }) + event({ tool_calls: [{ index: 0, function: { name: 'ba', arguments: '{"path":' } }] }) + event({ tool_calls: [{ index: 0, function: { name: 'sh', arguments: '"PRIVATE filename"}' } }] }) + 'data: [DONE]\n\n'
  const summary = await probe(body)
  assert.deepEqual(summary, { kind: 'provider-sse', route: 'together', status: 200, offered: 1, strict: 1, chunks: 4, markers: 2, truncated: false, calls: [{ tool: 0, invalidJson: false, missing: 1, extra: 1 }] })
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE|path|bash|credential|end_message/)
})

test('unknown names and malformed arguments are reported only as counts/indexes', async () => {
  const summary = await probe(event({ tool_calls: [{ index: 0, function: { name: 'PRIVATE name', arguments: '{bad' } }] }), 8192)
  assert.deepEqual(summary.calls, [{ tool: -1, invalidJson: true, missing: 0, extra: 0 }])
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE|bad/)
})

test('oversized lines are skipped, later events still counted, reporter failures harmless', async () => {
  const summary = await probe(event({ content: 'x'.repeat(70_000) }) + event({ content: '<|end_message|>' }), 2048, true)
  assert.equal(summary.truncated, true)
  assert.equal(summary.markers, 1)
  assert.equal(summary.chunks, 1)
})

test('bounds accumulated arguments and tool call count', async () => {
  const body = event({ tool_calls: [{ index: 0, function: { name: 'bash', arguments: 'x'.repeat(40_000) } }] }) + event({ tool_calls: [{ index: 0, function: { arguments: 'x'.repeat(40_000) } }] }) + event({ tool_calls: Array.from({ length: 70 }, (_, i) => ({ index: i + 1, function: { name: 'bash', arguments: '{}' } })) })
  const summary = await probe(body, 8192)
  assert.equal(summary.truncated, true)
  assert.equal(summary.calls.length, 64)
  assert.equal(summary.calls[0].invalidJson, true)
})

test('non-SSE response returned unchanged', async () => {
  const original = new Response('PRIVATE error', { status: 400 })
  const wrapped = diagnosticFetch(async () => original, () => assert.fail('not SSE'))
  assert.equal(await wrapped('https://example.test'), original)
})
