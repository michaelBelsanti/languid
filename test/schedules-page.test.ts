// An agent's schedules page: its owner adds, pauses, resumes and deletes schedules at
// /agents/<name>/schedules, and sees recent wakeups. Real Spaces PDS, faux inference.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider, fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai'
import { cadence, nextRun, zonedToIso } from '../src/schedules-page.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('form times read in the picked zone, cadences read plainly, next runs follow the schedule', () => {
  assert.equal(zonedToIso('2030-01-01T09:00', 'America/Los_Angeles'), '2030-01-01T17:00:00.000Z')
  assert.equal(zonedToIso('2030-07-01T09:00', 'America/Los_Angeles'), '2030-07-01T16:00:00.000Z')
  assert.equal(zonedToIso('2030-01-01T09:00', 'UTC'), '2030-01-01T09:00:00.000Z')
  assert.equal(zonedToIso('tomorrow', 'UTC'), undefined)
  assert.equal(cadence(undefined), 'Once')
  assert.equal(cadence(86400), 'Every day')
  assert.equal(cadence(7200), 'Every 2 hours')
  assert.equal(cadence(90), 'Every 90 seconds')
  const s = { prompt: 'x', startsAt: '2030-01-01T00:00:00.000Z', enabled: true, authorizedBy: 'did:plc:o', createdAt: '' }
  const t = Date.parse('2030-01-01T05:30:00Z')
  assert.equal(nextRun({ ...s, intervalSeconds: 3600 }, true, t), Date.parse('2030-01-01T06:00:00Z'))
  assert.equal(nextRun(s, false, t), 'due')
  assert.equal(nextRun(s, true, t), undefined)
  assert.equal(nextRun({ ...s, enabled: false }, false, 0), undefined)
})

test('owners manage schedules on the web page', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-schedules-page-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { hashToken } = await import('../src/hub.ts')
  const sfx = crypto.randomBytes(3).toString('hex')
  let state = loadState()
  await ensureOwner(state, `sp${sfx}.test`)
  const entry = await createAgent(state, `s${sfx}`)
  // Web sessions for the owner and for someone else signed in to the same service.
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
  } as any)

  const faux = fauxProvider({ tokensPerSecond: 10000 })
  const models = createModels()
  models.setProvider(faux.provider)
  faux.setResponses(Array.from({ length: 5 }, () => fauxAssistantMessage([fauxText('Reviewed.')])))
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => {} }
  const token = crypto.randomBytes(16).toString('hex')
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, wakeups: false, log: () => {} } as any)
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((x) => x.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)

  const page = `${url}/agents/${entry.name}/schedules`
  const owner = `languid_session=${ownerWeb}`
  let tz = ''
  const view = async (query = '', cookie = owner) => {
    const r = await fetch(`${page}${query}`, { redirect: 'manual', headers: { cookie: [cookie, tz].filter(Boolean).join('; '), accept: 'text/html' } })
    return { status: r.status, html: await r.text() }
  }
  const post = async (body: Record<string, string>, cookie = owner, origin = url) => {
    const r = await fetch(page, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
    const set = r.headers.getSetCookie().find((c) => c.startsWith('languid_tz='))
    if (set) tz = set.split(';')[0]
    return { status: r.status, location: new URL(r.headers.get('location') ?? '/', url) }
  }
  const schedules = async () => (await client.listWakeups()).schedules

  // Signed out: to the front page. Someone else: not found, and their forms change nothing.
  assert.equal((await fetch(page, { redirect: 'manual' })).status, 303)
  assert.equal((await view('', `languid_session=${otherWeb}`)).status, 404)
  assert.equal((await post({ action: 'add', prompt: 'Not mine.', at: '2030-01-01T09:00', zone: 'UTC', repeat: 'once' }, `languid_session=${otherWeb}`)).status, 404)
  assert.equal((await post({ action: 'add', prompt: 'Elsewhere.', at: '2030-01-01T09:00', zone: 'UTC', repeat: 'once' }, owner, 'https://evil.invalid')).status, 403)
  assert.equal((await schedules()).length, 0)

  let { status, html } = await view()
  assert.equal(status, 200)
  assert.match(html, /<h1>Schedules<\/h1>/)
  assert.match(html, /name="at" required/)

  // A one-off, in the owner's time zone; the zone is remembered for showing times.
  let r = await post({ action: 'add', prompt: 'New year review.', at: '2030-01-01T09:00', zone: 'America/Los_Angeles', repeat: 'once' })
  assert.equal(r.status, 303)
  assert.equal(r.location.searchParams.get('done'), 'Added.')
  assert.equal(tz, 'languid_tz=America%2FLos_Angeles')
  const once = (await schedules()).find((s) => s.value.prompt === 'New year review.')!
  assert.equal(once.value.startsAt, '2030-01-01T17:00:00.000Z')
  assert.equal(once.value.intervalSeconds, undefined)
  assert.ok(/Tue, Jan 1, 2030, 9:00\sAM PST/.test((await view()).html), 'times show in the picked zone')

  // A repeating one, already started, so the next sweep wakes it.
  r = await post({ action: 'add', prompt: 'Look around.', at: '2026-01-01T00:00', zone: 'UTC', repeat: 'every', every: '2', unit: 'hours' })
  assert.equal(r.status, 303)
  const every = (await schedules()).find((s) => s.value.prompt === 'Look around.')!
  assert.equal(every.value.intervalSeconds, 7200)
  r = await post({ action: 'add', prompt: 'Bad.', at: 'soon', zone: 'UTC', repeat: 'once' })
  assert.match(r.location.searchParams.get('error') ?? '', /start date/)
  r = await post({ action: 'add', prompt: 'Bad.', at: '2030-01-01T09:00', zone: 'UTC', repeat: 'every', every: '0', unit: 'hours' })
  assert.match(r.location.searchParams.get('error') ?? '', /whole number/)
  r = await post({ action: 'add', prompt: '  ', at: '2030-01-01T09:00', zone: 'UTC', repeat: 'once' })
  assert.match(r.location.searchParams.get('error') ?? '', /prompt/i)

  ;({ html } = await view())
  assert.match(html, /New year review\./)
  assert.match(html, /Every 2 hours from/)
  assert.match(html, /<option selected>UTC<\/option>/, 'the last zone picked is preselected')
  assert.match(html, /2 of 100 active · 0 paused/)

  // Recent wakeups link to the thread each one made.
  await svc.tickWakeups()
  const w = (await client.listWakeups()).wakeups[0]
  ;({ html } = await view())
  assert.ok(html.includes(`href="/agents/${entry.name}?thread=${w.value.thread}">Read reply</a>`), html)

  // Pause and resume.
  r = await post({ action: 'pause', rkey: every.rkey })
  assert.equal(r.location.searchParams.get('done'), 'Paused.')
  assert.equal((await schedules()).find((s) => s.rkey === every.rkey)!.value.enabled, false)
  ;({ html } = await view())
  assert.match(html, /1 of 100 active · 1 paused/)
  assert.match(html, />Resume</)
  await post({ action: 'resume', rkey: every.rkey })
  assert.equal((await schedules()).find((s) => s.rkey === every.rkey)!.value.enabled, true)

  // Delete asks first, without a dialog, then removes the record.
  ;({ html } = await view(`?delete=${once.rkey}`))
  assert.match(html, /Delete for good\?/)
  r = await post({ action: 'delete', rkey: once.rkey })
  assert.equal(r.location.searchParams.get('done'), 'Deleted.')
  assert.ok(!(await schedules()).some((s) => s.rkey === once.rkey))
  r = await post({ action: 'delete', rkey: once.rkey })
  assert.match(r.location.searchParams.get('error') ?? '', /no such schedule/i)

  // At 100 active, adding says so on the page; a paused one can still be added.
  const active = (await schedules()).filter((s) => s.value.enabled).length
  for (let i = active; i < 100; i++) await client.createSchedule({ prompt: `Filler ${i}.`, startsAt: '2031-01-01T00:00:00Z' })
  r = await post({ action: 'add', prompt: 'One too many.', at: '2030-01-01T09:00', zone: 'UTC', repeat: 'once' })
  assert.equal(r.location.hash, '#add')
  ;({ html } = await view(r.location.search))
  assert.match(html, /role="alert">This agent already has 100 active schedules\. Pause or delete one first\./)
  r = await post({ action: 'pause', rkey: every.rkey })
  assert.equal(r.location.searchParams.get('done'), 'Paused.')
  r = await post({ action: 'resume', rkey: every.rkey })
  assert.equal(r.location.searchParams.get('done'), 'Resumed.')
})
