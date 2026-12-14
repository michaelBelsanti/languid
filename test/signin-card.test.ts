import assert from 'node:assert/strict'
import test from 'node:test'

// Cameron, 2026-12-10: Void's Inbox card "is waiting for you to sign in" never went away, its sign-in came back with
// "this sign-in timed out or was started in another browser", and the card was "really ugly".

const VOID = 'did:plc:mxzuau6m53jtdsbqe6f4laov'

test('a grant covers a space: scope whose self authority the host wrote out as the account’s DID', async () => {
  const { grantCoversScope } = await import('../src/scope-cover.ts')
  const { TRIAL_DELETE_SCOPE } = await import('../src/evals.ts')
  const { TRACE_MARK_SCOPE, TRAINING_SPACE_SCOPE } = await import('../src/oauth.ts')
  // As the PDS's token endpoint writes them (oauth-provider buildTokenScope: collections written out, self resolved).
  const granted = [
    'atproto',
    `space:ai.languid.space.agent?authority=${VOID}&action=read_self&manage=create&manage=update&manage=delete`,
    `space:ai.languid.space.agent?authority=${VOID}&collection=ai.languid.eval.case&collection=ai.languid.train.checks&collection=ai.languid.train.correction&collection=ai.languid.train.episodes&collection=ai.languid.train.mark&collection=ai.languid.train.marks&collection=ai.languid.annotate.task&collection=ai.languid.annotate.item&collection=ai.languid.annotate.answer&action=read_self&action=create&action=update&action=delete`,
  ].join(' ')
  assert.ok(grantCoversScope(granted, TRIAL_DELETE_SCOPE, VOID))
  assert.ok(grantCoversScope(granted, TRAINING_SPACE_SCOPE, VOID))
  assert.ok(grantCoversScope(granted, TRACE_MARK_SCOPE, VOID))
  assert.ok(!grantCoversScope(granted, TRACE_MARK_SCOPE, 'did:plc:someoneelse0000000000000'))
  // Without the DID, `self` can't be matched (the reason the card stayed).
  assert.ok(!grantCoversScope(granted, TRIAL_DELETE_SCOPE))
  // Another account's spaces aren't this grant's.
  assert.ok(!grantCoversScope(granted, TRIAL_DELETE_SCOPE, 'did:plc:someoneelse0000000000000'))
  // A grant without manage=delete still doesn't cover it.
  assert.ok(!grantCoversScope(`atproto space:ai.languid.space.agent?authority=${VOID}&action=read_self&manage=create&manage=update`, TRIAL_DELETE_SCOPE, VOID))
  // The older form, `self` left as it was asked, still counts.
  assert.ok(grantCoversScope('space:ai.languid.space.agent?action=read_self&manage=create&manage=update&manage=delete', TRIAL_DELETE_SCOPE, VOID))
})

test('the sign-in card says what it grants in plain words and looks like the other approval cards', async () => {
  const { permissionLabels, describeScope } = await import('../src/scope-change.ts')
  const { inboxPage } = await import('../src/inbox-page.ts')
  assert.equal(describeScope('space:ai.languid.space.agent?manage=delete'), 'Delete its spaces')
  assert.equal(describeScope('space:ai.languid.space.agent?manage=create&manage=update'), 'Create and manage its spaces')
  assert.equal(describeScope('space:ai.languid.space.agent?collection=ai.languid.train.episodes&action=create'), 'Keep its training data')
  assert.equal(describeScope('space:ai.languid.space.agent?action=read_self&action=create'), 'Read and write its spaces')
  assert.equal(describeScope('space:com.example.space?action=read'), 'Read example.com spaces')
  const permissions = permissionLabels(['space:ai.languid.space.agent?manage=delete'])
  assert.deepEqual(permissions, [{ label: 'Delete its spaces', scope: 'space:ai.languid.space.agent?manage=delete' }])
  const html = String(inboxPage({ items: [], signIns: [{ agent: 'void-comind-network', askName: 'void.comind.network', permissions }], now: Date.now() }).body)
  const card = html.slice(html.indexOf('<div class="approval signin">'), html.indexOf('</ul>', html.indexOf('class="grants"')) + 200)
  assert.match(card, /Approval request<\/p><p class="q">void\.comind\.network would like more access<\/p>/)
  assert.match(card, /<ul class="grants"><li title="space:ai\.languid\.space\.agent\?manage=delete">Delete its spaces<\/li><\/ul>/)
  assert.match(card, /<button class="yes">Sign in<\/button>/)
  assert.ok(!/<pre>|<code>|Needs you|waiting for you/i.test(card), 'no code box, no NSID shown, no old wording')
  // Inside the list item, as every approval card is, so the card's rules and padding are its own.
  assert.ok(html.includes('<li><div class="approval signin">'))
})

test('a sign-in started by a signed-in owner comes back to them without the flow cookie, and to nobody else', async () => {
  const { Logins } = await import('../src/oauth.ts')
  const OWNER = VOID
  const granted: string[] = []
  const logins = new Logins({
    protocol: {
      metadata: () => ({}),
      authorize: async (_input, state) => new URL(`https://host.invalid/oauth/authorize?state=${state}`),
      resolve: async () => OWNER,
      callback: async (params) => ({ did: OWNER, state: params.get('state'), handle: 'void.comind.network', scope: 'atproto space:x' }),
      act: async () => {
        throw new Error('not used')
      },
      forget: async () => undefined,
    },
    origin: 'https://languid.example',
    allowed: () => true,
    granted: (did) => void granted.push(did),
    mint: () => ({ token: 't', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  })
  const start = async () => {
    const started = await logins.startWeb(OWNER, 'https://languid.example', '/agents/void', undefined, undefined, undefined, undefined, undefined, OWNER)
    return new URL(String(started.headers.location)).searchParams.get('state')!
  }
  // languid_retry: the second load, from this origin (the first, without the flow cookie, only loads it again).
  const back = (state: string, cookie: string | undefined, signedIn?: string) => logins.callback(new URLSearchParams({ state, code: 'x', iss: 'https://host.invalid', languid_retry: '1' }), cookie, signedIn)

  // Someone else's browser (or one signed in as someone else) gets nothing from the link: an error, or its own home.
  const st = await start()
  await assert.rejects(back(st, undefined), /timed out or was started in another browser/)
  const elsewhere = await back(st, undefined, 'did:plc:someoneelse0000000000000')
  assert.equal(elsewhere.status, 303)
  assert.equal(elsewhere.headers.location, 'https://languid.example/')
  assert.equal(elsewhere.headers['set-cookie'], undefined)
  assert.deepEqual(granted, [])
  // The owner's own browser, signed in here as them, finishes it though the flow cookie didn't come back.
  const ok = await back(st, 'languid_session=x', OWNER)
  assert.equal(ok.status, 303)
  assert.equal(ok.headers.location, 'https://languid.example/agents/void')
  assert.deepEqual(granted, [OWNER])
  // Once only: loading it again (a reload, or back) just goes home, still signed in, granting nothing more.
  const again = await back(st, undefined, OWNER)
  assert.equal(again.status, 303)
  assert.equal(again.headers.location, 'https://languid.example/')
  assert.deepEqual(granted, [OWNER])
  await assert.rejects(back(st, undefined), /timed out or was started in another browser/)
})
