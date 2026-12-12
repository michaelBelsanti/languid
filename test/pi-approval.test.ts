import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatApprovalPrompt, formatScriptApprovalArgs, formatScriptApprovalPrompt, formatStreamToolApprovalPrompt, previewApprovalPrompt } from '../src/pi-approval.ts'

test('computer tool approval prompt identifies the agent, tool, computer, intention and command', () => {
  assert.equal(
    formatApprovalPrompt({
      agent: 'scout',
      tool: 'bash',
      computer: 'clipper',
      intention: 'Run the unit tests',
      what: 'npm test',
    }),
    'Run the unit tests\nAllow scout to use bash on clipper?\nnpm test',
  )
  assert.equal(
    formatApprovalPrompt({
      tool: 'edit',
      computer: 'box',
      what: 'src/app.ts',
    }),
    'Allow this agent to use edit on box?\nsrc/app.ts',
  )
})

test('feedback_share approval prompt identifies the agent and never claims a computer', () => {
  assert.equal(
    formatApprovalPrompt({
      agent: 'scout',
      tool: 'feedback_share',
      intention: 'Share my reports with the maintainer',
    }),
    'Share my reports with the maintainer\nAllow scout to share error reports and feedback with the Languid maintainer?',
  )
})

test('stream tool approval prompt identifies the agent and falls back when agent is absent', () => {
  assert.equal(
    formatStreamToolApprovalPrompt({
      agent: 'scout',
      tool: 'ai.languid.machine.create',
      args: '{"name":"Loose ends"}',
    }),
    'Allow scout to run ai.languid.machine.create once?\n{"name":"Loose ends"}',
  )
  assert.equal(
    formatStreamToolApprovalPrompt({
      tool: 'ai.languid.site.publish',
      args: '{"name":"notes"}',
    }),
    'Allow this agent to run ai.languid.site.publish once?\n{"name":"notes"}',
  )
})

test('xrpc script approval prompt names the agent, method and strips duplicate call_intention from args', () => {
  const argsJson = JSON.stringify({
    call_intention: 'set up the Machine "Loose ends"',
    name: 'Loose ends',
    trigger: { type: 'schedule', cron: '0 9 * * *' },
  })
  assert.equal(
    formatScriptApprovalArgs(argsJson),
    JSON.stringify({ name: 'Loose ends', trigger: { type: 'schedule', cron: '0 9 * * *' } }, null, 2),
  )
  assert.equal(
    formatScriptApprovalPrompt({
      agent: 'scout',
      method: 'ai.languid.machine.create',
      intention: 'set up the Machine "Loose ends"',
      argumentsJson: argsJson,
    }),
    'set up the Machine "Loose ends"\nAllow scout to call ai.languid.machine.create?\n' +
      JSON.stringify({ name: 'Loose ends', trigger: { type: 'schedule', cron: '0 9 * * *' } }, null, 2),
  )
})

test('long stream tool arguments read as pretty JSON, previewed in pi with the rest a choice away', () => {
  const record = { repo: 'did:plc:abc', collection: 'ai.languid.file', record: { path: 'notes.md', text: Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'), createdAt: '2026-12-12T07:00:00Z' } }
  const prompt = formatStreamToolApprovalPrompt({ agent: 'cameron-stream', tool: 'com.atproto.repo.createRecord', args: JSON.stringify(record) })
  assert.equal(prompt, `Allow cameron-stream to run com.atproto.repo.createRecord once?\n${JSON.stringify(record, null, 2)}`)
  // The newlines inside the text stay escaped: only JSON's own layout breaks lines.
  assert.ok(prompt.includes('"line 0\\nline 1'))

  const preview = previewApprovalPrompt(prompt, { rows: 6, width: 80 })
  const lines = preview.text.split('\n')
  assert.deepEqual(lines.slice(0, 6), prompt.split('\n').slice(0, 6))
  assert.equal(preview.hidden, prompt.split('\n').length - 6)
  assert.equal(lines[6], `… ${preview.hidden} more lines`)

  // Short prompts are shown whole, with nothing to expand.
  assert.deepEqual(previewApprovalPrompt('Allow scout to run x once?\n{"a":1}'), { text: 'Allow scout to run x once?\n{"a":1}', hidden: 0 })
})

test('an approval preview cuts a single long line by the rows it wraps to', () => {
  const prompt = `Allow scout to run x once?\n${'y'.repeat(1000)}`
  const preview = previewApprovalPrompt(prompt, { rows: 4, width: 100 })
  const [head, body, more] = preview.text.split('\n')
  assert.equal(head, 'Allow scout to run x once?')
  assert.equal(body, `${'y'.repeat(299)}…`)
  assert.equal(more, '… 1 more line')
  assert.equal(preview.hidden, 1)
})

test('pretty-printed approval arguments escape formatting characters that JSON parsing turned back into text', () => {
  const prompt = formatStreamToolApprovalPrompt({ tool: 'x', args: JSON.stringify({ text: `${'a'.repeat(120)}‮` }).replace('‮', '\\u202e') })
  assert.ok(!prompt.includes('‮'))
  assert.ok(prompt.includes('\\u{202e}'))
})
