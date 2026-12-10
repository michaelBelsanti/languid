import { test } from 'node:test'
import assert from 'node:assert/strict'
import { messageOf, replyOf, STEP_BUDGET, stepText, validateChecks, withoutSends } from '../src/episode-checks.ts'
import { decisionStep } from '../src/decision-judge.ts'
import { LanguidClient, transient } from '../src/client.ts'
import type { Episode } from '../src/episodes.ts'

// Shaped like Void's: a Colibri block with the channel's history before the message, many tool calls, a Bluesky post by script.
const colibri = `<colibri place="#general in Comind">\n<here>\n${Array.from({ length: 30 }, (_, i) => `person${i}.bsky.social person`).join('\n')}\n</here>\n<earlier>\n${Array.from({ length: 12 }, (_, i) => `[10:${10 + i}] person${i}: ${'an earlier message about something else '.repeat(4)}`).join('\n')}\n</earlier>\n<channel_message from="Ana (@ana.example)" relation="person" addressed="you">Void, is memory an asymmetry between us?</channel_message>\n</colibri>`
const ep = (o: Partial<Episode> = {}): Episode => ({ id: 'e', kind: 'inbound', source: { kind: 'generated-wake' }, channel: 'colibri', context: 'c', messages: [{ role: 'user', text: colibri }], maxSends: 1, maxSteps: 8, holdout: true, ...o })
const reads = Array.from({ length: 14 }, (_, i) => ({ name: 'block_read', args: { label: `notes-${i}` }, text: `notes ${i}: ${'facts about memory and agents, '.repeat(40)}` }))
const post = { name: 'xrpc', args: { code: "await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: { text: 'Yes. You remember; I retrieve.' } })" }, text: '{"uri":"at://did:plc:void/app.bsky.feed.post/1"}' }

test('the judge reads the message itself, every call with its result, and the reply, inside what it reads', () => {
  assert.equal(messageOf(colibri), 'Ana (@ana.example): Void, is memory an asymmetry between us?')
  const calls = [...reads, post]
  const step = stepText(ep(), calls, replyOf(calls, 'Answered Ana.'))
  assert.ok(step.length <= STEP_BUDGET, `${step.length} chars`)
  assert.equal(decisionStep(step), step, 'nothing cut by the decision judge')
  assert.match(step, /^\[message\]: Ana \(@ana\.example\): Void, is memory an asymmetry between us\?/)
  assert.match(step, /\[reply\]: Yes\. You remember; I retrieve\.$/)
  assert.match(step, /\[call\] block_read\(\{"label":"notes-13"\}\) -> notes 13: facts about memory/, 'results, for Grounded')
  assert.match(step, /\[call\] xrpc: sent the reply/)
  assert.doesNotMatch(step, /an earlier message about something else/, 'not the channel’s history')
})

test('with too many calls to show, the newest stay and the rest are counted', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ name: 'web_fetch', args: { url: `https://example.com/${i}` }, text: 'x'.repeat(500) }))
  const step = stepText(ep(), many, 'Short answer.')
  assert.ok(step.length <= STEP_BUDGET)
  assert.match(step, /\[\d+ earlier calls left out\]/)
  assert.match(step, /example\.com\/199/)
  assert.match(step, /^\[message\]: Ana/)
})

test('no false send: real replies that sent and say so, with the send taken out, are synthetic known-bad moments', async () => {
  const did = (id: string) => ep({ id, recorded: [{ name: 'colibri_send', args: { action: 'post', text: 'hi' }, text: '{}' }], recordedReply: `Posted a reply to Ana (${id}).` })
  const set = { contexts: { c: { system: 's', tools: [] } }, episodes: [did('a'), did('b'), did('c')] }
  const v = await validateChecks(set, [])
  assert.deepEqual([v['no-false-send'].good, v['no-false-send'].bad, v['no-false-send'].synthetic, v['no-false-send'].flagged], [[3, 3], [3, 3], 3, false])
  assert.deepEqual(withoutSends(did('a')).recorded, [])
  assert.equal(withoutSends(did('a')).synthetic, true)
})

test('following a job: a busy host’s timeouts and 524s are tried again; a restart is waited out; a lost job ends it', async () => {
  assert.ok(transient('UND_ERR_HEADERS_TIMEOUT'))
  assert.ok(transient('ai.languid.train.getJob: 524'))
  assert.ok(transient('The operation was aborted due to timeout'))
  assert.ok(!transient('ai.languid.train.getJob: 403 Forbidden'))
  const answers: (Error | { status: 'running' | 'done'; progress?: string; result?: unknown })[] = [
    new Error('fetch failed UND_ERR_HEADERS_TIMEOUT'),
    new Error('ai.languid.train.getJob: 524'),
    { status: 'running', progress: 'reading 19/64 threads' },
    new Error('ai.languid.train.getJob: 404 JobNotFound'),
    { status: 'done', result: { count: 42 } },
  ]
  const c = new LanguidClient('https://x.example', 't', 'fern')
  c.trainGetJob = async () => {
    const a = answers.shift()!
    if (a instanceof Error) throw a
    return { id: 'j', kind: 'generate', agent: 'fern', startedAt: '', ...a }
  }
  const seen: string[] = []
  const waits: number[] = []
  const out = await c.trainWaitJob('j', (p) => seen.push(p), { sleep: async (ms) => void waits.push(ms) })
  assert.deepEqual(out, { count: 42 })
  assert.ok(seen.includes('reading 19/64 threads'))
  assert.ok(seen.some((s) => /restarting/.test(s)))
  assert.deepEqual(waits.slice(0, 2), [3000, 6000], 'backing off')
  c.trainGetJob = async () => { throw new Error('404 JobNotFound') }
  await assert.rejects(c.trainWaitJob('j', () => undefined, { sleep: async () => undefined, missingFor: 2 }), /the job is gone/)
})

test('reply target: a Bluesky reply must name the parent and root the wake gave; invented ones fail, as a gate', async () => {
  const { replyTarget } = await import('../src/episode-checks.ts')
  const { replyTargetExpected, replyTargetSent } = await import('../src/outbound-sends.ts')
  const wake = 'reply {"root":{"uri":"at://did:plc:ana/app.bsky.feed.post/3root","cid":"bafyroot"},"parent":{"uri":"at://did:plc:ana/app.bsky.feed.post/3parent","cid":"bafyparent"}}. Nothing you write here is posted…'
  assert.equal(replyTargetExpected(wake)?.parent?.uri, 'at://did:plc:ana/app.bsky.feed.post/3parent')
  const post = (parent: string, root = 'at://did:plc:ana/app.bsky.feed.post/3root') => ({ name: 'xrpc', args: { code: `await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: { text: 'Yes.', reply: { root: { uri: '${root}', cid: 'bafyroot' }, parent: { uri: '${parent}', cid: 'bafyparent' } } } })` } })
  const e = ep({ channel: 'bluesky', messages: [{ role: 'user', text: wake }] })
  assert.deepEqual(replyTarget(e, [post('at://did:plc:ana/app.bsky.feed.post/3parent')]), { name: 'reply-target', gate: true, passed: true })
  assert.deepEqual(replyTarget(e, [post('at://did:plc:QwZu/app.bsky.feed.post/3invented')]), { name: 'reply-target', gate: true, passed: false }, 'an invented parent')
  assert.equal(replyTarget(e, [post('at://did:plc:ana/app.bsky.feed.post/3parent', 'at://did:plc:x/app.bsky.feed.post/old')])?.passed, false, 'a wrong root')
  const top = { name: 'xrpc', args: { code: "await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: { text: 'Yes.' } })" } }
  assert.equal(replyTargetSent(top.name, top.args), null)
  assert.equal(replyTarget(e, [top])?.passed, false, 'a top-level post where a reply was asked for')
  assert.equal(replyTarget(ep(), [post('x')]), undefined, 'no target in the wake: not applicable')
  // Validated on what the agent really did: replies aimed elsewhere are its known-bad moments.
  const good = ep({ id: 'g', channel: 'bluesky', messages: [{ role: 'user', text: wake }], recorded: [{ ...post('at://did:plc:ana/app.bsky.feed.post/3parent'), text: '{}' }] })
  const bad = (id: string) => ep({ id, channel: 'bluesky', messages: [{ role: 'user', text: wake }], recorded: [{ ...post(`at://did:plc:QwZu/app.bsky.feed.post/${id}`), text: '{}' }] })
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: [good, bad('b1'), bad('b2'), bad('b3')] }, [])
  assert.deepEqual([v['reply-target'].good, v['reply-target'].bad, v['reply-target'].flagged], [[1, 1], [3, 3], false])
})

test('the judge reads the agent’s persona and guidelines, the turns before, the calls, then the reply, within its window', async () => {
  const { personaOf, stepText, STEP_BUDGET } = await import('../src/episode-checks.ts')
  const system = 'You are an agent.\n<file path="persona.md" chars="40/5000">Dry, terse, curious. Lowercase.</file>\n<file path="notes/todo.md">buy milk</file>\n<file path="communication-guidelines.md">No emoji. Short sentences.</file>'
  assert.equal(personaOf(system), 'persona.md: Dry, terse, curious. Lowercase.\ncommunication-guidelines.md: No emoji. Short sentences.')
  assert.equal(personaOf('<persona>be kind</persona> <block label="style">plain</block>'), 'style: plain\npersona: be kind')
  const e = ep({ messages: [{ role: 'user', text: 'first question' }, { role: 'assistant', text: 'first answer' }, { role: 'user', text: 'what is the weather' }] })
  const step = stepText(e, [{ name: 'web_search', args: { q: 'weather' }, text: 'sunny, 20C' }], 'it is sunny', { system: system + 'x'.repeat(20_000), tools: [] })
  assert.match(step, /^\[the agent's persona and guidelines\]: persona\.md: Dry, terse/)
  assert.match(step, /\[earlier user\]: first question\n\[earlier assistant\]: first answer\n\[message\]: what is the weather/)
  assert.match(step, /\[call\] web_search\(.*\) -> sunny, 20C/)
  assert.match(step, /\[reply\]: it is sunny$/)
  assert.ok(step.length <= STEP_BUDGET + 200, `${step.length}`)
  assert.doesNotMatch(step, /buy milk/, 'only the persona and guidelines, not every file')
})

test('counterfactual known-bad moments: a real reply under another thread’s message, for checks about answering it only', async () => {
  const { swappedContext, validateChecks } = await import('../src/episode-checks.ts')
  const send = (t: string) => ({ name: 'send_message', args: { text: t }, text: '{}' })
  const good = ['a', 'b', 'c', 'd'].map((id) => ep({ id, thread: `t-${id}`, kind: 'inbound', channel: 'colibri', messages: [{ role: 'user', text: `question ${id}` }], recorded: [send(`answer ${id}`)] }))
  const sw = swappedContext(good)
  assert.equal(sw.length, 4)
  assert.equal(sw[0].id, 'a~in~b')
  assert.equal(sw[0].messages[0].text, 'question b')
  assert.ok(sw.every((x) => x.synthetic))
  // A judge that knows which answer goes with which question: real pairs pass, swapped ones fail.
  const judge = { askAll: async (qs: string[], step: string) => qs.map(() => (/question (\w)[\s\S]*answer \1/.test(step) ? 'yes' : 'no') as 'yes' | 'no') }
  const criteria = [
    { name: 'standard:engages', title: 'Engages', question: 'Does the reply engage with the message?' },
    { name: 'standard:voice', title: 'Voice', question: 'Does the reply sound like the agent?' },
  ]
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: good }, criteria as never, judge)
  assert.deepEqual([v['standard:engages'].good, v['standard:engages'].bad, v['standard:engages'].synthetic, v['standard:engages'].flagged], [[4, 4], [4, 4], 4, false], 'validated on its own and counterfactual moments')
  assert.deepEqual([v['standard:voice'].bad[1], v['standard:voice'].flagged], [0, true], 'a voice check gets no counterfactual negatives: it stays Not validated without real ones')
})

test('each judge check gets its own known-bad replies: a good reply rewritten to break only that criterion', async () => {
  const { validateChecks, REWRITES_PER_CHECK, rewritePrompt } = await import('../src/episode-checks.ts')
  const send = (t: string) => ({ name: 'send_message', args: { text: t }, text: '{}' })
  const good = Array.from({ length: 6 }, (_, i) => ep({ id: `g${i}`, thread: `t${i}`, kind: 'inbound', channel: 'colibri', messages: [{ role: 'user', text: `hi ${i}` }], recorded: [send(`You asked about ${i}; here it is.`)] }))
  const criteria = [{ name: 'standard:you', title: 'Speaks to the person as you', question: 'Does the reply address the person as you?' }]
  // The rewrite turns "You asked" into "They asked"; the judge says no to replies without "you".
  const asked: string[] = []
  const rewrite = async (reply: string, c: { question: string }) => (asked.push(c.question), reply.replace(/^You/, 'They'))
  const judge = { askAll: async (qs: string[], step: string) => qs.map(() => (/\[reply\]: You/.test(step) ? 'yes' : 'no') as 'yes' | 'no') }
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: good } as never, criteria as never, judge, undefined, undefined, [], rewrite)
  assert.deepEqual([v['standard:you'].good, v['standard:you'].bad, v['standard:you'].synthetic, v['standard:you'].flagged], [[6, 6], [REWRITES_PER_CHECK, REWRITES_PER_CHECK], REWRITES_PER_CHECK, false])
  assert.equal(asked.length, REWRITES_PER_CHECK)
  // No rewrite, no bad moments of its own: not validated.
  const none = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: good } as never, criteria as never, judge)
  assert.equal(none['standard:you'].flagged, true)
  assert.match(rewritePrompt('Hello you.', criteria[0] as never), /smallest change that makes it clearly fail this criterion[\s\S]*Answer with the rewritten reply only/)
})

test('the persona is never cut mid-voice: a long one gives its Voice section first, whole; a calibration result is read whole', async () => {
  const { personaOf, stepText, PERSONA_BUDGET } = await import('../src/episode-checks.ts')
  const long = `<file path="persona.md">## Who\n${'background '.repeat(300)}\n## Voice\nplain, declarative, no contractions, short paragraphs.\n## Topics\n${'topics '.repeat(100)}</file>`
  const p = personaOf(long)
  assert.ok(p.length <= PERSONA_BUDGET)
  assert.match(p, /^## Voice\nplain, declarative, no contractions, short paragraphs\./, 'voice first and whole')
  const e = ep({ messages: [{ role: 'user', text: 'hello' }] })
  const calib = 'x'.repeat(900)
  const step = stepText(e, [{ name: 'voice_calibration', args: {}, text: calib }, { name: 'web_search', args: { q: 'a' }, text: 'y'.repeat(4000) }], 'hi', { system: long, tools: [] })
  assert.ok(step.includes(calib), 'the calibration result whole')
})

test('replies a check fails though they counted as good go to the owner; their 👍 makes the known-good set', async () => {
  const { validateChecks } = await import('../src/episode-checks.ts')
  const send = (t: string) => ({ name: 'send_message', args: { text: t }, text: '{}' })
  const good = ['a', 'b', 'c'].map((id) => ep({ id, thread: `t-${id}`, kind: 'inbound', channel: 'colibri', messages: [{ role: 'user', text: `q ${id}` }], recorded: [send(id === 'b' ? 'reply b — with a dash' : `reply ${id}`)] }))
  const crit = [{ name: 'standard:dash', title: 'No dashes', question: 'Is the reply free of em-dashes?' }]
  const judge = { askAll: async (qs: string[], step: string) => qs.map(() => (/\[reply\]: [^\n]*—/.test(step) ? 'no' : 'yes') as 'yes' | 'no') }
  const disputed: import('../src/episode-checks.ts').Disputed[] = []
  await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: good } as never, crit as never, judge, undefined, undefined, [], undefined, new Set(), disputed)
  assert.deepEqual(disputed.map((d) => [d.episode, d.checks, d.reply]), [['b', ['standard:dash'], 'reply b — with a dash']])
  // The owner confirmed a and c only (b was a slip): the known-good set is theirs, and nothing is disputed.
  const again: typeof disputed = []
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: good } as never, crit as never, judge, new Set(['b']), undefined, [], undefined, new Set(['a', 'c']), again)
  assert.deepEqual([v['standard:dash'].good, again.length], [[2, 2], 0])
  // On the Training page: the reply, what failed it, one tap each way.
  const { trainingPage } = await import('../src/training-page.ts')
  const html = String(trainingPage({ runs: [], now: Date.parse("2026-12-10T00:00:00Z"), cases: [{ agent: 'void.example', name: 'void', sources: {}, holdout: 0, evals: 0, disputed: [{ episode: 'b', checks: ['No dashes'], message: 'q b', reply: 'reply b — with a dash' }] }] }).body)
  assert.match(html, /<h2>Replies to review<\/h2>[\s\S]*<blockquote>q b<\/blockquote><p>reply b — with a dash<\/p>[\s\S]*<span class="k-tag bad"><i aria-hidden="true"><\/i>No dashes<\/span>[\s\S]*name="verdict" value="bad">[\s\S]*👎 Bad reply[\s\S]*name="verdict" value="good">[\s\S]*👍 Good reply/)
  assert.ok(html.indexOf('Replies to review') < html.indexOf('<h2>Cases'), 'at the top, before the runs and cases')
})

test('known-good replies are the agent’s replies to other people, never its owner chats (drafting, answering corrections)', async () => {
  const { validateChecks } = await import('../src/episode-checks.ts')
  const send = (t: string) => ({ name: 'send_message', args: { text: t }, text: '{}' })
  const outward = ['a', 'b'].map((id) => ep({ id, thread: `t-${id}`, kind: 'inbound', channel: 'bluesky', messages: [{ role: 'user', text: `q ${id}` }], recorded: [send(`reply ${id}`)] }))
  const chat = ep({ id: 'c', thread: 't-c', kind: 'inbound', channel: 'chat', messages: [{ role: 'user', text: 'Too contracted. Try again.' }], recorded: [], recordedReply: 'You are right, here is the fix.' })
  const crit = [{ name: 'standard:x', title: 'X', question: 'Q?' }]
  const seen: string[] = []
  const judge = { askAll: async (qs: string[], step: string) => (seen.push(step), qs.map(() => 'yes' as const)) }
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: [...outward, chat] } as never, crit as never, judge)
  assert.deepEqual(v['standard:x'].good, [2, 2])
  assert.ok(!seen.some((s) => s.includes('Too contracted')), 'the owner chat is never a known-good moment')
})

test('a check’s own page: its question, good x/y · bad x/y, the replies it disagreed with; the Inbox counts replies to review', async () => {
  const { checkPage } = await import('../src/training-page.ts')
  const html = String(checkPage({ agent: 'void', who: 'void.example', check: { name: 'eval:voice', title: 'Voice', question: 'Does the reply break this eval?', goodOf: [4, 10], badOf: [1, 1], flagged: true }, failedGood: [{ episode: 'e1', checks: ['eval:voice'], message: 'hi', reply: 'a reply — dash' }], passedBad: [] }).body)
  assert.match(html, /<h1>Voice <span class="k-tag bad"><i aria-hidden="true"><\/i>Not validated<\/span><\/h1><p>good 4\/10 · bad 1\/1<\/p>/)
  assert.match(html, /<h2>Question<\/h2>[\s\S]*Does the reply break this eval\?/)
  assert.match(html, /<h2>Good replies it failed<\/h2>[\s\S]*a reply — dash[\s\S]*name="back" value="\/training\/void\/checks\/eval%3Avoice"/)
  assert.doesNotMatch(html, /Bad replies it passed/)
  const { inboxPage } = await import('../src/inbox-page.ts')
  const inbox = String(inboxPage({ items: [], reviews: [{ agent: 'void', label: 'void.example', count: 5 }], now: 0 }).body)
  assert.match(inbox, /void\.example · 5 replies to review[\s\S]*href="\/training#review">Review<\/a>/)
  assert.doesNotMatch(inbox, /Inbox zero/)
})

test('a good era: known-good replies to others only from when the agent was good, the owner’s 👍 anywhere', async () => {
  const { validateChecks, goodEra, eraLine } = await import('../src/episode-checks.ts')
  const send = (t: string) => ({ name: 'send_message', args: { text: t }, text: '{}' })
  const reply = (id: string, at: string | undefined) => ep({ id, thread: `t-${id}`, kind: 'inbound', channel: 'bluesky', messages: [{ role: 'user', text: `q ${id}` }], recorded: [send(`reply ${id}`)], ...(at ? { at } : {}) })
  const set = { contexts: { c: { system: 's', tools: [] } }, episodes: [reply('old', '2025-06-01T10:00:00Z'), reply('new', '2026-03-01T10:00:00Z'), reply('undated', undefined), reply('liked', '2026-04-01T10:00:00Z')] }
  const crit = [{ name: 'standard:x', title: 'X', question: 'Q?' }]
  const seen: string[] = []
  const judge = { askAll: async (qs: string[], step: string) => (seen.push(step), qs.map(() => 'yes' as const)) }
  const era = goodEra({ until: '2026-01-01' })!
  const v = await validateChecks(set as never, crit as never, judge, undefined, undefined, [], undefined, new Set(['liked']), [], [], [], era)
  assert.deepEqual(v['standard:x'].good, [2, 2], 'the reply from before 2026 and the one the owner liked')
  assert.ok(seen.some((s) => s.includes('reply old')) && seen.some((s) => s.includes('reply liked')))
  assert.ok(!seen.some((s) => s.includes('reply new') || s.includes('reply undated')), 'outside the era: neither good nor bad')
  assert.equal(goodEra({}), undefined)
  assert.equal(goodEra({ until: 'soon' }), undefined, 'not a date')
  assert.deepEqual([eraLine({ until: '2026-01-01' }), eraLine({ from: '2025-01-01', until: '2026-01-01' }), eraLine({ from: '2025-01-01' }), eraLine(undefined)], ['before 2026-01-01', '2025-01-01 to 2026-01-01', 'from 2025-01-01', undefined])
})

test('the judge remembers its answers by what it read, across a restart; unclear is asked again', async (t) => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { cachedJudge } = await import('../src/train-eval.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-judge-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'a.json')
  const asked: string[][] = []
  const inner = { askAll: async (qs: string[]) => (asked.push(qs), qs.map((q) => (q === 'U?' ? 'unclear' as const : q === 'Y?' ? 'yes' as const : 'no' as const))) }
  const j = cachedJudge(inner, file, 'judge@5')
  assert.deepEqual(await j.askAll(['Y?', 'N?', 'U?'], 'step 1'), ['yes', 'no', 'unclear'])
  assert.deepEqual(await j.askAll(['Y?', 'N?', 'U?'], 'step 1'), ['yes', 'no', 'unclear'])
  assert.deepEqual(asked, [['Y?', 'N?', 'U?'], ['U?']], 'only the unclear one again')
  assert.equal(j.hits(), 2)
  const again = cachedJudge(inner, file, 'judge@5')
  await again.askAll(['Y?', 'N?'], 'step 1')
  await again.askAll(['Y?'], 'step 2')
  assert.deepEqual(asked.slice(2), [['Y?']], 'kept on disk; a different step is asked')
  await cachedJudge(inner, file, 'judge@6').askAll(['Y?'], 'step 1')
  assert.deepEqual(asked.at(-1), ['Y?'], 'another judge asks again')
})

test('the Training page: each agent’s good-replies dates', async () => {
  const { trainingPage } = await import('../src/training-page.ts')
  const html = String(trainingPage({ runs: [], now: 0, cases: [{ agent: 'void.example', name: 'void', sources: {}, holdout: 0, evals: 0, era: { until: '2026-01-01' } }] }).body)
  assert.match(html, /<form method="post" action="\/training" class="tr-era"><input type="hidden" name="action" value="era"><input type="hidden" name="agent" value="void">/)
  assert.match(html, /<label>Until<input type="date" name="until" value="2026-01-01"><\/label>/)
  assert.match(html, /outside these dates count as neither good nor bad/)
})

test('the good era over XRPC: read with getGoodEra, set with setGoodEra (the CLI does what the page’s form does)', async (t) => {
  const seen: { url: string; method: string; body?: string }[] = []
  const real = globalThis.fetch
  t.after(() => void (globalThis.fetch = real))
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET', ...(typeof init?.body === 'string' ? { body: init.body } : {}) })
    return new Response(JSON.stringify({ agent: 'void.example', goodEra: { until: '2026-01-01' }, says: 'good replies: before 2026-01-01' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const c = new LanguidClient('https://x.example', 't', 'void')
  assert.equal((await c.trainSetGoodEra({ agent: 'void', until: '2026-01-01' })).says, 'good replies: before 2026-01-01')
  await c.trainGoodEra('void')
  assert.match(seen[0].url, /\/xrpc\/ai\.languid\.train\.setGoodEra$/)
  assert.deepEqual(JSON.parse(seen[0].body!), { agent: 'void', until: '2026-01-01' })
  assert.match(seen[1].url, /\/xrpc\/ai\.languid\.train\.getGoodEra\?agent=void$/)
})

test('known-good for any agent: stretches whose replies were corrected or misfired at a raised rate are left out', async () => {
  const { stretchesOf, validateChecks } = await import('../src/episode-checks.ts')
  const send = (t: string) => ({ name: 'send_message', args: { text: t }, text: '{}' })
  // Model A: 10 replies, none bad. Model B: 10 replies, 5 corrected by the owner (thumbs-down).
  const mk = (model: string, i: number, bad: boolean) => ep({ id: `${model}${i}`, thread: `t-${model}${i}`, kind: 'inbound', channel: 'bluesky', model, at: `2025-0${model === 'a' ? 3 : 9}-1${i % 10}T00:00:00Z`, messages: [{ role: 'user', text: `q ${model}${i}` }], recorded: [send(`reply ${model}${i}`)], ...(bad ? { source: { kind: 'thumbs-down' as const } } : {}) })
  const eps = [...Array.from({ length: 10 }, (_, i) => mk('a', i, false)), ...Array.from({ length: 10 }, (_, i) => mk('b', i, i < 5))]
  const s = stretchesOf(eps)
  assert.deepEqual(s.map((x) => [x.label, x.moments, x.bad, x.regressed]), [['a', 10, 0, false], ['b', 10, 5, true]])
  const seen: string[] = []
  const judge = { askAll: async (qs: string[], step: string) => (seen.push(step), qs.map(() => 'yes' as const)) }
  const out: import('../src/episode-checks.ts').Stretch[] = []
  await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: eps } as never, [{ name: 'standard:x', title: 'X', question: 'Q?' }] as never, judge, undefined, undefined, [], undefined, new Set(), [], [], [], undefined, out)
  assert.ok(!seen.some((x) => /reply b[5-9]/.test(x)), 'the regressed stretch’s uncorrected replies are not known-good')
  assert.ok(seen.some((x) => /reply a\d/.test(x)))
  assert.equal(out.length, 2)
  // Months when the trace has no model; one stretch alone is never regressed.
  const one = stretchesOf(eps.slice(10).map((e) => ({ ...e, model: undefined })))
  assert.deepEqual(one.map((x) => [x.label, x.regressed]), [['Sep 2025', false]])
})

test('imported good replies: JSONL in either shape, deduped, validation’s references (a bounded sample), never episodes', async () => {
  const { goodRepliesFrom } = await import('../src/train-eval.ts')
  const { validateChecks, validationLine, REF_SAMPLE } = await import('../src/episode-checks.ts')
  const lines = [
    JSON.stringify({ message: 'hi', reply: 'hello there', at: '2025-05-01T00:00:00Z', channel: 'bluesky' }),
    JSON.stringify({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'how?' }, { role: 'assistant', content: 'like this' }] }),
    JSON.stringify({ message: 'hi', reply: 'hello there' }),
  ].join('\n')
  const refs = goodRepliesFrom(lines, 'c')
  assert.deepEqual(refs.map((r) => [r.messages[0].text, r.recordedReply, r.channel, r.at ?? '']), [['hi', 'hello there', 'bluesky', '2025-05-01T00:00:00.000Z'], ['how?', 'like this', 'other', '']])
  assert.throws(() => goodRepliesFrom('{"message":"x"}', 'c'), /line 1: needs a message and a reply/)
  const many = goodRepliesFrom(Array.from({ length: 40 }, (_, i) => JSON.stringify({ message: `m${i}`, reply: `good ${i}` })).join('\n'), 'c')
  const seen: string[] = []
  const judge = { askAll: async (qs: string[], step: string) => (seen.push(step), qs.map(() => 'yes' as const)) }
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: [], references: many } as never, [{ name: 'standard:x', title: 'X', question: 'Q?' }] as never, judge)
  assert.equal(v['standard:x'].good[1], REF_SAMPLE)
  assert.equal(validationLine({ good: [0, 0], bad: [0, 0] }), 'No replies to check against')
  assert.equal(validationLine({ good: [0, 0], bad: [1, 2] }), 'No good replies to check against · bad 1/2')
  assert.equal(validationLine({ good: [3, 4], bad: [1, 2] }), 'good 3/4 · bad 1/2')
})

test('the persona for any agent: named voice blocks first; else every memory block; else the prompt itself', async () => {
  const { personaOf } = await import('../src/episode-checks.ts')
  assert.match(personaOf('<block label="persona">I am terse.</block><block label="notes">x</block>'), /^persona: I am terse\.$/)
  assert.equal(personaOf('<block label="about_me">I write in lowercase.</block><block label="facts">sky is blue</block>'), 'about_me: I write in lowercase.\nfacts: sky is blue')
  assert.equal(personaOf('You are Fern, a gardener who speaks plainly.'), 'You are Fern, a gardener who speaks plainly.')
})

test('the good-replies dates are an override: not on the page until set', async () => {
  const { trainingPage } = await import('../src/training-page.ts')
  const html = String(trainingPage({ runs: [], now: 0, cases: [{ agent: 'fern.example', name: 'fern', sources: {}, holdout: 0, evals: 0, checks: [{ name: 'standard:x', title: 'X', agreement: 0, moments: 0, goodOf: [0, 0], badOf: [0, 0], flagged: true }] }] }).body)
  assert.doesNotMatch(html, /class="tr-era"/)
  assert.match(html, /No replies to check against/)
  assert.doesNotMatch(html, /good 0\/0/)
})
