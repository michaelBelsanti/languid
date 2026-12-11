// Reference docs made from the code, and the docs pages that list what the code has:
// - the method reference (/docs/reference/<nsid>): a page per method lexicon, every link on it lands, and its curl
//   example sends what the lexicon accepts;
// - commands.md and server-commands.md: a row for every `languid` command in the CLI's help, and no row for one
//   that doesn't exist;
// - records.md: every collection in src/records.ts;
// - the routes agents use: /llms.txt, /llms-full.txt and their /.well-known copies, each page's Markdown and raw
//   lexicon, and the Link and X-Llms-Txt headers.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { jsonToLex, Lexicons, type LexiconDoc } from '@atproto/lexicon'
import { COMMANDS, COMMAND_NAMES } from '../src/cli-usage.ts'
import { DOC_PAGES, docAt, docMarkdown, docsPage, docsSearchJson, llmsFullTxt, llmsTxt, referenceDocAt, referenceDocs, renderDoc, sitemapXml } from '../src/docs.ts'
import { referenceExample, referenceMethods } from '../src/docs-reference.ts'
import { NSID } from '../src/records.ts'
import { skipWithoutStack } from './stack.ts'

const root = path.resolve(import.meta.dirname, '..')
const ORIGIN = 'https://languid.ai'
const lexDocs = fs.readdirSync(path.join(root, 'lexicons')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(root, 'lexicons', f), 'utf8')) as LexiconDoc)

test('every method lexicon has a reference page, listed on /docs/reference, llms.txt, search and the sitemap', () => {
  const methods = lexDocs.filter((d) => d.id.startsWith('ai.languid.') && ['query', 'procedure'].includes(d.defs.main?.type ?? '')).map((d) => d.id).sort()
  assert.deepEqual(referenceMethods(), methods)
  assert.ok(methods.includes('ai.languid.agent.run') && methods.includes('ai.languid.session.get'), 'the Developer API methods have lexicons')
  const index = docMarkdown(DOC_PAGES.find((p) => p.slug === 'reference')!, ORIGIN)
  const llms = llmsTxt(ORIGIN)
  const search = JSON.parse(docsSearchJson(ORIGIN)) as { sections: { href: string }[] }
  const sitemap = sitemapXml(ORIGIN)
  for (const nsid of methods) {
    assert.ok(index.includes(`(/docs/reference/${nsid})`), `/docs/reference lists ${nsid}`)
    assert.ok(llms.includes(`${ORIGIN}/docs/reference/${nsid}.md`), `llms.txt lists ${nsid}`)
    assert.ok(search.sections.some((s) => s.href === `/docs/reference/${nsid}`), `search finds ${nsid}`)
    assert.ok(sitemap.includes(`${ORIGIN}/docs/reference/${nsid}<`), `the sitemap lists ${nsid}`)
  }
})

test('each method page renders, links only to pages and headings that exist, and its example matches the lexicon', () => {
  const lex = new Lexicons(lexDocs)
  const lands = (href: string, ids: Set<string>) => {
    const [p, hash] = href.split('#')
    if (!p) return ids.has(hash)
    const target = referenceDocAt(p)?.doc ?? docAt(p)?.doc
    if (!target) return /^\/docs\/reference\/[\w.]+\.json$/.test(p) && !!referenceDocAt(p)
    if (!hash) return true
    return new Set(renderDoc(docMarkdown(target, ORIGIN)).headings.concat(renderDoc(docMarkdown(target, ORIGIN)).subheads).map((h) => h.id)).has(hash)
  }
  for (const doc of referenceDocs()) {
    const md = docMarkdown(doc, ORIGIN)
    const r = renderDoc(md)
    const ids = new Set([...r.headings, ...r.subheads].map((h) => h.id))
    for (const m of r.html.matchAll(/href="([^"]+)"/g)) {
      const href = m[1].replace(/&amp;/g, '&')
      if (/^https?:/.test(href)) continue
      assert.ok(lands(href, ids), `${doc.title}: ${href} lands nowhere`)
    }
    const page = docsPage(doc, ORIGIN)
    assert.equal(page.status, 200)
    assert.match(String(page.body), /<a href="\/docs\/reference" [^>]*aria-current="page">Method reference<\/a>/, `${doc.title}: the sidebar marks Method reference`)
    assert.ok(String(page.body).includes(`<link rel="alternate" type="text/markdown" href="/docs/reference/${doc.title}.md">`))
    const ex = referenceExample(doc.title)
    if (ex.body) lex.assertValidXrpcInput(doc.title, jsonToLex(ex.body as never))
    const main = lexDocs.find((d) => d.id === doc.title)!.defs.main as { parameters?: { required?: string[] } }
    for (const k of main.parameters?.required ?? []) assert.ok(ex.params && k in ex.params, `${doc.title}: the example sends ${k}`)
  }
})

// ---- commands ----

/** The command words of a usage line or a docs row (`languid train episodes mark-bad <handle>` → `train episodes mark-bad`), one per `a|b` choice. */
export function commandPaths(syntax: string): string[] {
  let paths = ['']
  for (const w of syntax.replace(/^(languid|@LOGIN@)\s*/, (m) => (m.startsWith('@') ? 'login ' : '')).split(/\s+/)) {
    const choices = w.split(/\\?\|/)
    if (!choices.every((c) => /^[a-z][a-z0-9-]*$/.test(c))) break
    paths = paths.flatMap((p) => choices.map((c) => (p ? `${p} ${c}` : c)))
  }
  return paths.map((p) => p || 'chat')
}

const usagePaths = new Set(
  Object.values(COMMANDS)
    .flat()
    .filter((l) => !/^\s/.test(l))
    .map((l) => /^(.*?\S)\s{2,}/.exec(l)?.[1] ?? l)
    .filter((s) => s.startsWith('languid'))
    .flatMap(commandPaths),
)
const docRows = ['commands.md', 'server-commands.md'].flatMap((f) =>
  [...fs.readFileSync(path.join(root, 'docs/site', f), 'utf8').matchAll(/^\| `((?:languid|@LOGIN@)[^`]*)`/gm)].flatMap((m) => commandPaths(m[1]).map((p) => ({ file: f, row: m[1], path: p }))),
)

test('commandPaths reads usage lines and docs rows', () => {
  assert.deepEqual(commandPaths('languid routines enable|disable <handle> <rkey>'), ['routines enable', 'routines disable'])
  assert.deepEqual(commandPaths('languid errors resolve\\|ack\\|reopen <signature>'), ['errors resolve', 'errors ack', 'errors reopen'])
  assert.deepEqual(commandPaths('languid [chat] [handle]'), ['chat'])
  assert.deepEqual(commandPaths('@LOGIN@'), ['login'])
  assert.deepEqual(commandPaths('languid --version'), ['chat'])
})

test('every languid command in the CLI help has a row on Commands or Server commands', () => {
  const documented = docRows.map((r) => r.path)
  const missing = [...usagePaths].filter((u) => u !== 'chat' && !documented.some((d) => d === u || d.startsWith(`${u} `)))
  assert.deepEqual(missing, [], 'add a row for each to docs/site/commands.md (owners) or server-commands.md (the server\'s owner)')
})

test('every command row on Commands and Server commands names a command the CLI has', () => {
  const known = [...usagePaths]
  // A row may document a subcommand the help shows only as an argument (`languid computer tokens [revoke <id>]`).
  const exists = (p: string) => p === 'chat' || known.some((u) => u === p || u.startsWith(`${p} `) || p.startsWith(`${u} `) ) || (COMMAND_NAMES.has(p) && !p.includes(' '))
  const bad = docRows.filter((r) => !exists(r.path)).map((r) => `${r.file}: ${r.row}`)
  assert.deepEqual(bad, [])
})

// ---- records ----

test('every collection in src/records.ts is on the Records page', () => {
  const md = fs.readFileSync(path.join(root, 'docs/site/records.md'), 'utf8')
  const missing = Object.entries(NSID).filter(([, nsid]) => !new RegExp(`${nsid.replaceAll('.', '\\.')}(?![\\w.])`).test(md)).map(([k, nsid]) => `${k}: ${nsid}`)
  assert.deepEqual(missing, [])
})

// ---- what agents read ----

test('llms-full.txt has every page in full, then the reference', () => {
  const full = llmsFullTxt(ORIGIN)
  for (const p of DOC_PAGES) assert.ok(full.includes(`<page title="${p.title}" url="${ORIGIN}${p.slug ? `/docs/${p.slug}` : '/docs'}">`), p.title)
  assert.ok(full.includes(docMarkdown(DOC_PAGES.find((p) => p.slug === 'developer-api')!, ORIGIN).trim()))
  assert.ok(full.includes('<page title="ai.languid.agent.run"'))
  assert.ok(!full.includes('@SERVICE@'))
  assert.match(llmsTxt(ORIGIN), /\/llms-full\.txt/)
  assert.match(llmsTxt(ORIGIN), /\/llms-docs\.txt/)
  const docsOnly = llmsFullTxt(ORIGIN, false)
  assert.ok(docsOnly.includes('<page title="Developer API"') && !docsOnly.includes('<page title="ai.languid.agent.run"'))
  assert.ok(docsOnly.length < full.length, 'the docs alone are smaller')
})

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('the service serves llms.txt, llms-full.txt, reference pages and raw lexicons, with headers agents look for', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-docs-ref-'))
  const { createService } = await import('../src/server.ts')
  const svc = createService({ host: '127.0.0.1', port: 0, token: crypto.randomBytes(16).toString('hex') })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as { port: number }).port}`
  t.after(async () => {
    await svc.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  for (const p of ['/llms.txt', '/.well-known/llms.txt', '/llms-full.txt', '/.well-known/llms-full.txt', '/llms-docs.txt']) {
    const r = await fetch(`${url}${p}`)
    assert.equal(r.status, 200, p)
    assert.match(r.headers.get('content-type') ?? '', /text\/markdown/, p)
    assert.match(await r.text(), /full|docs/.test(p) ? /<page title="Developer API"/ : /## Method reference/, p)
  }
  const html = await fetch(`${url}/docs/developer-api`)
  assert.equal(html.status, 200)
  assert.match(html.headers.get('link') ?? '', /<\/docs\/developer-api\.md>; rel="alternate"; type="text\/markdown"/)
  assert.match(html.headers.get('link') ?? '', /<\/llms\.txt>; rel="llms-txt"/)
  assert.match(html.headers.get('link') ?? '', /<\/llms-full\.txt>; rel="llms-full-txt"/)
  assert.equal(html.headers.get('x-llms-txt'), '/llms.txt')
  assert.match(await html.text(), /<link rel="alternate" type="text\/markdown" href="\/docs\/developer-api\.md">/)
  const method = await fetch(`${url}/docs/reference/ai.languid.agent.run`)
  assert.equal(method.status, 200)
  assert.match(await method.text(), /<h1[^>]*>ai\.languid\.agent\.run<\/h1>/)
  const md = await fetch(`${url}/docs/reference/ai.languid.agent.run.md`)
  assert.match(await md.text(), /^# ai\.languid\.agent\.run/)
  const json = await fetch(`${url}/docs/reference/ai.languid.agent.run.json`)
  assert.match(json.headers.get('content-type') ?? '', /application\/json/)
  assert.equal(((await json.json()) as { id: string }).id, 'ai.languid.agent.run')
  assert.equal((await fetch(`${url}/docs/reference/ai.languid.nope.run`)).status, 404)
  assert.equal((await fetch(`${url}/docs/reference/ai.languid.memory.block.json`)).status, 404, 'records have no reference page')
  assert.equal((await fetch(`${url}/api/docs-search-miss`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: 'webhooks' }) })).status, 204)
})

test('a docs search that finds nothing is logged without anything personal', async () => {
  const { searchMiss } = await import('../src/routes/docs.ts')
  assert.equal(searchMiss('  Webhook   SECRET '), 'webhook secret')
  assert.equal(searchMiss('a'), undefined)
  assert.equal(searchMiss('me@example.com'), undefined)
  assert.equal(searchMiss('call 5551234567'), undefined)
  assert.equal(searchMiss('x'.repeat(81)), undefined)
  assert.equal(searchMiss(42), undefined)
  const { DOCS_JS } = await import('../src/web.ts')
  assert.match(DOCS_JS, /fetch\('\/api\/docs-search-miss'/)
})
