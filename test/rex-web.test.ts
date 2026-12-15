import assert from 'node:assert/strict'
import type http from 'node:http'
import { test } from 'node:test'
import { computerPage, computersPage, type ComputerRow } from '../src/computers.ts'
import { computersRoutes, type ComputersDeps } from '../src/routes/computers.ts'
import type { PageCtx } from '../src/routes/ctx.ts'
import { approvalHtml, chatPage, type ChatView, type Page } from '../src/web.ts'

const viewer = 'did:example:owner'
const computer: ComputerRow = { name: 'build', registered: true, online: true, agents: [], os: 'Linux 6.2 x64', rex: 'off' }
const detail = (changes: Partial<ComputerRow>) => computerPage({ viewer, agents: [], computer: { ...computer, ...changes } }).body

test('Computers links setup when adding a computer and explains who can type before turning Rex on', () => {
  assert.match(computersPage({ agents: [], computers: [] }).body, /href="\/docs\/computers#open-a-job-in-rex">Set up Rex/)
  assert.match(computersPage({ agents: [], computers: [computer] }).body, /Rex off/)
  const html = detail({})
  assert.match(html, /name="action" value="rex"[^]*name="viewer" value="did:example:owner"[^]*name="enabled" value="1"[^]*Turn on Rex/)
  assert.match(html, /see live sessions and type in them\. Each interactive command needs your approval/)
  assert.match(detail({ rex: 'ready' }), /name="enabled" value="0"[^]*Turn off Rex[^]*leaves existing sessions open/)
  assert.match(detail({ rex: 'missing' }), /superlogical\.com\/rex\/docs\/linux\/installation/)
  assert.match(detail({ rex: 'missing', os: 'Darwin 25' }), /superlogical\.com\/rex\/docs\/installation/)
  assert.match(detail({ rex: undefined }), /Update Languid/)
  for (const row of [{ online: false }, { legacy: true }, { registered: false }, { name: 'languid-cloud' }, { os: 'Windows', rex: undefined }, { rex: undefined }, { rex: 'missing' as const }]) {
    assert.doesNotMatch(detail(row), /name="action" value="rex"/)
  }
})

test('Rex changes use the signed-in owner’s runner key and require an explicit, current same-origin choice', async () => {
  const changes: unknown[] = []
  const notices: { to: string; error?: boolean }[] = []
  const runners = { build: { name: 'build', tokenHash: 'other' }, mine: { name: 'build', tokenHash: 'mine' }, cloud: { name: 'languid-cloud', tokenHash: 'cloud' } }
  let current: ComputerRow['rex'] = 'off'
  let online = true, signedIn = true
  let result: Page | undefined
  const ctx = {
    reads: { view: () => ({ runners }) },
    signedInPage: () => signedIn ? { did: viewer } : undefined,
    logins: { sameOrigin: (origin: string) => origin === 'https://app.test' },
    maxBody: { register: 4096 }, readText: async (req: { body: string }) => req.body,
    writePage: (_req: unknown, _res: unknown, p: Page) => { result = p },
    seeOtherWithNotice: (_res: unknown, did: string, to: string, notice: { error?: boolean }) => {
      assert.equal(did, viewer)
      notices.push({ to, ...notice })
    },
    zoneOf: () => 'UTC', takeNotice: () => undefined,
  } as unknown as PageCtx
  const deps = {
    agentsOf: () => [], joinTokens: () => [],
    runnerOwner: (_state: unknown, key: string) => key === 'build' ? 'somebody-else' : viewer,
    runnerKey: (_state: unknown, did: string, name: string) => did !== viewer ? undefined : name === 'build' ? 'mine' : name === 'languid-cloud' ? 'cloud' : undefined,
    hub: { online: () => online, lastSeen: () => undefined, rex: (key: string) => { assert.equal(key, 'mine'); return current } },
    configureRex: async (...args: unknown[]) => { changes.push(args) },
  } as unknown as ComputersDeps
  const route = computersRoutes(ctx, deps)[0]
  async function request(body?: string, origin = 'https://app.test', type = 'application/x-www-form-urlencoded') {
    const req = { method: body ? 'POST' : 'GET', body, headers: { origin, 'content-type': type } } as unknown as http.IncomingMessage
    await route.handle(new URL(body ? 'https://app.test/computers' : 'https://app.test/computers/build'), req, {} as http.ServerResponse, '')
    return result
  }
  assert.match((await request())!.body, /Turn on Rex/)
  const on = `action=rex&viewer=${viewer}&name=build&enabled=1`
  assert.equal((await request(on, 'https://elsewhere.test'))?.status, 403)
  assert.equal((await request(on, undefined, 'text/plain'))?.status, 400)
  signedIn = false
  await request(on)
  signedIn = true
  for (const bad of [on.replace(viewer, 'other'), on.replace('build', 'unknown'), on.replace('build', 'languid-cloud'), on + '&enabled=0', on.slice(0, -1)]) await request(bad)
  online = false
  await request(on)
  online = true
  current = 'missing'
  await request(on)
  current = undefined
  await request(on)
  assert.deepEqual(changes, [])
  assert.ok(notices.every((n) => n.error))
  current = 'off'
  await request(on)
  current = 'ready'
  await request(on) // resubmitting does not flip it off
  await request(on.replace('enabled=1', 'enabled=0'))
  assert.deepEqual(changes, [[viewer, 'build', true], [viewer, 'build', false]])
  assert.equal(notices.at(-1)?.to, '/computers/build')
})

test('only an owner view has a picker, and an interactive approval shows the command and risk', () => {
  const v: ChatView = { agent: 'scout', handle: 'scout.test', model: '', models: [], computers: [], thread: 't', threads: [], items: [], hidden: 0 }
  assert.doesNotMatch(chatPage(v).body, /data-rex|id="rex-jobs"/)
  assert.match(chatPage({ ...v, rexJobs: [] }).body, /data-rex [^>]* hidden>/)
  const approval = approvalHtml('run', 'Scout', { id: 'a', tool: 'rex_run', computer: 'build', arguments: JSON.stringify({ command: 'test -f a && npm test', call_intention: 'Watch the tests' }) })
  assert.match(approval, /Rex on build[^]*Anyone with access[^]*<pre>test -f a &#38;&#38; npm test<\/pre>/)
  assert.doesNotMatch(approval, /Always allow/)
})
