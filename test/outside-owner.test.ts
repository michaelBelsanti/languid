// Owners whose account is on another host (cameron.stream on Bluesky's): their first sign-in asks for everything running
// their own account as an agent needs, so New agent makes it with no second sign-in. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grantsSelfAgent, Logins, OAUTH_SCOPE, OWN_ACCOUNT_SCOPE, SELF_AGENT_SCOPE, type OAuthProtocol } from '../src/oauth.ts'
import { newAgentPage } from '../src/web.ts'

const origin = 'https://languid.example'
const home = 'https://pds.languid.example'
const outsider = { handle: 'cameron.stream', did: 'did:plc:outsideoutsideoutside01' }
const insider = { handle: 'cameron.languid.example', did: 'did:plc:insideinsideinsideins01' }

function setup() {
  const asked: { input: string; scope: string | undefined }[] = []
  const protocol: OAuthProtocol = {
    metadata: () => ({}),
    authorize: async (input, state, scope) => {
      asked.push({ input, scope })
      return new URL(`https://host.invalid/oauth/authorize?state=${state}`)
    },
    resolve: async (h) => [outsider, insider].find((a) => a.handle === h)?.did ?? null,
    callback: async () => ({ did: '', state: null }),
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => undefined,
  }
  const logins = new Logins({
    protocol,
    origin,
    allowed: () => true,
    agentScope: async (did) => did === outsider.did,
    homePds: `${home}/`,
    mint: () => ({ token: 't', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  })
  return { logins, asked }
}

test('an owner on another host signs in once for everything; an owner on Languid’s host for the owner part', async () => {
  const { logins, asked } = setup()
  await logins.startWeb(outsider.handle, origin)
  await logins.startWeb(insider.handle, origin)
  assert.deepEqual(asked.map((a) => a.scope), [OWN_ACCOUNT_SCOPE, OAUTH_SCOPE])
})

test('a sign-in that starts at a server other than Languid’s asks for everything', async () => {
  const { logins, asked } = setup()
  await logins.startServer('bsky.social', origin, false)
  await logins.startServer('bsky.social', origin, true)
  await logins.startServer(home, origin, true)
  assert.deepEqual(asked.map((a) => a.scope), [OWN_ACCOUNT_SCOPE, OWN_ACCOUNT_SCOPE, OAUTH_SCOPE])
})

test('the first sign-in’s grant is enough to run the account as an agent', () => {
  assert.ok(grantsSelfAgent(SELF_AGENT_SCOPE))
  assert.ok(!grantsSelfAgent(OAUTH_SCOPE))
  for (const part of ['repo:*', 'blob:*/*', 'atproto']) assert.ok(SELF_AGENT_SCOPE.split(' ').includes(part), part)
})

test('New agent asks where the agent lives, with the welcome page’s cards', () => {
  const html = newAgentPage({ selfHandle: 'cameron.stream', linkOffer: true, suggestions: ['Fern', 'Wren'], domain: '.languid.ai' }).body.toString()
  assert.match(html, /<h1 id="na-ask">Where does your agent live\?<\/h1>/)
  assert.match(html, /<form class="wl-name na-form" id="new-agent" method="post" action="\/agents\/new"><div class="wl-accts" role="radiogroup" aria-labelledby="na-ask">/)
  assert.deepEqual([...html.matchAll(/name="where" value="(\w+)"/g)].map((m) => m[1]), ['self', 'new', 'existing'])
  assert.match(html, /value="self" checked><span class="ring" aria-hidden="true"><\/span><b>Your account<\/b><span class="k-tag">Recommended<\/span>/)
  assert.match(newAgentPage({ selfHandle: 'cameron.stream', where: 'new', suggestions: ['Fern'] }).body.toString(), /value="new" checked>/)
  assert.match(html, /id="agent-name" name="name"[^>]*value="Fern"/)
  assert.match(html, /<a class="wl-shuffle" href="\/agents\/new\?name=Wren"/)
  assert.match(html, /<b>Your account<\/b><span class="k-tag">Recommended<\/span><\/label><div class="wl-res"><div class="wl-who">You<\/div><p class="wl-hd">cameron\.stream<\/p>/)
  assert.match(html, /<b>Another account<\/b>.*?id="agent-account" name="account"[^>]*placeholder="handle\.example\.com"/)
  assert.match(html, /<button class="k-primary">Make agent<\/button>/)
  assert.match(html, /<script src="\/welcome\.js\?v=[0-9a-f]{10}" defer><\/script>/)
  assert.ok(!/Use an account I own|Run cameron\.stream as an agent|Spaces|acts as you/.test(html), 'no old sections or jargon')
  // Only a new account on offer: no cards.
  const lone = newAgentPage({ suggestions: ['Fern'], domain: '.languid.ai' }).body.toString()
  assert.match(lone, /<h1 id="na-ask">Name your agent\.<\/h1>/)
  assert.ok(!lone.includes('type="radio"') && !lone.includes('Another account'))
  // Out of free agents: the reason, and only the accounts they have.
  const out = newAgentPage({ refused: { error: 'FreeAgentLimit', message: 'Your first agent on Languid is free.' }, selfHandle: 'cameron.stream', linkOffer: true }).body.toString()
  assert.match(out, /<p class="notice">Your first agent on Languid is free\.<\/p>/)
  assert.deepEqual([...out.matchAll(/name="where" value="(\w+)"/g)].map((m) => m[1]), ['self', 'existing'])
  assert.match(out, /value="self" checked>/)
  const none = newAgentPage({ refused: { error: 'FreeAgentLimit', message: 'Your first agent on Languid is free.' } }).body.toString()
  assert.ok(!none.includes('id="new-agent"'))
})
