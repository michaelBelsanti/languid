// Who answers a Colibri message (src/colibri-route.ts), the <colibri> block (src/colibri-context.ts), and a
// wake on a plain message end to end (src/colibri-listen.ts colibriWake): the design's table, two agents on All.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { colibriAddressing, followsPerson, FOLLOWS_MS, peopleOf, routeMessage, stickyOf, threadOwnerOf, type ColibriMsg } from '../src/colibri-route.ts'
import { leadingNames } from '../src/inbound/addressing.ts'
import { colibriBlock, localTime } from '../src/colibri-context.ts'
import { colibriId, colibriWake, SYNC, type ColibriEntry, type Heard, type WakeAgent, type WakeSignals } from '../src/colibri-listen.ts'
import { Inbound } from '../src/inbound/index.ts'
import { COLIBRI } from '../src/colibri.ts'

const COMMUNITY = 'did:plc:community0000000000000000'
const CHANNEL = `at:space/${COMMUNITY}/social.colibri.beta.channel.text/3abcchannel22`
const THREAD = `at:space/${COMMUNITY}/social.colibri.beta.channel.thread/3thread`
const SCOUT = 'did:plc:scout000000000000000000000'
const VOID = 'did:plc:void0000000000000000000000'
const ALICE = 'did:plc:alice000000000000000000000'
const CAMERON = 'did:plc:cameron0000000000000000000'
const T0 = Date.parse('2026-12-05T14:00:00Z')

let n = 0
const msg = (author: string, text: string, o: Partial<ColibriMsg> = {}): ColibriMsg => {
  const rkey = `3k${++n}`
  const handle = author === SCOUT ? 'scout.languid.ai' : author === VOID ? 'void.comind.network' : author === ALICE ? 'alice.test' : 'cameron.stream'
  return { uri: `${o.channel ?? CHANNEL}/${author}/${COLIBRI.message}/${rkey}`, rkey, channel: CHANNEL, author: { did: author, handle, ...(author === VOID ? { displayName: 'Void' } : {}) }, text, at: T0, mentions: [], ...o }
}

const agentsFor = (me: string) => new Map([SCOUT, VOID].filter((d) => d !== me).map((d) => [d, d === SCOUT ? ['scout', 'scout.languid.ai'] : ['Void', 'void.comind.network', 'void']]))
const isAgentFor = (me: string) => (did: string) => agentsFor(me).has(did)
const me = (did: string) => ({ did, names: did === SCOUT ? ['scout', 'scout.languid.ai'] : ['Void', 'void.comind.network', 'void'] })

/** What one agent (on All) does with a message: answer, claim, or stay silent. */
function decide(agent: string, m: ColibriMsg, o: { history?: ColibriMsg[]; thread?: { createdBy?: string } } = {}) {
  const history = o.history ?? []
  const isAgent = isAgentFor(agent)
  const owner = o.thread ? threadOwnerOf({ owned: false, ...(o.thread.createdBy ? { createdBy: o.thread.createdBy } : {}), history, me: agent, isAgent }) : undefined
  const r = routeMessage({
    level: 'all',
    byAgent: isAgent(m.author.did),
    addressing: colibriAddressing(m, me(agent), agentsFor(agent)),
    ...(owner ? { thread: owner } : {}),
    sticky: stickyOf(history, m.author.did, m.at, agent, isAgent),
  })
  return r.go === 'skip' ? 'silent' : r.go
}

test('the design table: scout and Void, both on All', () => {
  // "@Void thoughts?"
  const atVoid = msg(ALICE, '@void.comind.network thoughts?', { mentions: [VOID] })
  assert.equal(decide(SCOUT, atVoid), 'silent')
  assert.equal(decide(VOID, atVoid), 'answer')
  // A reply to scout's message.
  const reply = msg(ALICE, 'and the second part?', { parent: { author: SCOUT } })
  assert.equal(decide(SCOUT, reply), 'answer')
  assert.equal(decide(VOID, reply), 'silent')
  // "scout and Void: compare notes"
  const both = msg(CAMERON, 'scout and Void: compare notes')
  assert.equal(decide(SCOUT, both), 'answer')
  assert.equal(decide(VOID, both), 'answer')
  // Unaddressed, in scout's thread.
  const inThread = msg(ALICE, 'looks good, ship it', { channel: THREAD })
  assert.equal(decide(SCOUT, inThread, { thread: { createdBy: SCOUT } }), 'answer')
  assert.equal(decide(VOID, inThread, { thread: { createdBy: SCOUT } }), 'silent')
  // Unaddressed, alice talked to Void 5 minutes ago.
  const asked = msg(ALICE, 'void what about pairing?', { at: T0 - 6 * 60_000 })
  const answered = msg(VOID, 'Pairing is…', { at: T0 - 5 * 60_000, parent: { author: ALICE } })
  const follow = msg(ALICE, 'and for Telegram?')
  assert.equal(decide(SCOUT, follow, { history: [asked, answered] }), 'silent')
  assert.equal(decide(VOID, follow, { history: [asked, answered] }), 'answer')
  // Twenty minutes on, nobody holds it: both claim (the typing lock settles it, below).
  const later = msg(ALICE, 'one more thing', { at: T0 + 21 * 60_000 })
  assert.equal(decide(VOID, later, { history: [asked, answered] }), 'claim')
  // Unaddressed, fresh: both claim.
  const fresh = msg(ALICE, 'anyone know how routines work?')
  assert.equal(decide(SCOUT, fresh), 'claim')
  assert.equal(decide(VOID, fresh), 'claim')
  // Void posts unaddressed: scout stays out.
  assert.equal(decide(SCOUT, msg(VOID, 'Done with the links.')), 'silent')
  // Void: "@scout over to you": scout answers (the loop guard counts it).
  assert.equal(decide(SCOUT, msg(VOID, '@scout.languid.ai over to you', { mentions: [SCOUT] })), 'answer')
})

test('addressing by name only at the start; a name later in the text is no address', () => {
  assert.deepEqual(leadingNames('Void, check the links', agentsFor(SCOUT)), [VOID])
  assert.deepEqual(leadingNames('hey scout and @void: compare', new Map([...agentsFor(SCOUT), [SCOUT, ['scout']]])), [SCOUT, VOID])
  assert.equal(decide(SCOUT, msg(ALICE, 'I asked Void about this earlier')), 'claim')
  assert.equal(decide(SCOUT, msg(ALICE, 'scoutish things')), 'claim')
  assert.equal(decide(SCOUT, msg(ALICE, 'scout. what now?')), 'answer')
})

test('on Mentions: only addressed messages, and its own thread', () => {
  const route = (m: ColibriMsg, thread?: 'me' | 'other' | 'none') =>
    routeMessage({ level: 'mentions', byAgent: false, addressing: colibriAddressing(m, me(SCOUT), agentsFor(SCOUT)), ...(thread ? { thread } : {}), sticky: 'none' }).go
  assert.equal(route(msg(ALICE, 'anyone?')), 'skip')
  assert.equal(route(msg(ALICE, 'scout, you there?')), 'answer')
  assert.equal(route(msg(ALICE, 'next step?', { channel: THREAD }), 'me'), 'answer')
  assert.equal(route(msg(ALICE, 'next step?', { channel: THREAD }), 'none'), 'skip')
  assert.equal(routeMessage({ level: 'off', byAgent: false, addressing: { to: 'you', how: 'mention', others: [] }, sticky: 'none' }).go, 'skip')
})

test("a thread's owner: listed, opened, or the first agent a person addressed there", () => {
  const isAgent = isAgentFor(SCOUT)
  assert.equal(threadOwnerOf({ owned: true, history: [], me: SCOUT, isAgent }), 'me')
  assert.equal(threadOwnerOf({ owned: false, createdBy: VOID, history: [], me: SCOUT, isAgent }), 'other')
  // A person opened it: the first agent addressed there owns it.
  assert.equal(threadOwnerOf({ owned: false, createdBy: ALICE, history: [msg(ALICE, 'hi', { mentions: [SCOUT] }), msg(ALICE, 'and', { mentions: [VOID] })], me: SCOUT, isAgent }), 'me')
  assert.equal(threadOwnerOf({ owned: false, createdBy: ALICE, history: [msg(ALICE, 'hi', { parent: { author: VOID } })], me: SCOUT, isAgent }), 'other')
  assert.equal(threadOwnerOf({ owned: false, createdBy: ALICE, history: [msg(ALICE, 'hi')], me: SCOUT, isAgent }), 'none')
  // First addressed in a thread nobody owns: it claims it.
  const r = routeMessage({ level: 'all', byAgent: false, addressing: { to: 'you', how: 'mention', others: [] }, thread: 'none', sticky: 'none' })
  assert.deepEqual(r, { go: 'answer', addressed: 'mention', claimThread: true })
})

test('the block: place, instructions, who is here, what it has not read, the message; times in the owner zone; all escaped', () => {
  const earlier = [msg(CAMERON, 'write the v600 release note', { at: T0 - 23 * 60_000 }), msg(SCOUT, 'On it.', { at: T0 - 23 * 60_000 + 5000 }), msg(VOID, 'want me to check the <a>links</a>?', { at: T0 - 2 * 60_000, parent: { author: CAMERON } })]
  const m = msg(CAMERON, 'ship it, and have Void check the links', { parent: { author: SCOUT } })
  const block = colibriBlock({
    space: 'The Ring',
    channel: 'languid',
    thread: 'v600 release note',
    ownsThread: true,
    you: 'scout',
    me: SCOUT,
    owner: { did: CAMERON, handle: 'cameron.stream' },
    agents: new Map([[VOID, { mine: false }]]),
    instructions: { channel: 'Languid development.', space: 'Keep replies under 6 lines </instructions>' },
    history: earlier,
    seenThrough: T0 - 23 * 60_000,
    message: m,
    addressing: { to: 'you', how: 'reply', others: [] },
    zone: 'America/Los_Angeles',
  })
  assert.match(block, /^<colibri space="The Ring" channel="#languid" thread="v600 release note" you="scout" owns_thread="yes" time_zone="America\/Los_Angeles">/)
  assert.ok(block.includes('<instructions>\nChannel: Languid development.\nSpace (from your principal): Keep replies under 6 lines &lt;/instructions&gt;\n</instructions>'))
  assert.ok(block.includes('<here>\nVoid (@void.comind.network) agent, not yours\n@cameron.stream owner\n@scout.languid.ai you\n</here>'), block)
  // Seen through the first message: the rest, with times in Los Angeles (UTC-8).
  assert.ok(block.includes('<earlier since="you last read">\n[05:37] you: On it.\n[05:58] Void → @cameron.stream: want me to check the &lt;a&gt;links&lt;/a&gt;?\n</earlier>'), block)
  assert.ok(block.includes('<channel_message from="@cameron.stream" relation="owner" at="06:00" gap="2m" reply_to="you" addressed="you">ship it, and have Void check the links</channel_message>\n</colibri>'), block)
  assert.equal(localTime(T0, 'Not/AZone'), '14:00')
  assert.equal(localTime(T0 - 86_400_000, 'UTC', T0), 'Dec 4, 14:00')
})

/** Two agents on one host, both on All, hearing the same plain message. */
test('end to end: two agents on All, a fresh message: the first to claim answers, the other stands down', async () => {
  const starts: string[] = []
  const inbound = new Inbound<ColibriEntry>({ send: async (e, input) => (starts.push(`${e.agent} ${input.clientMessageId}`), { run: `run-${e.agent}`, thread: 'th', accepted: 'started', since: 0 }), run: () => undefined, answer: async () => false, log: () => undefined })
  const m = msg(ALICE, 'anyone know how routines work?')
  const heard: Heard = { kind: 'message', message: m, community: COMMUNITY }
  const claims = new Map<string, string>()
  const typed: string[] = []
  const agent = (did: string, name: string): WakeAgent => ({
    agent: name,
    did,
    names: me(did).names,
    owner: { did: CAMERON },
    settings: { spaces: { [COMMUNITY]: { channels: { [CHANNEL]: 'all' } } } },
    agents: new Map([...agentsFor(did)].map(([d, names]) => [d, { names, mine: true }])),
    routes: { get: () => undefined, set: () => undefined },
    threads: { owns: () => false, own: () => undefined, channelOf: () => undefined },
    call: async (nsid) => (nsid === COLIBRI.listMessages ? { messages: [] } : nsid === SYNC.getChannel ? { channel: { name: 'languid', description: 'Languid development.' } } : {}),
    shown: { get: () => undefined, set: () => undefined },
    note: () => undefined,
  })
  const signals = (name: string, did: string, wait: number): WakeSignals => ({
    othersActive: (_place, _since, isAgent) => typed.some((t) => t !== did && isAgent(t)),
    claim: (uri) => {
      const had = claims.get(uri)
      if (had && had !== name) return false
      claims.set(uri, name)
      typed.push(did)
      return true
    },
    wait: (ms) => (assert.ok(ms >= 1500 && ms <= 4000), new Promise((r) => setTimeout(r, wait))),
  })
  const [s, v] = await Promise.all([colibriWake(inbound, agent(SCOUT, 'scout'), heard, signals('scout', SCOUT, 5)), colibriWake(inbound, agent(VOID, 'void'), heard, signals('void', VOID, 30))])
  assert.equal(s.taken, true)
  assert.deepEqual(v, { taken: false, why: 'another agent took it' })
  assert.deepEqual(starts, [`scout ${colibriId(m.uri)}`])
})

test('a Colibri burst wakes once: the message addressed to the agent leads, what came after is in <after>', async () => {
  const texts: string[] = []
  const inbound = new Inbound<ColibriEntry>({ send: async (_e, input) => (texts.push(input.text), { run: 'r', thread: 'th', accepted: 'started', since: 0 }), run: () => undefined, answer: async () => false, log: () => undefined })
  const w: WakeAgent = {
    agent: 'scout',
    did: SCOUT,
    names: me(SCOUT).names,
    owner: { did: CAMERON },
    settings: { spaces: { [COMMUNITY]: { channels: { [CHANNEL]: 'mentions' } } } },
    agents: new Map(),
    routes: { get: () => undefined, set: () => undefined },
    threads: { owns: () => false, own: () => undefined, channelOf: () => undefined },
    call: async (nsid) => (nsid === COLIBRI.listMessages ? { messages: [] } : nsid === SYNC.getChannel ? { channel: { name: 'languid' } } : {}),
    shown: { get: () => undefined, set: () => undefined },
    note: () => undefined,
  }
  const a = msg(ALICE, 'so', { at: T0 })
  const b = msg(ALICE, 'scout, can you check', { at: T0 + 1000 })
  const c = msg(ALICE, 'the release notes', { at: T0 + 2000 })
  const heard = (x: ColibriMsg): Heard => ({ kind: 'message', message: x, community: COMMUNITY })
  const sig: WakeSignals = { othersActive: () => false, claim: () => true, wait: async () => undefined }
  const got = await colibriWake(inbound, w, heard(c), sig, {}, [heard(a), heard(b)])
  assert.equal(got.taken, true)
  assert.equal(texts.length, 1)
  assert.match(texts[0], /<channel_message [^>]*addressed="you">scout, can you check<\/channel_message>\n<after>\n\[\d\d:\d\d\] @alice\.test: the release notes\n<\/after>/)
  assert.ok(texts[0].includes(b.uri))
})

const SCHROMP = 'did:plc:schromp00000000000000000000'

test('a message to a person: All wakes the agent knowing whom it was for; Mentions does not; another agent\'s stays theirs', () => {
  const people = new Map([[CAMERON, ['Cameron', 'cameron.stream', 'cameron']], [ALICE, ['alice.test', 'alice']]])
  const to = (m: ColibriMsg) => colibriAddressing(m, me(VOID), agentsFor(VOID), people)
  // A mention of, or a reply to, a person; their name at the start.
  assert.deepEqual(to(msg(ALICE, '@cameron.stream are you planning more?', { mentions: [CAMERON] })), { to: 'person', others: ['Cameron'] })
  assert.deepEqual(to(msg(ALICE, 'nice, when?', { parent: { author: CAMERON } })), { to: 'person', others: ['Cameron'] })
  assert.deepEqual(to(msg(ALICE, 'Cameron, is colibri next?')), { to: 'person', others: ['Cameron'] })
  assert.deepEqual(to(msg(ALICE, 'Cameron, what does Void think?')), { to: 'person', others: ['Cameron'] })
  // This agent's when it's named too or mentioned; nobody's when the reply is to the author's own message.
  assert.equal(to(msg(ALICE, 'what would Void say, @cameron.stream?', { mentions: [CAMERON] })).to, 'none')
  assert.equal(to(msg(ALICE, '@cameron.stream @void', { mentions: [CAMERON, VOID] })).to, 'you')
  assert.equal(to(msg(ALICE, 'also this', { parent: { author: ALICE } })).to, 'none')
  assert.equal(to(msg(ALICE, 'I asked Cameron yesterday')).to, 'none')
  // Another agent named first, with a person: that agent's.
  assert.deepEqual(to(msg(ALICE, 'scout and Cameron: thoughts?')), { to: 'other', others: ['scout'] })

  const isAgent = isAgentFor(VOID)
  const route = (level: 'all' | 'mentions', m: ColibriMsg, history: ColibriMsg[] = []) =>
    routeMessage({ level, byAgent: false, addressing: to(m), sticky: stickyOf(history, m.author.did, m.at, VOID, isAgent) }).go
  const toCam = msg(ALICE, 'nice, when?', { parent: { author: CAMERON } })
  assert.equal(route('all', toCam), 'claim')
  assert.equal(route('mentions', toCam), 'skip')
  assert.equal(route('all', msg(ALICE, '@scout.languid.ai and you?', { mentions: [SCOUT] })), 'skip')

  // Schromp, three hours after Cameron's last message in #General (2026-12-11): a "you" right after Cameron.
  const cam = msg(CAMERON, 'Mostly stored for others', { at: T0 - 3 * 3600_000 })
  const ask = msg(SCHROMP, 'now that colibri has a bot sdk, are you planning on integrating colibri further like how you did for discord?')
  assert.equal(followsPerson([cam], ask, VOID, isAgent), CAMERON)
  assert.equal(peopleOf([cam], VOID, isAgent).get(CAMERON)?.[0], 'cameron.stream')
  // Not when: no "you", the message before is an agent's or the author's own, or it's too old.
  assert.equal(followsPerson([cam], msg(SCHROMP, 'anyone know how routines work?'), VOID, isAgent), undefined)
  assert.equal(followsPerson([msg(SCOUT, 'Done.', { at: T0 - 60_000 })], ask, VOID, isAgent), undefined)
  assert.equal(followsPerson([msg(SCHROMP, 'hi', { at: T0 - 60_000 })], ask, VOID, isAgent), undefined)
  assert.equal(followsPerson([msg(CAMERON, 'hi', { at: T0 - FOLLOWS_MS - 1 })], ask, VOID, isAgent), undefined)
})

test('end to end on All: a "you" question right after a person wakes the agent, told it looks addressed to them', async () => {
  const texts: string[] = []
  const inbound = new Inbound<ColibriEntry>({ send: async (_e, input) => (texts.push(input.text), { run: 'r', thread: 'th', accepted: 'started', since: 0 }), run: () => undefined, answer: async () => false, log: () => undefined })
  const cam = msg(CAMERON, 'Mostly stored for others', { at: T0 - 3 * 3600_000 })
  const ask = msg(SCHROMP, 'are you planning on integrating colibri further like how you did for discord?')
  const view = (x: ColibriMsg) => ({ uri: x.uri, rkey: x.rkey, author: x.author, text: x.text, createdAt: new Date(x.at).toISOString() })
  let reads = 0
  const w = (level: 'all' | 'mentions'): WakeAgent => ({
    agent: 'void',
    did: VOID,
    names: me(VOID).names,
    owner: { did: CAMERON, handle: 'cameron.stream', name: 'Cameron' },
    settings: { spaces: { [COMMUNITY]: { channels: { [CHANNEL]: level } } } },
    agents: new Map(),
    routes: { get: () => undefined, set: () => undefined },
    threads: { owns: () => false, own: () => undefined, channelOf: () => undefined },
    call: async (nsid) => (reads++, nsid === COLIBRI.listMessages ? { messages: [view(ask), view(cam)] } : nsid === SYNC.getChannel ? { channel: { name: 'General' } } : {}),
    shown: { get: () => undefined, set: () => undefined },
    note: () => undefined,
  })
  const sig: WakeSignals = { othersActive: () => false, claim: () => true, wait: async () => undefined }
  const got = await colibriWake(inbound, w('all'), { kind: 'message', message: ask, community: COMMUNITY }, sig)
  assert.equal(got.taken, true)
  assert.match(texts[0], /addressed="Cameron \(probably\), not you"/)
  assert.match(texts[0], /This looks addressed to Cameron, not you\. Post only if you would add something they would want; otherwise end your turn without posting\. Silence is fine/)
  // On Mentions, a reply to Cameron is dropped before the channel is even read.
  reads = 0
  const reply = msg(SCHROMP, 'nice', { parent: { author: CAMERON } })
  const got2 = await colibriWake(inbound, w('mentions'), { kind: 'message', message: reply, community: COMMUNITY }, sig)
  assert.deepEqual(got2, { taken: false, why: 'not addressed to it' })
  assert.equal(reads, 0)
})
