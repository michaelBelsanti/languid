// An agent's records (`/agents/<name>/records`): a navigator over everything it and its owner keep,
// like pds.ls for one agent. Four repos: the agent's space, as each member writes it (the agent and
// the owner), and both public repos. Repo → collections → records → one record as JSON, where AT
// URIs, member DIDs and rkey references (`thread`, `message`, `call`, …) are links, and the records
// that point back at it are listed under it. Read-only, no script.

import { esc, page, type Page } from './web.ts'

/** Where a repo lives: in the agent's space, or a member's public repo. */
export type Where = 'space' | 'repo'

export interface RepoRef {
  where: Where
  did: string
  handle: string
  /** "agent" or "owner". */
  role: 'agent' | 'owner'
}

export interface RecordRow {
  collection: string
  rkey: string
  cid?: string
  value: unknown
}

/** A link target inside the navigator, or undefined when the value points outside it. */
export type Resolve = (s: string, key?: string) => string | undefined

type Base = { agent: string; handle: string }

const CSS =
  '<style>' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0;overflow-wrap:anywhere}' +
  '.lede{font-size:1.05rem;color:var(--ink2);max-width:40rem;margin:0 0 .5rem}' +
  '.notice{border-left:2px solid var(--fg);padding:.25rem .75rem;margin:1.5rem 0}.notice.error{border-color:var(--red)}' +
  '.find{display:flex;gap:.5rem;max-width:46rem;margin:1.5rem 0 0}.find input{flex:1;min-width:0}' +
  '.repos{display:grid;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr));gap:0 2.5rem;max-width:62rem}' +
  '.repo h2{margin-bottom:.15rem}.repo .why{color:var(--muted);font-size:.88rem;margin:0 0 .5rem}' +
  '.rows{margin:0;padding:0;list-style:none;max-width:62rem}' +
  '.rows>li{border-top:1px solid var(--hair);text-indent:0;padding:0}.rows>li::before{content:none}' +
  '.rows>li:last-child{border-bottom:1px solid var(--hair)}' +
  '.rows a{display:flex;align-items:baseline;gap:1rem;padding:.55rem 0;text-decoration:none;color:var(--fg)}' +
  '.rows a:hover{background:var(--box);margin:0 -.5rem;padding-left:.5rem;padding-right:.5rem}' +
  '.rows .k{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;font-size:.85rem;flex:0 1 auto;max-width:65%;overflow-wrap:anywhere}' +
  '.rows .p{color:var(--ink2);font-size:.9rem;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
  '.rows .n{color:var(--muted);font-size:.8rem;margin-left:auto;flex:none;font-variant-numeric:tabular-nums}' +
  '.none{color:var(--muted);font-size:.92rem;margin:.25rem 0 0}' +
  '.more{margin:1rem 0 0;font-size:.9rem}' +
  '.facts{display:grid;grid-template-columns:auto 1fr;gap:.3rem 1.25rem;margin:1rem 0 0;font-size:.85rem;max-width:62rem}' +
  '.facts dt{color:var(--muted)}.facts dd{margin:0;overflow-wrap:anywhere}' +
  '.facts code{font-size:.82rem}' +
  'pre.json{margin:1.5rem 0 0;max-width:62rem;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.55;font-size:.82rem}' +
  'pre.json .jk{color:var(--muted)}pre.json .jn,pre.json .jb{color:var(--ink2)}pre.json .jl{color:var(--faint)}' +
  'pre.json a{color:var(--fg);text-decoration:underline;text-decoration-color:var(--muted);text-underline-offset:3px}' +
  'pre.json a:hover{text-decoration-color:var(--fg)}' +
  '.raw{font-size:.85rem;margin:.75rem 0 0}' +
  '</style>'

const n = (x: number) => x.toLocaleString('en-US')

/** The navigator's URL for a repo, a collection or a record. */
export function navHref(agent: string, r: { where: Where; did: string }, collection?: string, rkey?: string): string {
  let p = `/agents/${encodeURIComponent(agent)}/records/${r.where}/${encodeURIComponent(r.did)}`
  if (collection) p += `/${encodeURIComponent(collection)}`
  if (rkey) p += `/${encodeURIComponent(rkey)}`
  return p
}

const repoTitle = (r: RepoRef) => (r.where === 'space' ? `${r.role === 'agent' ? 'Agent' : 'Owner'} in the space` : `${r.role === 'agent' ? 'Agent' : 'Owner'}'s public repo`)
const repoWhy = (r: RepoRef) =>
  r.where === 'space'
    ? r.role === 'agent'
      ? 'Private. What the agent writes: its memory, threads, messages, tool calls and results.'
      : 'Private. What you write into the agent’s space, such as eval cases and runs.'
    : r.role === 'agent'
      ? 'Public. Anyone can read these.'
      : 'Public. Your own atproto repo, with the link to this agent.'

function shell(b: Base, title: string, crumbs: string, main: string): Page {
  const base = `/agents/${encodeURIComponent(b.agent)}`
  return page(200, `${title} · ${b.handle} · Languid`, CSS + `<p class="crumbs">${crumbs}</p>` + main + `<p style="margin-top:3rem"><a href="${base}">Back to the chat</a> · <a href="${base}/memory">Memory</a> · <a href="${base}/settings">Settings</a></p>`, {
    path: `${base}/records`,
    app: true,
  })
}

function crumbTrail(b: Base, r?: RepoRef, collection?: string, rkey?: string): string {
  const base = `/agents/${encodeURIComponent(b.agent)}`
  const parts = [`<a href="${base}">${esc(b.handle)}</a>`, `<a href="${base}/records">Records</a>`]
  if (r) parts.push(collection ? `<a href="${navHref(b.agent, r)}">${esc(repoTitle(r))}</a>` : esc(repoTitle(r)))
  if (r && collection) parts.push(rkey ? `<a href="${navHref(b.agent, r, collection)}">${esc(collection)}</a>` : esc(collection))
  if (rkey) parts.push(`<code>${esc(rkey)}</code>`)
  return parts.join(' / ')
}

const notice = (v?: { text: string; error?: boolean }) =>
  v ? `<p class="notice${v.error ? ' error' : ''}" role="${v.error ? 'alert' : 'status'}">${esc(v.text)}</p>` : ''

export interface IndexView extends Base {
  repos: { repo: RepoRef; collections: { nsid: string; count?: number }[]; error?: string }[]
  notice?: { text: string; error?: boolean }
}

export function recordsIndexPage(v: IndexView): Page {
  const base = `/agents/${encodeURIComponent(v.agent)}`
  const repos = v.repos
    .map(({ repo, collections, error }) => {
      const rows = collections.length
        ? `<ul class="rows">${collections
            .map((c) => `<li><a href="${navHref(v.agent, repo, c.nsid)}"><span class="k">${esc(c.nsid)}</span>${c.count === undefined ? '' : `<span class="n">${n(c.count)}</span>`}</a></li>`)
            .join('')}</ul>`
        : `<p class="none">${error ? esc(error) : 'No records yet.'}</p>`
      return (
        `<section class="repo"><h2>${esc(repoTitle(repo))}</h2>` +
        `<p class="why">${esc(repoWhy(repo))} <a href="${navHref(v.agent, repo)}">${esc(repo.handle)}</a></p>${rows}</section>`
      )
    })
    .join('')
  return shell(
    v,
    'Records',
    `<a href="${base}">${esc(v.handle)}</a> /`,
    `<h1>Records</h1>` +
      `<p class="lede">Everything ${esc(v.agent)} keeps, as atproto records: the private ones in its space and the public ones in each repo. Open a collection to see its records, and a record to follow its links.</p>` +
      `<form class="find" method="get" action="${base}/records"><input name="uri" placeholder="at://…" aria-label="Go to an AT URI" autocomplete="off" spellcheck="false"><button>Go</button></form>` +
      notice(v.notice) +
      `<div class="repos">${repos}</div>`,
  )
}

export interface RepoView extends Base {
  repo: RepoRef
  collections: { nsid: string; count?: number }[]
}

export function repoPage(v: RepoView): Page {
  const rows = v.collections.length
    ? `<ul class="rows">${v.collections
        .map((c) => `<li><a href="${navHref(v.agent, v.repo, c.nsid)}"><span class="k">${esc(c.nsid)}</span>${c.count === undefined ? '' : `<span class="n">${n(c.count)}</span>`}</a></li>`)
        .join('')}</ul>`
    : `<p class="none">No records yet.</p>`
  return shell(
    v,
    repoTitle(v.repo),
    crumbTrail(v, v.repo),
    `<h1>${esc(repoTitle(v.repo))}</h1><p class="lede">${esc(repoWhy(v.repo))}</p>` +
      `<dl class="facts"><dt>Account</dt><dd>${esc(v.repo.handle)}</dd><dt>DID</dt><dd><code>${esc(v.repo.did)}</code></dd></dl>` +
      `<h2>Collections</h2>${rows}`,
  )
}

/** One line to know a record by: its title, label, name or text. */
export function preview(value: unknown): string {
  if (!value || typeof value !== 'object') return ''
  const o = value as Record<string, unknown>
  for (const k of ['title', 'label', 'name', 'summary', 'text', 'description', 'tool', 'status', 'role']) {
    const x = o[k]
    if (typeof x === 'string' && x.trim()) {
      const extra = k === 'role' ? `: ${contentText(o.content)}` : ''
      return (x + extra).replace(/\s+/g, ' ').slice(0, 200)
    }
  }
  const text = contentText(o.content)
  return text ? text.replace(/\s+/g, ' ').slice(0, 200) : ''
}

/** A message's text: its content as a string, or the text parts of content kept as a JSON string or array. */
function contentText(content: unknown): string {
  let c = content
  if (typeof content === 'string') {
    try {
      c = JSON.parse(content)
    } catch {
      return content
    }
  }
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c
    .map((p) => (p && typeof p === 'object' && typeof (p as any).text === 'string' ? (p as any).text : ''))
    .filter(Boolean)
    .join(' ')
}

const when = (value: unknown): string => {
  const at = value && typeof value === 'object' ? ((value as any).createdAt ?? (value as any).updatedAt) : undefined
  if (typeof at !== 'string') return ''
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) + ' UTC'
}

export interface CollectionView extends Base {
  repo: RepoRef
  collection: string
  records: RecordRow[]
  /** The total, when known (a space's records are all listed at once). */
  total?: number
  /** The next page's query string, if there is one. */
  next?: string
  prev?: string
}

export function collectionPage(v: CollectionView): Page {
  const rows = v.records.length
    ? `<ul class="rows">${v.records
        .map(
          (r) =>
            `<li><a href="${navHref(v.agent, v.repo, v.collection, r.rkey)}"><span class="k">${esc(r.rkey)}</span>` +
            `<span class="p">${preview(r.value) === r.rkey ? '' : esc(preview(r.value))}</span><span class="n">${esc(when(r.value))}</span></a></li>`,
        )
        .join('')}</ul>`
    : `<p class="none">No records in this collection.</p>`
  const here = navHref(v.agent, v.repo, v.collection)
  const pager = [v.prev !== undefined ? `<a href="${here}${v.prev}">Newer</a>` : '', v.next ? `<a href="${here}${v.next}">Older</a>` : ''].filter(Boolean).join(' · ')
  return shell(
    v,
    v.collection,
    crumbTrail(v, v.repo, v.collection),
    `<h1 style="overflow-wrap:anywhere">${esc(v.collection)}</h1>` +
      `<p class="lede">${v.total === undefined ? '' : `${n(v.total)} record${v.total === 1 ? '' : 's'} · `}${esc(repoTitle(v.repo))}, @${esc(v.repo.handle)}. Newest first.</p>` +
      rows +
      (pager ? `<p class="more">${pager}</p>` : ''),
  )
}

/** Pretty-printed JSON as HTML, with strings that `resolve` knows turned into links. */
export function jsonHtml(value: unknown, resolve: Resolve, indent = '', key?: string): string {
  const pad = indent + '  '
  if (value === null) return '<span class="jl">null</span>'
  if (typeof value === 'string') {
    const href = resolve(value, key)
    const s = esc(JSON.stringify(value))
    return href ? `<a href="${esc(href)}">${s}</a>` : s
  }
  if (typeof value === 'number') return `<span class="jn">${value}</span>`
  if (typeof value === 'boolean') return `<span class="jb">${value}</span>`
  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    return `[\n${value.map((x) => pad + jsonHtml(x, resolve, pad, key)).join(',\n')}\n${indent}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (!entries.length) return '{}'
    return `{\n${entries.map(([k, x]) => `${pad}<span class="jk">${esc(JSON.stringify(k))}</span>: ${jsonHtml(x, resolve, pad, k)}`).join(',\n')}\n${indent}}`
  }
  return esc(String(value))
}

export interface RecordView extends Base {
  repo: RepoRef
  record: RecordRow & { uri: string }
  resolve: Resolve
  /** Records that point at this one, when the repo is in the space (the others aren't scanned). */
  backlinks?: { repo: RepoRef; row: RecordRow }[]
}

export function recordPage(v: RecordView): Page {
  const r = v.record
  const here = navHref(v.agent, v.repo, r.collection, r.rkey)
  const back = v.backlinks
  const backHtml =
    back === undefined
      ? ''
      : `<h2>Links to this</h2>` +
        (back.length
          ? `<ul class="rows">${back
              .map(
                (b) =>
                  `<li><a href="${navHref(v.agent, b.repo, b.row.collection, b.row.rkey)}"><span class="k">${esc(b.row.collection)}/${esc(b.row.rkey)}</span>` +
                  `<span class="p">${esc(preview(b.row.value))}</span>${b.repo.role === v.repo.role ? '' : `<span class="n">${esc(b.repo.role)}</span>`}</a></li>`,
              )
              .join('')}</ul>`
          : `<p class="none">Nothing in the space points at this record.</p>`)
  return shell(
    v,
    `${r.collection}/${r.rkey}`,
    crumbTrail(v, v.repo, r.collection, r.rkey),
    `<h1 style="overflow-wrap:anywhere">${esc(r.rkey)}</h1>` +
      (preview(r.value) ? `<p class="lede">${esc(preview(r.value))}</p>` : '') +
      `<dl class="facts"><dt>AT URI</dt><dd><code>${esc(r.uri)}</code></dd>` +
      (r.cid ? `<dt>CID</dt><dd><code>${esc(r.cid)}</code></dd>` : '') +
      `<dt>Repo</dt><dd>${esc(repoTitle(v.repo))}, ${esc(v.repo.handle)}</dd>` +
      (when(r.value) ? `<dt>Created</dt><dd>${esc(when(r.value))}</dd>` : '') +
      `</dl>` +
      `<pre class="json">${jsonHtml(r.value, v.resolve)}</pre>` +
      `<p class="raw"><a href="${here}?format=json">Raw JSON</a></p>` +
      backHtml,
  )
}

/** The members' repos, both in the space and public. */
export interface Members {
  agent: string
  /** The space's AT URI: at://<owner>/space/<type>/<key>. */
  space: string
  agentRepo: { did: string; handle: string }
  ownerRepo: { did: string; handle: string }
}

export function repoOf(m: Members, where: Where, did: string): RepoRef | undefined {
  if (did === m.agentRepo.did) return { where, did, handle: m.agentRepo.handle, role: 'agent' }
  if (did === m.ownerRepo.did) return { where, did, handle: m.ownerRepo.handle, role: 'owner' }
  return undefined
}

/**
 * Where an AT URI goes in the navigator: a record, collection or repo in the space (its URIs are
 * `<space>/<repo>/<collection>/<rkey>`) or in a member's public repo. Handles of the members work
 * in place of their DIDs. Undefined for anything else.
 */
export function uriHref(m: Members, uri: string): string | undefined {
  const s = uri.trim()
  const byName = (id: string) =>
    id === m.agentRepo.handle || `@${m.agentRepo.handle}` === id ? m.agentRepo.did : id === m.ownerRepo.handle || `@${m.ownerRepo.handle}` === id ? m.ownerRepo.did : id
  if (s === m.space || s.startsWith(`${m.space}/`)) {
    const [repo, collection, rkey] = s.slice(m.space.length + 1).split('/')
    if (!repo) return `/agents/${encodeURIComponent(m.agent)}/records`
    const r = repoOf(m, 'space', byName(repo))
    return r ? navHref(m.agent, r, collection || undefined, rkey || undefined) : undefined
  }
  const pub = /^at:\/\/([^/?#]+)(?:\/([^/?#]+))?(?:\/([^/?#]+))?\/?$/.exec(s)
  if (!pub || pub[2] === 'space') return undefined
  const r = repoOf(m, 'repo', byName(pub[1]))
  return r ? navHref(m.agent, r, pub[2], pub[3]) : undefined
}

/** A space listing: each member's records. */
export type Listing = { repo: RepoRef; rows: RecordRow[] }[]

/**
 * The record an rkey field names: `thread`, `message`, `call` and the like hold the rkey of a record
 * in a collection named after the field (`…conversation.thread`, `…tool.call`). Looked up in the
 * listing, the viewed repo first.
 */
export function refTarget(listing: Listing, from: RepoRef, key: string, value: string): { repo: RepoRef; row: RecordRow } | undefined {
  if (!/^[a-zA-Z0-9._:~-]{1,512}$/.test(value)) return undefined
  const ordered = [...listing].sort((a, b) => Number(b.repo.did === from.did) - Number(a.repo.did === from.did))
  for (const { repo, rows } of ordered) {
    const row = rows.find((r) => r.rkey === value && r.collection.endsWith(`.${key}`))
    if (row) return { repo, row }
  }
  return undefined
}

/** Records in the listing that point at this one, by its AT URI or by an rkey field named for its kind. */
export function backlinksOf(listing: Listing, target: { uri: string; collection: string; rkey: string }, max = 200): { repo: RepoRef; row: RecordRow }[] {
  const kind = target.collection.slice(target.collection.lastIndexOf('.') + 1)
  const out: { repo: RepoRef; row: RecordRow }[] = []
  for (const { repo, rows } of listing) {
    for (const row of rows) {
      if (row.collection === target.collection && row.rkey === target.rkey) continue
      const v = row.value as Record<string, unknown> | null
      const byKey = !!v && typeof v === 'object' && v[kind] === target.rkey
      if (byKey || JSON.stringify(row.value).includes(JSON.stringify(target.uri))) {
        out.push({ repo, row })
        if (out.length >= max) return out
      }
    }
  }
  return out
}
