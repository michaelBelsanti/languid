import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorCause, explainToolError, FailureTally, invalidFields, loopStopText, REPEAT_STOP, REPEAT_WARN, repeatWarning, scrubText, toolLoopNote } from '../src/tool-failures.ts'
import { threadToolSpecs } from '../src/tools.ts'

const VALIDATION = 'Validation failed for tool "send_message":\n  - to: missing\n\nReceived arguments:\n{\n  "text": "a private reply"\n}'

test('the same failure twice warns, three times stops; a success clears it', () => {
  const t = new FailureTally()
  assert.equal(t.note('send_message', true, VALIDATION), 1)
  assert.equal(t.note('send_message', true, VALIDATION.replace('a private reply', 'another try')), REPEAT_WARN, 'different arguments, same error')
  assert.equal(t.note('read', true, 'ENOENT'), 1, 'other tools keep their own tally')
  assert.equal(t.note('send_message', true, VALIDATION), REPEAT_STOP)
  assert.equal(t.note('send_message', false), 0)
  assert.equal(t.note('send_message', true, VALIDATION), 1, 'a success starts the count again')
  assert.equal(t.note('send_message', true, 'Tool send_message not found'), 1, 'a different error counts on its own')
})

test('a validation error says what each missing argument is for, and never echoes the arguments', () => {
  const send = threadToolSpecs({ bot: true, discordThread: false }).find((s) => s.name === 'send_message')!
  const text = explainToolError(send, VALIDATION)
  assert.match(text, /- to: missing/)
  assert.match(text, /`to` is required here: Where to send it/)
  assert.match(text, /not connected to a Discord or Telegram chat right now/)
  assert.doesNotMatch(text, /a private reply/)
  assert.doesNotMatch(explainToolError(send, VALIDATION, { routed: true }), /not connected/)
  assert.equal(explainToolError(send, 'ENOENT: no such file'), 'ENOENT: no such file', 'other errors pass through')
  assert.deepEqual(invalidFields(VALIDATION), ['to'])
})

test('what the model and the owner are told, without the arguments', () => {
  assert.match(repeatWarning('send_message', 2), /failed 2 times in a row.*one more identical failure stops this turn/s)
  const stop = loopStopText('send_message', 3, VALIDATION)
  assert.match(stop, /send_message failed 3 times in a row/)
  assert.doesNotMatch(stop, /a private reply|\bit\b/)
})

test('send_message in a thread that must name `to` describes `to` as required', () => {
  const send = threadToolSpecs({ bot: true, discordThread: false }).find((s) => s.name === 'send_message')!
  const to = (send.parameters as any).properties.to.description as string
  assert.doesNotMatch(to, /Omit to answer/)
})

test('the chat folds calls that failed the same way in a row into one line', async () => {
  const { repeatedFailures } = await import('../src/web.ts')
  const call = (id: string, tool: string, output: string, isError = true) => ({ id, tool, arguments: '{}', output, isError })
  const runs = repeatedFailures([
    call('a', 'read', 'ok', false),
    call('b', 'send_message', VALIDATION),
    call('c', 'send_message', VALIDATION.replace('a private reply', 'again')),
    call('d', 'send_message', VALIDATION),
    call('e', 'send_message', 'Tool send_message not found'),
  ])
  assert.deepEqual(runs.map((r) => r.map((c) => c.id)), [['a'], ['b', 'c', 'd'], ['e']])
})

test('a failed call tells ops why in one fixed word, never its text', () => {
  assert.equal(errorCause('The operation was aborted due to timeout'), 'timeout')
  assert.equal(errorCause('fetch failed: getaddrinfo ENOTFOUND example.invalid'), 'network')
  assert.equal(errorCause('XRPC error (403): Forbidden'), 'http-403')
  assert.equal(errorCause('status 502 from https://example.com/a/b'), 'http-502')
  assert.equal(errorCause('rate limited, try later'), 'rate-limited')
  assert.equal(errorCause('ENOENT: no such file or directory, open /home/x/secret.txt'), 'not-found')
  assert.equal(errorCause('permission denied'), 'denied')
  assert.equal(errorCause('command exited with code 2'), 'nonzero-exit')
  assert.equal(errorCause('the model said something odd'), undefined)
  // Arguments pi-ai quotes after a validation error are the model's content: never read.
  assert.equal(errorCause('Validation failed\n  Received arguments: {"q":"timeout 404"}'), undefined)
})

const ASKED = "denied: ai.languid.web.fetch: the URL is not from a search, your owner, or a site your owner allowed; not approved: your owner was already asked in their Inbox, and a routine run can't wait inside a script, so this call didn't run. Always allow there saves news.example.com, and later runs read it without asking. Don't retry it in this run."

test('a call waiting on the owner is owner-asked, not denied', () => {
  assert.equal(errorCause(ASKED), 'owner-asked')
  assert.equal(errorCause('no one was asked: this run was started with changes denied'), 'no-one-to-ask')
  assert.equal(errorCause('denied: not approved: your owner said no'), 'denied')
})

test('scrubText takes out URLs, emails, hosts and paths but keeps method ids', () => {
  assert.equal(scrubText('read https://a.example.com/x?y=1 for bo@x.org at news.example.com via ai.languid.web.fetch in /home/me/s.txt'), 'read <url> for <email> at <host> via ai.languid.web.fetch in <path>')
})

test("the tool loop note scrubs someone else's agent and shows the owner's own in full", () => {
  const base = { thread: '3abc', tool: 'web_fetch', count: 3, error: ASKED, args: { url: 'https://news.example.com/today', maxChars: 4000 }, kind: 'error' as const, cause: 'owner-asked', agent: 'bangarang', model: 'languid/inkling-2-small', origin: 'https://languid.ai', agentPath: '/agents/bangarang.languid.ai' }
  const other = toolLoopNote({ ...base, owner: 'someone.bsky.social', own: false })
  assert.match(other.title, /bangarang: web_fetch failed 3 times/)
  assert.match(other.body, /owner someone\.bsky\.social/)
  assert.match(other.body, /error, owner-asked/)
  assert.match(other.body, /saves <host>/)
  assert.doesNotMatch(other.body, /news\.example\.com/)
  assert.match(other.body, /url: text, 30 characters; maxChars: number/)
  assert.match(other.body, /\/admin\/logs\?kind=tool&subject=bangarang/)
  assert.doesNotMatch(other.body, /\?thread=/)
  const own = toolLoopNote({ ...base, owner: 'cameron.example', own: true })
  assert.match(own.body, /news\.example\.com\/today/)
  assert.match(own.body, /\(https:\/\/languid\.ai\/agents\/bangarang\.languid\.ai\?thread=3abc\)/)
})
