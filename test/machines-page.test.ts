// An agent's Machines tab: its owner adds Machines (from Memory or blank), turns them off and
// on, edits and deletes them at /agents/<name>/machines, and sees each one's runs. The old schedules
// page sends them here. Real Spaces PDS, faux inference.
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
import { formProblem, machinePage, machinesPage, type MachineRun, type MachineSummary } from '../src/machines-page.ts'
import { MEMORY_MACHINE, validateMachine } from '../src/machines.ts'
import type { Machine } from '../src/records.ts'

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

test('Machines pages render source thread, changed blocks, No changes, and closing note', () => {
  const mVal = validateMachine(MEMORY_MACHINE, 'did:plc:owner')
  const runEdited: MachineRun = {
    wakeup: { rkey: 'w1', uri: 'at://space/w/w1', value: { source: { uri: 'at://space/m/mk', cid: 'c' }, kind: 'machine', scheduledFor: '2026-11-19T10:30:00.000Z', prompt: 'Keep.', thread: 'wt1', sourceThread: 'chat1', createdAt: '2026-11-19T10:30:00.000Z' } },
    status: 'done',
    sourceThread: { rkey: 'chat1', title: 'SQLite decision' },
    changes: [
      { label: 'projects', action: 'created' },
      { label: 'owner', action: 'updated' },
    ],
    tracksMemory: true,
    note: 'Recorded the SQLite decision in projects.',
  }
  const runNoop: MachineRun = {
    wakeup: { rkey: 'w2', uri: 'at://space/w/w2', value: { source: { uri: 'at://space/m/mk', cid: 'c' }, kind: 'machine', scheduledFor: '2026-11-19T11:30:00.000Z', prompt: 'Keep.', thread: 'wt2', sourceThread: 'chat2', createdAt: '2026-11-19T11:30:00.000Z' } },
    status: 'done',
    sourceThread: { rkey: 'chat2', title: 'Quick thanks' },
    tracksMemory: true,
    note: 'Nothing worth keeping.',
  }
  const machine: MachineSummary = { rkey: 'mk', uri: 'at://space/m/mk', value: mVal, runsToday: 2, last: runEdited }
  const common = { agent: 'scout', handle: 'scout.languid.ai', agentModel: 'faux/m', models: [], zone: 'UTC', now: Date.parse('2026-11-19T12:00:00Z') }

  const listHtml = machinesPage({ ...common, machines: [machine] }).body
  assert.ok(listHtml.includes('<a class="k-title m-open-row" href="/agents/scout/machines/mk">'), listHtml)
  assert.match(listHtml, /<span class="k-meta">Last run Nov 19, 10:30 AM UTC<\/span>/)
  // Each Machine with a trigger has a switch beside its row's link, never inside it.
  assert.match(listHtml, /<form class="m-sw" method="post" action="\/agents\/scout\/machines\/mk" data-switch data-no-busy data-name="Memory"><input type="hidden" name="action" value="off">/)
  assert.match(listHtml, /role="switch" aria-checked="true" aria-label="Turn off Memory"/)
  assert.doesNotMatch(listHtml, /<a [^>]*>(?:(?!<\/a>).)*<form/s)
  // Off: the row says so in place of when it runs, muted, and its switch turns it on.
  const offHtml = machinesPage({ ...common, machines: [{ ...machine, value: { ...mVal, enabled: false } }] }).body
  assert.match(offHtml, /class="k-row m-row m-off"/)
  assert.match(offHtml, /<span class="k-meta">Off<\/span>/)
  assert.doesNotMatch(offHtml, /<span class="k-meta">(?:Next|Last) run/)
  // It keeps what it says while on, for a switch flipped back on in the page.
  assert.match(offHtml, /data-on="Last run Nov 19, 10:30 AM UTC"/)
  assert.match(offHtml, /aria-checked="false" aria-label="Turn on Memory"/)
  // A template has no switch.
  const tplHtml = machinesPage({ ...common, machines: [{ ...machine, value: { ...mVal, trigger: undefined } }] }).body
  assert.doesNotMatch(tplHtml, /role="switch"/)
  assert.match(machinesPage({ ...common, machines: [{ ...machine, waiting: 3 }] }).body, />3 runs waiting on you</)
  // The tab is the list: New Machine is a page of its own.
  assert.doesNotMatch(listHtml, /name="name" required/)
  assert.match(listHtml, /<a class="k-btn k-primary" href="\/agents\/scout\/machines\?new">New Machine<\/a>/)

  const consolidatorHtml = machinesPage({ ...common, machines: [], start: 'consolidator', creating: true }).body
  assert.match(consolidatorHtml, /name="name" required maxlength="200" value="Memory consolidator"/)
  assert.match(consolidatorHtml, /name="when" value="schedule" checked/)
  assert.match(consolidatorHtml, /name="editMemory" checked/)
  assert.match(consolidatorHtml, /name="readRecords" checked/)

  const detailHtml = machinePage({ ...common, machine, runs: [runNoop, runEdited] }).body
  assert.ok(detailHtml.includes('Reviewed <a href="/agents/scout?thread=chat1">SQLite decision</a>'), detailHtml)
  assert.ok(detailHtml.includes('Created <a href="/agents/scout/memory#block-projects">projects</a>'), detailHtml)
  assert.ok(detailHtml.includes('Updated <a href="/agents/scout/memory#block-owner">owner</a>'), detailHtml)
  assert.match(detailHtml, /Recorded the SQLite decision in projects\./)
  assert.ok(detailHtml.includes('Reviewed <a href="/agents/scout?thread=chat2">Quick thanks</a>'), detailHtml)
  assert.match(detailHtml, /<span>No changes<\/span>/)
})

test('a form that does not save keeps what was typed, in its own words; a gone parent is not called shared', () => {
  const now = Date.parse('2026-11-19T12:00:00Z')
  const common = { agent: 'scout', handle: 'scout.languid.ai', agentModel: 'faux/m', models: [], zone: 'UTC', zoneKnown: true, now }
  const mem = validateMachine(MEMORY_MACHINE, 'did:plc:owner')
  const row = (rkey: string, value: Machine, x: Partial<MachineSummary> = {}): MachineSummary => ({ rkey, uri: `at://space/m/${rkey}`, value, runsToday: 0, ...x })

  // Validation's field names become the form's words.
  assert.equal(formProblem('dailyRuns must be a whole number from 1 to 1000'), 'Set a daily limit from 1 to 1,000 runs.')
  assert.equal(formProblem('intervalSeconds must be an integer between 60 and 31622400'), 'Repeat from every minute to every 366 days.')
  assert.equal(formProblem("a Machine can't inherit from itself"), "a Machine can't inherit from itself")

  // What was typed, the reason by the button, and no template chosen.
  const typed = machinesPage({ ...common, machines: [], creating: true, template: { name: 'Typed', goal: 'Mine', trigger: { type: 'jobEnd' } }, formError: 'Pick a time zone.' }).body
  assert.match(typed, /value="Typed"/)
  assert.match(typed, /<p class="m-err">Pick a time zone\.<\/p><p class="m-acts">/)
  assert.doesNotMatch(typed, /aria-current="true"/)
  const draft = machinePage({ ...common, machine: row('m', mem), runs: [], draft: { ...mem, name: 'Renamed' }, formError: 'Set a daily limit from 1 to 1,000 runs.' }).body
  assert.match(draft, /<h2 class="sub-title">Memory<\/h2>/)
  assert.match(draft, /id="m-name" name="name" required maxlength="200" value="Renamed"/)

  // A child whose parent is gone says so; one whose parent lives elsewhere is shared.
  const orphan = row('a', { ...validateMachine({ name: 'Alpha', goal: 'x', trigger: { type: 'jobEnd' } }, 'did:plc:owner'), extends: { uri: 'at://space/m/root' } })
  assert.match(machinePage({ ...common, machine: orphan, runs: [], family: [orphan], broken: 'the Machine it inherits from is gone' }).body, /<dt>Inherits from<\/dt><dd><span>A Machine that’s gone<\/span>/)
  assert.match(machinePage({ ...common, machine: orphan, runs: [], family: [orphan] }).body, /<span>A shared Machine<\/span>/)
})

test('owners manage Machines on the Machines tab', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-machines-page-'))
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

  // Agent pages are at the agent's full handle; its bare name is the older form.
  const list = `${url}/agents/${entry.agent.handle}/machines`
  const shortList = `${url}/agents/${entry.name}/machines`
  const owner = `languid_session=${ownerWeb}`
  let tz = ''
  const view = async (path = list, cookie = owner) => {
    const r = await fetch(path, { redirect: 'manual', headers: { cookie: [cookie, tz].filter(Boolean).join('; '), accept: 'text/html' } })
    return { status: r.status, html: await r.text(), location: r.headers.get('location') }
  }
  const post = async (body: Record<string, string>, to = list, cookie = owner, origin = url) => {
    const r = await fetch(to, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
    const set = r.headers.getSetCookie().find((c) => c.startsWith('languid_tz='))
    if (set) tz = set.split(';')[0]
    return { status: r.status, location: new URL(r.headers.get('location') ?? '/', url), html: r.status === 303 ? '' : await r.text() }
  }
  const machines = async () => (await client.listMachines()).machines
  const keeper = { action: 'save', name: 'Memory', goal: 'Keep memory current.', when: 'quiet', quiet: '30', model: '', editMemory: 'on', readRecords: 'on', dailyRuns: '50' }

  // The old page sends people here. Signed out: to the front page. Someone else: not found, and their forms change nothing.
  assert.equal((await view(`${url}/agents/${entry.agent.handle}/schedules`)).location, `/agents/${entry.agent.handle}/machines`)
  // Older links by name: their owner is sent to the handle form, query and all; anyone else isn't told the handle.
  assert.equal((await view(`${url}/agents/${entry.name}/schedules`)).location, `/agents/${entry.agent.handle}/schedules`)
  assert.equal((await view(`${shortList}?start=blank`)).status, 301)
  assert.equal((await view(`${shortList}?start=blank`)).location, `/agents/${entry.agent.handle}/machines?start=blank`)
  assert.equal((await view(`${url}/agents/${entry.name}`)).location, `/agents/${entry.agent.handle}`)
  assert.equal((await view(shortList, `languid_session=${otherWeb}`)).status, 404)
  assert.equal((await view(`${url}/agents/${entry.agent.handle.toUpperCase()}/machines`)).location, `/agents/${entry.agent.handle}/machines`)
  assert.equal((await view(`${url}/agents/nobody.example.com/machines`)).status, 404)
  // A trailing slash goes to the page without one, for anyone; the short name only becomes the handle for its owner.
  assert.equal((await view(`${list}/`)).location, `/agents/${entry.agent.handle}/machines`)
  assert.equal((await view(`${shortList}/`)).location, `/agents/${entry.agent.handle}/machines`)
  assert.equal((await view(`${shortList}/`, `languid_session=${otherWeb}`)).location, `/agents/${entry.name}/machines`)
  assert.equal((await fetch(list, { redirect: 'manual' })).status, 303)
  assert.equal((await view(list, `languid_session=${otherWeb}`)).status, 404)
  assert.equal((await post(keeper, list, `languid_session=${otherWeb}`)).status, 404)
  assert.equal((await post(keeper, list, owner, 'https://evil.invalid')).status, 403)
  assert.equal((await machines()).length, 0)

  let { status, html } = await view()
  assert.equal(status, 200)
  assert.match(html, /<a href="[^"]+\/machines" aria-current="page">Machines<\/a>/)
  // Empty: one heading, one sentence, one wide New Machine.
  assert.match(html, /<div class="k-zero">.*<h2>No Machines yet<\/h2><p>A Machine runs your agent on a schedule or after a conversation, like a morning brief\.<\/p><a class="k-zero-go" href="[^"]+\/machines\?new">New Machine<\/a><\/div>/)
  assert.doesNotMatch(html, /name="name" required/, 'the tab is the list')
  // New Machine, a page of its own, starts from Memory; Blank starts empty.
  html = (await view(`${list}?new`)).html
  assert.match(html, /name="name" required maxlength="200" value="Memory"/)
  assert.match(html, /name="editMemory" checked/)
  assert.match((await view(`${list}?start=blank`)).html, /name="name" required maxlength="200" value=""/)

  // A form posted to the older form still works.
  let r = await post(keeper, shortList)
  assert.equal(r.status, 303)
  assert.equal(r.location.pathname, `/agents/${entry.agent.handle}/machines`)
  assert.equal(r.location.searchParams.get('done'), 'Added.')
  const mk = (await machines()).find((m) => m.value.name === 'Memory')!
  assert.deepEqual(mk.value.trigger, { $type: 'ai.languid.machine#threadSettled', type: 'threadSettled', quietMinutes: 30 })
  assert.equal(mk.value.model, undefined, "the agent's model")
  assert.ok(mk.value.permissions!.rules.some((x) => x.method === 'ai.languid.memory.*Block' && x.effect === 'allow'))
  assert.equal(mk.value.dailyRuns, 50)

  // A schedule one, in the owner's time zone; the zone is remembered.
  r = await post({ action: 'save', name: 'Morning', goal: 'Look around.', when: 'schedule', at: '2026-01-01T00:00', zone: 'America/Los_Angeles', repeat: 'every', every: '2', unit: 'hours', model: '', dailyRuns: '5' })
  assert.equal(r.location.searchParams.get('done'), 'Added.')
  assert.equal(tz, 'languid_tz=America%2FLos_Angeles')
  const morning = (await machines()).find((m) => m.value.name === 'Morning')!
  assert.deepEqual(morning.value.trigger, { $type: 'ai.languid.machine#schedule', type: 'schedule', startsAt: '2026-01-01T08:00:00.000Z', intervalSeconds: 7200 })
  assert.equal(morning.value.permissions, undefined, 'nothing checked: no tools')
  // A form that doesn't save comes back with what was typed and why, beside its button.
  r = await post({ ...keeper, name: 'Typed name', when: 'schedule', at: 'soon', zone: 'UTC', repeat: 'once' })
  assert.equal(r.status, 400)
  assert.match(r.html, /<p class="m-err">Pick a start date and time\.<\/p>/)
  assert.match(r.html, /name="name" required maxlength="200" value="Typed name"/)
  assert.match(r.html, /name="when" value="schedule" checked/)
  r = await post({ ...keeper, name: 'Typed name', goal: '  ' })
  assert.equal(r.status, 400)
  assert.match(r.html, /<p class="m-err">Write a goal of up to 8,000 characters\.<\/p>/)
  assert.match(r.html, /name="editMemory" checked/)
  r = await post({ ...keeper, model: 'nobody/nothing' })
  assert.match(r.html, /<p class="m-err">That model isn’t one you can run here\. Pick another\.<\/p>/)
  assert.equal((await machines()).length, 2, 'nothing saved')

  ;({ html } = await view())
  assert.match(html, /After a conversation goes quiet for 30 minutes/)
  assert.match(html, /Every 2 hours/)
  assert.match(html, /No runs yet/)

  // The schedule one runs on the next sweep; its run links to its thread.
  await svc.tickWakeups()
  const run = (await client.listWakeups()).wakeups.find((w) => w.value.source.uri === morning.uri)!
  assert.equal(run.value.kind, 'machine')
  const at = `${list}/${morning.rkey}`
  ;({ html } = await view(at))
  assert.match(html, /<h2 class="sub-title">Morning<\/h2>/)
  assert.match(html, /1 of 5 today/)
  assert.ok(html.includes(`href="/agents/${entry.agent.handle}?thread=${run.value.thread}">Open thread</a>`), html)

  // Off and on, from the list.
  r = await post({ action: 'off', back: 'list' }, at)
  assert.equal(r.location.searchParams.get('done'), 'Off.')
  assert.equal((await machines()).find((m) => m.rkey === morning.rkey)!.value.enabled, false)
  ;({ html } = await view())
  assert.match(html, /<span class="k-meta">Off<\/span>/)
  assert.match((await view(at)).html, /role="switch" aria-checked="false"/)
  await post({ action: 'on', back: 'list' }, at)
  assert.equal((await machines()).find((m) => m.rkey === morning.rkey)!.value.enabled, true)

  // The switch's background save: JSON in reply, no redirect, and the row's text for its new state.
  const flip = async (action: string, to = at, cookie = owner) => {
    const r = await fetch(to, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action }) })
    return { status: r.status, type: r.headers.get('content-type'), body: (await r.json()) as { enabled?: boolean; meta?: string | null; error?: string } }
  }
  let f = await flip('off')
  assert.equal(f.status, 200)
  assert.match(f.type ?? '', /application\/json/)
  assert.deepEqual(f.body, { enabled: false, meta: 'Off' })
  assert.equal((await machines()).find((m) => m.rkey === morning.rkey)!.value.enabled, false)
  f = await flip('on')
  assert.equal(f.body.enabled, true)
  assert.match(f.body.meta ?? '', /^Next run /)
  assert.equal((await machines()).find((m) => m.rkey === morning.rkey)!.value.enabled, true)
  // A Machine that isn't there: an error in JSON, not a page.
  f = await flip('off', `${list}/nope`)
  assert.equal(f.status, 404)
  assert.equal(typeof f.body.error, 'string')
  // The pages allow the fetch (connect-src) and mark the switch for it.
  const listPage = await fetch(list, { headers: { cookie: owner, accept: 'text/html' } })
  assert.match(listPage.headers.get('content-security-policy') ?? '', /connect-src 'self'/)
  assert.match(await listPage.text(), /<form class="m-sw" method="post" action="[^"]+" data-switch data-no-busy data-name="Morning">/)

  // Edit: one that asks first before editing memory, with its own daily limit.
  r = await post({ ...keeper, name: 'Keeper', askMemory: 'on', dailyRuns: '3' }, `${list}/${mk.rkey}`)
  assert.equal(r.location.searchParams.get('done'), 'Saved.')
  // A save that fails on its own page keeps the typed edits.
  r = await post({ ...keeper, name: 'Renamed', dailyRuns: '5000' }, `${list}/${mk.rkey}`)
  assert.equal(r.status, 400)
  assert.match(r.html, /<p class="m-err">Set a daily limit from 1 to 1,000 runs\.<\/p>/)
  assert.match(r.html, /name="name" required maxlength="200" value="Renamed"/)
  assert.match(r.html, /<h2 class="sub-title">Keeper<\/h2>/, 'the saved name stays in the heading')
  const edited = (await machines()).find((m) => m.rkey === mk.rkey)!
  assert.equal(edited.value.name, 'Keeper')
  assert.equal(edited.value.dailyRuns, 3)
  assert.ok(edited.value.permissions!.rules.some((x) => x.method === 'ai.languid.memory.*Block' && x.effect === 'approve'))
  assert.match((await view(`${list}/${mk.rkey}`)).html, /name="askMemory" checked/)

  // Delete asks first, without a dialog.
  ;({ html } = await view(`${at}?delete=1`))
  assert.match(html, /Delete Morning for good\?/)
  r = await post({ action: 'delete' }, at)
  assert.equal(r.location.searchParams.get('done'), 'Deleted.')
  assert.ok(!(await machines()).some((m) => m.rkey === morning.rkey))
  assert.equal((await view(at)).status, 404)
})
