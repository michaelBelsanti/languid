import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { connect } from '../src/runner.ts'
import { waitFor } from './wait.ts'

// The trays read the runner's log: "poll failed" shows Reconnecting, so a good poll after it must log "connected to" again.
test('the runner says it is connected again after a failed poll', async () => {
  const statuses = [200, 502, 200]
  const server = http.createServer((req, res) => {
    req.resume()
    if (!req.url?.includes('ai.languid.runner.poll')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    const status = statuses.shift() ?? 200
    res.writeHead(status, { 'content-type': 'application/json' })
    if (status === 200 && !statuses.length) setTimeout(() => res.end(JSON.stringify({ jobs: [], cancel: [] })), 50)
    else res.end(JSON.stringify(status === 200 ? { jobs: [], cancel: [] } : { error: 'BadGateway' }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as any).port}`
  const lines: string[] = []
  const stop = new AbortController()
  const done = connect({ serviceUrl: url, token: 't', signal: stop.signal, log: (l: string) => lines.push(l) })
  await waitFor(() => lines.filter((l) => l.startsWith('connected to')).length >= 2, { label: 'a second connection', timeoutMs: 10_000, everyMs: 20 }).catch((e: Error) => lines.push(e.message))
  stop.abort()
  await done.catch(() => {})
  server.closeAllConnections()
  server.close()
  assert.deepEqual(
    lines.filter((l) => /connected to|poll failed/.test(l)),
    [`connected to ${url}`, 'poll failed: HTTP 502; retrying', `connected to ${url}`],
  )
})
