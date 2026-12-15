// Every ai.languid XRPC method the service names, called by its owner with malformed input (missing,
// wrong-typed, too long, someone else's agent): a 4xx with an error name, never a 500.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxProvider } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { scaled } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

/** Every 'ai.languid.*' NSID in src/, minus the ones that delete or move things and the admin pages' own. */
function nsids(): string[] {
  const src = path.join(import.meta.dirname, '..', 'src')
  const found = new Set<string>()
  for (const f of fs.readdirSync(src, { recursive: true }) as string[]) {
    if (!f.endsWith('.ts')) continue
    for (const m of fs.readFileSync(path.join(src, f), 'utf8').matchAll(/'(ai\.languid\.[A-Za-z0-9.]+)'/g)) found.add(m[1])
  }
  return [...found].filter((n) => !/delete|transfer|signOut|revoke|remove|\.admin\./i.test(n)).sort()
}

test('malformed input to any XRPC method is refused, not a 500', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-malformed-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `mf${sfx}.test`)
  const entry = await createAgent(state, `m${sfx}`)
  const token = crypto.randomBytes(16).toString('hex')
  const models = createModels()
  models.setProvider(fauxProvider().provider)
  const svc = createService({ host: '127.0.0.1', port: 0, token, limits: false, models: async () => models })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as import('node:net').AddressInfo).port}`
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const long = 'x'.repeat(700)
  const fields = ['thread', 'id', 'uri', 'request', 'rkey', 'name', 'computer', 'tool', 'text', 'limit', 'cursor', 'since', 'q', 'url', 'did', 'handle', 'space', 'message', 'run', 'key', 'value', 'label', 'model', 'kind', 'status', 'group', 'code', 'title', 'scope', 'service']
  const every = (v: unknown) => ({ agent: entry.name, ...Object.fromEntries(fields.map((f) => [f, v])) })
  const inputs: Record<string, unknown>[] = [{}, { agent: 123 }, { agent: 'nope' }, every(long), every({}), every(['a']), every(-1), every(null)]
  const failed: string[] = []
  const cases: { nsid: string; method: 'GET' | 'POST'; input: Record<string, unknown> }[] = []
  for (const nsid of nsids()) {
    for (const input of inputs) {
      cases.push({ nsid, method: 'GET', input }, { nsid, method: 'POST', input })
    }
  }
  let next = 0
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (next < cases.length) {
      const { nsid, method, input } = cases[next++]
      const query = method === 'GET' ? `?${new URLSearchParams(Object.entries(input).flatMap(([k, v]) => (v === null || typeof v === 'object' ? [] : [[k, String(v)]])))}` : ''
      const r = await fetch(`${url}/xrpc/${nsid}${query}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify(input) } : {}),
        signal: AbortSignal.timeout(scaled(15_000)),
      })
      const body = await r.text()
      // 501 NotConfigured: a feature this test service has no keys for.
      if (r.status >= 500 && r.status !== 501) failed.push(`${r.status} ${method} ${nsid} ${JSON.stringify(input).slice(0, 60)}: ${body.slice(0, 160)}`)
    }
  }))
  assert.deepEqual([...new Set(failed)], [])
})
