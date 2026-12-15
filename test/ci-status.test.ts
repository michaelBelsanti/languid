import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verdictOf } from '../scripts/ci-status.ts'

// Cut down from tangled.org/<repo>/pipelines: one card per pipeline, newest first.
const card = (sha: string, title?: string) =>
  `<div class="tngl-card overflow-clip p-xs"><a href="/cameron.stream/languid/commit/${sha}" class="shrink-0">${sha.slice(0, 8)}</a>` +
  `<span class="flex"><span${title ? ` title="${title}"` : ''}><button>…</button></span><time title="Dec 15, 2026, 2:37 AM UTC">2h</time></span></div>`
const A = 'de3fd935b24b494338b4d6c5ad17a37208b62c72'
const B = 'edab86938300000000000000000000000000beef'
const C = '77b493c68e000000000000000000000000000000'
const page = `<html><div class="tngl-card">header</div>${card(A, '1/1 passed')}${card(B, '1/1 failed')}${card(C, '1/1 timed out')}${card('aa'.repeat(20))}${card('bb'.repeat(20), '0/1 passed')}</html>`

test('the deploy gate reads a commit’s CI verdict from the pipelines page', () => {
  assert.deepEqual(verdictOf(page, A), { verdict: 'passed', title: '1/1 passed' })
  assert.equal(verdictOf(page, A.slice(0, 8)).verdict, 'passed')
  assert.equal(verdictOf(page, B).verdict, 'failed')
  assert.equal(verdictOf(page, C).verdict, 'failed')
  assert.equal(verdictOf(page, 'aa'.repeat(20)).verdict, 'running')
  assert.equal(verdictOf(page, 'bb'.repeat(20)).verdict, 'running')
  assert.equal(verdictOf(page, 'cc'.repeat(20)).verdict, 'missing')
  assert.equal(verdictOf('', A).verdict, 'missing')
})
