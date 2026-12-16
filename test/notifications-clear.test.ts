// Clear all on the Inbox's Updates (/inbox?view=updates; its forms post to /notifications): one POST archives every notification the owner sees (read and hidden, kept
// under Archived), says how many, and leaves approvals alone. No dev stack needed.

import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { MESSAGE_READ_COLLECTION, OpsMessages, readKey } from '../src/messages.ts'
import { notificationsPage } from '../src/notifications-page.ts'
import type { PageCtx } from '../src/routes/ctx.ts'
import { notificationsRoutes } from '../src/routes/notifications.ts'

const APPROVAL = 'ai.languid.tool.approval'

function fakeRepo() {
  const records = new Map<string, unknown>()
  const repo = {
    put: async (collection: string, rkey: string, value: unknown) => void records.set(`${collection}/${rkey}`, structuredClone(value)),
    list: async (collection: string) =>
      [...records].filter(([k]) => k.startsWith(collection + '/')).map(([k, value]) => ({ uri: `at://x/${k}`, collection, rkey: k.slice(collection.length + 1), value })),
    delete: async (collection: string, rkey: string) => void records.delete(`${collection}/${rkey}`),
  } as unknown as SpaceRepo
  return { repo, records }
}

test('Clear all archives every notification in one POST and leaves approvals', async (t) => {
  const { repo, records } = fakeRepo()
  let now = Date.parse('2026-11-24T12:00:00Z')
  const quiet = (_line: string) => undefined
  const ops = new OpsMessages(async () => repo, quiet, () => now++)
  const alice = { did: 'did:plc:alice', handle: 'alice.test' }
  const bob = 'did:plc:bob'
  for (let i = 0; i < 24; i++) await ops.send({ title: 'The service stalled', body: `Stall ${i}` })
  const bobs = await ops.send({ title: 'Just Bob', body: 'Hi', to: bob })
  records.set(`${APPROVAL}/a1`, { status: 'pending', tool: 'shell' })

  const notices: { path: string; text: string; error?: boolean }[] = []
  const ctx = {
    reads: { view: () => ({ owners: { [alice.did]: { createdAt: '2026-11-01T00:00:00Z' } }, ops: { handle: 'languid.ai' } }) },
    log: quiet,
    logins: { sameOrigin: () => true },
    signIn: { origin: 'http://127.0.0.1' },
    webSession: () => alice,
    pageLimit: () => 0,
    tooMany: () => undefined,
    readText: (req: http.IncomingMessage) =>
      new Promise<string>((resolve) => {
        let body = ''
        req.on('data', (c) => (body += c))
        req.on('end', () => resolve(body))
      }),
    writePage: (_req: http.IncomingMessage, res: http.ServerResponse, p: { status: number; body: string }) => res.writeHead(p.status, { 'content-type': 'text/html' }).end(p.body),
    seeOther: (res: http.ServerResponse, location: string) => res.writeHead(303, { location }).end(),
    seeOtherWithNotice: (res: http.ServerResponse, _did: string, path: string, notice: { text: string; error?: boolean }, suffix = '') => {
      notices.push({ path, ...notice })
      res.writeHead(303, { location: `${path}?done=${encodeURIComponent(notice.text)}${suffix}` }).end()
    },
    takeNotice: (_did: string, _path: string, _kind: string, text: string | null | undefined) => text ?? undefined,
  } as unknown as PageCtx
  const routes = notificationsRoutes(ctx, { opsMessages: ops })
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const route = routes.find((r) => r.match(url, req))
    if (!route) return void res.writeHead(404).end()
    void route.handle(url, req, res, '127.0.0.1')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const clear = () => fetch(`${base}/notifications`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: 'action=clear' })

  const old = await fetch(`${base}/notifications`, { redirect: 'manual' })
  assert.deepEqual([old.status, old.headers.get('location')], [301, '/inbox?view=updates'], 'the old address moves to the Inbox\'s Updates')
  assert.match(await (await fetch(`${base}/inbox?view=updates`)).text(), /name="action" value="clear"/, 'Clear all shows while there are notifications')

  const r = await clear()
  assert.equal(r.status, 303)
  assert.equal(r.headers.get('location'), `/inbox?done=${encodeURIComponent('Cleared 24 notifications')}&view=updates`)
  assert.deepEqual(notices, [{ path: '/inbox', text: 'Cleared 24 notifications' }])
  assert.equal((await ops.for(alice.did)).length, 0)
  assert.equal((await ops.archivedFor(alice.did)).length, 24, 'archived, not deleted')
  assert.ok((await ops.archivedFor(alice.did)).every((m) => ops.isRead(alice.did, m.rkey)), 'and read')
  assert.equal(ops.unread(alice.did), 0)
  const saved = records.get(`${MESSAGE_READ_COLLECTION}/${readKey(alice.did)}`) as { dismissed: string[] }
  assert.ok(!saved.dismissed.includes(bobs.rkey), "Bob's message isn't Alice's to clear")
  assert.deepEqual((await ops.for(bob)).map((m) => m.rkey).includes(bobs.rkey), true)
  assert.deepEqual(records.get(`${APPROVAL}/a1`), { status: 'pending', tool: 'shell' }, 'the approval is untouched')

  const html = await (await fetch(`${base}/inbox?done=${encodeURIComponent('Cleared 24 notifications')}&view=updates`)).text()
  assert.match(html, /Cleared 24 notifications/)
  assert.doesNotMatch(html, /value="clear"/, 'nothing left to clear, so no button')

  await clear()
  assert.equal(notices.at(-1)?.text, 'Nothing to clear')
})

test('Clear all sits in the list head, and not on Archived', () => {
  const m = [{ rkey: 'a', title: 'Hi', body: 'x', createdAt: '2026-11-24T00:00:00Z' }]
  assert.match(notificationsPage({ messages: m, read: () => false, now: Date.now() }).body, /<button title="Archive every notification">Clear all<\/button>/)
  assert.doesNotMatch(notificationsPage({ messages: m, read: () => true, archived: true, now: Date.now() }).body, /Clear all/)
  assert.doesNotMatch(notificationsPage({ messages: [], read: () => true, now: Date.now() }).body, /Clear all/)
})
