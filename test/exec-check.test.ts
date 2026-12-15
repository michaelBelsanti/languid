// Code checks (src/exec-check.ts): what code a reply holds, how a check grades it, where it runs (the agent's
// connected computers, never an asleep cloud computer or Modal unless turned on), and, where this computer has Julia
// and bwrap or sandbox-exec, a real confined run: passing, failing, a stray exit(0), no network, no writes outside,
// a timeout.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { isolation } from '../src/confine.ts'
import { codeOf, type ExecPool, type ExecRequest, type ExecResult, execRequest, execRunnerFor, findJulia, gradeExec, onComputers, programFiles, runLocal } from '../src/exec-check.ts'
import { serveJobCall } from '../src/remote-jobs.ts'
import { execute } from '../src/runner.ts'

const ADD = { language: 'julia', setup: 'using Test', tests: '@test add(1, 2) == 3\n@test add(2, 2) == 4' }
const result = (o: Partial<ExecResult>): ExecResult => ({ passed: false, exitCode: 1, timedOut: false, output: '', ms: 5, ...o })

test('codeOf takes the julia blocks, else untagged ones, and leaves out REPL transcripts', () => {
  assert.equal(codeOf('Here it is:\n\n```julia\nadd(a, b) = a + b\n```\n\nThat adds.'), 'add(a, b) = a + b')
  assert.equal(codeOf('```jl\nf() = 1\n```\n```julia\ng() = 2\n```'), 'f() = 1\n\ng() = 2', 'helpers in a second block are kept')
  assert.equal(codeOf('```python\nx = 1\n```\n```\nf() = 1\n```'), 'f() = 1', 'untagged blocks when none is tagged julia')
  assert.equal(codeOf('```julia\nf(x) = 2x\n```\n```julia\njulia> f(2)\n4\n```'), 'f(x) = 2x', 'a REPL transcript is an example, not code')
  assert.equal(codeOf('````julia\n"""\n```jldoctest\njulia> f(1)\n2\n```\n"""\nf(x) = x + 1\n````'), '"""\n```jldoctest\njulia> f(1)\n2\n```\n"""\nf(x) = x + 1', 'a longer fence holds a docstring with its own')
  assert.equal(codeOf('function f()\n  1\nend'), 'function f()\n  1\nend', 'a bare reply that starts like code')
  assert.equal(codeOf('I would add the numbers.'), undefined)
})

test('a check without code fails; a broken check, or nowhere to run it, is unscored', async () => {
  assert.ok('fail' in execRequest(ADD, 'I am not sure.'))
  assert.ok('unscored' in execRequest({ ...ADD, language: 'python' }, '```julia\n1\n```'))
  assert.ok('unscored' in execRequest({ ...ADD, tests: ' ' }, '```julia\n1\n```'))
  assert.ok('unscored' in execRequest({ ...ADD, timeoutSeconds: -1 }, '```julia\n1\n```'))
  const r = execRequest({ ...ADD, timeoutSeconds: 9999 }, '```julia\nadd(a, b) = a + b\n```')
  assert.ok('req' in r && r.req.timeoutSeconds === 300, 'the timeout is capped')
  assert.equal((await gradeExec(ADD, '```julia\nadd(a, b) = a + b\n```', undefined)).verdict, 'unscored')
  assert.equal((await gradeExec(ADD, 'no code', undefined)).verdict, 'fail', 'no code fails even with nowhere to run it')
})

test('gradeExec passes on a passing run and fails otherwise, saying why', async () => {
  const seen: ExecRequest[] = []
  const pass = await gradeExec(ADD, '```julia\nadd(a, b) = a + b\n```', async (req) => (seen.push(req), result({ passed: true, exitCode: 0, where: 'laptop' })))
  assert.equal(pass.verdict, 'pass')
  assert.match(pass.reason, /laptop/)
  assert.deepEqual(seen[0], { language: 'julia', setup: 'using Test', code: 'add(a, b) = a + b', tests: ADD.tests, timeoutSeconds: 60 })
  const fail = await gradeExec(ADD, '```julia\nadd(a, b) = a - b\n```', async () => result({ output: 'Test Failed at main.jl:4' }))
  assert.equal(fail.verdict, 'fail')
  assert.match(fail.reason, /exit 1[\s\S]*Test Failed/)
  assert.match((await gradeExec(ADD, '```julia\nwhile true end\n```', async () => result({ timedOut: true, exitCode: null }))).reason, /timed out after 60 s/)
  assert.match((await gradeExec(ADD, '```julia\nexit(0)\n```', async () => result({ exitCode: 0 }))).reason, /before the end of the tests/)
  assert.equal((await gradeExec(ADD, '```julia\n1\n```', async () => result({ unavailable: 'no julia' }))).verdict, 'unscored')
  assert.equal((await gradeExec(ADD, '```julia\n1\n```', async () => Promise.reject(new Error('lost')))).verdict, 'unscored')
})

test('the program keeps the reply in its own file, between the setup and the tests, and ends with the token', () => {
  const f = programFiles({ language: 'julia', setup: 'using Test', code: 'f() = 1', tests: '@test f() == 1', timeoutSeconds: 5 })
  assert.equal(f.solution, 'f() = 1\n')
  const order = ['pop!(ENV, "LANGUID_EXEC_NONCE"', 'using Test', 'include(joinpath(@__DIR__, "solution.jl"))', '@test f() == 1', 'println(__languid_done)'].map((s) => f.main.indexOf(s))
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1]!)), f.main)
})

/** A fake runner hub: which computers are connected and awake, and what each answers. */
function fakePool(computers: Record<string, { online?: boolean; awake?: boolean; answer?: (req: Record<string, unknown>) => { output: string; isError: boolean } }>): ExecPool & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    online: (n) => computers[n]?.online !== false && !!computers[n],
    awake: (n) => computers[n]?.awake !== false,
    dispatch: async (n, req) => {
      asked.push(n)
      assert.equal(req.tool, 'exec_check')
      return computers[n]!.answer!(req.args)
    },
  }
}

test('checks run on the first of the agent’s computers that is connected, awake and has Julia', async () => {
  const pool = fakePool({
    off: { online: false },
    sleepy: { awake: false, answer: () => assert.fail('an asleep computer is never woken for a check') },
    old: { answer: () => ({ output: 'runner does not implement tool "exec_check"', isError: true }) },
    bare: { answer: () => ({ output: JSON.stringify(result({ unavailable: "Julia isn't installed on bare" })), isError: false }) },
    good: { answer: () => ({ output: JSON.stringify(result({ passed: true, exitCode: 0 })), isError: false }) },
  })
  const req: ExecRequest = { language: 'julia', code: 'f() = 1', tests: '', timeoutSeconds: 5 }
  const r = await onComputers(pool, ['off', 'sleepy', 'old', 'bare', 'good'])(req)
  assert.ok(!('none' in r) && r.passed && r.where === 'good')
  assert.deepEqual(pool.asked, ['old', 'bare', 'good'])
  const none = await onComputers(pool, ['off', 'old', 'bare'])(req)
  assert.ok('none' in none)
  assert.deepEqual(none.none, ["off isn't connected", 'old runs an older Languid (update it)', "Julia isn't installed on bare"])
})

test('without a computer that can run it, a check says why and is unscored; the cloud computer and Modal stay off', async () => {
  const pool = fakePool({ 'languid-cloud': { answer: () => assert.fail('the cloud computer is a paid Modal sandbox') }, laptop: { online: false } })
  const run = execRunnerFor({ owner: 'did:plc:owner', computers: ['languid-cloud', 'laptop'], pool, modal: false })
  const g = await gradeExec(ADD, '```julia\nadd(a, b) = a + b\n```', run)
  assert.equal(g.verdict, 'unscored')
  assert.match(g.reason, /laptop isn't connected/)
  assert.match(g.reason, /LANGUID_EXEC_MODAL/)
  assert.deepEqual(pool.asked, [])
})

test('a trial’s job asks the service to run code only when the service gave it somewhere to, and checks the request', async () => {
  const host = { agent: 'a', space: 's' }
  await assert.rejects(serveJobCall(host, 'exec', { language: 'julia', code: '1', tests: '' }), /runs no code/)
  const ran: ExecRequest[] = []
  const withExec = { ...host, exec: async (req: ExecRequest) => (ran.push(req), result({ passed: true, exitCode: 0 })) }
  await assert.rejects(serveJobCall(withExec, 'exec', { language: 'bash', code: 'rm -rf /', tests: '' }), /julia/)
  assert.equal(((await serveJobCall(withExec, 'exec', { language: 'julia', code: 'f() = 1', tests: '@assert f() == 1', timeoutSeconds: 10_000 })) as ExecResult).passed, true)
  assert.equal(ran[0]!.timeoutSeconds, 300)
})

const julia = findJulia()
const how = isolation()
const noJulia = !julia || !how ? 'needs julia and bwrap or sandbox-exec on this computer' : false

test('a confined Julia run: right code passes, wrong code, a stray exit(0) and a timeout fail', { skip: noJulia, timeout: 120_000 }, async () => {
  const run = (reply: string, extra: Record<string, unknown> = {}) => gradeExec({ ...ADD, ...extra }, reply, (req) => runLocal(req))
  assert.equal((await run('```julia\nadd(a, b) = a + b\n```')).verdict, 'pass')
  const wrong = await run('```julia\nadd(a, b) = a - b\n```')
  assert.equal(wrong.verdict, 'fail')
  assert.match(wrong.reason, /Evaluated: -1 == 3/)
  assert.match((await run('```julia\nadd(a, b) = a + b\nexit(0)\n```')).reason, /before the end of the tests/)
  assert.match((await run('```julia\nadd(a, b) = (while true end)\n```', { timeoutSeconds: 3 })).reason, /timed out after 3 s/)
})

test('a confined Julia run has no network, writes nothing outside its directory, and never sees the token', { skip: noJulia, timeout: 120_000 }, async () => {
  const outside = path.join(os.tmpdir(), `languid-exec-escape-${process.pid}`)
  const code = [
    'add(a, b) = a + b',
    `try; write(${JSON.stringify(outside)}, "x"); catch; end`,
    'const token = get(ENV, "LANGUID_EXEC_NONCE", "")',
    'reached = try; import Sockets; Sockets.connect("1.1.1.1", 53); true; catch; false; end',
  ].join('\n')
  const r = await runLocal({ language: 'julia', code, tests: '@assert !reached\n@assert token == ""', timeoutSeconds: 60 })
  assert.ok(r.passed, r.output)
  assert.equal(fs.existsSync(outside), false, 'a write outside the scratch directory fails')
})

test('a runner answers exec_check from the service with the result as JSON', { skip: noJulia, timeout: 60_000 }, async () => {
  const r = await execute({ tool: 'exec_check', args: { language: 'julia', code: 'f() = 1', tests: '@assert f() == 1' } })
  assert.equal(r.isError, false)
  const res = JSON.parse(r.output) as ExecResult
  assert.equal(res.passed, true)
  assert.equal(res.where, os.hostname())
  assert.equal((await execute({ tool: 'exec_check', args: { language: 'julia' } })).isError, true)
})
