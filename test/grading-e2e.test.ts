// Grading replies through the service (src/grading.ts, server.ts queueGrade): with grading on, a finished turn is
// queued, judged by the decision model (a stand-in server here), and kept as an ai.languid.eval.grade record; the
// chat page and its /grades show it beside the reply. A reply left in the queue by a restart is graded after the
// next boot. Against the dev stack.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const DEFS = 'ai.languid.eval.defs'

test('a finished turn is graded against the evals, shown beside the reply, and a queued one survives a restart', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-grading-'))
  // The judge, asked pass, fail or not applicable: it keeps the grams one, breaks the one-word one, and the weather one doesn't come up.
  let judged = 0
  const judge = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      judged++
      const answer = body.includes('The reply is a single word.') ? 'fail' : body.includes('weather') ? 'not_applicable' : 'pass'
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }))
    })
  })
  await new Promise<void>((r) => judge.listen(0, '127.0.0.1', r))
  const env = { LANGUID_DECISION_URL: `http://127.0.0.1:${(judge.address() as { port: number }).port}/v1`, LANGUID_DECISION_MODEL: 'stand-in-judge' }
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
  Object.assign(process.env, env)

  const { loadState, saveState } = await import('../src/state.ts')
  const { agentSession, createAgent, ensureOwner, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { NSID } = await import('../src/records.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { hostStore } = await import('../src/host-store.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  let state = loadState()
  await ensureOwner(state, `gr${sfx}.test`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `g${sfx}`, { model: { provider: faux.provider.id, model: faux.getModel().id } })
  const web = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  state = loadState()
  saveState({ ...state, sessions: { ...state.sessions, [hashToken(web)]: { handle: state.owner!.handle, did: state.owner!.did, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } } } as unknown as Parameters<typeof saveState>[0])

  // Two evals written before graders, each a judge check with no message to start from: read as two graders.
  const owner = await installationAuthority(state)
  const evalCase = (id: string, name: string, rubric: string) => ({ $type: NSID.evalCase, name, steps: [{ checks: [{ id, description: name, grader: { $type: `${DEFS}#judgeCheck`, rubric } }] }], createdAt: '2026-12-13T00:00:00.000Z' })
  await new SpaceRepo(owner, entry.space).put(NSID.evalCase, 'grams', evalCase('grams', 'Answers in grams', 'Gives the amount in grams.'))
  await new SpaceRepo(owner, entry.space).put(NSID.evalCase, 'brief', evalCase('brief', 'One word', 'The reply is a single word.'))

  const token = crypto.randomBytes(16).toString('hex')
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => undefined }
  const boot = async () => {
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = s.address() as net.AddressInfo
        s.close(() => resolve(port))
      })
    })
    const url = `http://127.0.0.1:${port}`
    const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, wakeups: false, gradeResumeMs: 0, log: () => undefined } as unknown as Parameters<typeof createService>[0])
    await svc.listen()
    return { svc, url }
  }
  let { svc, url } = await boot()
  t.after(async () => {
    await svc.close()
    judge.close()
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // Not migrated yet (as cameron.stream, waiting on a sign-in): the two graders are read out of their cases.
  const hsOf = hostStore()
  hsOf?.setKv('graderMigration', entry.name, { at: new Date().toISOString(), rule: 2 })
  // The third, a grader written by hand in the grader editor (src/grader-editor.ts): one line, no case.
  const evalsAt = (p: string, body?: Record<string, string>) =>
    fetch(`${url}/agents/${entry.agent.handle}/evals${p}`, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { cookie: `languid_session=${web}`, accept: 'text/html', ...(body ? { origin: url, 'content-type': 'application/x-www-form-urlencoded' } : {}) }, ...(body ? { body: new URLSearchParams(body) } : {}) })
  assert.equal((await evalsAt('/new')).status, 200)
  const bad = await evalsAt('/new', { action: 'save', group: 'Weather', 'g.0.text': '' })
  assert.equal(bad.status, 400, 'no lines: the form comes back')
  assert.match(await bad.text(), /Write at least one line/)
  const added = await evalsAt('/new', { action: 'save', done: '1', group: 'Weather', 'g.0.text': 'Gives temperatures in Celsius when asked about the weather.' })
  assert.equal(added.status, 303)
  const listed = await (await evalsAt('')).text()
  // The Graders tab: the two from the cases (read as new, or migrated) and the new one, each with its page and switch.
  const href = listed.match(/href="(\/agents\/[^"]+\/evals\/graders\/([^/"?]+))">Gives temperatures in Celsius/)
  assert.ok(href, 'listed, opening its page')
  assert.match(listed, /<div class="sp-group"><span>Weather<\/span>/)
  assert.match(listed, /Answers in grams[^]*?One word|One word[^]*?Answers in grams/)
  assert.match(await (await evalsAt(`/graders/${href[2]}`)).text(), />Gives temperatures in Celsius when asked about the weather\.<\/textarea>/)
  // The old hand-written eval address goes to the list.
  assert.equal((await evalsAt('/x/edit')).headers.get('location'), `/agents/${entry.agent.handle}/evals`)

  const client = () => new LanguidClient(url, token, entry.name)
  await client().setGrading(true)
  faux.setResponses([fauxAssistantMessage([fauxText('About 10 g of salt.')])])
  const sent = await client().run('How much salt for 500 g of flour?')
  await waitFor(async () => (await client().getRun(sent.run)).status !== 'running', { label: 'the run to finish' })

  const handle = entry.agent.handle
  const grades = async () => {
    const r = await fetch(`${url}/agents/${handle}/grades?thread=${sent.thread}`, { headers: { cookie: `languid_session=${web}`, accept: 'application/json' } })
    assert.equal(r.status, 200)
    return (await r.json()) as { pending: boolean; marks: { message: string; pending?: boolean; html: string }[] }
  }
  let g = await grades()
  await waitFor(async () => {
    g = await grades()
    return !g.pending && g.marks.some((m) => !m.pending)
  }, { label: 'a graded mark', everyMs: 100 })
  const mark = g.marks.find((m) => !m.pending)
  assert.ok(mark, `graded: ${JSON.stringify(g)}`)
  assert.equal(g.pending, false)
  assert.match(mark.html, /aria-label="Evals 1 of 2 passed"/, 'the weather grader doesn\'t come up: not in the score')
  assert.match(mark.html, /<summary>1 check not applicable<\/summary>/)
  assert.match(mark.html, /<li class="pass" title="[^"]*"><span class="g-mark"[^]*?>Answers in grams<\/a><\/li>/, 'linked to its grader')
  assert.match(mark.html, /<li class="fail" title="[^"]*"><span class="g-mark"[^]*?>One word<\/a><\/li>/)
  assert.match(mark.html, />50%<\/button>/)
  // Apps get the same grade as data on the reply it belongs to (thread.getItems), in the service's words.
  const graded = (await client().threadItems(sent.thread)).items.find((it) => it.kind === 'reply' && it.message === mark.message)
  assert.ok(graded?.kind === 'reply' && graded.grade, 'the reply carries its grade')
  assert.equal(graded.grade.label, '50%')
  assert.equal(graded.grade.passed, false)
  assert.equal(graded.grade.head, '1 of 2 passed')
  assert.deepEqual(graded.grade.rows?.map((r) => ('passed' in r ? `${r.text}:${r.passed}` : r.text)).sort(), ['Answers in grams:true', 'One word:false'])
  assert.equal(graded.grade.na?.label, '1 check not applicable')
  // Every grader opens from the Graders list and from the margin, read out of a case or stored (2026-12-14: they 404'd).
  const clickThrough = async (why: string) => {
    const list = await (await evalsAt('')).text()
    const margin = (await grades()).marks.find((m) => !m.pending)!.html
    const hrefs = [...new Set([...list.matchAll(/href="(\/agents\/[^"]+\/evals\/graders\/[^"]+)"/g), ...margin.matchAll(/href="(\/agents\/[^"]+\/evals\/graders\/[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')))]
    assert.ok(hrefs.length >= 3, `${why}: links ${hrefs.join(' ')}`)
    for (const h of hrefs) {
      const r = await fetch(`${url}${h}`, { headers: { cookie: `languid_session=${web}`, accept: 'text/html' } })
      assert.equal(r.status, 200, `${why}: ${h}`)
      assert.match(await r.text(), /<div class="ge" data-ge|<div class="ee-head"><h2>/, "the editor, or a grader's own page")
    }
  }
  await clickThrough('read out of the cases')

  // A turn pi ran itself (its replies recorded, not run here) gets a run record when its last reply is recorded, and so a grade.
  const pi = client()
  pi.via = 'pi'
  const piThread = await pi.createThread('pi')
  const reply = (text: string, stopReason: 'stop' | 'toolUse' | 'error') => ({
    role: 'assistant' as const, content: [{ type: 'text' as const, text }], api: 'faux', provider: 'faux', model: 'faux-1', stopReason, timestamp: Date.now(),
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  })
  await pi.recordMessage(piThread, { role: 'user', content: 'How much sugar for 500 g of flour?', timestamp: Date.now() })
  await pi.recordMessage(piThread, reply('About 100 g of sugar.', 'stop'))
  const piGrades = async () => {
    const r = await fetch(`${url}/agents/${handle}/grades?thread=${piThread}`, { headers: { cookie: `languid_session=${web}`, accept: 'application/json' } })
    return (await r.json()) as { pending: boolean; marks: { message: string; pending?: boolean; html: string }[] }
  }
  await waitFor(async () => (await piGrades()).marks.some((m) => !m.pending), { label: "pi's reply graded", everyMs: 100 })
  assert.match((await piGrades()).marks.find((m) => !m.pending)!.html, /aria-label="Evals 1 of 2 passed"/)
  const after = judged

  // The chat page has it in the reply's row.
  const page = await fetch(`${url}/agents/${handle}?thread=${sent.thread}`, { headers: { cookie: `languid_session=${web}`, accept: 'text/html' } }).then((r) => r.text())
  assert.match(page, /data-grading/)
  assert.match(page, new RegExp(`<div class="grade-at" data-message="${mark.message}">[^]*?<span class="g-score">50%</span>`))

  // From the next boot on, the agent's cases are split into graders for good.
  hostStore()?.deleteKv('graderMigration', entry.name)
  // A stop with the reply still queued: the next boot grades it on its own, and it replaces the grade.
  await svc.close()
  const job = { name: entry.name, owner: entry.owner, thread: sent.thread, startedAt: '2000-01-01T00:00:00.000Z', finishedAt: new Date().toISOString() }
  const hs = hostStore()
  if (hs) hs.setKv('gradeQueue', 'queue', [job])
  else fs.writeFileSync(path.join(process.env.LANGUID_HOME!, 'grade-queue.json'), JSON.stringify([job]))
  ;({ svc, url } = await boot())
  const queued = () => (hostStore() ? (hostStore()!.getKv<unknown[]>('gradeQueue', 'queue') ?? []) : JSON.parse(fs.readFileSync(path.join(process.env.LANGUID_HOME!, 'grade-queue.json'), 'utf8') || '[]'))
  await waitFor(() => !((judged === after || queued().length)), { label: '!((judged === after || queued().length))', timeoutMs: 30_000 })
  assert.ok(judged > after, 'graded again after the restart')
  assert.equal(queued().length, 0, 'taken off the queue once graded')
  // Kept in the agent's space, linked to the reply; the page still shows one grade for it.
  const recs = await new SpaceRepo(await agentSession(loadState(), entry), entry.space).list<{ thread: string; message: string }>(NSID.evalGrade)
  assert.ok(recs.some((r) => r.value.thread === sent.thread && r.value.message.endsWith(`/${mark.message}`)))
  const again = await grades()
  assert.equal(again.marks.filter((m) => m.message === mark.message).length, 1)
  // Migrated: the same links open the stored graders.
  await evalsAt('')
  await waitFor(async () => !((await new SpaceRepo(owner, entry.space).list(NSID.evalGrader)).length < 3), { label: '!((await new SpaceRepo(owner, entry.space).list(NSID.evalGrader)).length < 3)', timeoutMs: 30_000 })
  assert.equal((await new SpaceRepo(owner, entry.space).list(NSID.evalGrader)).length, 3, 'migrated')
  await clickThrough('migrated')
  // A group's switch turns its graders off and on, kept across a reload; the daily limit and what the judge reads save.
  const groupState = async () => (await (await evalsAt('')).text()).match(/name="group" value="Weather"><input type="hidden" name="value" value="(on|off)">/)?.[1]
  assert.equal(await groupState(), 'off', 'on now, so the switch offers off')
  assert.equal((await evalsAt('', { action: 'grader-group', group: 'Weather', value: 'off' })).status, 303)
  assert.equal(await groupState(), 'on', 'off after the switch')
  assert.equal((await evalsAt('', { action: 'grader-group', group: 'Weather', value: 'on' })).status, 303)
  assert.equal(await groupState(), 'off')
  await evalsAt('', { action: 'grade-cap', usd: '1' })
  await evalsAt('', { action: 'judge-context', mode: 'chars', chars: '30000' })
  const settings = await (await evalsAt('')).text()
  assert.match(settings, /id="sp-cap" name="usd"[^>]*value="1\.00"/)
  assert.match(settings, /<option value="chars" selected>/)

  // Caps (src/grade-caps.ts): what grading spent is read from the grades, so it's there after the restart.
  const st = await client().gradingStatus()
  assert.equal(st.on, true)
  // The Graders tab's daily limit above set $1 a day.
  assert.deepEqual(st.cap, { usd: 1, per: 'day' })
  assert.ok(st.spent.usd > 0, `spent, read from the grades: ${JSON.stringify(st)}`)
  assert.equal(st.to.kind, 'agent')
  assert.ok(st.lines.some((l) => l.startsWith('Cap: $1.00 a day.')), st.lines.join('\n'))
  // Grades to the owner's own space (src/grade-store.ts): the ones written move there, none stay in the agent's.
  const { ownerSpaceRef } = await import('../src/records.ts')
  const moved = await client().changeGrading({ to: 'self', cap: { usd: 1, per: 'month' } })
  assert.equal(moved.to.kind, 'grader')
  assert.equal(moved.to.space, ownerSpaceRef(owner.did))
  assert.deepEqual(moved.cap, { usd: 1, per: 'month' })
  assert.equal(moved.signIn, undefined, 'the installation owner can write there')
  const agentRepo = new SpaceRepo(await agentSession(loadState(), entry), entry.space)
  const kept = new SpaceRepo(owner, ownerSpaceRef(owner.did))
  await waitFor(async () => (await agentRepo.list(NSID.evalGrade)).length === 0, { label: "grades moved out of the agent's space", timeoutMs: 30_000 })
  const theirs = (await kept.list<{ agent?: string; message: string }>(NSID.evalGrade)).filter((r) => r.value.agent === entry.agent.did)
  assert.ok(theirs.some((r) => r.value.message.endsWith(`/${mark.message}`)), 'in the owner space, naming the agent')
  // The margin still shows it, read from the owner's space.
  await waitFor(async () => (await grades()).marks.some((m) => m.message === mark.message && !m.pending), { label: 'the moved grade in the margin' })
  // A cap of nothing: the next reply isn't graded and says why; nothing is asked of the judge.
  await client().changeGrading({ cap: { usd: 0, per: 'day' } })
  const before = judged
  faux.setResponses([fauxAssistantMessage([fauxText('About 2 g of yeast.')])])
  const next = await client().run('And yeast?', { thread: sent.thread })
  await waitFor(async () => (await client().getRun(next.run)).status !== 'running', { label: 'the second run' })
  await waitFor(async () => (await grades()).marks.some((m) => m.html.includes('Grading limit reached')), { label: 'Not graded, past the cap' })
  assert.equal(judged, before)
  // The owner-wide cap is the owner's; none clears it.
  const all = await new LanguidClient(url, token, '').setOwnerGradeCap({ usd: 5, per: 'week' })
  assert.deepEqual(all.cap, { usd: 5, per: 'week' })
  assert.ok((await client().gradingStatus()).lines.some((l) => l.startsWith('Across all your agents: $5.00 a week.')))
  assert.equal((await new LanguidClient(url, token, '').setOwnerGradeCap({ usd: null })).cap, null)
  // Back to $1 a day for what follows.
  await client().changeGrading({ cap: { usd: 1, per: 'day' } })
  // Every grader off: the next reply isn't graded, and its margin offers "Turn on 3 graders", each ticked; posting the
  // form turns them on and goes back to the thread (Cameron, 2026-12-16: "a little button to enable them in the thread view").
  const rkeys = [...new Set([...(await (await evalsAt('')).text()).matchAll(/href="\/agents\/[^"]+\/evals\/graders\/([^"?]+)"/g)].map((m) => m[1]))]
  assert.equal(rkeys.length, 3)
  for (const k of rkeys) assert.equal((await evalsAt('', { action: 'grader-enable', grader: decodeURIComponent(k), value: 'off' })).status, 303)
  faux.setResponses([fauxAssistantMessage([fauxText('Salt to taste.')])])
  const off = await client().run('And for 1 kg?', { thread: sent.thread })
  await waitFor(async () => (await client().getRun(off.run)).status !== 'running', { label: 'the second run to finish' })
  let offer = ''
  let offered = ''
  await waitFor(async () => {
    const m = (await grades()).marks.find((x) => /Turn on 3 graders/.test(x.html))
    offer = m?.html ?? ''
    offered = m?.message ?? ''
    return !!offer
  }, { label: 'the Turn on offer', everyMs: 100 })
  const ticked = [...offer.matchAll(/<input type="checkbox" name="grader" value="([^"]+)" checked>/g)].map((m) => m[1].replace(/&amp;/g, '&'))
  assert.equal(ticked.length, 3)
  assert.match(offer, /<button type="submit" class="k-primary small">Turn on<\/button>/)
  const form = new URLSearchParams({ action: 'graders-on', thread: sent.thread })
  for (const k of ticked) form.append('grader', k)
  const on = await fetch(`${url}/agents/${handle}/evals`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${web}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  assert.equal(on.status, 303)
  assert.match(on.headers.get('location') ?? '', new RegExp(`^/agents/${handle.replace(/\./g, '\\.')}\\?thread=${sent.thread}&done=Grading`))
  // The notice shows where it went back to, though the router reads the handle's address by the agent's name.
  const nightly = await fetch(`${url}/agents/${handle}/evals`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${web}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'learn-nightly', value: 'on' }) })
  assert.equal(nightly.status, 303)
  const evalsShown = await (await fetch(`${url}${nightly.headers.get('location')}`, { headers: { cookie: `languid_session=${web}` } })).text()
  assert.match(evalsShown, /data-toast>[^<]*every night\./)
  assert.match(evalsShown, /value="learn-nightly"><input type="hidden" name="value" value="off"><button type="submit" class="k-sw" role="switch" aria-checked="true"/)
  const stored = await new SpaceRepo(owner, entry.space).list<{ enabled?: boolean }>(NSID.evalGrader)
  assert.deepEqual(stored.map((r) => r.value.enabled), [true, true, true])
  assert.doesNotMatch((await grades()).marks.map((m) => m.html).join(''), /Turn on/, 'on now: nothing left to offer')
  // And that reply is graded on them now, not only the next one.
  await waitFor(async () => (await grades()).marks.some((m) => m.message === offered && /aria-label="Evals \d+ of \d+ passed"/.test(m.html)), { label: 'the reply graded after Turn on', timeoutMs: 30_000 })
  // Not from this service's own page: refused.
  const cross = await fetch(`${url}/agents/${handle}/evals`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${web}`, origin: 'https://evil.invalid', 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  assert.equal(cross.status, 403)
})
