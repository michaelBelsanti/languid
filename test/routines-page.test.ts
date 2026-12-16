// An agent's Routines page: its owner adds routines (Name, When, Message, Model, On), turns them off
// and on, edits and deletes them at /agents/<name>/wakeups, and sees each one's runs. The old
// Machines and Schedules pages send them here, and memory after conversations is a setting.
// Real Spaces PDS, faux inference.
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
import { AGENT_OWN, MEMORY_MACHINE, validateMachine } from '../src/machines.ts'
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

test('Routines pages render source thread, changed blocks, No changes, and closing note', () => {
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
  // Memory after conversations is a setting: the list leaves it out, so the list here shows a daily routine.
  const daily = validateMachine({ name: 'Brief', goal: 'Brief me.', trigger: { type: 'schedule', startsAt: '2026-11-01T08:00:00Z', intervalSeconds: 86400 }, permissions: AGENT_OWN }, 'did:plc:owner')
  const machine: MachineSummary = { rkey: 'mk', uri: 'at://space/m/mk', value: daily, runsToday: 2, last: runEdited }
  const memory: MachineSummary = { rkey: 'mem', uri: 'at://space/m/mem', value: mVal, runsToday: 0 }
  const common = { agent: 'scout', handle: 'scout.languid.ai', agentModel: 'faux/m', models: [], zone: 'UTC', now: Date.parse('2026-11-19T12:00:00Z') }

  const listHtml = machinesPage({ ...common, machines: [machine, memory] }).body
  assert.ok(listHtml.includes('<a class="k-title m-open-row" href="/agents/scout/routines/mk">'), listHtml)
  assert.doesNotMatch(listHtml, /wakeups\/mem/, 'memory after conversations is a setting, not a listed routine')
  assert.match(listHtml, /<span class="k-meta">Next run Nov 20, 8:00 AM UTC<\/span>/)
  assert.match(listHtml, /Every day · faux\/m/)
  // Each routine has a switch beside its row's link, never inside it.
  assert.match(listHtml, /<form class="m-sw" method="post" action="\/agents\/scout\/routines\/mk" data-switch data-no-busy data-name="Brief"><input type="hidden" name="action" value="off">/)
  assert.match(listHtml, /role="switch" aria-checked="true" aria-label="Turn off Brief"/)
  assert.doesNotMatch(listHtml, /<a [^>]*>(?:(?!<\/a>).)*<form/s)
  // Off: the row says so in place of when it runs, muted, and its switch turns it on.
  const offHtml = machinesPage({ ...common, machines: [{ ...machine, value: { ...daily, enabled: false } }] }).body
  assert.match(offHtml, /class="k-row m-row m-off"/)
  assert.match(offHtml, /<span class="k-meta">Off<\/span>/)
  assert.doesNotMatch(offHtml, /<span class="k-meta">(?:Next|Last) run/)
  // It keeps what it says while on, for a switch flipped back on in the page.
  assert.match(offHtml, /data-on="Next run Nov 20, 8:00 AM UTC"/)
  assert.match(offHtml, /aria-checked="false" aria-label="Turn on Brief"/)
  // An old template (no trigger) isn't listed.
  const tplHtml = machinesPage({ ...common, machines: [{ ...machine, value: { ...daily, trigger: undefined } }] }).body
  assert.doesNotMatch(tplHtml, /role="switch"/)
  assert.match(tplHtml, /No routines yet/)
  assert.match(machinesPage({ ...common, machines: [{ ...machine, waiting: 3 }] }).body, />3 runs waiting on you</)
  // The page is the list: New routine is a page of its own.
  assert.doesNotMatch(listHtml, /name="name" required/)
  assert.match(listHtml, /<a class="k-btn k-primary" href="\/agents\/scout\/routines\?new">New routine<\/a>/)

  // New routine: Name, When, Message, Model and On; no permissions, templates or daily limit.
  const newHtml = machinesPage({ ...common, machines: [], creating: true }).body
  assert.deepEqual([...newHtml.matchAll(/class="m-l"(?: for="[^"]+"| id="m-when")>([^<]+)/g)].map((m) => m[1]), ['Name', 'When', 'Message', 'Model'])
  assert.match(newHtml, /name="when" value="schedule" checked><svg[^]*?<span>Schedule<\/span>/)
  assert.match(newHtml, /name="when" value="change"><svg[^]*?<span>Change<\/span>/)
  assert.match(newHtml, /name="when" value="webhook"><svg[^]*?<span>Link<\/span>/)
  // The schedule's date and time are fields of their own; with no zone known, the browser's replaces UTC.
  assert.match(newHtml, /<input type="time" name="time" value="\d\d:00" aria-label="Time">/)
  assert.match(newHtml, /<input type="date" name="date" value="\d{4}-\d\d-\d\d" aria-label="Date" data-next-hour>/)
  assert.match(newHtml, /<select name="zone" aria-label="Time zone" data-zone-guess>/)
  assert.match(newHtml, /<option value="eval">An eval is saved<\/option>/)
  assert.doesNotMatch(newHtml, /Shared feedback arrives/, 'the ops space only for the maintainer')
  assert.match(machinesPage({ ...common, machines: [], creating: true, maintainer: true }).body, /<option value="feedback">Shared feedback arrives<\/option>/)
  assert.match(newHtml, /<input type="checkbox" role="switch" name="enabled" id="m-on" form="m-form" checked>/)
  assert.match(newHtml, /<form class="m-form" id="m-form" method="post"/)
  assert.doesNotMatch(newHtml, /editMemory|readRecords|dailyRuns|Memory consolidator|Case writer|class="starts"/)
  // A trigger the form can't make shows as it is and stays.
  const kept = machinePage({ ...common, machine: memory, runs: [] }).body
  assert.match(kept, /name="when" value="keep" checked>/)
  assert.match(kept, /<div class="m-pane" data-when="keep"><span class="m-w">After a conversation goes quiet for 30 minutes<\/span><\/div>/)
  assert.doesNotMatch(kept, /name="enabled"/, 'its switch is at the top')

  const detailHtml = machinePage({ ...common, machine, runs: [runNoop, runEdited] }).body
  assert.ok(detailHtml.includes('Reviewed <a href="/agents/scout?thread=chat1">SQLite decision</a>'), detailHtml)
  assert.ok(detailHtml.includes('Created <a href="/agents/scout/memory#block-projects">projects</a>'), detailHtml)
  assert.ok(detailHtml.includes('Updated <a href="/agents/scout/memory#block-owner">owner</a>'), detailHtml)
  assert.match(detailHtml, /Recorded the SQLite decision in projects\./)
  assert.ok(detailHtml.includes('Reviewed <a href="/agents/scout?thread=chat2">Quick thanks</a>'), detailHtml)
  assert.match(detailHtml, /<span>No changes<\/span>/)
})

test('a form that does not save keeps what was typed, in its own words', () => {
  const now = Date.parse('2026-11-19T12:00:00Z')
  const common = { agent: 'scout', handle: 'scout.languid.ai', agentModel: 'faux/m', models: [], zone: 'UTC', zoneKnown: true, now }
  const mem = validateMachine(MEMORY_MACHINE, 'did:plc:owner')
  const row = (rkey: string, value: Machine, x: Partial<MachineSummary> = {}): MachineSummary => ({ rkey, uri: `at://space/m/${rkey}`, value, runsToday: 0, ...x })

  // Validation's field names become the form's words.
  assert.equal(formProblem('dailyRuns must be a whole number from 1 to 1000'), 'Set a daily limit from 1 to 1,000 runs.')
  assert.equal(formProblem('intervalSeconds must be an integer between 60 and 31622400'), 'Repeat from every minute to every 366 days.')
  assert.equal(formProblem('goal must be 1-8000 UTF-8 bytes'), 'Write a message of up to 8,000 characters.')

  // What was typed and the reason by the button.
  const typed = machinesPage({ ...common, machines: [], creating: true, template: { name: 'Typed', goal: 'Mine', trigger: { type: 'jobEnd' } }, formError: 'Pick a time zone.' }).body
  assert.match(typed, /value="Typed"/)
  assert.match(typed, /<p class="m-acts"><button class="k-primary">Add routine<\/button><span class="m-err" role="alert">Pick a time zone\.<\/span><\/p>/)
  assert.doesNotMatch(typed, /aria-current="true"/)
  const draft = machinePage({ ...common, machine: row('m', mem), runs: [], draft: { ...mem, name: 'Renamed' }, formError: 'Set a daily limit from 1 to 1,000 runs.' }).body
  assert.match(draft, /<h2 class="sub-title">Memory<\/h2>/)
  assert.match(draft, /id="m-name" name="name" required maxlength="200" value="Renamed"/)

})

test('owners manage routines on the Routines page', { skip: skipWithoutStack(up) }, async (t) => {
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

  const faux = fauxProvider()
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
  const list = `${url}/agents/${entry.agent.handle}/routines`
  const shortList = `${url}/agents/${entry.name}/routines`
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
  const brief = { action: 'save', name: 'Brief', goal: 'Brief me.', when: 'schedule', at: '2026-01-01T00:00', zone: 'UTC', repeat: 'every', every: '1', unit: 'days', model: '', enabled: 'on' }

  // The old pages send people here for good, a routine's own page and the query too; a form posted
  // from a page loaded before keeps its method.
  const handle = entry.agent.handle
  assert.equal((await view(`${url}/agents/${handle}/schedules`)).status, 301)
  assert.equal((await view(`${url}/agents/${handle}/schedules`)).location, `/agents/${handle}/routines`)
  assert.equal((await view(`${url}/agents/${handle}/machines`)).location, `/agents/${handle}/routines`)
  assert.equal((await view(`${url}/agents/${handle}/machines?new`)).location, `/agents/${handle}/routines?new`)
  assert.equal((await view(`${url}/agents/${handle}/machines/abc`)).location, `/agents/${handle}/routines/abc`)
  // Wake-ups, the name in between, goes straight to Routines too: no chains.
  assert.equal((await view(`${url}/agents/${handle}/wakeups`)).status, 301)
  assert.equal((await view(`${url}/agents/${handle}/wakeups`)).location, `/agents/${handle}/routines`)
  assert.equal((await view(`${url}/agents/${handle}/wakeups/abc?delete=1`)).location, `/agents/${handle}/routines/abc?delete=1`)
  const postedOld = await fetch(`${url}/agents/${handle}/wakeups/abc`, { method: 'POST', redirect: 'manual', headers: { cookie: owner, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=off' })
  assert.equal(postedOld.status, 308)
  assert.equal(postedOld.headers.get('location'), `/agents/${handle}/routines/abc`)
  assert.equal((await view(`${url}/agent/wakeups`)).location, `/agents/${handle}/routines`)
  assert.equal((await view(`${url}/agent/routines`)).location, `/agents/${handle}/routines`)
  assert.equal((await view(`${url}/docs/wakeups`)).status, 301)
  assert.equal((await view(`${url}/docs/wakeups`)).location, '/docs/routines')
  assert.equal((await view(`${url}/docs/wakeups.md`)).location, '/docs/routines.md')
  assert.equal((await view(`${url}/docs/wakeups.png`)).location, '/docs/routines.png')
  const posted = await fetch(`${url}/agents/${handle}/machines/abc`, { method: 'POST', redirect: 'manual', headers: { cookie: owner, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=off' })
  assert.equal(posted.status, 308)
  assert.equal(posted.headers.get('location'), `/agents/${handle}/routines/abc`)
  assert.equal((await view(`${url}/agent/machines`)).location, `/agents/${handle}/routines`)
  assert.equal((await view(`${url}/docs/machines`)).status, 301)
  assert.equal((await view(`${url}/docs/machines`)).location, '/docs/routines')
  assert.equal((await view(`${url}/docs/machines.md`)).location, '/docs/routines.md')
  assert.equal((await view(`${url}/docs/routines`)).status, 200)
  // Older links by name: their owner is sent to the handle form, query and all; anyone else isn't told the handle.
  assert.equal((await view(`${shortList}?new`)).status, 301)
  assert.equal((await view(`${shortList}?new`)).location, `/agents/${handle}/routines?new`)
  assert.equal((await view(shortList, `languid_session=${otherWeb}`)).status, 404)
  assert.equal((await view(`${url}/agents/nobody.example.com/routines`)).status, 404)
  assert.equal((await view(`${list}/`)).location, `/agents/${handle}/routines`)
  assert.equal((await fetch(list, { redirect: 'manual' })).status, 303)
  assert.equal((await post(brief, list, `languid_session=${otherWeb}`)).status, 404)
  assert.equal((await post(brief, list, owner, 'https://evil.invalid')).status, 403)
  assert.equal((await machines()).length, 0)

  let { status, html } = await view()
  assert.equal(status, 200)
  assert.match(html, /<a class="rb" href="[^"]+\/routines" title="Routines" data-nav="routines" aria-current="page">/, 'Routines is current in the rail')
  assert.match(html, /<div class="k-zero fill">.*<h2>No routines yet<\/h2><p>Like a brief every morning at 8\.<\/p><a class="k-zero-go" href="[^"]+\/routines\?new">New routine<\/a><\/div>/)
  assert.doesNotMatch(html, /name="name" required/, 'the page is the list')
  assert.match((await view(`${list}?new`)).html, /name="name" required maxlength="200" value=""/)

  // A schedule one, in the owner's time zone; the zone is remembered. It may do what the agent may.
  // The page sends the date and the time as fields of their own.
  const split = { ...Object.fromEntries(Object.entries(brief).filter(([k]) => k !== 'at')), date: '2026-01-01', time: '00:00' }
  let r = await post({ ...split, zone: 'America/Los_Angeles', every: '2', unit: 'hours' })
  assert.equal(r.status, 303)
  assert.equal(r.location.searchParams.get('done'), 'Added.')
  assert.equal(tz, 'languid_tz=America%2FLos_Angeles')
  const morning = (await machines()).find((m) => m.value.name === 'Brief')!
  assert.deepEqual(morning.value.trigger, { $type: 'ai.languid.machine#schedule', type: 'schedule', startsAt: '2026-01-01T08:00:00.000Z', intervalSeconds: 7200 })
  assert.deepEqual(morning.value.permissions, AGENT_OWN)
  assert.equal(morning.value.enabled, true)
  assert.equal(morning.value.model, undefined, "the agent's model")
  assert.equal(morning.value.dailyRuns, 50)
  // When something changes, made off.
  r = await post({ action: 'save', name: 'Standards', goal: 'Look at the new standard.', when: 'change', change: 'eval', model: '' })
  assert.equal(r.location.searchParams.get('done'), 'Added.')
  const watcher = (await machines()).find((m) => m.value.name === 'Standards')!
  assert.deepEqual(watcher.value.trigger, { $type: 'ai.languid.machine#recordWritten', type: 'recordWritten', collection: 'ai.languid.eval.case' })
  assert.equal(watcher.value.enabled, false)
  // Only what the form offers.
  r = await post({ action: 'save', name: 'Feedback', goal: 'Triage.', when: 'change', change: 'anything', model: '' })
  assert.equal(r.status, 400)
  assert.match(r.html, /<span class="m-err" role="alert">Pick what changes\.<\/span>/)
  // A form that doesn't save comes back with what was typed and why, beside its button.
  r = await post({ ...brief, name: 'Typed name', at: 'soon', repeat: 'once' })
  assert.equal(r.status, 400)
  assert.match(r.html, /<span class="m-err" role="alert">Pick a start date and time\.<\/span>/)
  assert.match(r.html, /name="name" required maxlength="200" value="Typed name"/)
  assert.match(r.html, /name="when" value="schedule" checked/)
  r = await post({ ...brief, goal: '  ' })
  assert.equal(r.status, 400)
  assert.match(r.html, /<span class="m-err" role="alert">Write a message of up to 8,000 characters\.<\/span>/)
  r = await post({ ...brief, model: 'nobody/nothing' })
  assert.match(r.html, /<span class="m-err" role="alert">That model isn’t one you can run here\. Pick another\.<\/span>/)
  assert.equal((await machines()).length, 2, 'nothing saved')

  ;({ html } = await view())
  assert.match(html, /Every 2 hours/)
  assert.match(html, /When an eval is saved/)
  assert.match(html, /<span class="k-meta">Off<\/span>/)

  // The schedule one runs on the next sweep; its run links to its thread.
  await svc.tickWakeups()
  const run = (await client.listWakeups()).wakeups.find((w) => w.value.source.uri === morning.uri)!
  assert.equal(run.value.kind, 'machine')
  const at = `${list}/${morning.rkey}`
  ;({ html } = await view(at))
  assert.match(html, /<h2 class="sub-title">Brief<\/h2>/)
  assert.match(html, /1 of 50 today/)
  assert.ok(html.includes(`href="/agents/${handle}?thread=${run.value.thread}">Open thread</a>`), html)

  // Off and on, from the list.
  r = await post({ action: 'off', back: 'list' }, at)
  assert.equal(r.location.searchParams.get('done'), 'Off.')
  assert.equal((await machines()).find((m) => m.rkey === morning.rkey)!.value.enabled, false)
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
  f = await flip('on')
  assert.equal(f.body.enabled, true)
  assert.match(f.body.meta ?? '', /^Next run /)
  f = await flip('off', `${list}/nope`)
  assert.equal(f.status, 404)
  assert.equal(typeof f.body.error, 'string')
  const listPage = await fetch(list, { headers: { cookie: owner, accept: 'text/html' } })
  assert.match(listPage.headers.get('content-security-policy') ?? '', /connect-src 'self'/)
  assert.match(await listPage.text(), /<form class="m-sw" method="post" action="[^"]+" data-switch data-no-busy data-name="Brief">/)

  // Edit keeps what it may do: the form has no permissions. A narrower one set over XRPC stays narrow.
  await client.updateMachine(morning.rkey, { permissions: { rules: [{ method: 'ai.languid.notify.send', effect: 'allow' }] } })
  r = await post({ ...brief, name: 'Morning brief', every: '1', unit: 'days' }, at)
  assert.equal(r.location.searchParams.get('done'), 'Saved.')
  const edited = (await machines()).find((m) => m.rkey === morning.rkey)!
  assert.equal(edited.value.name, 'Morning brief')
  assert.equal((edited.value.trigger as { intervalSeconds?: number }).intervalSeconds, 86400)
  assert.deepEqual(edited.value.permissions, { rules: [{ method: 'ai.languid.notify.send', effect: 'allow' }] })
  // "keep" leaves a trigger the form can't make as it is.
  r = await post({ action: 'save', name: 'Standards', goal: 'Look again.', when: 'keep', model: '' }, `${list}/${watcher.rkey}`)
  assert.equal(r.location.searchParams.get('done'), 'Saved.')
  assert.equal((await machines()).find((m) => m.rkey === watcher.rkey)!.value.trigger?.type, 'recordWritten')

  // Memory after conversations: a switch on the agent's Memory page (saved through Settings, back to Memory), its routine not listed.
  const settings = `${url}/agents/${handle}/settings`
  const memoryPage = `${url}/agents/${handle}/memory`
  const setMemory = (on: boolean) => post({ action: 'memory', to: `/agents/${handle}/memory`, ...(on ? { memoryAfter: 'on' } : {}) }, settings)
  const memorySwitch = /<form method="post" action="[^"]+\/settings"><input type="hidden" name="action" value="memory"><input type="hidden" name="to" value="[^"]+\/memory"><input type="hidden" name="memoryAfter" value="(on|off)"><button type="submit" class="k-sw" role="switch" aria-checked="(true|false)" aria-label="Update memory after conversations">/
  assert.equal((await view(memoryPage)).html.match(memorySwitch)?.[2], 'false')
  r = await setMemory(true)
  assert.equal(r.location.pathname, `/agents/${handle}/memory`, 'back to the Memory page')
  assert.match(r.location.searchParams.get('done') ?? '', /updates memory after conversations/)
  const mem = (await machines()).filter((m) => m.value.name === MEMORY_MACHINE.name)
  assert.equal(mem.length, 1)
  assert.equal(mem[0].value.enabled, true)
  assert.equal(mem[0].value.trigger?.type, 'threadSettled')
  assert.equal((await view(memoryPage)).html.match(memorySwitch)?.[2], 'true')
  assert.doesNotMatch((await view()).html, /m-open-row"[^>]*>Memory<\/a>/, 'not on the Routines page')
  await setMemory(false)
  assert.equal((await machines()).find((m) => m.rkey === mem[0].rkey)!.value.enabled, false)
  await setMemory(true)
  assert.equal((await machines()).filter((m) => m.value.name === MEMORY_MACHINE.name).length, 1, 'turned back on, not made again')

  // The owner's XRPC: ai.languid.routines.* are the names now; ai.languid.wakeups.* are the same, and ai.languid.machine.* still work.
  const xrpc = (nsid: string, body?: unknown) =>
    fetch(`${url}/xrpc/${nsid}${body ? '' : `?agent=${entry.name}`}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }).then(async (x) => ({ status: x.status, body: await x.json() }))
  for (const nsid of ['ai.languid.routines.list', 'ai.languid.wakeups.list', 'ai.languid.machine.listMachines']) {
    const listed = await xrpc(nsid)
    assert.equal(listed.status, 200, nsid)
    assert.deepEqual(listed.body.machines.map((m: { rkey: string }) => m.rkey).sort(), (await machines()).map((m) => m.rkey).sort(), nsid)
  }
  const viaWakeups = await xrpc('ai.languid.wakeups.create', { agent: entry.name, name: 'Via wakeups', goal: 'Hi.', trigger: { type: 'schedule', startsAt: '2030-01-01T00:00:00Z' } })
  assert.deepEqual(viaWakeups.body.machine.value.permissions, AGENT_OWN, 'the Wake-ups name means the same')
  assert.equal((await xrpc('ai.languid.routines.update', { agent: entry.name, rkey: viaWakeups.body.machine.rkey, name: 'Renamed' })).body.machine.value.name, 'Renamed')
  assert.equal((await xrpc('ai.languid.routines.delete', { agent: entry.name, rkey: viaWakeups.body.machine.rkey })).status, 200)
  const made = await xrpc('ai.languid.routines.create', { agent: entry.name, name: 'Via XRPC', goal: 'Hi.', trigger: { type: 'schedule', startsAt: '2030-01-01T00:00:00Z' } })
  assert.equal(made.status, 200)
  assert.deepEqual(made.body.machine.value.permissions, AGENT_OWN, 'the new name: what the agent may')
  const old = await xrpc('ai.languid.machine.create', { agent: entry.name, name: 'Old name', goal: 'Hi.', trigger: { type: 'schedule', startsAt: '2030-01-01T00:00:00Z' } })
  assert.equal(old.status, 200)
  assert.equal(old.body.machine.value.permissions, undefined, 'the old name keeps its meaning: no tools')
  assert.equal((await xrpc('ai.languid.wakeups.delete', { agent: entry.name, rkey: old.body.machine.rkey })).status, 200)

  // Delete asks first, without a dialog.
  ;({ html } = await view(`${at}?delete=1`))
  assert.match(html, /Delete Morning brief for good\?/)
  r = await post({ action: 'delete' }, at)
  assert.equal(r.location.searchParams.get('done'), 'Deleted.')
  assert.ok(!(await machines()).some((m) => m.rkey === morning.rkey))
  assert.equal((await view(at)).status, 404)
})
