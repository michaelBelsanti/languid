import assert from 'node:assert/strict'
import test from 'node:test'
import { HOME_SIGN_IN_AGAIN, homeLog, homeMain, machineHref, nextSetupStep, osOf, ownerName, partOfDay, setupSteps, threadWhen, type HomeView } from '../src/home-page.ts'
import { parseSuggestions, settle, staticSuggestions, writeSuggestions } from '../src/home-suggest.ts'
import { suggestedMachine } from '../src/machines.ts'
import { RISK_TITLE } from '../src/computer-risk.ts'
import { esc } from '../src/web.ts'
import { displayNameOf } from '../src/state.ts'
import { OLD_SELF_PERSONA, personaMemory } from '../src/records.ts'

const view = (over: Partial<HomeView> = {}): HomeView => ({
  os: 'mac',
  install: { sh: 'curl -fsSL https://languid.ai/install | sh', ps1: 'irm https://languid.ai/install.ps1 | iex' },
  mcpUrl: 'https://languid.ai/mcp',
  computers: [],
  tools: { mcp: false, discord: false, telegram: false, models: [] },
 
  waiting: 0,
  greeting: 'Evening, Cameron',
  suggestions: staticSuggestions({ name: 'Scout', latest: { rkey: '3abc', name: 'Billing page screenshot', ago: '9m ago' } }),
  picker: { model: 'languid/inkling', models: [{ provider: 'languid', id: 'inkling', name: 'Inkling 2 Small' }] },
  setupHidden: false,
  now: Date.parse('2026-11-20T12:00:00Z'),
  ...over,
})
const opts = { agent: 'scout', name: 'Scout' }

test('Home greets the owner by the time of day, over one big box for the agent the rail shows', () => {
  const html = homeMain(view(), opts)
  assert.match(html, /<div class="greet"><h1 data-greet>Evening, Cameron<\/h1><\/div><form class="ask" method="post" action="\/home" data-base="\/agents\/scout" data-approval="ask">/)
  // The chat's composer: images above, then one row of +, the text and Send; + opens Add image and the model.
  assert.match(html, /<input type="hidden" name="agent" value="scout"><div class="ask-wrap"><div class="tray" id="tray" hidden><\/div><div class="ask-box"><button type="button" class="plus" id="plus" aria-haspopup="menu"[^]*?<\/button><input type="file" id="attach-file"[^>]*><textarea name="text" rows="1" aria-label="Message" placeholder="What should Scout work on\?" required/)
  assert.match(html, /<button class="go">Send<\/button><\/div><div class="menu plus-menu" id="plus-menu" role="menu" aria-label="Add and choose" hidden><button type="button" role="menuitem" class="row" id="attach"[^]*?<b>Add image<\/b><\/button><hr><button type="button" role="menuitem" class="row" id="model" aria-haspopup="listbox"[^>]*title="Scout’s model for new threads">[^]*?<b>Model<\/b><span>Inkling 2 Small<\/span>/)
  // With no model to pick, + adds an image itself.
  assert.match(homeMain(view({ picker: undefined }), opts), /<div class="ask-box"><button type="button" class="plus" id="attach"/)
  // The menu is the chat's own, from the same list: tuned models for this agent, connected plans, Languid's picks, reasoning.
  const picked = homeMain(view({
    picker: {
      model: 'languid/inkling',
      reasoning: 'high',
      houseModels: ['languid/inkling'],
      models: [
        { provider: 'languid', id: 'inkling', name: 'Inkling 2 Small', levels: ['off', 'low', 'high'] },
        { provider: 'xai', id: 'grok-4.7', name: 'Grok 4.7', connection: 'grok' },
        { provider: 'custom-abc', id: 'void-neutral-v0:150', name: 'void-neutral-v0 · step 150', connection: 'tuned' },
      ],
    },
  }), opts)
  assert.match(picked, /<div class="menu" id="model-menu" role="listbox" aria-label="Model" hidden>/)
  assert.match(picked, /aria-label="Picked by Languid"[^]*?data-value="languid\/inkling"[^]*?aria-label="Grok plan"[^]*?data-value="xai\/grok-4.7"[^]*?aria-label="Tuned models"[^]*?data-value="custom-abc\/void-neutral-v0:150"/)
  assert.match(picked, /class="level" data-level="high" aria-pressed="true">/)
  assert.match(picked, /<span class="pill-note">High<\/span>/)
  assert.doesNotMatch(homeMain(view({ picker: undefined }), opts), /id="model"/)
  // No approval cards, no Continue block, no section labels.
  assert.doesNotMatch(html, /class="approval"|class="last"|Start something new|class="hd"/)
  assert.doesNotMatch(html, /things? needs? you/)
  assert.match(homeMain(view({ waiting: 1 }), opts), /<p class="needs"><svg class="asking" viewBox="0 0 24 24"[^]*?<\/svg><span>1 approval waiting<\/span><a class="open-inbox" href="\/inbox">Open Inbox<\/a><\/p>/)
  assert.match(homeMain(view({ waiting: 4 }), opts), />4 approvals waiting<\/span><a class="open-inbox" href="\/inbox">Open Inbox<\/a>/)
  assert.match(homeMain(view(), { ...opts, draft: 'Draft the <post>' }), /autofocus>Draft the &#60;post&#62;<\/textarea>/)
})

test('three suggestions: Pick up opens its thread, one a routine that opens New routine filled in, the other fills the box', () => {
  const html = homeMain(view(), opts)
  const rows = [...html.matchAll(/<li><a href="([^"]+)"[^>]*>/g)].map((m) => m[1])
  assert.equal(rows.length, 3)
  // Picking up the latest thread opens it: a plain link, nothing for the script to fill the box with.
  assert.equal(rows[0], '/agents/scout?thread=3abc')
  assert.match(html, /<li><a href="\/agents\/scout\?thread=3abc"><svg[^]*?<span class="t">Pick up “Billing page screenshot”<small>From 9m ago<\/small><\/span><\/a><\/li>/)
  assert.doesNotMatch(html, /data-draft="Pick up/)
  // Other ideas still fill the box.
  const [, , other] = staticSuggestions({ name: 'Scout', goal: 'home', latest: { rkey: '3abc', name: 'Billing', ago: '9m ago' } })
  assert.match(homeMain(view({ suggestions: [other] }), opts), /href="\/\?draft=Help\+me\+plan\+this\+week" data-draft="Help me plan this week"/)
  assert.match(rows[1], /^\/agents\/scout\/routines\?start=suggested&#38;name=Overnight\+report&#38;goal=[^"]+&#38;every=day&#38;hour=8#new$/)
  assert.match(html, /Set up as a routine<\/small>/)
  assert.equal(machineHref('scout', { name: 'Digest', goal: 'Sum up.', every: 'week', hour: 9, weekday: 1 }), '/agents/scout/routines?start=suggested&name=Digest&goal=Sum+up.&every=week&hour=9&weekday=1#new')
})

test('the time of day and the name come from the owner', () => {
  const at = (h: number) => Date.parse(`2026-11-20T${String(h).padStart(2, '0')}:30:00Z`)
  assert.equal(partOfDay(at(8), 'UTC'), 'Morning')
  assert.equal(partOfDay(at(13), 'UTC'), 'Afternoon')
  assert.equal(partOfDay(at(20), 'UTC'), 'Evening')
  assert.equal(partOfDay(at(2), 'UTC'), 'Evening')
  // 15:30 UTC is 07:30 in Los Angeles.
  assert.equal(partOfDay(at(15), 'America/Los_Angeles'), 'Morning')
  // Cameron's bug: 17:00 UTC is 09:00 in Los Angeles, which is morning there.
  assert.equal(partOfDay(Date.parse('2026-11-24T17:00:00Z'), 'America/Los_Angeles'), 'Morning')
  assert.equal(partOfDay(at(15), 'Not/AZone'), 'Afternoon')
  assert.equal(ownerName('cameron.languid.ai'), 'Cameron')
})

test('the OS comes from the browser, for the install command shown first', () => {
  assert.equal(osOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'), 'mac')
  assert.equal(osOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows')
  assert.equal(osOf('Mozilla/5.0 (X11; Linux x86_64)'), 'linux')
  assert.equal(osOf('Mozilla/5.0 (Linux; Android 14)'), 'mac')
})

test('setup is one line at the foot naming each step with its check, opening into the steps, a computer first', () => {
  const html = homeMain(view({ os: 'windows' }), opts)
  assert.match(html, /<details class="setup"><summary aria-label="Set up Languid"><span class="lbl">Setup <span class="of">0 of 2<\/span><\/span><span class="ss"><span class="s next"><span class="ck"><\/span>Connect this computer<\/span><span class="s"><span class="ck"><\/span>Connect your tools<\/span><\/span><span class="chev">Show<\/span><\/summary>/)
  assert.ok(html.indexOf('class="sugg"') < html.indexOf('class="setup"'))
  assert.match(html, /<details class="step" open><summary><span class="ck"><\/span><span class="t">Connect this computer/)
  assert.match(html, /id="os-windows" checked/)
  const risk = html.indexOf(esc(RISK_TITLE))
  assert.ok(risk > html.indexOf('<span class="t">Connect this computer') && risk < html.indexOf('<span class="t">Connect your tools'))
  assert.ok(html.includes('claude mcp add --transport http languid https://languid.ai/mcp'))
  assert.match(homeMain(view(), { ...opts, showSetup: true }), /<details class="setup" open>/)
  const done = homeMain(view({ computers: [{ name: 'clipper', online: true }], tools: { mcp: true, discord: false, telegram: false, models: [] } }), opts)
  assert.doesNotMatch(done, /class="setup"/)
  assert.doesNotMatch(homeMain(view({ setupHidden: true }), opts), /class="setup"/)
  assert.match(homeMain(view({ computers: [{ name: 'c', online: true }] }), opts), /1 of 2<\/span><\/span><span class="ss"><span class="s done"><span class="ck"><svg[^]*?<\/svg><\/span>Connect this computer<\/span><span class="s next"><span class="ck"><\/span>Connect your tools<\/span>/)
})

test('suggestions that talk about the owner instead of as them are dropped, so Home falls back to static ones', () => {
  const raw = '[{"text":"Add the alphaXiv MCP server and test it","sub":"From your threads"},{"text":"Every morning, scan the timeline","machine":{"name":"Timeline scan","goal":"Scan your owner\'s Bluesky timeline.","every":"day","hour":8}},{"text":"Summarize your owner\'s week"}]'
  const got = parseSuggestions(raw)!
  assert.deepEqual(got.map((s) => s.text), ['Add the alphaXiv MCP server and test it'])
})

test('suggestions: the model writes three with one Machine; static ones fill in; malformed answers are dropped', () => {
  const raw = 'Sure!\n[{"text":"Draft the launch post for Dec 12","sub":"From your plans"},{"text":"Every Monday at 9, sum up last week","machine":{"name":"Weekly digest","goal":"Sum up what changed last week.","every":"week","hour":9,"weekday":1}},{"text":"Finish the account plan","sub":"From 2 hours ago"},{"nope":1}]'
  const got = parseSuggestions(raw)!
  assert.equal(got.length, 3)
  assert.deepEqual(got[1].machine, { name: 'Weekly digest', goal: 'Sum up what changed last week.', every: 'week', hour: 9, weekday: 1 })
  assert.equal(got[1].sub, 'Set up as a routine')
  assert.equal(parseSuggestions('no json here'), undefined)
  assert.equal(parseSuggestions('[{"text": 3}]'), undefined)
  const fallback = staticSuggestions({ name: 'Scout' })
  assert.equal(fallback.length, 3)
  assert.equal(fallback.filter((s) => s.machine).length, 1)
  // Exactly one Machine, in the middle, whatever the model wrote.
  const settled = settle(got, fallback)
  assert.deepEqual(settled.map((s) => !!s.machine), [false, true, false])
  assert.equal(settled[1].machine!.name, 'Weekly digest')
  const noMachine = settle([{ text: 'A', sub: '' }, { text: 'B', sub: '' }, { text: 'C', sub: '' }], fallback)
  assert.deepEqual(noMachine.map((s) => s.text), ['A', 'Every morning, tell me what you did overnight', 'B'])
  assert.deepEqual(settle(undefined, fallback), [fallback[0], fallback[1], fallback[2]])
  assert.match(staticSuggestions({ name: 'Scout', latest: { rkey: '3abc', name: 'Billing', ago: '9m ago' } })[0].text, /^Pick up “Billing”$/)
})

test('a suggested Machine fills New Machine: its goal, and a schedule at the hour in the owner’s zone', () => {
  const now = Date.parse('2026-11-20T12:10:00Z')
  const daily = suggestedMachine({ name: 'Morning note', goal: 'Write a note.', every: 'day', hour: '8' }, 'America/Los_Angeles', now)
  assert.equal(daily.name, 'Morning note')
  assert.equal(daily.goal, 'Write a note.')
  // 08:00 in Los Angeles on Nov 21 is 16:00 UTC.
  assert.deepEqual(daily.trigger, { type: 'schedule', startsAt: '2026-11-20T16:00:00.000Z', intervalSeconds: 86_400 })
  const weekly = suggestedMachine({ name: 'Digest', goal: 'Sum up.', every: 'week', hour: '9', weekday: '1' }, 'UTC', now)
  assert.deepEqual(weekly.trigger, { type: 'schedule', startsAt: '2026-11-23T09:00:00.000Z', intervalSeconds: 604_800 })
  assert.equal((suggestedMachine({ name: '', goal: 'x', every: 'hour' }, 'UTC', now).trigger as any).intervalSeconds, 3600)
})

test('suggestions come from one call to the house model, from memory and thread titles; no data or no credit, none', async () => {
  const calls: any[] = []
  const models = (answer: string | Error, auth = true): any => ({
    getModel: (provider: string, id: string) => ({ provider, id }),
    getAuth: async () => (auth ? { source: 'test' } : undefined),
    streamSimple: (_m: any, context: any) => {
      calls.push(context.messages[0].content)
      if (answer instanceof Error) throw answer
      return { result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text: answer }] }) }
    },
  })
  const answer = '[{"text":"Draft the post","sub":"From your plans"},{"text":"Every day at 8, a note","machine":{"name":"Note","goal":"Write a note.","every":"day","hour":8}},{"text":"Finish the plan","sub":"From yesterday"}]'
  const got = await writeSuggestions(models(answer), { agent: 'Scout', memory: 'cameron: launch Dec 12', titles: ['Launch plan'] })
  assert.equal(got?.length, 3)
  assert.match(calls[0], /launch Dec 12[^]*- Launch plan/)
  assert.equal(await writeSuggestions(models(answer), { agent: 'Scout', memory: '', titles: [] }), undefined)
  assert.equal(await writeSuggestions(models(answer, false), { agent: 'Scout', memory: 'x', titles: [] }), undefined)
  assert.equal(await writeSuggestions(models(new Error('out of credit')), { agent: 'Scout', memory: 'x', titles: [] }), undefined)
})

test("the owner's own account goes unnamed on Home: never the key made from its handle (2026-12-09)", () => {
  const html = homeMain(view({ suggestions: staticSuggestions({ name: '' }) }), { agent: 'cameron-stream', name: '' })
  assert.match(html, /placeholder="What should we work on\?"/)
  assert.doesNotMatch(html, /cameron-stream work on|What should  work on|Tell  what/)
  assert.match(html, /A good first question</)
  // Everywhere else an agent on an account the owner already had goes by its handle until it gets a display name.
  const self = { name: 'cameron-stream', self: true as const, agent: { handle: 'cameron.stream' } }
  assert.equal(displayNameOf(self), 'cameron.stream')
  assert.equal(displayNameOf({ ...self, displayName: 'Marsh' }), 'Marsh')
  assert.equal(displayNameOf({ name: 'scout', agent: { handle: 'scout.languid.ai' } }), 'scout')
  assert.doesNotMatch(personaMemory('cameron-stream', true), /cameron-stream/)
  assert.match("I'm cameron-stream, my owner's agent. I run on their own account, so anything I post or write to its public repo appears as them.", OLD_SELF_PERSONA)
})

test('the log: what the agent did today and on the day before, one line per thread, runs going on first', () => {
  const now = Date.parse('2026-12-10T22:00:00Z')
  const titles: Record<string, string> = { a: 'Summarize feedback', b: 'Unexpected things you can ask', c: 'Fly bill', d: 'Old thread', r: 'run 2026-12-10T07:00' }
  const log = homeLog(
    [
      { thread: 'b', kind: 'chat', via: 'web', status: 'done', startedAt: '2026-12-10T21:40:00Z' },
      { thread: 'b', kind: 'chat', via: 'web', status: 'done', startedAt: '2026-12-10T20:00:00Z' },
      { thread: 'a', kind: 'chat', via: 'discord', status: 'done', startedAt: '2026-12-10T19:00:00Z' },
      { thread: 'r', kind: 'machine', machine: 'm1', status: 'error', startedAt: '2026-12-10T07:00:00Z' },
      { thread: 'c', kind: 'chat', via: 'telegram', status: 'done', startedAt: '2026-12-08T18:00:00Z' },
      { thread: 'd', kind: 'chat', via: 'web', status: 'done', startedAt: '2026-12-07T18:00:00Z' },
      { thread: 'x', kind: 'helper', status: 'done', startedAt: '2026-12-10T18:00:00Z' },
    ],
    { agent: 'scout', active: ['a'], title: (t) => (titles[t]?.startsWith('run ') ? undefined : titles[t]), routine: (k) => (k === 'm1' ? 'Overnight report' : undefined), zone: 'UTC', now },
  )
  assert.deepEqual(log.days.map((d) => d.label), ['Today', 'Tuesday'])
  assert.deepEqual(log.days[0].entries.map((e) => [e.time, e.title, e.where, e.state]), [
    ['Now', 'Summarize feedback', 'Discord', 'running'],
    ['9:40 PM', 'Unexpected things you can ask', 'Languid', 'done'],
    ['7:00 AM', 'Overnight report', 'Routine', 'failed'],
  ])
  assert.equal(log.days[0].entries[0].href, '/agents/scout?thread=a')
  assert.deepEqual(log.days[1].entries.map((e) => e.title), ['Fly bill'])
  assert.equal(log.today, 3)
  assert.equal(log.running, 1)
  // In the owner's zone: 7:00 UTC is still the day before in Los Angeles.
  const la = homeLog([{ thread: 'b', kind: 'chat', status: 'done', startedAt: '2026-12-10T07:00:00Z' }], { agent: 'scout', active: [], title: (t) => titles[t], routine: () => undefined, zone: 'America/Los_Angeles', now })
  assert.deepEqual(la.days.map((d) => [d.label, d.entries[0].time]), [['Yesterday', '11:00 PM']])
  assert.deepEqual(homeLog([], { agent: 'scout', active: [], title: () => 'x', routine: () => undefined, zone: 'UTC', now }).days, [])
})

test('with a log, Home reads down: the greeting and its facts, the box, what needs you with Allow and Deny, then the log', () => {
  const log = homeLog([{ thread: 'b', kind: 'chat', via: 'web', status: 'done', startedAt: '2026-11-20T11:00:00Z' }], { agent: 'scout', active: [], title: () => 'Fly bill', routine: () => undefined, zone: 'UTC', now: Date.parse('2026-11-20T12:00:00Z') })
  const html = homeMain(view({
    log,
    waiting: 2,
    needs: [
      { uris: ['at://x/req/1', 'at://x/req/2'], agent: 'scout', title: 'Push the docs fix', sub: 'Scout · Docs', href: '/agents/scout?thread=d', simple: true },
      { uris: ['at://x/req/3'], agent: 'scout', title: 'A change to Scout’s instructions', sub: 'Scout · Evals', href: '/agents/scout?thread=e', simple: false },
    ],
  }), opts)
  assert.match(html, /<div class="home lived">/)
  assert.match(html, /<p class="facts"><span><svg class="asking"[^]*?2 approval requests<\/span><span>1 thread today<\/span><\/p><form class="ask"/)
  assert.match(html, /<h2><span>Approvals<\/span><a href="\/inbox">Inbox<\/a><\/h2>/)
  assert.match(html, /<form method="post" action="\/inbox"><input type="hidden" name="request" value="at:\/\/x\/req\/1"><input type="hidden" name="request" value="at:\/\/x\/req\/2"><input type="hidden" name="agent" value="scout"><input type="hidden" name="action" value="deny"><input type="hidden" name="back" value="\/"><button class="no">Deny<\/button><\/form><form[^]*?value="allow"[^]*?<button class="yes">Allow<\/button>/)
  assert.match(html, /A change to Scout’s instructions[^]*?<a class="yes" href="\/inbox">Open<\/a>/)
  assert.match(html, /<h2><span>Today<\/span><a href="\/agents\/scout\/activity">All activity<\/a><\/h2><ul><li><a class="row" href="\/agents\/scout\?thread=b"><time class="time" datetime="2026-11-20T11:00:00Z">11:00 AM<\/time><span class="g"><\/span><span class="t"><b>Fly bill<\/b><small>Languid<\/small>/)
  // No shell on any row: a done row has no mark; a running one gets a small dot, one that needs you the Inbox icon.
  assert.doesNotMatch(html, /class="shell/)
  // The log replaces the suggestions and the one-line approvals note.
  assert.doesNotMatch(html, /class="sugg"|class="needs"/)
  // A new agent with nothing done yet keeps the centered page and its suggestions.
  assert.doesNotMatch(homeMain(view(), opts), /home lived|class="facts"/)
})

test('setup has one next step, shared by Home and the Settings sub-nav: none once a computer and a tool are connected, with no routine needed', () => {
  const none = { mcp: false, discord: false, telegram: false, models: [] as string[] }
  const pc = [{ name: 'mac', online: true }]
  assert.equal(nextSetupStep(setupSteps({ computers: [], tools: none })), 'computer')
  assert.equal(nextSetupStep(setupSteps({ computers: [], tools: none }), true), 'tools')
  assert.equal(nextSetupStep(setupSteps({ computers: pc, tools: none })), 'tools')
  assert.equal(nextSetupStep(setupSteps({ computers: [], tools: { ...none, mcp: true } }), true), 'computer')
  assert.equal(nextSetupStep(setupSteps({ computers: pc, tools: { ...none, mcp: true } })), undefined)
})

test("thread lists group by the last message's day in the app's zone: Today, Yesterday, This week, Earlier", () => {
  // 2026-12-14 09:00 in Los Angeles is 17:00 UTC.
  const now = Date.parse('2026-12-14T17:00:00Z')
  const la = 'America/Los_Angeles'
  assert.equal(threadWhen('2026-12-14T08:30:00Z', now, la), 'Today', 'just past midnight there')
  assert.equal(threadWhen('2026-12-14T07:30:00Z', now, la), 'Yesterday', 'still the 13th there')
  assert.equal(threadWhen('2026-12-14T07:30:00Z', now, 'UTC'), 'Today', 'the same moment is the 14th in UTC')
  assert.equal(threadWhen('2026-12-10T12:00:00Z', now, la), 'This week')
  assert.equal(threadWhen('2026-12-01T12:00:00Z', now, la), 'Earlier')
  assert.equal(threadWhen('not a date', now, la), 'Earlier')
  assert.equal(threadWhen('2026-12-14T08:30:00Z', now, 'Not/AZone'), 'Today', 'an unknown zone counts as UTC')
})

test('A lapsed sign-in on Home says so in plain words and offers Sign in as that account', () => {
  const html = homeMain(view(), { ...opts, sendError: HOME_SIGN_IN_AGAIN, handle: 'cameron.example.com' })
  assert.match(html, /<form class="signin-again" method="post" action="\/oauth\/web\/start"><input type="hidden" name="handle" value="cameron.example.com">/)
  assert.doesNotMatch(html, /languid login|atproto account/)
  // Any other send error has no button.
  assert.doesNotMatch(homeMain(view(), { ...opts, sendError: 'Write a message first.', handle: 'cameron.example.com' }), /<form class="signin-again"/)
})

test('the log marks state quietly: a dot while running, the Inbox icon when it needs you, an X when it failed, nothing when done', () => {
  const now = Date.parse('2026-11-20T12:00:00Z')
  const runs = [
    { thread: 'a', kind: 'chat', via: 'web', status: 'done', startedAt: '2026-11-20T08:00:00Z' },
    { thread: 'w', kind: 'chat', via: 'web', status: 'waiting', startedAt: '2026-11-20T09:00:00Z' },
    { thread: 'f', kind: 'chat', via: 'web', status: 'error', startedAt: '2026-11-20T10:00:00Z' },
  ]
  const log = homeLog(runs, { agent: 'scout', active: ['r'], title: (t) => t, routine: () => undefined, zone: 'UTC', now })
  const html = homeMain(view({ log }), opts)
  const marks = [...html.matchAll(/<span class="g">(.*?)<\/span><span class="t"><b>(\w)<\/b>/g)].map((m) => [m[2], m[1].match(/class="([^"]+)"/)?.[1] ?? ''])
  assert.deepEqual(Object.fromEntries(marks), { r: 'run-dot', w: 'asking', f: 'shell failed', a: '' })
  assert.doesNotMatch(html, /class="shell (idle|done|running|waiting)/)
})
