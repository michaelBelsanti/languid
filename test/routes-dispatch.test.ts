// Which handler answers a path: pinned for representative paths and methods, signed out, signed in
// as the installation owner, and signed in as another owner. Pages move out of server.ts into
// src/routes/ and the route table; this must keep passing unchanged as they do. No dev stack needed:
// state is local and the PDS address refuses connections.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { type TestContext, test } from 'node:test'
import { createModels } from '@earendil-works/pi-ai'
import { features, render, routeModulePaths } from '../scripts/features.ts'
import { hashToken } from '../src/hub.ts'
import { saveState, type State } from '../src/state.ts'

type Who = 'out' | 'owner' | 'other'
/** [method, path, who, status, location (redirects) or title (HTML pages) or content type (others)] */
type Row = [string, string, Who, number, string]

async function serve(t: TestContext) {
  const oldHome = process.env.LANGUID_HOME
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-routes-'))
  process.env.LANGUID_HOME = dir
  t.after(() => {
    if (oldHome === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = oldHome
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const owner = 'did:plc:owner'
  const other = 'did:plc:other'
  const token = () => `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const tokens: Record<Who, string> = { out: '', owner: token(), other: token() }
  const session = (did: string) => ({ did, handle: `${did.slice(8)}.test`, kind: 'web' as const, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() })
  const state = {
    pds: 'http://127.0.0.1:9',
    owner: { did: owner, handle: 'owner.test' },
    owners: { [other]: { handle: 'other.test', createdAt: new Date().toISOString() } },
    agents: {},
    runners: {},
    sessions: { [hashToken(tokens.owner)]: session(owner), [hashToken(tokens.other)]: session(other) },
  } as unknown as State
  saveState(state)
  const port = await new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port
      server.close(() => resolve(port))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const { createService } = await import('../src/server.ts')
  const service = createService({ host: '127.0.0.1', port, url, token: 'service', models: async () => createModels(), discord: false, telegram: false, wakeups: false, telemetry: false, limits: false })
  await service.listen()
  t.after(() => service.close())
  return async (method: string, p: string, who: Who): Promise<[number, string]> => {
    const res = await fetch(`${url}${p}`, {
      method,
      redirect: 'manual',
      headers: { accept: 'text/html', ...(tokens[who] ? { cookie: `languid_session=${tokens[who]}` } : {}), ...(method === 'POST' ? { origin: url, 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      ...(method === 'POST' ? { body: '' } : {}),
    })
    const body = await res.text()
    const location = res.headers.get('location')
    if (location) return [res.status, location]
    const title = /<title>([^<]*)<\/title>/.exec(body)?.[1]
    return [res.status, title ?? (res.headers.get('content-type') ?? '').split(';')[0]]
  }
}

const ROWS: Row[] = [
  ["GET","/","out",200,"Languid"],
  ["GET","/","owner",200,"Welcome · Languid"],
  ["GET","/","other",200,"Welcome · Languid"],
  ["GET","/home","out",302,"/"],
  ["GET","/home","owner",302,"/"],
  ["GET","/home","other",302,"/"],
  ["GET","/favicon.svg","out",200,"image/svg+xml"],
  ["GET","/favicon.svg","owner",200,"image/svg+xml"],
  ["GET","/favicon.svg","other",200,"image/svg+xml"],
  ["GET","/manifest.webmanifest","out",200,"application/manifest+json"],
  ["GET","/manifest.webmanifest","owner",200,"application/manifest+json"],
  ["GET","/manifest.webmanifest","other",200,"application/manifest+json"],
  ["GET","/chat.js","out",200,"text/javascript"],
  ["GET","/chat.js","owner",200,"text/javascript"],
  ["GET","/chat.js","other",200,"text/javascript"],
  ["GET","/sw.js","out",200,"text/javascript"],
  ["GET","/sw.js","owner",200,"text/javascript"],
  ["GET","/sw.js","other",200,"text/javascript"],
  ["GET","/client-release.json","out",200,"application/json"],
  ["GET","/android/languid.apk","out",404,"application/json"],
  ["GET","/android/languid.apk","owner",404,"application/json"],
  ["GET","/android/languid.apk","other",404,"application/json"],
  ["GET","/desktop/release.json","out",200,"application/json"],
  ["GET","/desktop/download/windows","out",404,"application/json"],
  ["GET","/desktop/files/languid-desktop-0.0.2-windows-x86_64.zip","out",404,"application/json"],
  ["GET","/desktop/files/windows.json","out",404,"application/json"],
  ["GET","/desktop/release.json","owner",200,"application/json"],
  ["GET","/desktop/release.json","other",200,"application/json"],
  ["GET","/desktop/download/windows","owner",404,"application/json"],
  ["GET","/desktop/download/windows","other",404,"application/json"],
  ["GET","/desktop/files/languid-desktop-0.0.2-windows-x86_64.zip","owner",404,"application/json"],
  ["GET","/desktop/files/languid-desktop-0.0.2-windows-x86_64.zip","other",404,"application/json"],
  ["GET","/desktop/files/windows.json","owner",404,"application/json"],
  ["GET","/desktop/files/windows.json","other",404,"application/json"],
  ["GET","/client-release.json","owner",200,"application/json"],
  ["GET","/client-release.json","other",200,"application/json"],
  ["GET","/docs","out",200,"Languid docs"],
  ["GET","/docs","owner",200,"Languid docs"],
  ["GET","/docs","other",200,"Languid docs"],
  ["GET","/docs/no-such-page","out",404,"Languid"],
  ["GET","/docs/no-such-page","owner",404,"Languid"],
  ["GET","/docs/no-such-page","other",404,"Languid"],
  // A method a route module doesn't serve goes on to the if-chain, as before the move.
  ["POST","/docs","out",401,"application/json"],
  ["POST","/docs","owner",401,"application/json"],
  ["POST","/docs","other",401,"application/json"],
  ["POST","/install","out",401,"application/json"],
  ["POST","/install","owner",401,"application/json"],
  ["POST","/install","other",401,"application/json"],
  ["POST","/settings/tools","out",401,"application/json"],
  ["POST","/settings/tools","owner",401,"application/json"],
  ["POST","/settings/tools","other",401,"application/json"],
  ["GET","/docs.md","out",301,"/docs/index.md"],
  ["GET","/docs.md","owner",301,"/docs/index.md"],
  ["GET","/docs.md","other",301,"/docs/index.md"],
  ["POST","/api/docs-search-miss","out",204,""],
  ["POST","/api/docs-search-miss","owner",204,""],
  ["POST","/api/docs-search-miss","other",204,""],
  ["GET","/llms.txt","out",200,"text/markdown"],
  ["GET","/llms.txt","owner",200,"text/markdown"],
  ["GET","/llms.txt","other",200,"text/markdown"],
  ["GET","/robots.txt","out",200,"text/plain"],
  ["GET","/robots.txt","owner",200,"text/plain"],
  ["GET","/robots.txt","other",200,"text/plain"],
  ["GET","/sitemap.xml","out",200,"application/xml"],
  ["GET","/sitemap.xml","owner",200,"application/xml"],
  ["GET","/sitemap.xml","other",200,"application/xml"],
  ["GET","/pricing","out",303,"/docs/models#pay-with-languid-credit"],
  ["GET","/pricing","owner",303,"/docs/models#pay-with-languid-credit"],
  ["GET","/pricing","other",303,"/docs/models#pay-with-languid-credit"],
  ["GET","/signup","out",410,"Languid"],
  ["GET","/signup","owner",303,"/"],
  ["GET","/signup","other",303,"/"],
  ["GET","/profile","out",303,"/"],
  ["GET","/profile","owner",200,"About you · Languid"],
  ["GET","/profile","other",200,"About you · Languid"],
  ["GET","/settings","out",303,"/profile"],
  ["GET","/settings","owner",303,"/profile"],
  ["GET","/settings","other",303,"/profile"],
  ["GET","/settings/","out",303,"/profile"],
  ["GET","/settings/","owner",303,"/profile"],
  ["GET","/settings/","other",303,"/profile"],
  ["GET","/settings/apps","out",303,"/"],
  ["GET","/settings/apps","owner",200,"Chat apps · Languid"],
  ["GET","/settings/apps","other",200,"Chat apps · Languid"],
  ["GET","/settings/apps/bluesky","out",303,"/"],
  ["GET","/settings/apps/bluesky","owner",301,"/agents/new"],
  ["GET","/settings/apps/bluesky","other",301,"/agents/new"],
  ["GET","/settings/apps/delvetown","out",303,"/"],
  ["GET","/settings/apps/delvetown","owner",301,"/agents/new"],
  ["GET","/settings/apps/delvetown","other",301,"/agents/new"],
  ["GET","/settings/apps/tangled","out",303,"/"],
  ["GET","/settings/apps/tangled","owner",301,"/agents/new"],
  ["GET","/settings/apps/tangled","other",301,"/agents/new"],
  ["GET","/settings/models","out",303,"/"],
  ["GET","/settings/models","owner",200,"Model connections · Languid"],
  ["GET","/settings/models","other",200,"Model connections · Languid"],
  ["GET","/settings/chatgpt?x=1","out",301,"/settings/models?x=1"],
  ["GET","/settings/chatgpt?x=1","owner",301,"/settings/models?x=1"],
  ["GET","/settings/chatgpt?x=1","other",301,"/settings/models?x=1"],
  ["GET","/settings/notifications","out",303,"/"],
  ["GET","/settings/notifications","owner",200,"Notifications · Languid"],
  ["GET","/settings/notifications","other",200,"Notifications · Languid"],
  ["GET","/notifications/pending","out",401,"application/json"],
  ["GET","/notifications/pending","owner",200,"application/json"],
  ["GET","/notifications/pending","other",200,"application/json"],
  ["POST","/settings/notifications/push","out",401,"application/json"],
  ["POST","/settings/notifications/push","owner",501,"application/json"],
  ["POST","/settings/notifications/push","other",501,"application/json"],
  ["GET","/settings/credits?paid=1","out",303,"/billing?paid=1"],
  ["GET","/settings/credits?paid=1","owner",303,"/billing?paid=1"],
  ["GET","/settings/credits?paid=1","other",303,"/billing?paid=1"],
  ["GET","/settings/api-keys","out",303,"/"],
  ["GET","/settings/api-keys","owner",200,"API keys · Languid"],
  ["GET","/settings/api-keys","other",200,"API keys · Languid"],
  ["GET","/settings/compute","out",303,"/"],
  ["GET","/settings/compute","owner",200,"Compute · Languid"],
  ["GET","/settings/compute","other",200,"Compute · Languid"],
  ["GET","/settings/compute/modal","out",303,"/"],
  ["GET","/settings/compute/modal","owner",200,"Modal · Languid"],
  ["GET","/settings/compute/modal","other",200,"Modal · Languid"],
  ["GET","/settings/layout","out",303,"/"],
  ["GET","/settings/layout","owner",200,"Layout · Languid"],
  ["GET","/settings/layout","other",200,"Layout · Languid"],
  ["GET","/api/keys","out",401,"application/json"],
  ["GET","/api/keys","owner",200,"application/json"],
  ["GET","/api/keys","other",200,"application/json"],
  ["GET","/billing","out",303,"/"],
  ["GET","/billing","owner",200,"Billing · Languid"],
  ["GET","/billing","other",200,"Billing · Languid"],
  ["POST","/billing","out",303,"/"],
  ["POST","/billing","owner",303,"/billing?error=Buying+isn%27t+open+yet."],
  ["POST","/billing","other",303,"/billing?error=Buying+isn%27t+open+yet."],
  ["GET","/plans","out",200,"Plans · Languid"],
  ["GET","/plans","owner",200,"Plans · Languid"],
  ["GET","/plans","other",200,"Plans · Languid"],
  ["POST","/plans","out",303,"/plans"],
  ["POST","/plans","owner",303,"/plans"],
  ["POST","/plans","other",303,"/plans"],
  ["GET","/usage","out",303,"/"],
  ["GET","/usage","owner",200,"Usage · Languid"],
  ["GET","/usage","other",200,"Usage · Languid"],
  ["GET","/usage?days=7","out",303,"/"],
  ["GET","/usage?days=7","owner",200,"Usage · Languid"],
  ["GET","/usage?days=7","other",200,"Usage · Languid"],
  ["GET","/billing/usage","out",303,"/usage"],
  ["GET","/billing/usage","owner",303,"/usage"],
  ["GET","/billing/usage","other",303,"/usage"],
  ["GET","/settings/groups","out",303,"/"],
  ["GET","/settings/groups","owner",200,"Groups · Languid"],
  ["GET","/settings/groups","other",200,"Groups · Languid"],
  ["GET","/settings/groups/scout/did:plc:nonesuch","out",303,"/"],
  ["GET","/settings/groups/scout/did:plc:nonesuch","owner",404,"Group · Languid"],
  ["GET","/settings/groups/scout/did:plc:nonesuch","other",404,"Group · Languid"],
  ["GET","/inbox/groups","out",303,"/"],
  ["GET","/inbox/groups","owner",303,"/inbox"],
  ["GET","/inbox/groups","other",303,"/inbox"],
  ["GET","/correct","out",303,"/"],
  ["GET","/correct","owner",404,"Languid"],
  ["GET","/correct","other",404,"Languid"],
  ["GET","/training","out",303,"/"],
  ["GET","/training","owner",404,"Languid"],
  ["GET","/training","other",404,"Languid"],
  ["GET","/training/new","out",303,"/"],
  ["GET","/training/new","owner",404,"Languid"],
  ["GET","/training/new","other",404,"Languid"],
  ["GET","/inbox","out",303,"/"],
  ["GET","/inbox","owner",200,"Inbox · Languid"],
  ["GET","/inbox","other",200,"Inbox · Languid"],
  ["POST","/inbox","out",303,"/"],
  ["POST","/inbox","owner",303,"/inbox?error=No+such+agent."],
  ["POST","/inbox","other",303,"/inbox?error=No+such+agent."],
  ["GET","/feedback","out",303,"/"],
  ["GET","/feedback","owner",404,"Languid"],
  ["GET","/feedback","other",404,"Languid"],
  ["POST","/feedback","out",303,"/"],
  ["POST","/feedback","owner",404,"Languid"],
  ["POST","/feedback","other",404,"Languid"],
  ["GET","/settings/tools","out",303,"/"],
  ["GET","/settings/tools","owner",303,"/"],
  ["GET","/settings/tools","other",303,"/"],
  ["GET","/agent","out",303,"/"],
  ["GET","/agent","owner",303,"/"],
  ["GET","/agent","other",303,"/"],
  ["GET","/agent/settings","out",303,"/"],
  ["GET","/agent/settings","owner",303,"/"],
  ["GET","/agent/settings","other",303,"/"],
  ["GET","/notifications","out",303,"/"],
  ["GET","/notifications","owner",301,"/inbox?view=updates"],
  ["GET","/notifications","other",301,"/inbox?view=updates"],
  ["GET","/notifications?archived","out",303,"/"],
  ["GET","/notifications?archived","owner",301,"/inbox?view=updates&archived"],
  ["GET","/notifications?archived","other",301,"/inbox?view=updates&archived"],
  ["GET","/notifications/nope","out",303,"/"],
  ["GET","/notifications/nope","owner",200,"Inbox · Languid"],
  ["GET","/notifications/nope","other",200,"Inbox · Languid"],
  ["POST","/notifications","out",303,"/"],
  ["POST","/notifications","owner",303,"/inbox?view=updates"],
  ["POST","/notifications","other",303,"/inbox?view=updates"],
  ["PUT","/notifications","out",303,"/"],
  ["PUT","/notifications","owner",405,"Languid"],
  ["PUT","/notifications","other",405,"Languid"],
  ["GET","/whats-new","out",303,"/"],
  ["GET","/whats-new","owner",200,"What’s new · Languid"],
  ["GET","/whats-new","other",200,"What’s new · Languid"],
  ["GET","/errors","out",303,"/"],
  ["GET","/errors","owner",200,"Error reports · Languid"],
  ["GET","/errors","other",404,"Languid"],
  ["GET","/computers","out",303,"/"],
  ["GET","/computers","owner",200,"Computers · Languid"],
  ["GET","/computers","other",200,"Computers · Languid"],
  ["GET","/computers/no-such-computer","out",303,"/"],
  ["GET","/computers/no-such-computer","owner",404,"Languid"],
  ["GET","/computers/no-such-computer","other",404,"Languid"],
  ["GET","/discord","out",301,"/settings/apps/discord"],
  ["GET","/discord","owner",301,"/settings/apps/discord"],
  ["GET","/discord","other",301,"/settings/apps/discord"],
  ["GET","/discord/123456","out",301,"/settings/apps/discord/123456"],
  ["GET","/discord/123456","owner",301,"/settings/apps/discord/123456"],
  ["GET","/discord/123456","other",301,"/settings/apps/discord/123456"],
  ["GET","/discord/abc","out",301,"/settings/apps/discord/abc"],
  ["GET","/discord/abc","owner",301,"/settings/apps/discord/abc"],
  ["GET","/discord/abc","other",301,"/settings/apps/discord/abc"],
  ["GET","/telegram","out",301,"/settings/apps/telegram"],
  ["GET","/telegram","owner",301,"/settings/apps/telegram"],
  ["GET","/telegram","other",301,"/settings/apps/telegram"],
  ["GET","/settings/apps/discord","out",303,"/"],
  ["GET","/settings/apps/discord","owner",200,"Discord · Languid"],
  ["GET","/settings/apps/discord","other",200,"Discord · Languid"],
  ["GET","/settings/apps/discord/123456","out",303,"/"],
  ["GET","/settings/apps/discord/123456","owner",404,"Languid"],
  ["GET","/settings/apps/discord/123456","other",404,"Languid"],
  ["GET","/settings/apps/discord/abc","out",303,"/"],
  ["GET","/settings/apps/discord/abc","owner",404,"Languid"],
  ["GET","/settings/apps/discord/abc","other",404,"Languid"],
  ["GET","/settings/apps/telegram","out",303,"/"],
  ["GET","/settings/apps/telegram","owner",200,"Telegram · Languid"],
  ["GET","/settings/apps/telegram","other",200,"Telegram · Languid"],
  ["GET","/telegram/hook/languid","out",405,"text/plain"],
  ["GET","/telegram/hook/languid","owner",405,"text/plain"],
  ["GET","/telegram/hook/languid","other",405,"text/plain"],
  ["GET","/telegram/link","out",303,"/"],
  ["GET","/telegram/link","owner",303,"/telegram?error=Pick%20one%20of%20your%20agents."],
  ["GET","/telegram/link","other",303,"/telegram?error=Pick%20one%20of%20your%20agents."],
  ["GET","/admin","out",404,"Languid"],
  ["GET","/admin","owner",200,"Admin · Languid"],
  ["GET","/admin","other",404,"Languid"],
  ["GET","/admin/logs","out",404,"Languid"],
  ["GET","/admin/logs","owner",200,"Logs · Languid"],
  ["GET","/admin/logs","other",404,"Languid"],
  ["GET","/admin/lifecycle","out",404,"Languid"],
  ["GET","/admin/lifecycle","owner",200,"Run lifecycle · Admin · Languid"],
  ["GET","/admin/lifecycle","other",404,"Languid"],
  ["GET","/admin/control","out",404,"Languid"],
  ["GET","/admin/control","owner",200,"Control room · Languid"],
  ["GET","/admin/control","other",404,"Languid"],
  ["GET","/admin/analytics","out",404,"Languid"],
  ["GET","/admin/analytics","owner",200,"Analytics · Languid"],
  ["GET","/admin/analytics","other",404,"Languid"],
  ["GET","/admin/analytics/funnel","out",404,"Languid"],
  ["GET","/admin/analytics/funnel","owner",200,"Funnel · Languid"],
  ["GET","/admin/analytics/funnel","other",404,"Languid"],
  ["GET","/what-we-collect","out",200,"What we collect · Languid"],
  ["GET","/what-we-collect","owner",200,"What we collect · Languid"],
  ["GET","/what-we-collect","other",200,"What we collect · Languid"],
  ["GET","/admin/feedback","out",404,"Languid"],
  ["GET","/admin/feedback","owner",200,"Feedback · Languid"],
  ["GET","/admin/feedback","other",404,"Languid"],
  ["GET","/admin/messages","out",404,"Languid"],
  ["GET","/admin/messages","owner",200,"Messages · Admin · Languid"],
  ["GET","/admin/messages","other",404,"Languid"],
  ["POST","/admin/messages","out",404,"Languid"],
  ["POST","/admin/messages","owner",200,"Messages · Admin · Languid"],
  ["POST","/admin/messages","other",404,"Languid"],
  ["PUT","/admin/messages","out",404,"Languid"],
  ["PUT","/admin/messages","owner",405,"Languid"],
  ["PUT","/admin/messages","other",404,"Languid"],
  ["GET","/admin/email","out",404,"Languid"],
  ["GET","/admin/email","owner",200,"Email · Admin · Languid"],
  ["GET","/admin/email","other",404,"Languid"],
  ["POST","/admin/email","owner",200,"Email · Admin · Languid"],
  ["GET","/settings/email/confirm","out",400,"Languid"],
  ["GET","/settings/email/confirm","owner",400,"Languid"],
  ["GET","/settings/email/confirm","other",400,"Languid"],
  ["GET","/admin/system","out",404,"Languid"],
  ["GET","/admin/system","owner",200,"Agent notes · Admin · Languid"],
  ["GET","/admin/system","other",404,"Languid"],
  ["POST","/admin/system","out",404,"Languid"],
  ["POST","/admin/system","owner",200,"Agent notes · Admin · Languid"],
  ["POST","/admin/system","other",404,"Languid"],
  ["PUT","/admin/system","out",404,"Languid"],
  ["PUT","/admin/system","owner",405,"Languid"],
  ["PUT","/admin/system","other",404,"Languid"],
  ["GET","/admin/owners/did:plc:other","out",404,"Languid"],
  ["GET","/admin/owners/did:plc:other","owner",200,"other.test · Admin · Languid"],
  ["GET","/admin/owners/did:plc:other","other",404,"Languid"],
  ["GET","/admin/owners/nope","out",404,"Languid"],
  ["GET","/admin/owners/nope","owner",404,"Languid"],
  ["GET","/admin/owners/nope","other",404,"Languid"],
  ["GET","/admin/signups","out",404,"Languid"],
  ["GET","/admin/signups","owner",200,"Sign-ups · Languid"],
  ["GET","/admin/signups","other",404,"Languid"],
  ["POST","/admin","out",404,"Languid"],
  ["POST","/admin","owner",303,"/admin?error=Unknown+action."],
  ["POST","/admin","other",404,"Languid"],
  ["GET","/agents/new","out",303,"/"],
  ["GET","/agents/new","owner",200,"New agent · Languid"],
  ["GET","/agents/new","other",200,"New agent · Languid"],
  ["GET","/agents/nobody","out",303,"/"],
  ["GET","/agents/nobody","owner",404,"Languid"],
  ["GET","/agents/nobody","other",404,"Languid"],
  ["GET","/agents/nobody/settings","out",303,"/"],
  ["GET","/agents/nobody/settings","owner",404,"Languid"],
  ["GET","/agents/nobody/settings","other",404,"Languid"],
  ["GET","/stripe/webhook","out",404,"application/json"],
  ["GET","/stripe/webhook","owner",404,"application/json"],
  ["GET","/stripe/webhook","other",404,"application/json"],
  ["GET","/nope","out",404,"Languid"],
  ["GET","/nope","owner",404,"Languid"],
  ["GET","/nope","other",404,"Languid"],
  ["GET","/xrpc/_health","out",200,"application/json"],
  ["GET","/xrpc/_health","owner",200,"application/json"],
  ["GET","/xrpc/_health","other",200,"application/json"],
  ["GET","/.well-known/oauth-protected-resource","out",200,"application/json"],
  ["GET","/.well-known/oauth-protected-resource","owner",200,"application/json"],
  ["GET","/.well-known/oauth-protected-resource","other",200,"application/json"],
  ["GET","/static/analytics.js","out",200,"text/javascript"],
  ["GET","/static/analytics.js","owner",200,"text/javascript"],
  ["GET","/static/analytics.js","other",200,"text/javascript"],
  ["GET","/static/analytics-node.mjs","out",200,"text/javascript"],
  ["GET","/static/analytics-node.mjs","owner",200,"text/javascript"],
  ["GET","/static/analytics-node.mjs","other",200,"text/javascript"],
  ["GET","/api/analytics","out",401,"application/json"],
  ["GET","/api/analytics","owner",404,"application/json"],
  ["GET","/api/analytics","other",404,"application/json"],
  ["GET","/api/analytics/projects","out",401,"application/json"],
  ["GET","/api/analytics/projects","owner",503,"application/json"],
  ["GET","/api/analytics/projects","other",503,"application/json"],
  ["GET","/analytics","out",303,"/"],
  ["GET","/analytics","owner",200,"Languid Analytics · Languid"],
  ["GET","/analytics","other",200,"Languid Analytics · Languid"],
  ["GET","/analytics/","out",303,"/"],
  ["GET","/analytics/","owner",200,"Languid Analytics · Languid"],
  ["GET","/analytics/","other",200,"Languid Analytics · Languid"],
  ["GET","/analytics/abcdefghij","out",303,"/"],
  ["GET","/analytics/abcdefghij","owner",404,"Languid"],
  ["GET","/analytics/abcdefghij","other",404,"Languid"],
  ["GET","/bluesky","out",303,"/"],
  ["GET","/bluesky","owner",200,"Bluesky · Languid"],
  ["GET","/bluesky","other",200,"Bluesky · Languid"],
]

test('each path is answered by the same handler: status, and redirect, page title or content type', async (t) => {
  const call = await serve(t)
  const got: Row[] = []
  for (const [method, p, who] of ROWS) got.push([method, p, who, ...(await call(method, p, who))])
  assert.deepEqual(got, ROWS)
})

test('every path a src/routes/ module matches has rows above, for every viewer', () => {
  const paths = routeModulePaths()
  assert.ok(paths.length >= 15, `found only ${paths.length} route paths; is the match: pattern still parsed?`)
  const missing: string[] = []
  for (const { file, path: p, prefix } of paths) {
    for (const who of ['out', 'owner', 'other'] as Who[]) {
      const hit = ROWS.some(([, rowPath, rowWho]) => rowWho === who && (prefix ? rowPath.startsWith(p) && rowPath !== p.replace(/\/$/, '') : rowPath.split('?')[0] === p))
      if (!hit) missing.push(`${file}: ${p}${prefix ? '…' : ''} (${who})`)
    }
  }
  assert.deepEqual(missing, [])
})

test('the rows pin an unknown path and have no duplicates', () => {
  assert.ok(ROWS.some(([method, p, , status]) => method === 'GET' && p === '/nope' && status === 404))
  const seen = new Set<string>()
  const dupes = ROWS.map(([m, p, w]) => `${m} ${p} ${w}`).filter((k) => seen.has(k) || !seen.add(k))
  assert.deepEqual(dupes, [])
})

test('every page in the route table has an entry in docs/context/features.json, and the file is current', () => {
  const on = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'docs/context/features.json'), 'utf8')).features as ReturnType<typeof features>
  const norm = (p: string) => (p.length > 1 ? p.replace(/\/$/, '') : p)
  const routes = new Set(on.map((f) => norm(f.route.replace(/\{id\}$/, ''))))
  const missing = routeModulePaths().filter((r) => !(r.prefix && !r.path.endsWith('/')) && !routes.has(norm(r.path))).map((r) => `${r.file}: ${r.path}`)
  assert.deepEqual(missing, [], 'run just features')
  assert.equal(fs.readFileSync(path.join(import.meta.dirname, '..', 'docs/context/features.json'), 'utf8'), render(features(on)), 'docs/context/features.json is out of date: run just features')
  for (const f of on) {
    assert.ok(fs.existsSync(path.join(import.meta.dirname, '..', f.module)), `${f.name}: no ${f.module}`)
    assert.ok(fs.existsSync(path.join(import.meta.dirname, '..', f.test)), `${f.name}: no ${f.test}`)
    assert.ok(['owner', 'thread', 'approval'].includes(f.seed), `${f.name}: seed ${f.seed}`)
  }
})
