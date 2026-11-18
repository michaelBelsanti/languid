import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registrations, setRunner, useLogin, type State } from '../src/state.ts'

const base = (): State => ({ pds: 'x', agents: {}, runners: {} })

test('the runner serves every account set up here, and a joined computer', () => {
  const s = base()
  useLogin(s, { url: 'https://a', token: 't1', did: 'did:a', handle: 'a.test' })
  setRunner(s, { did: 'did:a', url: 'https://a' }, { name: 'mac', token: 'r1' })
  useLogin(s, { url: 'https://a', token: 't2', did: 'did:b', handle: 'b.test' })
  setRunner(s, { did: 'did:b', url: 'https://a' }, { name: 'mac', token: 'r2' })
  s.computer = { name: 'mac', token: 'r3', serviceUrl: 'https://other' }
  assert.deepEqual(registrations(s).map((r) => [r.token, r.handle ?? null, r.serviceUrl]), [
    ['r1', 'a.test', 'https://a'], ['r2', 'b.test', 'https://a'], ['r3', null, 'https://other'],
  ])
})

test('signing in again keeps the account\'s runner', () => {
  const s = base()
  useLogin(s, { url: 'https://a', token: 't1', did: 'did:a', handle: 'a.test' })
  setRunner(s, { did: 'did:a', url: 'https://a' }, { name: 'mac', token: 'r1' })
  useLogin(s, { url: 'https://a', token: 'renewed', did: 'did:a', handle: 'a.test' })
  assert.deepEqual(registrations(s).map((r) => r.token), ['r1'])
})

test('a joined computer that became an account\'s isn\'t served twice', () => {
  const s = base()
  useLogin(s, { url: 'https://a', token: 't1', did: 'did:a', handle: 'a.test' })
  s.computer = { name: 'mac', token: 'r1', serviceUrl: 'https://a' }
  setRunner(s, { did: 'did:a', url: 'https://a' }, { name: 'mac', token: 'r1' })
  assert.equal(registrations(s).length, 1)
})
