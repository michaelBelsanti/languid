// Owners whose account is on another host (cameron.stream on Bluesky's): their first sign-in asks for everything running
// their own account as an agent needs, so New agent makes it with no second sign-in. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grantsSelfAgent, Logins, OAUTH_SCOPE, SELF_AGENT_SCOPE, type OAuthProtocol } from '../src/oauth.ts'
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
  assert.deepEqual(asked.map((a) => a.scope), [SELF_AGENT_SCOPE, OAUTH_SCOPE])
})

test('a sign-in that starts at a server other than Languid’s asks for everything', async () => {
  const { logins, asked } = setup()
  await logins.startServer('bsky.social', origin, false)
  await logins.startServer('bsky.social', origin, true)
  await logins.startServer(home, origin, true)
  assert.deepEqual(asked.map((a) => a.scope), [SELF_AGENT_SCOPE, SELF_AGENT_SCOPE, OAUTH_SCOPE])
})

test('the first sign-in’s grant is enough to run the account as an agent', () => {
  assert.ok(grantsSelfAgent(SELF_AGENT_SCOPE))
  assert.ok(!grantsSelfAgent(OAUTH_SCOPE))
  for (const part of ['repo:*', 'blob:*/*', 'atproto']) assert.ok(SELF_AGENT_SCOPE.split(' ').includes(part), part)
})

test('New agent offers the owner’s own account and an account they own', () => {
  const html = newAgentPage(undefined, { handle: 'cameron.stream' }, undefined, true).body.toString()
  assert.match(html, /<form method="post" action="\/agents\/self"><button>Run cameron\.stream as an agent<\/button><\/form>/)
  assert.match(html, /<h2>Use an account I own<\/h2><form method="post" action="\/agents\/new"[^>]*><input type="hidden" name="where" value="existing"><input name="account"/)
  assert.ok(!newAgentPage(undefined, undefined, undefined, false).body.toString().includes('Use an account I own'))
})
