// Every code example in the public docs (docs/site/*.md) is checked, so the docs can't drift from the service.
//
// Without the dev stack: JSON parses; JavaScript and the scripts in HTML blocks parse; Python parses; and every
// request to an ai.languid.* XRPC method, in an `http` block or a curl command, names a method with a lexicon,
// uses GET for a query and POST for a procedure, and sends only parameters and a body that lexicon accepts.
// Against the dev stack: the Developer API page's curl commands, JavaScript and Python run for real, with an API
// key minted for a test owner and the agent on a scripted model that costs nothing. Each answer must have every
// field the example answer under it shows.
//
// To leave a block out, put `<!-- example: skip (the reason) -->` on the line before its fence.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { jsonToLex, Lexicons, type LexiconDoc } from '@atproto/lexicon'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { scaled } from './wait.ts'

const root = path.resolve(import.meta.dirname, '..')
const siteDir = path.join(root, 'docs/site')
const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

export interface Block {
  file: string
  line: number
  lang: string
  code: string
  skip?: string
}

/** The fenced code blocks of a Markdown file, indented ones (in list items) included. */
export function codeBlocks(file: string, md: string): Block[] {
  const lines = md.split('\n')
  const out: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(`{3,})([\w-]*)\s*$/.exec(lines[i])
    if (!open) continue
    const [, indent, fence, lang] = open
    let prev = i - 1
    while (prev >= 0 && !lines[prev].trim()) prev--
    const skip = prev >= 0 ? /<!--\s*example:\s*skip\s*\(([^)]+)\)\s*-->/.exec(lines[prev])?.[1] : undefined
    const body: string[] = []
    let j = i + 1
    for (; j < lines.length && !(lines[j].trim() === fence); j++) body.push(lines[j].startsWith(indent) ? lines[j].slice(indent.length) : lines[j])
    out.push({ file, line: i + 1, lang: lang.toLowerCase(), code: body.join('\n'), ...(skip ? { skip } : {}) })
    i = j
  }
  return out
}

const pages = fs.readdirSync(siteDir).filter((f) => f.endsWith('.md')).sort()
const blocks = pages.flatMap((f) => codeBlocks(f, fs.readFileSync(path.join(siteDir, f), 'utf8')))
const at = (b: Block) => `docs/site/${b.file}:${b.line}`

const lexDocs = fs.readdirSync(path.join(root, 'lexicons')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(root, 'lexicons', f), 'utf8')) as LexiconDoc)
const lex = new Lexicons(lexDocs)
const methodOf = (nsid: string) => {
  const main = lexDocs.find((d) => d.id === nsid)?.defs.main as { type: string; parameters?: { properties: Record<string, { type: string }>; required?: string[] } } | undefined
  return main && (main.type === 'query' || main.type === 'procedure') ? main : undefined
}

/** A documented example's placeholders made into values a lexicon accepts: `…` in an ID, `<run>` in a query. */
function concrete(v: unknown): unknown {
  if (typeof v === 'string') return v.replace(/^at:\/\/…/, 'at://did:plc:example').replace(/did:plc:…/g, 'did:plc:example').replace(/…/g, 'x')
  if (Array.isArray(v)) return v.map(concrete)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, concrete(x)]))
  return v
}

/** Whether a request to `nsid` with these parts is one the method's lexicon accepts; the problems, if not. */
export function checkRequest(nsid: string, method: string, params: Record<string, string>, body: unknown): string[] {
  if (!nsid.startsWith('ai.languid.')) return []
  const m = methodOf(nsid)
  if (!m) return [`${nsid} has no lexicon in lexicons/`]
  const problems: string[] = []
  const want = m.type === 'query' ? 'GET' : 'POST'
  if (method !== want) problems.push(`${nsid} is a ${m.type}: use ${want}, not ${method}`)
  const props = m.parameters?.properties ?? {}
  for (const [k, v] of Object.entries(params)) {
    if (!(k in props)) problems.push(`${nsid} has no parameter ${k}`)
    else if (props[k].type === 'integer' && !/^(-?\d+|<[^>]+>)$/.test(v)) problems.push(`${nsid}: ${k} must be a whole number, not ${v}`)
  }
  for (const k of m.parameters?.required ?? []) if (!(k in params)) problems.push(`${nsid} needs the parameter ${k}`)
  if (m.type === 'procedure' && body !== undefined) {
    try {
      lex.assertValidXrpcInput(nsid, jsonToLex(concrete(body) as never))
    } catch (e) {
      problems.push(`${nsid} doesn't accept this body: ${(e as Error).message}`)
    }
  }
  return problems
}

/** The words of the shell command starting at `from`, quoted strings kept whole (they may span lines), up to an unquoted line end. */
function shellWords(cmd: string, from = 0): string[] {
  const words: string[] = []
  let cur = ''
  let has = false
  for (let i = from; i < cmd.length; i++) {
    const c = cmd[i]
    if (c === "'" || c === '"') {
      let j = i + 1
      for (; j < cmd.length && cmd[j] !== c; j++) cur += c === '"' && cmd[j] === '\\' ? cmd[++j] : cmd[j]
      i = j
      has = true
    } else if (c === '\\' && cmd[i + 1] === '\n') i++
    else if (c === '\n' || c === '|' || c === ';') break
    else if (/\s/.test(c)) {
      if (has) words.push(cur)
      cur = ''
      has = false
    } else {
      cur += c
      has = true
    }
  }
  if (has) words.push(cur)
  return words
}

export interface Curl {
  method: string
  url: string
  headers: Record<string, string>
  params: Record<string, string>
  body?: string
}

/** The curl commands in a shell block, read the way curl reads them. */
export function curls(code: string): Curl[] {
  return [...code.matchAll(/^[ \t]*curl\s/gm)]
    .map((m) => {
      const w = shellWords(code, m.index).slice(1)
      const c: Curl = { method: '', url: '', headers: {}, params: {} }
      let get = false
      const encoded: string[] = []
      for (let i = 0; i < w.length; i++) {
        const a = w[i]
        if (a === '-H' || a === '--header') {
          const [k, ...v] = w[++i].split(':')
          c.headers[k.trim().toLowerCase()] = v.join(':').trim()
        } else if (a === '-d' || a === '--data' || a === '--data-raw') c.body = w[++i]
        else if (a === '--data-urlencode') encoded.push(w[++i])
        else if (a === '-X' || a === '--request') c.method = w[++i]
        else if (a === '--get' || a === '-G') get = true
        else if (!a.startsWith('-')) c.url = a
      }
      const u = URL.parse(c.url.replace('@SERVICE@', 'https://service.example'))
      for (const [k, v] of u?.searchParams ?? []) c.params[k] = v
      for (const e of encoded) {
        const [k, ...v] = e.split('=')
        c.params[k] = v.join('=')
      }
      c.method ||= get || (c.body === undefined && !encoded.length) ? 'GET' : 'POST'
      return c
    })
}

const nsidIn = (url: string) => /\/xrpc\/([a-zA-Z][\w.-]+)/.exec(url)?.[1]

function parseJsonBlock(code: string): string | undefined {
  try {
    JSON.parse(code)
    return undefined
  } catch {
    // Several records, one a line (a run's events).
    const lines = code.split('\n').filter((l) => l.trim())
    for (const l of lines) {
      try {
        JSON.parse(l)
      } catch (e) {
        return (e as Error).message
      }
    }
    return undefined
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-docs-examples-'))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))

function nodeParses(code: string, module: boolean): string | undefined {
  const file = path.join(tmp, `${crypto.randomUUID()}.${module ? 'mjs' : 'cjs'}`)
  fs.writeFileSync(file, code)
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  return r.status === 0 ? undefined : r.stderr.split('\n').find((l) => /Error/.test(l)) ?? r.stderr
}

/** spawnSync's answer, without blocking: the service under test runs in this process. */
function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeout?: number }): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: opts.env, timeout: opts.timeout })
    let stdout = ''
    let stderr = ''
    p.stdout.on('data', (d) => (stdout += d))
    p.stderr.on('data', (d) => (stderr += d))
    p.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : undefined

test('the docs have code examples to check', () => {
  assert.ok(blocks.length > 50, `found only ${blocks.length} code blocks`)
  for (const b of blocks.filter((b) => b.skip !== undefined)) assert.ok(b.skip!.trim().length >= 5, `${at(b)}: say why the example is skipped`)
})

test('every JSON example parses', () => {
  const bad = blocks.filter((b) => b.lang === 'json' && !b.skip).flatMap((b) => {
    const e = parseJsonBlock(b.code)
    return e ? [`${at(b)}: ${e}`] : []
  })
  assert.deepEqual(bad, [])
})

test('every JavaScript example parses', () => {
  const bad: string[] = []
  for (const b of blocks.filter((b) => !b.skip)) {
    if (['js', 'javascript', 'mjs'].includes(b.lang)) {
      // A snippet that uses a top-level await or import is a module; anything else must parse as a plain script too.
      const e = nodeParses(b.code, /\bawait\b|^\s*(import|export)\s/m.test(b.code))
      if (e) bad.push(`${at(b)}: ${e}`)
    }
    if (b.lang === 'html') {
      for (const m of b.code.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
        const e = nodeParses(m[1], false)
        if (e) bad.push(`${at(b)} (script): ${e}`)
      }
    }
  }
  assert.deepEqual(bad, [])
})

test('every Python example parses', { skip: !python && 'python3 is not installed' }, () => {
  const bad = blocks.filter((b) => ['python', 'py'].includes(b.lang) && !b.skip).flatMap((b) => {
    const r = spawnSync(python!, ['-I', '-c', 'import ast, sys; ast.parse(sys.stdin.read())'], { input: b.code, encoding: 'utf8' })
    return r.status === 0 ? [] : [`${at(b)}: ${r.stderr.trim().split('\n').pop()}`]
  })
  assert.deepEqual(bad, [])
})

test('every request in an http example matches its method\'s lexicon', () => {
  const bad: string[] = []
  let checked = 0
  for (const b of blocks.filter((b) => b.lang === 'http' && !b.skip)) {
    const [first, ...rest] = b.code.split('\n')
    const req = /^(GET|POST|PUT|DELETE)\s+(\S+)/.exec(first)
    if (!req) {
      // Headers alone.
      for (const l of [first, ...rest].filter((l) => l.trim())) if (!/^[\w-]+:\s*\S/.test(l)) bad.push(`${at(b)}: neither a request line nor a header: ${l}`)
      continue
    }
    const url = new URL(req[2], 'https://service.example')
    const text = rest.join('\n').trim()
    let body: unknown
    if (text) {
      try {
        body = JSON.parse(text)
      } catch (e) {
        bad.push(`${at(b)}: the body isn't JSON: ${(e as Error).message}`)
        continue
      }
    }
    const nsid = nsidIn(url.pathname)
    if (!nsid) continue
    checked++
    bad.push(...checkRequest(nsid, req[1], Object.fromEntries(url.searchParams), body).map((p) => `${at(b)}: ${p}`))
  }
  assert.ok(checked >= 10, `checked only ${checked} http requests`)
  assert.deepEqual(bad, [])
})

test('every curl example matches its method\'s lexicon and sends JSON the way the service reads it', () => {
  const bad: string[] = []
  let checked = 0
  for (const b of blocks.filter((b) => ['sh', 'bash', 'shell', 'console'].includes(b.lang) && !b.skip)) {
    for (const c of curls(b.code)) {
      checked++
      let body: unknown
      if (c.body !== undefined) {
        try {
          body = JSON.parse(c.body)
        } catch (e) {
          bad.push(`${at(b)}: the body isn't JSON: ${(e as Error).message}`)
        }
        if (c.headers['content-type'] !== 'application/json') bad.push(`${at(b)}: a JSON body needs -H 'Content-Type: application/json'`)
      }
      const nsid = nsidIn(c.url)
      if (nsid) {
        bad.push(...checkRequest(nsid, c.method, c.params, body).map((p) => `${at(b)}: ${p}`))
        if (nsid.startsWith('ai.languid.') && !/^Bearer \$LANGUID_API_KEY$/.test(c.headers.authorization ?? '')) bad.push(`${at(b)}: sign in with -H "Authorization: Bearer $LANGUID_API_KEY"`)
        // A self-hosted Languid has its own address: the page shows the reader's (@SERVICE@).
        if (!c.url.startsWith('@SERVICE@/')) bad.push(`${at(b)}: write Languid's address as @SERVICE@, not ${new URL(c.url, 'https://x').origin}`)
      }
    }
  }
  assert.ok(checked >= 10, `checked only ${checked} curl commands`)
  assert.deepEqual(bad, [])
})

test('the checks catch a wrong example', () => {
  assert.deepEqual(checkRequest('ai.languid.approval.list', 'POST', { agent: 'scout' }, undefined), ['ai.languid.approval.list is a query: use GET, not POST'])
  assert.match(checkRequest('ai.languid.agent.getRun', 'GET', { run: 'r', since: 'soon' }, undefined).join(), /whole number/)
  assert.match(checkRequest('ai.languid.agent.getRun', 'GET', { since: '0' }, undefined).join(), /needs the parameter run/)
  assert.match(checkRequest('ai.languid.approval.answer', 'POST', {}, { agent: 'scout', request: 'at://…/x/y', approved: 'yes' }).join(), /doesn't accept this body/)
  assert.match(checkRequest('ai.languid.agent.nope', 'GET', {}, undefined).join(), /no lexicon/)
  assert.deepEqual(checkRequest('com.atproto.repo.getRecord', 'GET', {}, undefined), [])
  const [c] = curls(`curl --get @SERVICE@/xrpc/ai.languid.agent.getRun \\\n  -H "Authorization: Bearer $LANGUID_API_KEY" \\\n  --data-urlencode 'run=r1' --data-urlencode 'since=0'`)
  assert.deepEqual({ method: c.method, params: c.params }, { method: 'GET', params: { run: 'r1', since: '0' } })
  assert.equal(nodeParses('const x = ', false) !== undefined, true)
  assert.equal(parseJsonBlock('{ "a": 1 }\n{ "b": 2 }'), undefined)
  assert.ok(parseJsonBlock('{ "a": … }'))
})

// ---- The Developer API page, run for real ----

/** Only the keys of a documented answer: its values are examples. */
const keysOf = (json: string) => Object.keys(JSON.parse(json) as object).sort()

test('the Developer API examples run against the service', { skip: skipWithoutStack(up), timeout: scaled(120_000) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-docs-run-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createApiKey } = await import('../src/api-keys.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `dx${sfx}.test`)
  const entry = await createAgent(state, `scout${sfx}`)
  const made = createApiKey(state, { did: state.owner!.did, handle: state.owner!.handle }, 'Docs examples')
  assert.ok(!('error' in made))
  saveState(state)
  const faux = fauxProvider({ tokensPerSecond: 400 })
  const models = createModels()
  models.setProvider(faux.provider)
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as { port: number }).port}`
  t.after(async () => {
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => undefined)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  await new LanguidClient(url, token, entry.name).setModel(faux.provider.id, faux.getModel().id)
  const reply = (text: string) => faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage([fauxText(text)])))

  const page = codeBlocks('developer-api.md', fs.readFileSync(path.join(siteDir, 'developer-api.md'), 'utf8'))
  const env = { ...process.env, LANGUID_API_KEY: made.key, LANGUID_URL: url, AGENT: entry.name }
  const docRun = 'a04b7288-9a98-43e5-927d-37e65d054fa0'
  let lastRun = ''
  // Answering an approval needs one waiting, which needs a computer: its request is checked against the lexicon above.
  const notRun = new Set(['ai.languid.approval.answer'])
  let ran = 0
  for (let i = 0; i < page.length; i++) {
    const b = page[i]
    const [c] = ['sh', 'bash'].includes(b.lang) ? curls(b.code) : []
    if (!c || b.skip || notRun.has(nsidIn(c.url) ?? '')) continue
    reply('Here are three names for a snail: Shelly, Slime and Turbo.')
    const cmd = b.code.replaceAll('@SERVICE@', url).replace(/\bscout\b/g, entry.name).replaceAll(docRun, lastRun).replace(/^(\s*)curl /m, `$1curl -sS -w '\\n%{http_code}' `)
    const r = await run('sh', ['-c', cmd], { env, timeout: 30_000 })
    const out = r.stdout.trimEnd().split('\n')
    const status = Number(out.pop())
    const text = out.join('\n')
    assert.equal(r.status, 0, `${at(b)}: ${r.stderr}`)
    assert.ok(status >= 200 && status < 300, `${at(b)}: HTTP ${status} ${text}`)
    const answer = JSON.parse(text) as Record<string, unknown>
    if (typeof answer.run === 'string' && answer.run) lastRun = answer.run
    // The example answer just after the command: every field it shows must come back.
    const shown = page[i + 1]?.lang === 'json' ? page[i + 1] : undefined
    if (shown) for (const k of keysOf(shown.code)) assert.ok(k in answer, `${at(b)}: the answer has no ${k}, which ${at(shown)} shows`)
    ran++
  }
  assert.ok(ran >= 4, `ran only ${ran} curl examples`)

  const script = (lang: string) => {
    const b = page.find((b) => b.lang === lang && /ai\.languid\.agent\.run/.test(b.code))
    assert.ok(b, `developer-api.md has a ${lang} script`)
    return b
  }
  const js = script('js')
  const jsFile = path.join(tmp, 'ask.mjs')
  fs.writeFileSync(jsFile, js.code)
  reply('Shelly, Slime and Turbo.')
  const node = await run(process.execPath, [jsFile, 'Give me three ideas for naming a snail.'], { env, timeout: 60_000 })
  assert.equal(node.status, 0, `${at(js)}: ${node.stderr}`)
  assert.match(node.stdout, /Shelly, Slime and Turbo/, at(js))
  assert.match(node.stderr, /^Thread \S+/, at(js))

  if (python) {
    const py = script('python')
    const pyDir = fs.mkdtempSync(path.join(tmp, 'py-'))
    fs.writeFileSync(path.join(pyDir, 'ask.py'), py.code)
    // The page says to install requests; when it isn't, a stand-in with the same calls runs the script.
    const shim = path.join(tmp, 'shim')
    if (spawnSync(python, ['-c', 'import requests']).status !== 0) {
      fs.mkdirSync(shim, { recursive: true })
      fs.writeFileSync(path.join(shim, 'requests.py'), REQUESTS_SHIM)
    }
    reply('Shelly, Slime and Turbo.')
    const r = await run(python, [path.join(pyDir, 'ask.py'), 'Give me three ideas for naming a snail.'], { env: { ...env, PYTHONPATH: shim }, timeout: 60_000 })
    assert.equal(r.status, 0, `${at(py)}: ${r.stderr}`)
    assert.match(r.stdout, /Shelly, Slime and Turbo/, at(py))
  }
})

/** Enough of the requests library for the docs' script: get and post with params, json, headers and timeout. */
const REQUESTS_SHIM = `
import json as _json, urllib.request, urllib.parse, urllib.error

class Response:
    def __init__(self, status, headers, body):
        self.status_code, self.headers, self.text = status, headers, body.decode()
        self.ok = 200 <= status < 400
    def json(self):
        return _json.loads(self.text)

def _send(method, url, params=None, json=None, headers=None, timeout=None):
    if params:
        url += "?" + urllib.parse.urlencode(params)
    data = None
    headers = dict(headers or {})
    if json is not None:
        data = _json.dumps(json).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return Response(r.status, {k.lower(): v for k, v in r.headers.items()}, r.read())
    except urllib.error.HTTPError as e:
        return Response(e.code, {k.lower(): v for k, v in e.headers.items()}, e.read())

def get(url, params=None, headers=None, timeout=None):
    return _send("GET", url, params=params, headers=headers, timeout=timeout)

def post(url, json=None, headers=None, timeout=None):
    return _send("POST", url, json=json, headers=headers, timeout=timeout)
`
