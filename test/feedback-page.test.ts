// /feedback: a signed-in owner sends feedback from the web app, saved with their agent the way the
// agent's own feedback tool saves it, marked as the owner's and with the page they came from. A fake
// OAuth protocol signs the browser in; the agent and its telemetry space are real, on the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { agentOfPath } from '../src/routes/feedback.ts'
import { feedbackPage, feedbackRecord } from '../src/telemetry.ts'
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

test('feedback from the owner is marked so, with the page and no query string', () => {
  const f = feedbackRecord('idea', 'More snails', { source: 'owner', page: '/agents/scout.languid.ai?thread=abc#x' })
  assert.equal(f.source, 'owner')
  assert.equal(f.page, '/agents/scout.languid.ai')
  const agent = feedbackRecord('bug', 'broke')
  assert.equal(agent.source, undefined)
  assert.equal(agent.page, undefined)
  for (const bad of ['//evil.example', 'https://evil.example', 'agents', '/a b', '/a\\b', 42]) assert.equal(feedbackPage(bad), undefined, String(bad))
  assert.equal(agentOfPath('/agents/scout.languid.ai/settings'), 'scout.languid.ai')
  assert.equal(agentOfPath('/agents/new'), undefined)
  assert.equal(agentOfPath('/settings'), undefined)
})

test('owners send feedback from /feedback, saved with their agent', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-feedback-page-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAccount, createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { AgentTelemetry } = await import('../src/telemetry.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `fp${sfx}.test`)
  const entry = await createAgent(state, `f${sfx}`)
  const recipient = await createAccount(state.pds, `fr${sfx}.test`)
  const before = process.env.LANGUID_TELEMETRY_RECIPIENT
  process.env.LANGUID_TELEMETRY_RECIPIENT = recipient.handle
  // Someone else's agent, which this owner may not send feedback as.
  const st = loadState()
  st.agents[`x${sfx}`] = { ...st.agents[entry.name], name: `x${sfx}`, owner: 'did:plc:someoneelse' }
  saveState(st)
  const alice = { handle: state.owner!.handle, did: state.owner!.did }

  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, s: string) => {
      handles.set(s, handle)
      return new URL(`https://pds.invalid/oauth/authorize?state=${s}`)
    },
    callback: async (params: URLSearchParams) => {
      const s = params.get('state') ?? ''
      if (handles.get(s) !== alice.handle) throw new Error('unknown state')
      return { did: alice.did, state: s }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => undefined,
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, limits: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    if (before === undefined) delete process.env.LANGUID_TELEMETRY_RECIPIENT
    else process.env.LANGUID_TELEMETRY_RECIPIENT = before
    for (const did of [entry.agent.did, recipient.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: alice.handle }),
  })
  const s = new URL(started.headers.get('location')!).searchParams.get('state')!
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${s}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]
  const post = (body: Record<string, string>, origin = url) =>
    fetch(`${url}/feedback`, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  const from = `/agents/${entry.agent.handle}`

  // Signed out: back to the front page.
  assert.equal((await fetch(`${url}/feedback`, { redirect: 'manual' })).status, 303)
  assert.equal((await post({ agent: entry.name, text: 'hi' }, 'https://evil.example')).status, 403)

  // The page picks the agent from the page they came from, and offers to share while nothing is shared.
  let html = await (await fetch(`${url}/feedback?from=${encodeURIComponent(`${from}?thread=t1`)}`, { headers: { cookie } })).text()
  assert.match(html, /<h1>Send feedback<\/h1>/)
  assert.match(html, new RegExp(`name="from" value="${from.replace(/\./g, '\\.')}"`))
  assert.match(html, new RegExp(`name="agent" value="${entry.name}" data-unshared`))
  assert.match(html, /name="share" value="1" checked/)
  assert.doesNotMatch(html, new RegExp(`x${sfx}`), "someone else's agent isn't offered")
  // The sidebar and the chat's top bar link here.
  assert.match(html, /href="\/feedback\?from=%2Ffeedback"[^>]*>.*Send feedback/)
  // A bad `from` is dropped.
  html = await (await fetch(`${url}/feedback?from=${encodeURIComponent('//evil.example/x')}`, { headers: { cookie } })).text()
  assert.doesNotMatch(html, /name="from"/)

  // Someone else's agent: refused, and nothing saved.
  let r = await post({ agent: `x${sfx}`, text: 'not mine', kind: 'bug' })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location')!, /^\/feedback\?error=/)

  // Unshared, box unticked: saved, and private until shared.
  r = await post({ agent: entry.name, text: 'The bar jumps', kind: 'bug', from: `${from}?thread=t1` })
  assert.equal(r.status, 303)
  const loc = r.headers.get('location')!
  assert.match(loc, /^\/feedback\?done=Thanks.*stays\+private/)
  assert.match(loc, new RegExp(`&from=${encodeURIComponent(from).replace(/\./g, '\\.')}$`))
  html = await (await fetch(`${url}${loc}`, { headers: { cookie } })).text()
  assert.match(html, /stays private until you share/)
  assert.match(html, new RegExp(`<a href="${from.replace(/\./g, '\\.')}">Back to where you were</a>`))

  const sess = await Session.login(pds, entry.agent.handle, entry.agent.password)
  const tel = new AgentTelemetry(sess, alice.did)
  let saved = await tel.listFeedback()
  assert.equal(saved.length, 1)
  assert.equal(saved[0].value.text, 'The bar jumps')
  assert.equal(saved[0].value.kind, 'bug')
  assert.equal(saved[0].value.source, 'owner')
  assert.equal(saved[0].value.page, from)
  assert.equal((await tel.isShared()).shared, false)

  // Box ticked: shared with the maintainer as the feedback_share tool shares.
  r = await post({ agent: entry.name, text: 'Love the snail', kind: 'idea', share: '1', from: '//evil.example' })
  assert.match(r.headers.get('location')!, /^\/feedback\?done=Thanks\.\+Your\+feedback\+is\+on\+its\+way\.$/)
  saved = await tel.listFeedback()
  assert.equal(saved.length, 2)
  assert.equal(saved[0].value.page, undefined, 'a bad from is never saved')
  assert.equal((await tel.isShared()).shared, true)
  html = await (await fetch(`${url}/feedback`, { headers: { cookie } })).text()
  assert.doesNotMatch(html, /" data-unshared/)
})
