import assert from 'node:assert/strict'
import { test } from 'node:test'
import { silentCatches } from '../scripts/silent-catch.ts'
import { alreadyReported, configureDropped, dropped, droppedCounts } from '../src/dropped.ts'

const kinds = (src: string) => silentCatches(src).map((c) => `${c.kind}:${c.comment}`)

test('languid/silentCatch finds empty and comment-only catches and .catch callbacks that return nothing', () => {
  assert.deepEqual(kinds('try { a() } catch {}'), ['try:'])
  assert.deepEqual(kinds('try { a() } catch (e) {\n  // fine: it was cached\n}'), ['try:fine: it was cached'])
  assert.deepEqual(kinds('p.catch(() => {})'), ['arrow:'])
  assert.deepEqual(kinds('p.catch((_e) => { /* gone */ })'), ['arrow:gone'])
  assert.deepEqual(kinds('p.catch(() => undefined); q.catch((e) => null); r.catch(noop)'), ['nullish:', 'nullish:', 'nullish:'])
})

test('it leaves handled catches, and catches in strings, templates, regexes and comments', () => {
  assert.deepEqual(kinds("try { a() } catch (e) { dropped('why', e) }"), [])
  assert.deepEqual(kinds('try { a() } catch { continue }'), [])
  assert.deepEqual(kinds('p.catch((e) => log(e)); q.catch(alreadyReported)'), [])
  assert.deepEqual(kinds("const js = `try{x()}catch{}; p.catch(() => {})`"), [])
  assert.deepEqual(kinds('const js = String.raw`${a.replace(/ x="[^"]*"/, \'\')} p.catch(() => {})`\nconst b = 1'), [])
  assert.deepEqual(kinds("const s = 'catch {}'"), [])
  assert.deepEqual(kinds('// p.catch(() => {})\n/* try {} catch {} */'), [])
  // After a template with ${…} and a regex holding quotes, code is code again.
  assert.deepEqual(kinds('const t = `a ${b} c`\nconst r = /"[^"]*"/\ntry { a() } catch {}'), ['try:'])
})

test('dropped counts each reason and tells its sink the first of each in an hour', () => {
  const told: string[] = []
  configureDropped((why, e, n) => told.push(`${why} ${n} ${e instanceof Error ? e.message : e}`))
  try {
    for (let i = 0; i < 3; i++) dropped('test: a cache miss', new Error('nope'))
    dropped('test: another')
    assert.equal(droppedCounts()['test: a cache miss'], 3)
    assert.deepEqual(told, ['test: a cache miss 1 nope', 'test: another 1 undefined'])
    configureDropped(() => {
      throw new Error('sink broke')
    })
    assert.equal(dropped('test: sink throws'), undefined, 'a broken sink never throws out of dropped')
    assert.equal(alreadyReported(), undefined)
  } finally {
    configureDropped(undefined)
  }
})
