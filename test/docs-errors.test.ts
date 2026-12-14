// docs/site/errors.md lists every named error Languid answers API callers with. This test reads the
// source text (no dev stack): each error name src/ sends in a `{ error, message }` body has to be in the
// page's `error` column or in INTERNAL below, and each name in that column has to still be in src/.
//
// The rule: a name counts as sent when src/ has it in one of these spots (PATTERNS):
//   - new XrpcHttpError(<status>, 'Name', …): what methods throw; the server sends { error, message }
//   - an object literal { error: 'Name', message … } or { error: 'Name' }: a body sent directly
//   - new GroupError(…, <status>, 'Name') and new ServiceAuthError('Name', …): turned into the same body
//   - `e.error ?? 'Name'`: the name sent when an error carries none of its own
//   - the routine methods' not-found name: `notFound = 'Name'` and update/deleteMachine(…, 'Name'), with or without options after it
// Every such name is caller-facing unless INTERNAL lists it with the reason.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.resolve(import.meta.dirname, '..')

const PATTERNS: RegExp[] = [
  /new XrpcHttpError\(\s*\d{3}\s*,\s*'([A-Z][A-Za-z]+)'/g,
  /\berror:\s*'([A-Z][A-Za-z]+)'(?=\s*(?:,\s*message\b|\}))/g,
  /new GroupError\([^\n]*?,\s*\d{3},\s*'([A-Z][A-Za-z]+)'\)/g,
  /new ServiceAuthError\(\s*'([A-Z][A-Za-z]+)'/g,
  /\be\.error \?\? '([A-Z][A-Za-z]+)'/g,
  /\bnotFound = '([A-Z][A-Za-z]+)'/g,
  /\b(?:update|delete)Machine\([^\n]*?, '([A-Z][A-Za-z]+)'(?:\)|, \{)/g,
]

/** Names src/ sends that are deliberately not on the page: only Languid's own programs and pages, or the server's operator, see them. */
const INTERNAL: Record<string, string> = {
  // Runners and background workers: the job lease protocol between Languid's own programs.
  LeaseGone: 'a runner or worker lost its job lease',
  // Stripe's webhook (/billing/webhook), called by Stripe only.
  BadSignature: 'the Stripe webhook signature check',
  BadJson: 'the Stripe webhook body',
  // Group hosts and PDSes confirming a space registration (com.atproto.space.confirmRegistration).
  InvalidToken: 'a group host or PDS confirming a registration',
  // The server's operator and the maintainer: admin and ops methods.
  NotAvailable: 'the server has no ops account, a setup problem for its operator',
  FeedbackNotFound: 'the maintainer answering shared feedback',
  NotShared: 'the maintainer answering shared feedback',
  NoReply: 'the maintainer re-sending an owner the notice for a feedback reply',
  ErrorNotFound: "the maintainer's ops error log",
  NotEnabled: 'admin sign-in links on a self-hosted server',
  TooMany: 'admin sign-in links on a self-hosted server',
  OwnerNotFound: 'admin credit settings',
  // Languid's own clients (pi in a terminal) running a turn: ai.languid.model.stream, tool.stream, tool.execute.
  IncompatibleClient: "an old pi or languid client; the message says to update",
  ToolAlreadyRan: "Languid's clients running a recorded tool call",
  ToolBusy: "Languid's clients running a recorded tool call",
  ToolNotCurrent: "Languid's clients running a recorded tool call",
  // The web app's own pages (same-origin only): chat, API keys and model connections.
  AccountChanged: 'the web chat page, after signing in as someone else',
  AlreadySent: 'the web chat page',
  ImageNotFound: 'the web chat page',
  KeyNotFound: 'the API keys settings page',
  TooManyKeys: 'the API keys settings page',
  Unavailable: 'the model connections page connecting OpenRouter',
  // Sign-in pages and install downloads, read by browsers, `languid login` and the install script.
  SignInUnavailable: 'the sign-in pages',
  LoginFailed: 'the sign-in pages',
  ReleaseUnavailable: 'the install script download',
}

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })

/** Every error name src/ sends, by PATTERNS. */
function sentNames(): Set<string> {
  const names = new Set<string>()
  for (const file of walk(path.join(root, 'src'))) {
    const text = fs.readFileSync(file, 'utf8')
    for (const re of PATTERNS) for (const m of text.matchAll(re)) names.add(m[1])
  }
  return names
}

/** The names in the first column of every table on the page: each `400 Name` or `Name` in backticks. */
function documentedNames(): Set<string> {
  const md = fs.readFileSync(path.join(root, 'docs/site/errors.md'), 'utf8')
  const names = new Set<string>()
  for (const line of md.split('\n')) {
    if (!line.startsWith('|') || /^\|\s*-/.test(line)) continue
    const first = line.split('|')[1] ?? ''
    for (const m of first.matchAll(/`(?:\d{3} )?([A-Z][A-Za-z]+)`/g)) names.add(m[1])
  }
  return names
}

test('the scan finds the errors every API caller can get', () => {
  const sent = sentNames()
  for (const name of ['InvalidRequest', 'AuthRequired', 'AgentNotFound', 'BudgetExhausted', 'RateLimitExceeded', 'MachineNotFound', 'BadJwt', 'GroupNotFound'])
    assert.ok(sent.has(name), `the scan no longer finds ${name}: PATTERNS needs updating`)
})

test('every error name src/ sends is on docs/site/errors.md or listed as internal', () => {
  const documented = documentedNames()
  const missing = [...sentNames()].filter((n) => !documented.has(n) && !Object.hasOwn(INTERNAL, n)).sort()
  assert.deepEqual(missing, [], `add these to docs/site/errors.md, or to INTERNAL with a reason: ${missing.join(', ')}`)
})

test('every error on docs/site/errors.md is still sent by src/', () => {
  const sent = sentNames()
  const gone = [...documentedNames()].filter((n) => !sent.has(n)).sort()
  assert.deepEqual(gone, [], `src/ no longer sends these: take them off docs/site/errors.md: ${gone.join(', ')}`)
})

test('INTERNAL lists only names src/ sends and the page leaves out', () => {
  const sent = sentNames()
  const documented = documentedNames()
  const stale = Object.keys(INTERNAL).filter((n) => !sent.has(n) || documented.has(n)).sort()
  assert.deepEqual(stale, [], `remove these from INTERNAL: ${stale.join(', ')}`)
})
