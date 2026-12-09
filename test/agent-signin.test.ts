import assert from 'node:assert/strict'
import test from 'node:test'

// Cameron, 2026-12-08: "you shouldn't sign in as an agent". A Familiar's or a linked account's own sign-in is turned away,
// with its owner named, and no session; a person's own account signs in as usual.
test('an account that is someone else’s agent can’t sign in as an owner', async () => {
  const { Logins } = await import('../src/oauth.ts')
  const VOID = 'did:plc:voidvoidvoidvoidvoid0001'
  const ME = 'did:plc:meme0me0me0me0me0me00001'
  let who = VOID
  const forgot: string[] = []
  const logins = new Logins({
    protocol: {
      metadata: () => ({}),
      authorize: async (_input, state) => new URL(`https://host.invalid/oauth/authorize?state=${state}`),
      resolve: async () => who,
      callback: async (params) => ({ did: who, state: params.get('state'), handle: who === VOID ? 'void.example' : 'cameron.stream' }),
      act: async () => {
        throw new Error('not used')
      },
      forget: async (did) => void forgot.push(did),
    },
    origin: 'https://languid.example',
    allowed: () => true,
    agentOwner: (did) => (did === VOID ? { agent: 'Void', owner: 'cameron.stream' } : undefined),
    mint: () => ({ token: 't', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  })
  const signIn = async (handle: string) => {
    const started = await logins.startWeb(handle, 'https://languid.example')
    const flow = String(([] as string[]).concat(started.headers['set-cookie'] ?? [])[0]).split(';')[0]
    const state = new URL(String(started.headers.location)).searchParams.get('state')!
    return logins.callback(new URLSearchParams({ state, code: 'x', iss: 'https://host.invalid' }), flow)
  }
  const refused = await signIn('void.example')
  assert.equal(refused.status, 403)
  assert.match(String(refused.body), /void\.example is an agent<\/h2><p>Sign in as <b>cameron\.stream<\/b> to talk to void\.example\.<\/p>/)
  assert.ok(!([] as string[]).concat(refused.headers['set-cookie'] ?? []).some((c) => c.startsWith('languid_session=')), 'no session')
  assert.deepEqual(forgot, [], 'the agent works through its sign-in, so it stays')
  who = ME
  const me = await signIn('cameron.stream')
  assert.equal(me.status, 303)
  assert.ok(([] as string[]).concat(me.headers['set-cookie'] ?? []).some((c) => c.startsWith('languid_session=')))
})
