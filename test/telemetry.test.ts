// Error reports (src/telemetry.ts): scrubbed before they're written, kept in a space of the agent's
// own, and readable by languid's maintainer only while the owner shares them.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { AgentTelemetry, clientReport, errorReport, feedbackRecord, scrub } from '../src/telemetry.ts'
import { needsApproval } from '../src/store.ts'
import { callSummary } from '../src/web.ts'
import { agentSettingsPage } from '../src/agent-settings.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('reports are scrubbed of anything that looks like a secret', () => {
  const secrets = [
    'Bearer abcdefghijklmnopqrstuvwxyz012345',
    'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA',
    'lgs_' + 'x'.repeat(43),
    'ghp_0123456789abcdefABCDEF',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWhlcmU',
  ]
  const text = `failed: ${secrets.join(' ')} password=hunter22 https://user:pa55word@example.com/x?token=abc123&ok=1 ${os.homedir()}/code/x.ts /home/someone/y.ts`
  const out = scrub(text, 10_000)
  for (const s of [...secrets, 'hunter22', 'pa55word', 'abc123', os.homedir(), 'someone']) assert.ok(!out.includes(s), `${s} survived: ${out}`)
  assert.ok(out.includes('ok=1'), 'ordinary query parameters stay')
  assert.ok(out.includes('~/code/x.ts'))
  assert.equal(scrub('ab '.repeat(50), 10).length, 10)
})

test('an error becomes a capped report with its frames and where it happened', () => {
  const e = new TypeError(`Cannot read properties of undefined (reading 'x') with key=sk-ant-${'z'.repeat(30)}`)
  const r = errorReport('run', e, { method: 'ai.languid.agent.run', provider: 'anthropic', model: 'claude-haiku-5-5' })
  assert.equal(r.source, 'run')
  assert.equal(r.name, 'TypeError')
  assert.ok(!r.message.includes('zzzz'))
  assert.ok(r.stack && /^\s+at /.test(r.stack), 'the stack is frames only')
  assert.equal(r.provider, 'anthropic')
  assert.ok(r.platform)
  assert.ok(errorReport('service', 'just a string').message === 'just a string')
  assert.ok(errorReport('service', new Error('x'.repeat(5000))).message.length <= 2000)

  // A client's report is checked field by field: unknown fields go, a bad version goes.
  const c = clientReport({ name: 'TypeError', message: 'boom', version: 'not a commit', prompt: 'my secret plans', source: 'service' })
  assert.deepEqual(Object.keys(c).sort(), ['createdAt', 'message', 'name', 'source'])
  assert.equal(c.source, 'cli')
})

test('the settings page asks once, then offers to stop', () => {
  const base = {
    agent: 'scout', handle: 'scout.test', handleDomain: '.test', tab: 'advanced', did: 'did:plc:x', model: { provider: 'a', id: 'b' }, models: [], systemPrompt: '', compaction: {},
    wakeOnJobEnd: false, computers: [], rules: [], blocks: [], defaultPolicy: '{}', writeRules: [],
  }
  const status = { space: 'at://x/space/y/self', recipient: { handle: 'cameron.languid.ai' }, shared: false, count: 1, recent: [{ rkey: 'r', source: 'cli' as const, name: 'TypeError', message: '<b>boom</b>', createdAt: '2026-11-17T08:00:00Z' }] }
  const asking = agentSettingsPage({ ...base, telemetry: status }).body
  assert.match(asking, /Share these with <b>cameron\.languid\.ai<\/b>\?/)
  assert.match(asking, /No thanks/)
  assert.ok(asking.includes('&#60;b&#62;boom'), 'report text is escaped')
  const sharing = { share: true, recipient: 'did:plc:c', decidedBy: 'did:plc:o', decidedAt: '2026-11-17T08:00:00Z' }
  const shared = agentSettingsPage({ ...base, telemetry: { ...status, sharing, shared: true } }).body
  assert.match(shared, /Stop sharing/)
  const withFeedback = agentSettingsPage({ ...base, telemetry: { ...status, feedback: [{ rkey: 'f', kind: 'idea', text: 'a <search> tool', createdAt: '2026-11-17T08:00:00Z' }], feedbackCount: 1 } }).body
  assert.match(withFeedback, /Feedback from scout/)
  assert.ok(withFeedback.includes('a &#60;search&#62; tool'))
  assert.doesNotMatch(shared, /No thanks/)
})

test('owners share error reports with the recipient, and stop', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-telemetry-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAccount, createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { telemetrySpaceRef } = await import('../src/telemetry.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `to${sfx}.test`)
  const entry = await createAgent(state, `t${sfx}`)
  const recipient = await createAccount(state.pds, `tr${sfx}.test`)
  const before = process.env.LANGUID_TELEMETRY_RECIPIENT
  process.env.LANGUID_TELEMETRY_RECIPIENT = recipient.handle

  // The recipient signs in like any owner: a session token.
  const recipientToken = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const st = loadState()
  st.sessions = { ...st.sessions, [hashToken(recipientToken)]: { did: recipient.did, handle: recipient.handle, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } }
  saveState(st)

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, limits: false, wakeups: false, discord: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    if (before === undefined) delete process.env.LANGUID_TELEMETRY_RECIPIENT
    else process.env.LANGUID_TELEMETRY_RECIPIENT = before
    for (const did of [entry.agent.did, recipient.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const owner = new LanguidClient(url, token, entry.name)
  assert.equal(await svc.interruptRuns('test'), 0, 'no runs going, nothing to report')
  const asRecipient = new LanguidClient(url, recipientToken, entry.name)

  // Looking doesn't make the space; the first report does.
  const agentSess = await Session.login(pds, entry.agent.handle, entry.agent.password)
  const [a, b] = await Promise.all([owner.telemetryStatus(), owner.telemetryStatus()])
  assert.equal(a.count + b.count, 0)
  await assert.rejects(agentSess.call('com.atproto.space.getSpace', { params: { space: a.space } }), /SpaceNotFound|not found/i)

  // A CLI crash, with a key in its message.
  const crash = { name: 'TypeError', message: `cannot read 'x' (key sk-ant-${'q'.repeat(30)})`, stack: '    at main (/Users/someone/languid/src/cli.ts:1:1)', method: 'cli chat' }
  const first = await owner.reportError(crash)
  assert.ok(first.rkey)
  assert.equal(first.decided, false, 'nobody has been asked yet')
  assert.equal(first.recipient, recipient.handle)
  assert.equal((await owner.reportError(crash)).rkey, undefined, 'the same error twice in a minute is one report')

  let status = await owner.telemetryStatus()
  assert.equal(status.space, telemetrySpaceRef(entry.agent.did))
  assert.equal(status.count, 1)
  assert.equal(status.shared, false)
  assert.ok(!status.recent[0].message.includes('qqqq'), 'the key is gone')
  assert.ok(!status.recent[0].stack!.includes('someone'), 'the home directory is gone')

  // Only the owner sees or decides; the recipient sees nothing until it's shared.
  await assert.rejects(asRecipient.telemetryStatus(), /AgentNotFound|no agent/)
  await assert.rejects(asRecipient.setErrorSharing(true), /AgentNotFound|no agent/)
  assert.deepEqual((await asRecipient.listSharedErrors()).agents, [])

  // Share: the recipient becomes a read-only member and sees the reports.
  // The agent's feedback goes in the same space; its tool says it isn't shared yet.
  const { Harness } = await import('../src/harness.ts')
  const { createModels } = await import('../src/models.ts')
  const h = new Harness(loadState(), entry, agentSess, createModels() as any)
  await h.load()
  const t2 = new AgentTelemetry(agentSess, state.owner!.did)
  h.feedback = {
    submit: async (_a, kind, text, model) => ({ saved: !!(await t2.recordFeedback(feedbackRecord(kind, text, model))), ...(await t2.isShared()) }),
    share: async () => 'unused',
  }
  const said = await h.executeTool('feedback', 'fb1', { call_intention: 'Tell the maintainer', kind: 'bug', text: 'block_replace fails on emoji' })
  assert.equal(said.isError, false)
  assert.match(said.text, /can't see it yet.*Call feedback_share only if they say yes/s)
  assert.equal((await h.executeTool('feedback', 'fb2', { call_intention: 'Again', kind: 'bug', text: 'block_replace fails on emoji' })).isError, true, 'the same feedback twice in a minute is dropped')
  assert.equal((await owner.telemetryStatus()).feedback?.[0].text, 'block_replace fails on emoji')

  const { sharing } = await owner.setErrorSharing(true)
  assert.equal(sharing.recipient, recipient.did)
  status = await owner.telemetryStatus()
  assert.equal(status.shared, true)
  const agentSession = await Session.login(pds, entry.agent.handle, entry.agent.password)
  const members = (await agentSession.call('com.atproto.memberspace.listMembers', { params: { space: status.space } })).members
  assert.deepEqual(members.find((m: any) => m.did === recipient.did), { did: recipient.did, read: true, write: false })
  assert.deepEqual(members.find((m: any) => m.did === state.owner!.did), { did: state.owner!.did, read: true, write: false })
  const inbox = await asRecipient.listSharedErrors()
  assert.equal(inbox.agents.length, 1)
  assert.equal(inbox.agents[0].handle, entry.agent.handle)
  assert.equal(inbox.agents[0].reports[0].name, 'TypeError')
  assert.equal(inbox.agents[0].feedback![0].kind, 'bug')
  assert.match((await h.executeTool('feedback', 'fb3', { call_intention: 'More', kind: 'idea', text: 'a search tool' })).text, /^Sent/)
  assert.equal((await owner.reportError({ ...crash, message: 'another' })).decided, true)
  // A local CLI run's feedback goes through the service, into the same space.
  const viaCli = await owner.sendFeedback({ kind: 'idea', text: 'from a local run', provider: 'anthropic', model: 'm' })
  assert.deepEqual(viaCli, { saved: true, shared: true, recipient: recipient.handle })
  assert.equal((await owner.sendFeedback({ kind: 'idea', text: 'from a local run' })).saved, false, 'the same feedback twice in a minute is dropped')
  await assert.rejects(owner.sendFeedback({ kind: 'bug', text: '  ' }), /text is required/)
  await assert.rejects(asRecipient.sendFeedback({ kind: 'bug', text: 'not my agent' }), /AgentNotFound|no agent/)
  // The inbox as text, for the installation owner's own runs only.
  assert.match((await owner.feedbackInbox()).text, /No feedback|##/)
  await assert.rejects(asRecipient.feedbackInbox(), /Forbidden|installation owner/)

  // The owner's own inbox doesn't include it: it's shared with the recipient, not them.
  assert.deepEqual((await owner.listSharedErrors()).agents, [])

  // Make the test's recipient the ops account: the installation owner can now triage
  // those shares, but neither the submitting agent's owner role nor recipient role
  // grants any other caller the maintainer's mutation API.
  const opsState = loadState()
  opsState.ops = recipient
  saveState(opsState)
  const sharedFeedback = (await owner.listSharedErrors()).agents[0].feedback![0]
  assert.ok(sharedFeedback.uri && sharedFeedback.cid, 'stable full URI and CID, not just rkey')
  const original = await agentSession.call('com.atproto.space.getRecord', { params: { space: status.space, repo: entry.agent.did, collection: 'ai.languid.telemetry.feedback', rkey: sharedFeedback.rkey } })
  await assert.rejects(asRecipient.triageFeedback({ feedback: sharedFeedback.uri, status: 'resolved' }), /Forbidden|installation owner/)
  await assert.rejects(owner.triageFeedback({ feedback: sharedFeedback.uri + '-missing', status: 'resolved' }), /FeedbackNotFound|not currently shared/)
  const unsupported = await fetch(`${url}/xrpc/ai.languid.telemetry.triageFeedback`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ feedback: sharedFeedback.uri, status: 'resolved', reply: 'do not fake delivery' }) })
  assert.equal(unsupported.status, 400)
  assert.match(await unsupported.text(), /agent inbox replies are not supported/)
  const resolved = await owner.triageFeedback({ feedback: sharedFeedback.uri, status: 'resolved', note: 'private maintainer note', fix: 'https://example.org/commit/abc' })
  assert.equal(resolved.triage.cid, sharedFeedback.cid)
  assert.match((await owner.feedbackInbox({ status: 'resolved' })).text, /Status: resolved/)
  assert.doesNotMatch((await owner.feedbackInbox({ status: 'open' })).text, /private maintainer note/)
  const olderOpen = (await owner.feedbackInbox({ status: 'open', limit: 1 })).text
  assert.match(olderOpen, /Reference: at:\/\//, 'filter before limiting: a newer resolved report must not hide older open feedback')
  assert.ok(!olderOpen.includes(sharedFeedback.uri), 'the resolved reference is excluded')
  await assert.rejects(owner.feedbackInbox({ status: 'delivered' }), /status must be open or resolved/)
  assert.ok(!(await asRecipient.listSharedErrors()).agents[0].feedback!.some((f) => JSON.stringify(f).includes('private maintainer note')), 'shared reports never contain maintainer notes')
  assert.deepEqual(await agentSession.call('com.atproto.space.getRecord', { params: { space: status.space, repo: entry.agent.did, collection: 'ai.languid.telemetry.feedback', rkey: sharedFeedback.rkey } }), original, 'original report and CID unchanged')
  await owner.triageFeedback({ feedback: sharedFeedback.uri, status: 'open', note: 'reopened' })
  assert.doesNotMatch((await owner.feedbackInbox({ status: 'resolved' })).text, /Reference:/)
  assert.match((await owner.feedbackInbox({ status: 'open' })).text, /reopened/)

  // A sharing decision without a current read grant is not authorization.
  await agentSession.call('com.atproto.memberspace.removeMembers', { body: { space: status.space, dids: [recipient.did] } })
  await assert.rejects(owner.triageFeedback({ feedback: sharedFeedback.uri, status: 'resolved' }), /FeedbackNotFound|not currently shared/)
  assert.doesNotMatch((await owner.feedbackInbox()).text, /reopened/)
  await agentSession.call('com.atproto.memberspace.putMembers', { body: { space: status.space, members: [{ did: recipient.did, read: true, write: false }] } })

  // Stop: membership goes, and so do the reports from the recipient's view.
  await owner.setErrorSharing(false)
  status = await owner.telemetryStatus()
  assert.equal(status.shared, false)
  assert.equal(status.sharing?.share, false)
  const after = (await agentSession.call('com.atproto.memberspace.listMembers', { params: { space: status.space } })).members
  assert.ok(!after.some((m: any) => m.did === recipient.did))
  assert.deepEqual((await asRecipient.listSharedErrors()).agents, [])
  await assert.rejects(owner.triageFeedback({ feedback: sharedFeedback.uri, status: 'resolved' }), /FeedbackNotFound|not currently shared/)
  assert.doesNotMatch((await owner.feedbackInbox()).text, /reopened|private maintainer note/)

  // Clearing deletes the reports; the decision stays.
  assert.equal((await owner.clearErrors()).deleted, 5, 'two reports and three feedback')
  status = await owner.telemetryStatus()
  assert.equal(status.count, 0)
  assert.equal(status.sharing?.share, false)
})

test('feedback is checked and scrubbed, and sharing it always asks the owner', () => {
  const f = feedbackRecord('nonsense', `  my key is sk-ant-${'k'.repeat(30)}  `, { provider: 'anthropic', model: 'm' })
  assert.equal(f.kind, 'other')
  assert.ok(!f.text.includes('kkkk'))
  assert.throws(() => feedbackRecord('bug', '  '), /text is required/)
  assert.equal(needsApproval('feedback_share'), true)
  assert.equal(needsApproval('feedback'), false)
  assert.match(callSummary('feedback_share', '{"call_intention":"x"}'), /Share error reports and feedback/)
  assert.equal(callSummary('feedback', '{"call_intention":"x","kind":"bug","text":"it broke"}'), 'it broke')
})
