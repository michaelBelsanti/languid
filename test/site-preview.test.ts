// Previewing a site before it is published (src/site-drafts.ts): a publish's approval keeps the site as a draft on the
// host, the card links its Preview, only the agent's owner (or the agent's own account) signed in on the web can open
// it, on the sites host with a cookie for that draft alone, never cached or indexed; Allow publishes and drops the
// draft, Deny drops it.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { approvalLink, recordCard } from '../src/record-card.ts'
import { toHtml } from '../src/machine-card.ts'
import { DRAFT_TTL_MS, draftId, MAX_DRAFTS_PER_AGENT, previewToken, previewTokenOk, SiteDrafts } from '../src/site-drafts.ts'
import { filesOf, SiteHost, type SiteFile } from '../src/sites.ts'
import type { AddressInfo } from 'node:net'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'languid-drafts-'))
const FILES = filesOf([
  { path: 'index.html', data: '<link rel=stylesheet href=site.css><h1>Draft</h1>' },
  { path: 'site.css', data: 'h1{color:red}' },
  { path: '404.html', data: 'lost' },
])

const get = (url: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    }).on('error', reject)
  })

test('drafts are kept by content, dropped on discard, trimmed per agent and swept when old', (t) => {
  const dir = tmp()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const drafts = new SiteDrafts(dir)
  const id = drafts.save('did:plc:a', 'blog', FILES)
  assert.match(id, /^[a-f0-9]{32}$/)
  assert.equal(id, draftId('did:plc:a', 'blog', FILES))
  assert.equal(drafts.save('did:plc:a', 'blog', [...FILES].reverse()), id, 'the same files in another order are the same draft')
  assert.notEqual(draftId('did:plc:b', 'blog', FILES), id)
  assert.notEqual(draftId('did:plc:a', 'blog2', FILES), id)
  const meta = drafts.meta(id)!
  assert.equal(meta.fileCount, 3)
  assert.deepEqual(meta.root.entries.map((e) => e.name), ['404.html', 'index.html', 'site.css'])
  const sha = (meta.root.entries[1].node as SiteFile).blob.ref.$link
  assert.ok(drafts.file(id, sha))
  assert.equal(drafts.file(id, '../meta.json'), undefined)
  assert.equal(drafts.meta('../x'), undefined)

  assert.equal(drafts.discard(id), true)
  assert.equal(drafts.meta(id), undefined)
  assert.equal(drafts.discard(id), false)

  const ids = Array.from({ length: MAX_DRAFTS_PER_AGENT + 3 }, (_, i) => drafts.save('did:plc:a', `s${i}`, FILES, Date.now() - (100 - i) * 1000))
  assert.equal(fs.readdirSync(dir).length, MAX_DRAFTS_PER_AGENT)
  assert.equal(drafts.meta(ids[0]), undefined, 'the oldest went')
  assert.ok(drafts.meta(ids.at(-1)!))
  assert.equal(drafts.sweep(Date.now() + DRAFT_TTL_MS + 200_000), MAX_DRAFTS_PER_AGENT)
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('preview tokens are per draft and per kind, and expire', () => {
  const id = 'a'.repeat(32)
  const now = Date.now()
  const h = previewToken('handoff', id, now)
  assert.equal(previewTokenOk('handoff', id, h, now), true)
  assert.equal(previewTokenOk('cookie', id, h, now), false, 'a handoff is not a cookie')
  assert.equal(previewTokenOk('handoff', 'b'.repeat(32), h, now), false)
  assert.equal(previewTokenOk('handoff', id, h, now + 3 * 60_000), false)
  assert.equal(previewTokenOk('handoff', id, `${Number(h.split('.')[0]) + 1}.${h.split('.')[1]}`, now), false)
  assert.equal(previewTokenOk('handoff', id, undefined, now), false)
})

test('the sites host serves a draft only with its handoff or cookie: no cache, no index, no CORS, no frames', async (t) => {
  const dir = tmp()
  const drafts = new SiteDrafts(dir)
  const id = drafts.save('did:plc:a', 'blog', FILES)
  const other = drafts.save('did:plc:a', 'other', FILES)
  const host = new SiteHost({ pds: () => 'http://pds.invalid', lookup: () => undefined, drafts: () => drafts, serviceUrl: () => 'https://service.test', fetch: (async () => new Response('', { status: 500 })) as typeof fetch })
  const server = http.createServer((req, res) => void host.serve(req, res, new URL(req.url!, 'http://x').pathname))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(async () => {
    host.close()
    await new Promise((r) => server.close(r))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const bare = await get(`${base}/_preview/${id}/site.css`)
  assert.equal(bare.status, 303)
  assert.equal(bare.headers.location, `https://service.test/sites/preview/${id}/site.css`, 'no cookie: sign in on the service')
  assert.equal(bare.headers['x-robots-tag'], 'noindex, nofollow')

  const handed = await get(`${base}/_preview/${id}/?languid_preview=${previewToken('handoff', id)}`)
  assert.equal(handed.status, 200)
  assert.equal(handed.body, '<link rel=stylesheet href=site.css><h1>Draft</h1>')
  assert.equal(handed.headers['x-robots-tag'], 'noindex, nofollow')
  assert.equal(handed.headers['cache-control'], 'private, no-store')
  assert.equal(handed.headers['access-control-allow-origin'], undefined)
  assert.match(String(handed.headers['content-security-policy']), /sandbox allow-scripts/)
  assert.match(String(handed.headers['content-security-policy']), /frame-ancestors 'none'/)
  const set = String(handed.headers['set-cookie'])
  assert.match(set, new RegExp(`^languid_preview=\\d+\\.[\\w-]+; Path=/_preview/${id}/; Max-Age=3600; HttpOnly; SameSite=None; Secure$`))
  const jar = set.split(';')[0]

  const css = await get(`${base}/_preview/${id}/site.css`, { cookie: jar })
  assert.equal(css.status, 200)
  assert.equal(css.body, 'h1{color:red}')
  assert.equal(css.headers['set-cookie'], undefined)
  assert.equal((await get(`${base}/_preview/${id}/nope`, { cookie: jar })).body, 'lost', "the draft's own 404.html")
  assert.equal((await get(`${base}/_preview/${other}/`, { cookie: jar })).status, 303, "one draft's cookie doesn't open another")
  assert.equal((await get(`${base}/_preview/${id}/?languid_preview=${previewToken('cookie', id)}`)).status, 303, 'a cookie token is no handoff')
  assert.equal((await get(`${base}/_preview/${id}/?languid_preview=${previewToken('handoff', other)}`)).status, 303)

  drafts.discard(id)
  const gone = await get(`${base}/_preview/${id}/`, { cookie: jar })
  assert.equal(gone.status, 404)
  assert.match(gone.body, /This preview is gone/)
  assert.equal(gone.headers['x-robots-tag'], 'noindex, nofollow')
})

test('the approval card shows the files and a Preview of the draft, and chat apps get it as a link button', () => {
  const id = 'c'.repeat(32)
  const args = (preview: string) => JSON.stringify({ site: 'blog', files: ['index.html (10 chars)', 'site.css (5 chars)'], preview, call_intention: 'publish the site "blog" (2 files)' })
  const html = toHtml(recordCard({ who: 'Scout', tool: 'ai.languid.site.publish', argumentsJson: args(`https://languid.ai/sites/preview/${id}/`) })!)
  assert.match(html, /Scout would like to publish the site “blog”/)
  assert.match(html, /2 files/)
  assert.match(html, new RegExp(`<a class="rec-btn" href="https://languid.ai/sites/preview/${id}/"[^>]*>Preview</a>`))
  assert.match(html, /site\.css \(5 chars\)/)
  assert.deepEqual(approvalLink('ai.languid.site.publish', args(`https://languid.ai/sites/preview/${id}/`)), { label: 'Preview', url: `https://languid.ai/sites/preview/${id}/` })
  // Anything that isn't a service's own preview path is never linked.
  for (const bad of ['https://evil.test/x', 'javascript:alert(1)//sites/preview/', `https://languid.ai/sites/preview/${id}/../../x`]) {
    assert.doesNotMatch(toHtml(recordCard({ who: 'Scout', tool: 'ai.languid.site.publish', argumentsJson: args(bad) })!), /Preview<\/a>/)
    assert.equal(approvalLink('ai.languid.site.publish', args(bad)), undefined)
  }
  assert.equal(approvalLink('ai.languid.site.publish', args(`http://127.0.0.1:1/sites/preview/${id}/`)), undefined, 'chat apps take HTTPS only')
})

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('a publish request makes a draft; only its owner signed in can preview it; Allow publishes and Deny drops it', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-preview-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runScript } = await import('../src/codemode.ts')
  const { createService } = await import('../src/server.ts')
  const { hashToken } = await import('../src/hub.ts')
  const { siteDrafts } = await import('../src/site-drafts.ts')
  const { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } = await import('@earendil-works/pi-ai')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `pv${sfx}.test`)
  const faux = fauxProvider()
  const entry = await createAgent(state, `p${sfx}`, { model: { provider: faux.getModel().provider, model: faux.getModel().id } })
  const web = (did: string, handle: string) => {
    const token = `lgs_${crypto.randomBytes(32).toString('base64url')}`
    const s = loadState()
    s.sessions = { ...(s.sessions ?? {}), [hashToken(token)]: { did, handle, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } as NonNullable<typeof s.sessions>[string] }
    saveState(s)
    return `languid_session=${token}`
  }
  const owner = web(state.owner!.did, state.owner!.handle)
  const agentOwn = web(entry.agent.did, entry.agent.handle)
  const stranger = web('did:plc:strangerstrangerstranger', 'stranger.test')

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: crypto.randomBytes(16).toString('hex'), url, discord: false, wakeups: false, telemetry: false, limits: false } as Parameters<typeof createService>[0])
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const drafts = siteDrafts()!
  assert.ok(drafts, 'the service keeps drafts')

  const session = await agentSession(state, entry)
  const models = createModels()
  models.setProvider(faux.provider)
  faux.setResponses([fauxAssistantMessage([fauxToolCall('xrpc', { call_intention: 'Look', code: 'return 1' })], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('ok')])])
  const h = new Harness(state, entry, session, models)
  await h.load()
  const thread = await h.newThread('site')
  await h.prompt(thread.rkey, 'hi')
  const callId = h.calls.find((c) => c.value.tool === 'xrpc')!.value.callId
  const publish = (site: string) => `return await tools.ai_languid_site_publish({ site: '${site}', files: [{ path: 'index.html', data: '<h1>${site}</h1>' }] })`

  // Deny: the request made a draft, the owner could look at it, and saying no drops it.
  let preview = ''
  let checked = false
  h.hooks.approve = async (call) => {
    preview = JSON.parse(call.argumentsJson).preview
    const id = /\/sites\/preview\/([a-f0-9]{32})\/$/.exec(preview)?.[1]
    assert.ok(id, `a preview link: ${preview}`)
    assert.ok(drafts.meta(id), 'the draft exists while the owner decides')
    const path = `/sites/preview/${id}/`

    const signedOut = await get(`${url}${path}`)
    assert.equal(signedOut.status, 303)
    assert.equal(signedOut.headers.location, `/?next=${encodeURIComponent(path)}`)
    assert.equal(signedOut.headers['x-robots-tag'], 'noindex, nofollow')
    assert.equal((await get(`${url}${path}`, { cookie: stranger })).status, 404, 'not their agent')
    for (const who of [owner, agentOwn]) {
      const handed = await get(`${url}${path}`, { cookie: who })
      assert.equal(handed.status, 303)
      assert.match(String(handed.headers.location), new RegExp(`^${url}/_sites/_preview/${id}/\\?languid_preview=`))
      const page = await get(String(handed.headers.location))
      assert.equal(page.status, 200)
      assert.equal(page.body, '<h1>denied</h1>')
      assert.equal(page.headers['x-robots-tag'], 'noindex, nofollow')
      assert.equal(page.headers['cache-control'], 'private, no-store')
    }
    checked = true
    return 'no'
  }
  const denied = (await runScript(h, publish('denied'), undefined, undefined, callId)) as { text: string; isError: boolean }
  assert.ok(checked)
  assert.match(denied.text, /not approved/)
  const deniedId = /([a-f0-9]{32})/.exec(preview)![1]
  assert.equal(drafts.meta(deniedId), undefined, 'Deny drops the draft')
  assert.equal((await get(`${url}/sites/preview/${deniedId}/`, { cookie: owner })).status, 404)

  // Allow: published from the request, and the draft goes.
  h.hooks.approve = async (call) => ((preview = JSON.parse(call.argumentsJson).preview), true)
  const allowed = (await runScript(h, publish('allowed'), undefined, undefined, callId)) as { text: string; isError: boolean; value?: unknown }
  assert.equal(allowed.isError, false, allowed.text)
  const allowedId = /([a-f0-9]{32})/.exec(preview)![1]
  assert.equal(drafts.meta(allowedId), undefined, 'Allow drops the draft once published')
  const got = await session.call('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: 'place.wisp.fs', rkey: 'allowed' } })
  assert.equal(got.value.fileCount, 1)
})
