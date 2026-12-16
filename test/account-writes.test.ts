// Phase 2 of agents as account operators (src/account-gates.ts, src/account-writes.ts): the NSID-tree gates, Bluesky read
// only until the label, the agent marker, the blast-radius ask, the change log and undo, writes only to the agent's own
// repo, and the Apps tab's gate cells, confirm page, changes and approval card. No dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupApps } from '../src/account-apps.ts'
import { accountAppPage, accountAppsPage, blueskyLabelPage, changeRows } from '../src/account-apps-page.ts'
import { gateAt, needsBlueskyLabel, nextGate, resolveGate, setGate, withBotLabel, type AccountGates } from '../src/account-gates.ts'
import { AGENT_MARKER, applyWrites, inverseOf, parseWrites, planWrites, toUndo, undoChanges, writesSentence, type AccountChange, type ChangeLog, type WriteEnv } from '../src/account-writes.ts'
import type { PdsCall } from '../src/atproto/xrpc.ts'
import { methodByNsid } from '../src/methods.ts'
import { fieldDiff, recordCardHtml } from '../src/record-card.ts'

const self = { did: 'did:plc:me', handle: 'me.test' }

/** A repo in memory, with every call it gets. Any call for another repo throws. */
function fakeRepo(start: Record<string, Record<string, unknown>> = {}) {
  const records = new Map<string, Record<string, unknown>>(Object.entries(start))
  const calls: { nsid: string; repo: unknown; n?: number }[] = []
  let cids = 0
  const call = (async (nsid: string, opts?: { params?: Record<string, unknown>; body?: Record<string, unknown> }) => {
    const repo = opts?.params?.repo ?? opts?.body?.repo
    calls.push({ nsid, repo, ...(Array.isArray(opts?.body?.writes) ? { n: (opts.body.writes as unknown[]).length } : {}) })
    if (repo !== self.did) throw new Error(`wrote to another repo: ${String(repo)}`)
    if (nsid === 'com.atproto.repo.getRecord') {
      const key = `${opts!.params!.collection}/${opts!.params!.rkey}`
      const v = records.get(key)
      if (!v) throw Object.assign(new Error('Could not locate record'), { error: 'RecordNotFound', status: 400 })
      return { uri: `at://${self.did}/${key}`, cid: 'bafyold', value: v }
    }
    if (nsid === 'com.atproto.repo.applyWrites') {
      const results = (opts!.body!.writes as { $type: string; collection: string; rkey: string; value?: Record<string, unknown> }[]).map((w) => {
        const key = `${w.collection}/${w.rkey}`
        if (w.$type.endsWith('#delete')) records.delete(key)
        else {
          if (w.$type.endsWith('#create') && records.has(key)) throw new Error('Record already exists')
          records.set(key, w.value!)
        }
        return { cid: `bafy${++cids}` }
      })
      return { results }
    }
    throw new Error(`unexpected ${nsid}`)
  }) as PdsCall
  return { records, calls, call }
}

function memLog(): ChangeLog & { order: string[] } {
  const m = new Map<string, AccountChange>()
  const order: string[] = []
  return {
    order,
    put: async (rkey, value) => {
      order.push(`${value.status}:${rkey}`)
      m.set(rkey, value)
    },
    list: () => [...m].map(([rkey, value]) => ({ rkey, value })),
  }
}

const env = (call: PdsCall, log: ChangeLog, more: Partial<WriteEnv> = {}): WriteEnv => ({ self, call, log, run: 'run1', approval: 'always', sleep: async () => undefined, ...more })

test('gates: the most specific key wins per action, unset actions inherit, defaults sit under the owner', () => {
  const g: AccountGates = {
    blueskyLabeled: true,
    rules: { 'app.bsky.*': { write: 'always', delete: 'never' }, 'app.bsky.graph.list*': { delete: 'ask' }, 'app.bsky.graph.listitem': { write: 'ask' }, 'sh.tangled.*': { delete: 'never' } },
  }
  assert.equal(resolveGate(undefined, 'com.example.thing', 'read').gate, 'always')
  assert.equal(resolveGate(undefined, 'com.example.thing', 'write').gate, 'ask')
  assert.equal(resolveGate(undefined, 'com.example.thing', 'delete').gate, 'ask')
  assert.deepEqual(resolveGate(undefined, 'ai.languid.artifact', 'delete'), { gate: 'always', from: 'ai.languid.*', owner: false })
  assert.deepEqual(resolveGate(g, 'app.bsky.feed.post', 'write'), { gate: 'always', from: 'app.bsky.*', owner: true })
  assert.equal(resolveGate(g, 'app.bsky.feed.post', 'delete').gate, 'never')
  // A longer prefix beats a shorter one; an exact NSID beats both; an action the key doesn't set comes from above.
  assert.equal(resolveGate(g, 'app.bsky.graph.list', 'delete').gate, 'ask')
  assert.equal(resolveGate(g, 'app.bsky.graph.listblock', 'delete').gate, 'ask')
  assert.equal(resolveGate(g, 'app.bsky.graph.listitem', 'write').gate, 'ask')
  assert.equal(resolveGate(g, 'app.bsky.graph.listitem', 'delete').gate, 'ask')
  assert.equal(resolveGate(g, 'app.bsky.graph.follow', 'delete').gate, 'never')
  assert.equal(resolveGate(g, 'sh.tangled.repo.issue', 'write').gate, 'ask')
  // What a key's own row shows: its rule, or the one above it.
  assert.deepEqual(gateAt(g, 'app.bsky.graph.list*', 'write'), { gate: 'always', from: 'app.bsky.*', owner: false })
  assert.equal(gateAt(g, 'app.bsky.graph.list*', 'delete').owner, true)
  // The floor: the service's own records and lexicon schemas are never written, whatever is set.
  const all = setGate(undefined, '*', 'write', 'always')
  assert.equal(resolveGate(all, 'ai.languid.agent.link', 'write').gate, 'never')
  assert.equal(resolveGate({ rules: { 'com.atproto.*': { delete: 'always' } } }, 'com.atproto.lexicon.schema', 'delete').gate, 'never')
  assert.equal(resolveGate(all, 'ai.languid.agent.link', 'read').gate, 'always')
  // Clearing a gate makes it inherit again.
  const cleared = setGate(g, 'app.bsky.graph.listitem', 'write', undefined)
  assert.equal(cleared.rules?.['app.bsky.graph.listitem'], undefined)
  assert.equal(resolveGate(cleared, 'app.bsky.graph.listitem', 'write').gate, 'always')
  assert.deepEqual([nextGate(undefined, true), nextGate('always', true), nextGate('ask', true), nextGate('never', true), nextGate('never', false)], ['always', 'ask', 'never', undefined, 'always'])
  assert.throws(() => setGate(g, 'not a key', 'write', 'ask'))
})

test('Bluesky is read only until the owner confirms the automation label, whatever else is set', () => {
  const g: AccountGates = { rules: { 'app.bsky.*': { write: 'always', delete: 'always' }, '*': { write: 'always' } } }
  for (const nsid of ['app.bsky.feed.post', 'app.bsky.graph.follow', 'chat.bsky.actor.declaration']) {
    assert.deepEqual(resolveGate(g, nsid, 'write'), { gate: 'never', from: 'bluesky', owner: false }, nsid)
    assert.equal(resolveGate(g, nsid, 'delete').gate, 'never')
    assert.equal(resolveGate(g, nsid, 'read').gate, 'always')
  }
  assert.equal(resolveGate(g, 'sh.tangled.repo', 'write').gate, 'always')
  assert.equal(needsBlueskyLabel(g, 'app.bsky.*', 'write', 'ask'), true)
  assert.equal(needsBlueskyLabel(g, 'app.bsky.feed.post', 'delete', 'always'), true)
  assert.equal(needsBlueskyLabel(g, 'app.bsky.*', 'write', 'never'), false)
  assert.equal(needsBlueskyLabel(g, 'sh.tangled.*', 'write', 'always'), false)
  assert.equal(needsBlueskyLabel({ ...g, blueskyLabeled: true }, 'app.bsky.*', 'write', 'always'), false)
  // Once labelled, Bluesky follows the rules like any app; with none of its own, writes ask.
  assert.equal(resolveGate({ ...g, blueskyLabeled: true }, 'app.bsky.feed.post', 'write').gate, 'always')
  assert.equal(resolveGate({ blueskyLabeled: true }, 'app.bsky.feed.post', 'write').gate, 'ask')
  // A write to Bluesky before the label is refused, not asked.
  const plan = planWrites(g, parseWrites([{ action: 'create', collection: 'app.bsky.feed.post', value: { text: 'hi', createdAt: '2026-12-10T00:00:00Z' } }]))
  assert.match(plan.refused ?? '', /Bluesky is read only/)
  // The label keeps every profile field and label, adds bot once.
  const p = withBotLabel({ displayName: 'Me', description: 'hi', labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: '!no-unauthenticated' }] } })
  assert.equal(p.displayName, 'Me')
  assert.deepEqual((p.labels as { values: unknown[] }).values, [{ val: '!no-unauthenticated' }, { val: 'bot' }])
  assert.deepEqual((withBotLabel(p).labels as { values: unknown[] }).values, [{ val: '!no-unauthenticated' }, { val: 'bot' }])
  assert.deepEqual(withBotLabel(undefined), { $type: 'app.bsky.actor.profile', labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'bot' }] } })
})

test('the blast radius: past 25 writes or 5 deletes in a run asks once, unless the whole app is Always', () => {
  const kind = (n: number, action: 'create' | 'delete', collection = 'sh.tangled.repo.issue') => parseWrites(Array.from({ length: n }, (_, i) => (action === 'create' ? { action, collection, value: { title: `${i}` } } : { action, collection, rkey: `k${i}` })))
  const atKind: AccountGates = { rules: { 'sh.tangled.repo.issue': { write: 'always', delete: 'always' } } }
  const atRoot: AccountGates = { rules: { 'sh.tangled.*': { write: 'always', delete: 'always' } } }
  assert.equal(planWrites(atKind, kind(25, 'create')).ask, undefined)
  assert.match(planWrites(atKind, kind(26, 'create')).ask ?? '', /more than 25 writes/)
  assert.match(planWrites(atKind, kind(10, 'create'), { writes: 20, deletes: 0 }).ask ?? '', /more than 25 writes/)
  assert.equal(planWrites(atKind, kind(5, 'delete')).ask, undefined)
  assert.match(planWrites(atKind, kind(6, 'delete')).ask ?? '', /more than 5 deletes/)
  assert.equal(planWrites(atRoot, kind(200, 'create')).ask, undefined)
  assert.equal(planWrites(atRoot, kind(50, 'delete')).ask, undefined)
  assert.equal(planWrites(undefined, kind(200, 'create', 'ai.languid.artifact')).ask, undefined)
  // Ask anywhere asks; Never anywhere refuses the whole batch.
  assert.match(planWrites(undefined, kind(1, 'create')).ask ?? '', /asks first/)
  assert.match(planWrites({ rules: { 'sh.tangled.*': { delete: 'never' } } }, kind(1, 'delete')).refused ?? '', /set sh\.tangled\.\* to Never/)

  // The method asks through the same plan: an approval card with every write.
  const m = methodByNsid.get('ai.languid.account.applyWrites')!
  const store = { accountGates: () => atKind } as never
  assert.match(m.ask?.({ writes: Array.from({ length: 26 }, (_, i) => ({ action: 'create', collection: 'sh.tangled.repo.issue', value: { title: `${i}` } })) }, store) ?? '', /more than 25 writes/)
  assert.equal(m.ask?.({ writes: [{ action: 'create', collection: 'sh.tangled.repo.issue', value: { title: 'x' } }] }, store), undefined)
})

test('writes go to the agent’s own repo only, creates and updates carry the marker, and every change is logged', async () => {
  const repo = fakeRepo({ 'app.bsky.actor.profile/self': { $type: 'app.bsky.actor.profile', displayName: 'Old' } })
  const log = memLog()
  const writes = parseWrites([
    { action: 'create', collection: 'sh.tangled.repo.issue', rkey: 'i1', value: { title: 'Bug', repo: 'did:plc:someone-else' } },
    { action: 'update', collection: 'app.bsky.actor.profile', rkey: 'self', value: { displayName: 'New' } },
    { action: 'delete', collection: 'app.bsky.actor.profile', rkey: 'self' },
  ].slice(0, 2))
  const out = await applyWrites(env(repo.call, log), writes)
  assert.equal(out.results.length, 2)
  assert.ok(repo.calls.every((c) => c.repo === self.did))
  assert.deepEqual(repo.records.get('sh.tangled.repo.issue/i1'), { title: 'Bug', repo: 'did:plc:someone-else', $type: 'sh.tangled.repo.issue', [AGENT_MARKER]: { did: self.did, op: 'create' } })
  assert.deepEqual(repo.records.get('app.bsky.actor.profile/self'), { displayName: 'New', $type: 'app.bsky.actor.profile', [AGENT_MARKER]: { did: self.did, op: 'update' } })
  const entries = log.list().map((e) => e.value)
  assert.deepEqual(entries.map((e) => [e.uri, e.action, e.status, e.run]), [
    ['at://did:plc:me/sh.tangled.repo.issue/i1', 'create', 'applied', 'run1'],
    ['at://did:plc:me/app.bsky.actor.profile/self', 'update', 'applied', 'run1'],
  ])
  assert.deepEqual(entries[1].before, { cid: 'bafyold', value: { $type: 'app.bsky.actor.profile', displayName: 'Old' } })
  // A delete carries no marker and needs a record to delete.
  await applyWrites(env(repo.call, log), parseWrites([{ action: 'delete', collection: 'sh.tangled.repo.issue', rkey: 'i1' }]))
  assert.equal(repo.records.has('sh.tangled.repo.issue/i1'), false)
  await assert.rejects(applyWrites(env(repo.call, log), parseWrites([{ action: 'delete', collection: 'sh.tangled.repo.issue', rkey: 'nope' }])), /no sh\.tangled\.repo\.issue record nope/)
  // A batch can't name another repo: there is no repo to name, and a bad write stops all of it.
  assert.throws(() => parseWrites([{ action: 'update', collection: 'app.bsky.feed.post' }]), /needs the record's rkey/)
  assert.throws(() => parseWrites([{ action: 'create', collection: 'x.y.z', value: { $type: 'a.b.c' } }]), /\$type must be x\.y\.z/)
  assert.throws(() => parseWrites(Array.from({ length: 201 }, () => ({ action: 'delete', collection: 'x.y.z', rkey: 'a' }))), /at most 200/)
})

test('a bulk change snapshots every record in the log first, then writes in paced chunks', async () => {
  const start: Record<string, Record<string, unknown>> = {}
  for (let i = 0; i < 30; i++) start[`sh.tangled.repo.issue/k${i}`] = { title: `old ${i}` }
  const repo = fakeRepo(start)
  const log = memLog()
  let slept = 0
  const writes = parseWrites(Array.from({ length: 30 }, (_, i) => ({ action: 'update', collection: 'sh.tangled.repo.issue', rkey: `k${i}`, value: { title: `new ${i}` } })))
  const out = await applyWrites(env(repo.call, log, { sleep: async () => void slept++ }), writes)
  assert.equal(out.results.length, 30)
  assert.ok(log.order.slice(0, 30).every((o) => o.startsWith('planned:')))
  assert.ok(log.order.slice(30).every((o) => o.startsWith('applied:')))
  assert.deepEqual(repo.calls.filter((c) => c.nsid === 'com.atproto.repo.applyWrites').map((c) => c.n), [10, 10, 10])
  assert.equal(slept, 2)
  assert.ok(log.list().every((e) => (e.value.before?.value as { title: string }).title.startsWith('old')))
})

test('undo: a create is deleted, an update and a delete are put back; a run is undone newest first', async () => {
  const repo = fakeRepo({ 'app.bsky.actor.profile/self': { displayName: 'Old' }, 'sh.tangled.repo.issue/gone': { title: 'Keep me' } })
  const log = memLog()
  await applyWrites(env(repo.call, log), parseWrites([{ action: 'create', collection: 'sh.tangled.repo.issue', rkey: 'new', value: { title: 'New' } }]))
  await applyWrites(env(repo.call, log), parseWrites([{ action: 'update', collection: 'app.bsky.actor.profile', rkey: 'self', value: { displayName: 'Changed' } }]))
  await applyWrites(env(repo.call, log), parseWrites([{ action: 'delete', collection: 'sh.tangled.repo.issue', rkey: 'gone' }]))
  assert.deepEqual(log.list().map((c) => inverseOf(c.value).action), ['delete', 'update', 'create'])
  const changes = toUndo(log.list(), { run: 'run1' })
  assert.deepEqual(changes.map((c) => c.value.action), ['delete', 'update', 'create'])
  const out = await undoChanges(env(repo.call, log, { run: 'undo1', approval: 'owner' }), changes)
  assert.equal(out.results.length, 3)
  assert.equal(repo.records.has('sh.tangled.repo.issue/new'), false)
  assert.deepEqual(repo.records.get('app.bsky.actor.profile/self'), { displayName: 'Old', $type: 'app.bsky.actor.profile' })
  assert.deepEqual(repo.records.get('sh.tangled.repo.issue/gone'), { title: 'Keep me', $type: 'sh.tangled.repo.issue' })
  // Each original is marked undone by its undo, and undoing again is refused.
  const originals = log.list().filter((c) => c.value.run === 'run1')
  assert.ok(originals.every((c) => c.value.undoneBy && log.list().find((u) => u.rkey === c.value.undoneBy)?.value.undoes === c.rkey))
  assert.throws(() => toUndo(log.list(), { change: originals[0].rkey }), /already undone/)
  assert.throws(() => toUndo(log.list(), { run: 'run1' }), /no changes left/)
  // Undoing a create whose record is already gone counts as done.
  const log2 = memLog()
  await applyWrites(env(repo.call, log2), parseWrites([{ action: 'create', collection: 'x.y.z', rkey: 'a', value: { n: 1 } }]))
  repo.records.delete('x.y.z/a')
  const again = await undoChanges(env(repo.call, log2), toUndo(log2.list(), { run: 'run1' }))
  assert.equal(again.results.length, 1)
})

test('the approval card says what the batch does and shows each write, with a field diff for unknown kinds', () => {
  assert.equal(writesSentence([{ action: 'create', collection: 'app.bsky.graph.listitem' }]), 'add a list member on Bluesky')
  assert.equal(writesSentence(Array.from({ length: 14 }, () => ({ action: 'create' as const, collection: 'app.bsky.graph.listitem' }))), 'add 14 list members on Bluesky')
  assert.equal(writesSentence([{ action: 'create', collection: 'app.bsky.graph.list' }, { action: 'create', collection: 'app.bsky.graph.listitem' }]), 'make 2 changes on Bluesky')
  assert.equal(writesSentence([{ action: 'update', collection: 'app.bsky.actor.profile' }]), 'change the profile on Bluesky')
  assert.deepEqual(fieldDiff({ title: 'Old', body: 'same', [AGENT_MARKER]: {} }, { title: 'New', body: 'same', labels: ['x'] }), [
    { sign: '−', field: 'title', text: 'Old' },
    { sign: '+', field: 'title', text: 'New' },
    { sign: '+', field: 'labels', text: '["x"]' },
  ])
  const args = { summary: 'make 2 changes on Bluesky', count: 3, writes: [{ action: 'create', collection: 'app.bsky.graph.list', value: { name: 'atproto builders' } }, { action: 'update', collection: 'sh.tangled.repo.issue', rkey: 'i1', before: { title: 'Old' }, value: { title: 'New' } }] }
  const html = recordCardHtml({ who: 'me.test', tool: 'ai.languid.account.applyWrites', argumentsJson: JSON.stringify(args) }) ?? ''
  assert.match(html, /me\.test would like to make 2 changes on Bluesky/)
  assert.match(html, /List: atproto builders/)
  assert.match(html, /<span class="aw-field">title<\/span><span>Old<\/span>/)
  assert.match(html, /1 more/)
})

test('an app’s page: Write and Delete cells cycle and inherit faint, Bluesky leads to the label page, changes have Undo', () => {
  const apps = groupApps([
    { nsid: 'app.bsky.feed.post', name: 'Posts', count: 3 },
    { nsid: 'sh.tangled.repo.issue', name: 'Repo issue', count: 2 },
  ])
  const gates: AccountGates = { rules: { 'sh.tangled.*': { write: 'always' } } }
  const at = '2026-12-10T10:00:00.000Z'
  const ch = (rkey: string, v: Partial<AccountChange>): { rkey: string; value: AccountChange } => ({ rkey, value: { uri: 'at://did:plc:me/app.bsky.graph.listitem/a', action: 'create', approval: 'asked', status: 'applied', createdAt: at, ...v } })
  const changes = [ch('c3', { uri: 'at://did:plc:me/sh.tangled.repo.issue/x', action: 'update', run: 'r2' }), ch('c2', { run: 'r1' }), ch('c1', { run: 'r1' })]
  const page = (slug: string, title: string) => String(accountAppPage({ agent: 'scout', did: 'did:plc:me', apps, gates, changes, zone: 'UTC', slug, title }).body)
  const bsky = page('bluesky', 'Bluesky')
  const tangled = page('tangled', 'Tangled')
  // A gate pressed on an app's page comes back to that page.
  assert.match(tangled, /<form id="aa-gate" method="post" action="\/agents\/scout\/apps"><input type="hidden" name="action" value="gate"><input type="hidden" name="back" value="tangled"><\/form>/)
  // Bluesky while read only: Never, and pressing it asks for Always (the server sends it to the label page).
  assert.match(bsky, /<button class="aa-g inh" form="aa-gate" name="set" value="app\.bsky\.\*\|write\|always" aria-label="Write for Bluesky: Never \(inherited\)\. Change to Always">Never<\/button>/)
  // Tangled's Write is the owner's (ink), its Delete inherited (faint); the next press after Always is Ask.
  assert.match(tangled, /<button class="aa-g" form="aa-gate" name="set" value="sh\.tangled\.\*\|write\|ask"[^>]*>Always<\/button>/)
  assert.match(tangled, /value="sh\.tangled\.\*\|delete\|never" aria-label="Delete for Tangled: Ask \(inherited\)\. Change to Never">Ask<\/button>/)
  assert.match(tangled, /<b>All Tangled items<\/b>/)
  assert.match(tangled, /value="sh\.tangled\.repo\.issue\|write\|ask" aria-label="Write for Tangled Repo issue: Always \(inherited\)/)
  // Each page has only its own app's kinds and changes.
  assert.doesNotMatch(tangled, /app\.bsky\.feed\.post/)
  // Recent changes: a run of two is one row with Undo run; a single change has Undo; both come back to the page.
  assert.match(tangled, />Recent changes<\/h2>/)
  assert.match(tangled, /<span class="k-title">Changed a repo issue<\/span><span class="k-sub">Tangled · 10 Dec, 10:00<\/span>.*name="action" value="undo"><input type="hidden" name="back" value="tangled"><input type="hidden" name="change" value="c3"><button>Undo<\/button>/)
  assert.doesNotMatch(tangled, /list members/)
  assert.match(bsky, /<span class="k-title">Added 2 list members<\/span>.*name="action" value="undo-run"><input type="hidden" name="back" value="bluesky"><input type="hidden" name="run" value="r1"><button>Undo run<\/button>/)
  // The Apps page: a row per app to its page, with what it may write.
  const hubHtml = String(accountAppsPage({ agent: 'scout', did: 'did:plc:me', apps, gates, changes, zone: 'UTC' }).body)
  assert.match(hubHtml, /href="\/agents\/scout\/apps\/bluesky"/)
  assert.match(hubHtml, />Recent changes<\/h2>/)
  assert.match(changeRows([ch('u1', { undoneBy: 'u2' })], '/agents/scout'), /Undone/)
  assert.doesNotMatch(changeRows([ch('u1', { undoneBy: 'u2' })], '/agents/scout'), /<button>/)
  assert.match(changeRows([], '/agents/scout'), /<p class="k-empty">No changes yet<\/p>/)

  const label = String(blueskyLabelPage({ agent: 'scout', key: 'app.bsky.*', action: 'write', gate: 'always' }).body)
  assert.match(label, /<h2 class="aa-confirm">Label this account as automated\?<\/h2>/)
  assert.match(label, /<input type="hidden" name="action" value="label-bluesky"><input type="hidden" name="key" value="app\.bsky\.\*"><input type="hidden" name="act" value="write"><input type="hidden" name="gate" value="always">/)
  assert.match(label, /<a class="k-btn" href="\/agents\/scout\/apps">Cancel<\/a><button class="k-primary">Label and turn on<\/button>/)
  // No explaining on either page.
  assert.doesNotMatch(label.replace(/<style[\s\S]*?<\/style>/g, ''), /<p>(?!<a)/)
})

test('the Apps tab’s forms: a Bluesky write goes to the label page; confirming labels the profile, keeps its fields and sets the gate; Undo works', async () => {
  const { agentAppsRoutes } = await import('../src/routes/agent-apps.ts')
  const { Readable } = await import('node:stream')
  const repo = fakeRepo({ 'app.bsky.actor.profile/self': { $type: 'app.bsky.actor.profile', displayName: 'Me', description: 'Bio' } })
  const log = memLog()
  let gates: AccountGates | undefined
  const ctx = {
    reads: { agent: (n: string) => (n === 'scout' ? { name: 'scout', owner: 'did:plc:owner', agent: { did: self.did, handle: 'scout' } } : undefined) },
    signedInPage: () => ({ did: 'did:plc:owner', handle: 'owner.test' }),
    writePage: (_req: unknown, res: { page?: unknown }, p: unknown) => void (res.page = p),
    seeOther: (res: { location?: string }, location: string) => void (res.location = location),
    seeOtherWithNotice: (res: { location?: string; notice?: unknown }, _did: string, path: string, notice: unknown) => void Object.assign(res, { location: path, notice }),
    takeNotice: () => undefined,
    zoneOf: () => 'UTC',
    log: () => undefined,
    logins: { sameOrigin: () => true },
    readText: async (req: AsyncIterable<Buffer>) => {
      let s = ''
      for await (const c of req) s += c
      return s
    },
  }
  const [route] = agentAppsRoutes(ctx as never, {
    account: async () => ({ did: self.did, handle: self.handle, call: repo.call, gates: () => gates, setGates: async (g) => void (gates = g), log: () => log }),
    apps: async () => [],
  })
  const post = async (body: Record<string, string>) => {
    const req = Object.assign(Readable.from([new URLSearchParams(body).toString()]), { method: 'POST', headers: { origin: 'https://languid.test', 'content-type': 'application/x-www-form-urlencoded' } })
    const res: { location?: string; notice?: { text: string; error?: boolean }; page?: unknown } = {}
    await route.handle(new URL('https://languid.test/agents/scout/apps'), req as never, res as never, '1.1.1.1')
    return res
  }
  // Pressing Bluesky's Write: to the label page, nothing saved yet.
  const asked = await post({ action: 'gate', set: 'app.bsky.*|write|always' })
  assert.equal(asked.location, '/agents/scout/apps/bluesky-label?key=app.bsky.*&act=write&gate=always')
  assert.equal(gates, undefined)
  // Tangled saves straight away and comes back to the page it was pressed on.
  assert.equal((await post({ action: 'gate', set: 'sh.tangled.*|delete|never', back: 'tangled' })).location, '/agents/scout/apps/tangled')
  assert.deepEqual(gates, { rules: { 'sh.tangled.*': { delete: 'never' } } })
  // Confirming: the bot label on the profile, its other fields kept, logged; then Bluesky writes are on.
  const labelled = await post({ action: 'label-bluesky', key: 'app.bsky.*', act: 'write', gate: 'always' })
  assert.deepEqual(labelled.notice, { text: 'Labelled as automated' })
  assert.deepEqual(repo.records.get('app.bsky.actor.profile/self'), { $type: 'app.bsky.actor.profile', displayName: 'Me', description: 'Bio', labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val: 'bot' }] } })
  assert.equal((gates as AccountGates | undefined)?.blueskyLabeled, true)
  assert.equal(resolveGate(gates, 'app.bsky.feed.post', 'write').gate, 'always')
  assert.equal(resolveGate(gates, 'app.bsky.feed.post', 'delete').gate, 'ask')
  // The label is a change like any other: Undo puts the profile back.
  const [change] = log.list()
  assert.equal(change.value.approval, 'owner')
  assert.deepEqual((await post({ action: 'undo', change: change.rkey })).notice, { text: 'Undone' })
  assert.deepEqual(repo.records.get('app.bsky.actor.profile/self'), { $type: 'app.bsky.actor.profile', displayName: 'Me', description: 'Bio' })
  assert.equal((await post({ action: 'undo', change: change.rkey })).notice?.error, true)
  // Read can't be changed, and a made-up value is refused.
  assert.equal((await post({ action: 'gate', set: 'sh.tangled.*|read|never' })).notice?.error, true)
  assert.equal((await post({ action: 'gate', set: 'sh.tangled.*|write|sometimes' })).notice?.error, true)
})

test('kinds read right in sentences: registry names and NSID words, one and many', async () => {
  const { kindOne, kindPlural } = await import('../src/account-apps.ts')
  assert.deepEqual(['app.bsky.feed.post', 'app.bsky.graph.listitem', 'sh.tangled.repo.issue', 'com.whtwnd.blog.entry', 'app.bsky.actor.profile'].map(kindOne), ['a post', 'a list member', 'a repo issue', 'a blog entry', 'the profile'])
  assert.deepEqual(['app.bsky.feed.post', 'sh.tangled.repo.issue', 'com.whtwnd.blog.entry', 'app.bsky.feed.like'].map(kindPlural), ['posts', 'repo issues', 'blog entries', 'likes'])
  assert.equal(writesSentence(Array.from({ length: 3 }, () => ({ action: 'update' as const, collection: 'sh.tangled.repo.issue' }))), 'change 3 repo issues on Tangled')
})
