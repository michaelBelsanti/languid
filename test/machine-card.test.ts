// The Machine card in chat (docs/machines.md#agents-setting-up-machines): an agent's Machine
// create or update asks with a card in place of the generic approval, the owner's edits on it win
// over the agent's arguments, the system prompt tells agents when to suggest one, and the thread
// keeps a line for a Machine set up from it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runScript } from '../src/codemode.ts'
import { machineCardHtml, machineCost, machineLineHtml, machineWhen, usd, type MachineCardContext } from '../src/machine-card.ts'
import { machineCardFields, machineEdits, machineQuestion, machinesContext, validateTrigger } from '../src/machines.ts'
import { DEFAULT_POLICY, parsePolicy } from '../src/policy.ts'
import { NSID } from '../src/records.ts'
import { approvalHtml, callDetail } from '../src/web.ts'

const ctx = (runUsd?: number): MachineCardContext => ({
  zone: 'America/Los_Angeles',
  now: Date.parse('2026-11-23T12:00:00Z'),
  agentModel: 'together/inkling',
  model: (value) => ({ name: value === 'together/inkling' ? 'Inkling 2 Small' : value, ...(runUsd !== undefined ? { runUsd } : {}) }),
})

const weekly = { name: 'Spaces weekly', goal: 'Check what changed in atproto Spaces & send a summary.', trigger: { type: 'schedule', startsAt: '2026-11-30T09:00:00-08:00', intervalSeconds: 604800 }, permissions: { rules: [{ method: 'ai.languid.web.*', effect: 'allow' }, { method: 'ai.languid.notify.send', effect: 'allow' }] } }
const asked = (tool: string, input: any, existing?: any) => ({ id: 'call1.1', tool, arguments: JSON.stringify({ ...machineQuestion(input), kind: 'machine', fields: machineCardFields(input, existing), call_intention: 'set up the Machine' }) })

test('a routine create asks with a card: the routine in words, its cost, and Set up, Edit, Not now', () => {
  const html = machineCardHtml('run1', asked('ai.languid.wakeups.create', weekly), ctx(0.004))!
  assert.match(html, /class="approval mcard" data-id="call1\.1" data-run="run1" data-machine="create"/)
  assert.match(html, /<svg[^>]*>.*<\/svg>Suggested routine<\/p>/)
  assert.match(html, /<h3 class="mc-name">Spaces weekly<\/h3>/)
  assert.match(html, /<p class="mc-goal">Check what changed in atproto Spaces &amp; send a summary\.<\/p>/)
  assert.match(html, /<dt>Runs<\/dt><dd>Mondays at 9:00<\/dd>/)
  assert.doesNotMatch(html, /<dt>May<\/dt>/, 'what a run may do is what the agent may')
  assert.match(html, /<dt>Model<\/dt><dd>Inkling 2 Small<\/dd>/)
  // Weekly: a run, and about four a month.
  assert.match(html, /<dt>Cost<\/dt><dd>About \$0\.004 a run · \$0\.017 a month<\/dd>/)
  assert.match(html, /<button type="button" class="yes" data-approve="yes">Set up<\/button><button type="button" data-machine-edit>Edit<\/button><button type="button" data-machine-cancel hidden>Cancel<\/button><button type="button" data-approve="no">Not now<\/button>/)
  // Edit's fields start as the agent wrote them, in the owner's time.
  assert.match(html, /<form class="mc-edit" hidden>/)
  assert.match(html, /name="name" maxlength="200" required value="Spaces weekly"/)
  assert.match(html, /name="at" value="2026-11-30T09:00"/)
  assert.match(html, /<option value="every" selected>Every<\/option>/)
  assert.match(html, /<option value="weeks" selected>weeks<\/option>/)
  assert.match(html, /<option value="schedule" selected>On a schedule<\/option>/)
  assert.match(html, /name="goal" rows="4" maxlength="8000" required>Check what changed/)
  assert.doesNotMatch(html, /name="searchWeb"|name="editMemory"/)
})

test('the card leaves cost out on the owner\'s own key, and says what an update changes', () => {
  const quiet = { name: 'Keeper', goal: 'Tidy memory.', trigger: { type: 'threadSettled', quietMinutes: 30 } }
  const html = machineCardHtml('run1', asked('ai.languid.machine.create', quiet), ctx())!
  assert.doesNotMatch(html, /Cost/)
  assert.match(html, /<dd>When a conversation goes quiet for 30 minutes<\/dd>/)
  // A trigger the card can't make stays as the agent asked, unless the owner picks a schedule.
  assert.match(html, /<option value="keep" selected>When a conversation goes quiet for 30 minutes<\/option><option value="schedule">On a schedule<\/option>/)
  const existing = { ...quiet, dailyRuns: 50, enabled: true, authorizedBy: 'did:plc:o', createdAt: '2026-11-01T00:00:00Z', trigger: validateTrigger(quiet.trigger) }
  const update = machineCardHtml('run1', asked('ai.languid.machine.update', { name: 'Memory' }, existing), ctx(0.01))!
  assert.match(update, /Routine change<\/p>/)
  assert.match(update, /<h3 class="mc-name">Memory<\/h3>/)
  assert.match(update, /<p class="mc-was">Was Keeper<\/p>/)
  assert.match(update, />Save<\/button>/)
  // A threadSettled Machine has no month to price.
  assert.match(update, /<dd>About \$0\.01 a run<\/dd>/)
})

test('approvalHtml draws the card for Machine questions and the generic question for everything else', () => {
  const card = approvalHtml('run1', 'wren', asked('ai.languid.wakeups.create', weekly), ctx())
  assert.match(card, /mcard/)
  const other = approvalHtml('run1', 'wren', { id: 'c2', tool: 'bash', arguments: JSON.stringify({ command: 'ls', call_intention: 'List files' }) }, ctx())
  assert.doesNotMatch(other, /mcard/)
  assert.match(other, />Allow<\/button>/)
  // Inbox and Discord keep reading the question in words, without the card's fields.
  const detail = callDetail('ai.languid.machine.create', asked('ai.languid.wakeups.create', weekly).arguments)
  assert.doesNotMatch(detail, /fields|kind/)
  assert.match(detail, /^runs: every 7 days from/m)
  assert.match(detail, /^may: search the web, notify you$/m)
})

test('times read in the owner\'s zone, and cost rounds to what matters', () => {
  const t = (x: any) => validateTrigger(x)
  assert.equal(machineWhen(t({ type: 'schedule', startsAt: '2026-11-24T16:00:00Z', intervalSeconds: 86400 }), 'America/Los_Angeles'), 'Every day at 8:00')
  assert.equal(machineWhen(t({ type: 'schedule', startsAt: '2026-11-24T16:00:00Z', intervalSeconds: 3 * 3600 }), 'UTC'), 'Every 3 hours')
  assert.equal(machineWhen(t({ type: 'schedule', startsAt: '2026-11-24T16:00:00Z' }), 'UTC'), 'Once, Tue Nov 24 at 16:00')
  assert.equal(machineWhen(t({ type: 'jobEnd' }), 'UTC'), 'When a background job finishes')
  assert.equal(usd(0.0112), '$0.011')
  assert.equal(usd(0.02), '$0.02')
  assert.equal(usd(3.456), '$3.46')
  assert.equal(machineCost({ trigger: t({ type: 'schedule', startsAt: '2026-11-24T16:00:00Z', intervalSeconds: 60 }), dailyRuns: 10 }, 0.01), 'About $0.01 a run · $3.00 a month')
})

test('the owner\'s edits become method arguments, checked like the Machines tab\'s', () => {
  assert.deepEqual(machineEdits({ name: ' Weekly ', may: { searchWeb: true, notify: false } }), { name: 'Weekly', permissions: { rules: [{ method: 'ai.languid.web.*', effect: 'allow' }] } })
  assert.deepEqual(machineEdits({ may: {} }), { permissions: null })
  assert.equal((machineEdits({ trigger: { type: 'threadSettled', quietMinutes: 10 } }).trigger as any).quietMinutes, 10)
  assert.throws(() => machineEdits({ goal: '  ' }), /What it does can't be empty/)
  assert.throws(() => machineEdits({ trigger: { type: 'hourly' } }), /trigger\.type/)
  assert.throws(() => machineEdits('nope'), /edits must be an object/)
})

test('a card the owner edited runs the method with their fields over the agent\'s', async () => {
  const done: any[] = []
  const store: any = {
    entry: { name: 'scout', agent: { did: 'did:plc:agent', handle: 'scout.test' } },
    policy: () => DEFAULT_POLICY,
    recordsOf: () => [],
    getCall: (id: string) => (id === 'call1' ? { value: { thread: 't1' } } : undefined),
    approveScriptCall: async () => true,
    takeApprovalEdits: (id: string, n: number) => (id === 'call1' && n === 1 ? machineEdits({ name: 'Owner name', may: { notify: true } }) : undefined),
    machineHost: { create: async (input: any, origin: any) => (done.push([input, origin]), { machine: { rkey: 'm2' } }) },
  }
  const out = await runScript(store, `return await tools.ai_languid_machine_create({ name: 'Agent name', goal: 'Do it.', trigger: { type: 'jobEnd' } })`, undefined, undefined, 'call1')
  assert.equal(out.isError, false, out.text)
  assert.equal(done[0][0].name, 'Owner name')
  assert.equal(done[0][0].goal, 'Do it.')
  assert.deepEqual(done[0][0].permissions, { rules: [{ method: 'ai.languid.notify.send', effect: 'allow' }] })
  // It remembers the thread and call it came from, so the thread can show it.
  assert.deepEqual(done[0][1], { thread: 't1', call: 'call1' })
  assert.match(out.calls[0].argumentsJson, /Owner name/)
})

test('the system prompt lists the agent\'s routines and says when to suggest one, only when it may set them up', () => {
  const machines = [{ name: 'Memory', trigger: validateTrigger({ type: 'threadSettled' }), enabled: true }, { name: 'Digest', trigger: validateTrigger({ type: 'jobEnd' }), enabled: false }]
  const text = machinesContext(DEFAULT_POLICY, machines)!
  assert.match(text, /^<routines>/)
  // Memory after conversations is a setting, not listed.
  assert.match(text, /Your routines now:\n- "Digest": runs when a background job finishes \(off\)\n/)
  assert.match(text, /ai\.languid\.routines\.create/)
  assert.match(text, /"every", "each morning", "whenever" or "keep an eye on"/)
  assert.match(text, /At most one suggestion per thread, and never in the middle of a task/)
  assert.match(text, /not now, don't suggest a routine again in this thread/)
  assert.match(machinesContext(DEFAULT_POLICY, [])!, /- none yet/)
  const allowed = parsePolicy({ rules: [{ method: 'ai.languid.machine.*', collection: NSID.machine, effect: 'allow' }] })
  assert.ok(machinesContext(allowed, []))
  const denied = parsePolicy({ rules: [{ method: 'ai.languid.machine.*', effect: 'deny' }, { method: '*', effect: 'allow' }] })
  assert.equal(machinesContext(denied, machines), undefined)
})

test('a routine set up from the thread keeps a line: next run, runs, cost so far, its last two runs', () => {
  const now = Date.parse('2026-11-23T12:00:00Z')
  const html = machineLineHtml(
    {
      rkey: 'm1', call: 'call1', name: 'Spaces weekly', enabled: true, runs: 3, chargedUsd: 0.0112,
      trigger: validateTrigger({ type: 'schedule', startsAt: '2026-11-02T09:00:00-08:00', intervalSeconds: 604800 }),
      recent: [
        { at: '2026-11-16T17:00:05Z', thread: 'w3', note: 'Sent you: blob limits raised to 50 MB', usd: 0.004 },
        { at: '2026-11-09T17:00:05Z', thread: 'w2', note: 'No changes', usd: 0.003 },
        { at: '2026-11-02T17:00:05Z', thread: 'w1', note: 'First look', usd: 0.004 },
      ],
    },
    '/agents/wren.languid.ai',
    'America/Los_Angeles',
    now,
  )
  assert.match(html, /<p class="t">Spaces weekly<\/p><p class="m">Next run Mon 9:00 · 3 runs · \$0\.011 so far<\/p>/)
  assert.match(html, /<a class="when" href="\/agents\/wren\.languid\.ai\?thread=w3">Nov 16<\/a><span class="note">Sent you: blob limits raised to 50 MB<\/span><span class="cost">\$0\.004<\/span>/)
  assert.match(html, /No changes/)
  assert.doesNotMatch(html, /First look/)
  assert.match(html, /<a class="open" href="\/agents\/wren\.languid\.ai\/routines\/m1">Open<\/a>/)
  const off = machineLineHtml({ rkey: 'm1', call: 'c', name: 'x', enabled: false, runs: 0, trigger: validateTrigger({ type: 'jobEnd' }), recent: [] }, '/a', 'UTC', now)
  assert.match(off, /<p class="m">Off · 0 runs<\/p>/)
})

test('the live chat gets the card as nodes, the same markup as the page, with agent text kept as text', async () => {
  const { machineCard, toHtml } = await import('../src/machine-card.ts')
  const a = asked('ai.languid.machine.create', { ...weekly, goal: '<img src=x onerror=alert(1)> daily' })
  const tree = machineCard('run1', a, ctx(0.004))!
  assert.equal(toHtml(tree), machineCardHtml('run1', a, ctx(0.004)))
  assert.match(toHtml(tree), /&lt;img src=x onerror=alert\(1\)&gt; daily/)
  const attrs: string[] = []
  const walk = (n: any) => { if (typeof n === 'string') return; attrs.push(...Object.keys(n[1])); n.slice(2).forEach(walk) }
  walk(tree)
  assert.ok(!attrs.some((k) => /^on/i.test(k)))
})
