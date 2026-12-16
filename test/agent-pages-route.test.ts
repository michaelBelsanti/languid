// An agent's pages at its handle: Apps opens for its owner (404 for anyone else), Memory saves an emptied file, and
// Threads restores an archived thread from its row.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('agent pages at its handle: Apps opens, Memory saves an empty file, Threads restores', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-agent-apps-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { hashToken } = await import('../src/hub.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  let state = loadState()
  await ensureOwner(state, `ap${sfx}.test`)
  const entry = await createAgent(state, `a${sfx}`)
  const ownerWeb = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const otherWeb = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const other = { handle: `other${sfx}.test`, did: `did:plc:other${sfx}` }
  state = loadState()
  const expiresAt = new Date(Date.now() + 3600_000).toISOString()
  saveState({
    ...state,
    allowedDids: [...(state.allowedDids ?? []), other.did],
    sessions: {
      ...state.sessions,
      [hashToken(ownerWeb)]: { handle: state.owner!.handle, did: state.owner!.did, kind: 'web', createdAt: new Date().toISOString(), expiresAt },
      [hashToken(otherWeb)]: { ...other, kind: 'web', createdAt: new Date().toISOString(), expiresAt },
    },
  } as unknown as Parameters<typeof saveState>[0])
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => undefined }
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, wakeups: false, log: () => undefined } as unknown as Parameters<typeof createService>[0])
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const view = async (p: string, session = ownerWeb) => {
    const r = await fetch(`${url}${p}`, { redirect: 'manual', headers: { cookie: `languid_session=${session}`, accept: 'text/html' } })
    return { status: r.status, html: await r.text(), location: r.headers.get('location') }
  }
  const handle = entry.agent.handle
  const apps = await view(`/agents/${handle}/apps`)
  assert.equal(apps.status, 200, apps.html.slice(0, 400))
  // Apps is a row of the agent's Settings: the header's gear is current, and its trail leads back to Settings.
  assert.match(apps.html, /<a class="top-gear" href="[^"]+\/settings"[^>]*aria-current="page"/)
  assert.match(apps.html, /<p class="k-crumb"><a href="[^"]+\/settings">Settings<\/a><\/p>/)
  assert.equal((await view(`/agents/${entry.name}/apps`)).location, `/agents/${handle}/apps`)
  assert.equal((await view(`/agents/${handle}/apps`, otherWeb)).status, 404)

  // Memory: an emptied file saves.
  const r = await fetch(`${url}/agents/${handle}/memory`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${ownerWeb}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'edit', label: 'persona', text: '' }) })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location') ?? '', /done=Saved\+persona\.md/)
  const mem = await view(`/agents/${handle}/memory`)
  assert.match(mem.html, /<textarea id="edit-persona"[^>]*><\/textarea>/)

  // Threads: an archived thread's row in Archived restores it.
  const { LanguidClient } = await import('../src/client.ts')
  const thread = await new LanguidClient(url, token, entry.name).createThread('Old plans')
  const json = { cookie: `languid_session=${ownerWeb}`, origin: url, 'content-type': 'application/json', accept: 'application/json' }
  assert.equal((await fetch(`${url}/agents/${handle}/threads/archive`, { method: 'POST', headers: json, body: JSON.stringify({ thread, archived: true }) })).status, 200)
  const list = await view(`/agents/${handle}/threads?show=archived`)
  assert.match(list.html, new RegExp(`<input type="hidden" name="thread" value="${thread}"><button class="small" aria-label="Restore thread: Old plans">Restore</button>`))
  const restored = await fetch(`${url}/agents/${handle}/threads`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${ownerWeb}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'restore', thread }) })
  assert.equal(restored.status, 303)
  assert.match(restored.headers.get('location') ?? '', /show=archived/)
  assert.doesNotMatch((await view(`/agents/${handle}/threads?show=archived`)).html, new RegExp(`value="${thread}"`))
  assert.match((await view(`/agents/${handle}/threads`)).html, /Old plans/)
  const stranger = await fetch(`${url}/agents/${handle}/threads`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${otherWeb}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'restore', thread }) })
  assert.equal(stranger.status, 404)
})
