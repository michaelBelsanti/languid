// Every link in the docs, and every /docs link the app shows, has to land somewhere: a docs page
// and a heading on it, or a page in the app.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { DOC_PAGES, docAt, docMarkdown, docRedirect, referenceDocAt, referenceDocs, renderDoc, type DocPage } from '../src/docs.ts'

const root = path.resolve(import.meta.dirname, '..')
const ORIGIN = 'https://languid.test'

/** Pages in the app the docs may link to. /agent/<page> goes to the agent you last opened. */
const APP_PAGES = new Set([
  '/', '/home', '/profile', '/about', '/settings', '/settings/apps', '/settings/apps/bluesky', '/settings/apps/tangled', '/settings/api-keys', '/feedback', '/inbox', '/computers', '/billing', '/usage', '/settings/apps/discord', '/settings/apps/telegram', '/notifications', '/whats-new', '/signup', '/install', '/android/languid.apk', '/desktop/download/windows', '/desktop/download/macos', '/desktop/download/linux', '/llms.txt', '/llms-full.txt', '/llms-docs.txt', '/mcp', '/what-we-collect', '/analytics',
  '/agents', '/settings/models', '/settings/compute', '/settings/compute/languid', '/settings/credits', '/settings/notifications', '/settings/groups', '/settings/chatgpt', '/settings/tools',
  '/agent', '/agent/settings', '/agent/memory', '/agent/apps', '/agent/routines', '/agent/wakeups', '/agent/machines', '/agent/activity', '/agent/records', '/agent/evals', '/agent/standards',
])

const ids = new Map<string, Set<string>>()
const idsOf = (slug: string) => {
  let s = ids.get(slug)
  if (!s) {
    const doc = DOC_PAGES.find((p) => p.slug === slug) ?? referenceDocs().find((p) => p.slug === slug)!
    const { html } = renderDoc(docMarkdown(doc, ORIGIN))
    ids.set(slug, (s = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))))
  }
  return s
}

/** Why a link goes nowhere, or undefined when it lands. */
function broken(href: string, from: string): string | undefined {
  if (/^(https?:|mailto:)/.test(href) && !href.startsWith(ORIGIN)) return undefined
  const url = new URL(href, `${ORIGIN}${from}`)
  if (url.origin !== ORIGIN) return undefined
  if (url.pathname.startsWith('/docs')) {
    // A page that moved (old What's new entries link /docs/machines): the redirect lands on its new page; old headings are gone.
    const moved = docRedirect(url.pathname)
    if (moved) return docAt(moved) ? undefined : `${url.pathname} redirects to ${moved}, which isn't a page`
    const method = referenceDocAt(url.pathname)
    const at = method ? { doc: method.doc, markdown: method.as !== 'page' } : docAt(url.pathname)
    if (!at) return `no docs page at ${url.pathname}`
    const id = url.hash.slice(1)
    if (id && !at.markdown && !idsOf(at.doc.slug).has(id)) return `no #${id} on ${url.pathname}`
    return undefined
  }
  if (!APP_PAGES.has(url.pathname)) return `${url.pathname} isn't a page in the app`
  return undefined
}

test('every link in the docs lands on a page and heading that exist', () => {
  const problems: string[] = []
  for (const doc of [...DOC_PAGES, ...referenceDocs()] as DocPage[]) {
    const from = doc.slug ? `/docs/${doc.slug}` : '/docs'
    const { html } = renderDoc(docMarkdown(doc, ORIGIN))
    for (const [, href] of html.matchAll(/<a href="([^"]+)"/g)) {
      const why = broken(href.replaceAll('&amp;', '&'), from)
      if (why) problems.push(`${doc.file}: ${href}: ${why}`)
    }
  }
  assert.deepEqual(problems, [])
})

test('every /docs link in the app lands on a page and heading that exist', () => {
  const problems: string[] = []
  for (const file of fs.readdirSync(path.join(root, 'src'))) {
    if (!file.endsWith('.ts')) continue
    const src = fs.readFileSync(path.join(root, 'src', file), 'utf8')
    for (const [href] of src.matchAll(/(?<![\w.])\/docs\/[a-z-]+(?:#[a-z0-9-]+)?(?=['"`)\s])/g)) {
      const why = broken(href, '/')
      if (why) problems.push(`src/${file}: ${href}: ${why}`)
    }
  }
  assert.deepEqual(problems, [])
})
