import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatApprovalPrompt, formatScriptApprovalArgs, formatScriptApprovalPrompt, formatStreamToolApprovalPrompt } from '../src/pi-approval.ts'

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
