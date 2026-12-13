import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALLOWED_BEFORE_MS, allowedBefore, allowedTag, autoAnswerLine, autoAsked, ruleKey, suggestsAlways } from '../src/always-suggest.ts'
import { approvalsList } from '../src/inbox-page.ts'
import { approvalHtml } from '../src/chat-page.ts'
import type { ApprovalRequest, ToolApproval } from '../src/records.ts'

const OWNER = 'did:plc:owner'
const NOW = Date.parse('2026-12-13T05:00:00Z')
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const DAY = 24 * 60 * 60_000

let n = 0
/** A request and, unless `answer` is null, the owner's answer to it. */
function asked(r: Partial<ApprovalRequest>, answer: Partial<ToolApproval> | null = {}) {
  const rkey = `r${++n}`
  const uri = `at://space/${rkey}`
  const request = { uri, rkey, value: { thread: 't', call: { uri: 'c', cid: 'c' }, tool: 'bash', arguments: '{}', expiresAt: iso(-DAY), createdAt: iso(DAY), ...r } as ApprovalRequest }
  const reply = answer && { uri: `at://owner/${rkey}`, rkey, value: { request: { uri, cid: 'x' }, call: { uri: 'c', cid: 'c' }, approved: true, by: OWNER, via: 'web', createdAt: iso(DAY), ...answer } as ToolApproval }
  return { request, reply }
}
function count(ask: Parameters<typeof allowedBefore>[0], items: ReturnType<typeof asked>[]) {
  return allowedBefore(ask, items.map((i) => i.request), items.flatMap((i) => (i.reply ? [i.reply] : [])), [OWNER], NOW)
}

const npmTest = { tool: 'bash', computer: 'box', always: { command: 'npm test' } }

test('the same rule counts; another command, computer or tool does not', () => {
  const items = [
    asked(npmTest),
    asked(npmTest),
    asked({ ...npmTest, arguments: '{"command":"npm test -- --watch"}' }),
    asked({ ...npmTest, always: { command: 'npm run' } }),
    asked({ ...npmTest, computer: 'laptop' }),
    asked({ tool: 'edit', computer: 'box', always: {} }),
  ]
  assert.equal(count(npmTest, items), 3, 'the same command on the same computer, whatever the arguments')
  assert.equal(count({ tool: 'edit', computer: 'box', always: {} }, items), 1, 'a whole tool on a computer')
  assert.equal(count({ tool: 'write', computer: 'box', always: {} }, items), 0)
  assert.equal(count({ tool: 'bash', computer: 'box' }, items), 0, 'no rule to save: no count')
})

test('only the owner’s own yes in the last 30 days counts', () => {
  const items = [
    asked(npmTest),
    asked(npmTest, { approved: false }),
    // Auto, Allow all and standing rules write no answer: the request (if any) stays unanswered.
    asked(npmTest, null),
    asked(npmTest, { by: 'did:plc:someone-else' }),
    asked(npmTest, { createdAt: iso(ALLOWED_BEFORE_MS + 1000) }),
    asked(npmTest, { createdAt: iso(29 * DAY) }),
    // An answer whose request URI isn't this request's (a stale record under the same key) doesn't count.
    asked(npmTest, { request: { uri: 'at://elsewhere/r', cid: 'x' } }),
    // An MCP server's question answered is not a yes to a call.
    asked(npmTest, { elicitation: { action: 'accept' } }),
  ]
  assert.equal(count(npmTest, items), 2)
})

test('rules for sites, methods, services and MCP tools', () => {
  const site = { tool: 'web_fetch', always: { domain: 'docs.rs' } }
  const items = [asked(site), asked({ ...site, arguments: '{"url":"https://docs.rs/x"}' }), asked({ tool: 'web_fetch', always: { domain: 'crates.io' } })]
  assert.equal(count(site, items), 2)
  assert.equal(ruleKey({ tool: 'xrpc_call', always: { xrpc: 'app.bsky.feed.post' } }), 'xrpc app.bsky.feed.post')
  assert.notEqual(ruleKey({ tool: 'mcp__linear__save_issue', always: { mcp: true } }), ruleKey({ tool: 'mcp__linear__delete', always: { mcp: true } }))
  assert.equal(ruleKey({ tool: 'edit', always: {} }), undefined, 'a computer tool with no computer saves nothing')
})

test('Always allow comes first from three yeses, with a tag', () => {
  assert.equal(suggestsAlways({ allowedBefore: 3 }, true), true)
  assert.equal(suggestsAlways({ allowedBefore: 2 }, true), false)
  assert.equal(suggestsAlways({ allowedBefore: 9 }, false), false, 'no rule to save, nothing to suggest')
  assert.equal(suggestsAlways({}, true), false)
  assert.equal(allowedTag(4), 'Allowed 4 times')
})

test('Auto’s verdict on a request, and the labelled answer in ops', () => {
  assert.deepEqual(autoAsked({ reason: 'hard_rule', rule: 'install' }), { reason: 'hard_rule', rule: 'install' })
  assert.deepEqual(autoAsked({ reason: 'classifier', reversible: 'yes', covered: 'unclear', usage: { input: 1, output: 1 }, latencyMs: 9 } as never), { reason: 'classifier', reversible: 'yes', covered: 'unclear' })
  assert.equal(autoAsked(undefined), undefined)
  assert.equal(autoAnswerLine('bash', { reason: 'hard_rule', rule: 'install' }, true), 'answered approved bash reason=hard_rule:install')
  assert.equal(autoAnswerLine('edit', { reason: 'classifier', reversible: 'yes', covered: 'unclear' }, false), 'answered denied edit reason=classifier reversible=yes covered=unclear')
  assert.equal(autoAnswerLine('bash', { reason: 'classifier', covered: 'no' }, true, true), 'answered approved bash reason=classifier covered=no always')
})

test('the Inbox and chat cards offer Always allow first once the owner keeps saying yes', () => {
  const item = { uri: 'at://space/r1', agent: 'scout', agentName: 'Scout', thread: 't', tool: 'bash', arguments: JSON.stringify({ call_intention: 'Run the tests', command: 'npm test' }), computer: 'box', always: { command: 'npm test' }, createdAt: iso(60_000) }
  const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => `${/class="yes"/.test(m[1]) ? '*' : ''}${m[2].replace(/<[^>]+>/g, '')}`)

  const plain = approvalsList([item], { action: '/inbox', now: NOW })
  assert.deepEqual(buttons(plain), ['*Allow', 'Always allow npm test', 'Deny'], 'the Inbox offers a computer rule too')
  assert.doesNotMatch(plain, /k-tag/)
  const often = approvalsList([{ ...item, allowedBefore: 4 }], { action: '/inbox', now: NOW })
  assert.deepEqual(buttons(often), ['*Always allow npm test', 'Allow', 'Deny'])
  assert.match(often, /<span class="k-tag">Allowed 4 times<\/span>/)
  // A routine's run can't save a computer rule: no Always, so nothing to suggest.
  assert.deepEqual(buttons(approvalsList([{ ...item, allowedBefore: 4, machine: { rkey: 'm' } }], { action: '/inbox', now: NOW })), ['*Allow', 'Deny'])

  const call = { id: 'c1', tool: 'bash', arguments: item.arguments, computer: 'box', always: { command: 'npm test' } }
  assert.deepEqual(buttons(approvalHtml('run1', 'Scout', { ...call, allowedBefore: 2 })), ['*Allow', 'Always allow npm test', 'Deny'])
  const chat = approvalHtml('run1', 'Scout', { ...call, allowedBefore: 3 })
  assert.deepEqual(buttons(chat), ['*Always allow npm test', 'Allow', 'Deny'])
  assert.match(chat, /data-approve="always"[^>]*>|class="yes" data-approve="always"/)
  assert.match(chat, /<span class="k-tag">Allowed 3 times<\/span>/)
})
