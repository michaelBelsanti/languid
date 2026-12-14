// /bluesky: the owner's own Bluesky in the rail (src/bluesky-client.ts reads and writes it). Following and Notifications
// as a segmented control, the composer over Following, each post as a row with its reply, repost and like, and Load more
// by cursor. A reply opens its form under the post at its own address (?reply=), never a fold. Plain forms and links:
// forms.js only counts the composer's graphemes.

import type { BskyAuthor, BskyNotice, BskyPost, BskyReason } from './bluesky-client.ts'
import { postLink } from './bluesky-client.ts'
import type { Facet } from './bsky-post.ts'
import { MAX_GRAPHEMES } from './bsky-post.ts'
import { ago } from './chat-page.ts'
import { KIT_CSS, notice } from './ui-kit.ts'
import { ICON_NAV, RAIL_BLUESKY } from './web-assets.ts'
import { esc, page, toast, type Page } from './web.ts'

export const BSKY_CLIENT_PATH = '/bluesky'

const ICON_REPLY = ICON_NAV('<path d="M4.5 18.8V6.8A1.8 1.8 0 0 1 6.3 5h11.4a1.8 1.8 0 0 1 1.8 1.8v7.4a1.8 1.8 0 0 1-1.8 1.8H8.6l-4.1 2.8Z"/>')
const ICON_REPOST = ICON_NAV('<path d="M5 11V9a2.5 2.5 0 0 1 2.5-2.5H18M15.5 4 18 6.5 15.5 9M19 13v2a2.5 2.5 0 0 1-2.5 2.5H6M8.5 20 6 17.5 8.5 15"/>')
const HEART = '<path d="M12 19.3s-7.5-4.3-7.5-9.5A4 4 0 0 1 12 7.6a4 4 0 0 1 7.5 2.2c0 5.2-7.5 9.5-7.5 9.5Z"/>'
const ICON_LIKE = ICON_NAV(HEART)
const ICON_LIKED = ICON_NAV(HEART.replace('<path ', '<path fill="currentColor" '))
const ICON_FOLLOW = ICON_NAV('<circle cx="10" cy="8.5" r="3.5"/><path d="M3.5 19.5a6.5 6.5 0 0 1 13 0M18.5 8v6M15.5 11h6"/>')
const ICON_MENTION = ICON_NAV('<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.3a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"/>')
const ICON_QUOTE = ICON_NAV('<path d="M5 7h4.5v4.5H5zM9.5 11.5c0 3-1.3 4.8-4 5.5M14.5 7H19v4.5h-4.5zM19 11.5c0 3-1.3 4.8-4 5.5"/>')

const REASON_ICON: Record<BskyReason, string> = { like: ICON_LIKED, repost: ICON_REPOST, follow: ICON_FOLLOW, reply: ICON_REPLY, mention: ICON_MENTION, quote: ICON_QUOTE, other: RAIL_BLUESKY }
const REASON_WORDS: Record<BskyReason, string> = { like: 'liked your post', repost: 'reposted your post', follow: 'followed you', reply: 'replied', mention: 'mentioned you', quote: 'quoted your post', other: '' }

const CSS =
  '<style>' +
  '.bs{max-width:40rem}' +
  '.bs .k-head{align-items:center}' +
  // The composer: one field and its count, Post at the right.
  '.bs-compose{display:grid;gap:var(--s-2);margin:0 0 var(--s-5)}' +
  '.app-body>main .bs-compose textarea{width:100%;min-height:5.5rem;resize:vertical;box-sizing:border-box;padding:var(--s-3) var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-panel);background:var(--bg);color:var(--fg);font:inherit;font-size:var(--t-md);line-height:1.45}' +
  '.app-body>main .bs-compose textarea:focus{outline:none;border-color:var(--fg)}' +
  '.bs-compose .row{display:flex;align-items:center;justify-content:flex-end;gap:var(--s-3)}' +
  '.bs-compose output{font-size:var(--t-xs);color:var(--muted);font-variant-numeric:tabular-nums}.bs-compose output.over{color:var(--red)}' +
  '.bs-compose .row a{font-size:var(--t-sm);color:var(--muted)}' +
  // Posts: rows between hairlines, the picture at the left.
  '.bs-feed{list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.bs-feed>li{margin:0;padding:var(--s-3) var(--s-2);text-indent:0;border-bottom:var(--hairline) solid var(--hair)}.bs-feed>li::before{content:none}' +
  '.bs-ctx{display:flex;align-items:center;gap:var(--s-1);margin:0 0 var(--s-1) 2.75rem;font-size:var(--t-xs);color:var(--muted)}.bs-ctx svg{width:.875rem;height:.875rem}' +
  '.bs-post{display:grid;grid-template-columns:2.25rem minmax(0,1fr);gap:var(--s-3)}' +
  '.bs-av{width:2.25rem;height:2.25rem;border-radius:50%;background:var(--tint);object-fit:cover;display:block}' +
  '.bs-by{margin:0;display:flex;align-items:baseline;gap:var(--s-2);min-width:0;font-size:var(--t-sm);line-height:1.3}' +
  '.bs-by b{font-weight:var(--w-medium);color:var(--fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}' +
  '.bs-by .h{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;min-width:0}' +
  '.bs-by a.t{flex:none;color:var(--muted);text-decoration:none;font-variant-numeric:tabular-nums}.bs-by a.t:hover{color:var(--fg);text-decoration:underline}' +
  '.bs-to{margin:var(--s-1) 0 0;font-size:var(--t-xs);color:var(--muted)}' +
  '.bs-text{margin:var(--s-1) 0 0;font-size:var(--t-md);line-height:1.45;color:var(--fg);white-space:pre-wrap;overflow-wrap:anywhere}' +
  '.bs-text a{color:var(--fg)}' +
  '.bs-imgs{display:grid;grid-template-columns:repeat(auto-fit,minmax(8rem,1fr));gap:var(--s-1);margin:var(--s-2) 0 0}' +
  '.bs-imgs img{display:block;width:100%;aspect-ratio:3/2;max-height:16rem;object-fit:cover;border-radius:var(--r-block);background:var(--tint)}' +
  '.bs-card{display:flex;gap:var(--s-3);margin:var(--s-2) 0 0;padding:var(--s-3);border:var(--hairline) solid var(--line);border-radius:var(--r-block);color:var(--fg);text-decoration:none;min-width:0}' +
  'a.bs-card:hover{border-color:var(--muted)}' +
  '.bs-card img{flex:none;width:4rem;height:4rem;object-fit:cover;border-radius:calc(var(--r-block) - 4px);background:var(--tint)}' +
  '.bs-card div{min-width:0;font-size:var(--t-sm)}.bs-card b{display:block;font-weight:var(--w-medium);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.bs-card span{display:block;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.bs-card p{margin:var(--s-1) 0 0;white-space:pre-wrap;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}' +
  // Reply, repost and like: quiet icon buttons with their counts.
  '.bs-acts{display:flex;align-items:center;gap:var(--s-5);margin:var(--s-2) 0 0}.bs-acts form{margin:0}' +
  '.app-body>main .bs-acts :is(a,button):not([data-control]):not([data-control]){all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:var(--s-1);height:var(--control-sm);padding:0 var(--s-1);margin-left:calc(-1 * var(--s-1));border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);cursor:pointer;font-variant-numeric:tabular-nums}' +
  '.app-body>main .bs-acts :is(a,button):not([data-control]):not([data-control]):hover{background:var(--tint2);color:var(--fg)}' +
  '.app-body>main .bs-acts :is(a,button):not([data-control]):not([data-control]):focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:2px}' +
  '.app-body>main .bs-acts button[aria-pressed=true]:not([data-control]):not([data-control]){color:var(--fg)}' +
  '.bs-acts svg{width:1rem;height:1rem}' +
  '.bs-reply{margin:var(--s-3) 0 0}.bs-reply .bs-compose{margin:0}' +
  // Notifications: the reason's glyph, who, what.
  '.bs-note{display:grid;grid-template-columns:2.25rem minmax(0,1fr);gap:var(--s-3)}' +
  '.bs-note .why{display:grid;place-items:center;width:2.25rem;height:2.25rem;color:var(--fg)}.bs-note .why svg{width:1.25rem;height:1.25rem}' +
  '.bs-note .who{margin:0;display:flex;align-items:center;gap:var(--s-2);min-width:0;font-size:var(--t-sm)}.bs-note .who img{width:1.5rem;height:1.5rem}' +
  '.bs-note .who span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}.bs-note .who b{font-weight:var(--w-medium);color:var(--fg)}' +
  '.bs-note .who .t{margin-left:auto;flex:none;color:var(--muted);text-decoration:none;font-variant-numeric:tabular-nums}' +
  '.bs-note .subj{margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.bs-note .subj a{color:inherit;text-decoration:none}.bs-note .subj a:hover{color:var(--fg)}' +
  '.bs-feed>li.unread .who .t::before{content:"";display:inline-block;width:6px;height:6px;margin-right:var(--s-2);border-radius:50%;background:var(--fg);vertical-align:middle}.bs-feed>li.unread .who span{color:var(--fg)}' +
  '.bs-more{display:flex;justify-content:center;margin:var(--s-5) 0 0}' +
  '.bs-empty{margin:0;padding:var(--s-5) var(--s-2);border-top:var(--hairline) solid var(--hair);border-bottom:var(--hairline) solid var(--hair);color:var(--muted);font-size:var(--t-sm)}' +
  // Reconnect: the one thing to do, centred.
  '.bs-connect{display:flex;flex-direction:column;align-items:center;gap:var(--s-3);margin:var(--s-7) auto;text-align:center}' +
  '.bs-connect .ic{display:grid;place-items:center;width:3.5rem;height:3.5rem;border-radius:50%;background:var(--tint);color:var(--fg)}.bs-connect .ic svg{width:1.5rem;height:1.5rem}' +
  '.bs-connect h2{margin:0;font-size:var(--t-lg);font-weight:500}.bs-connect form{margin:0}' +
  '@media(max-width:47.99rem){.bs .k-head{align-items:flex-start}.bs-feed>li{padding-left:var(--s-1);padding-right:var(--s-1)}.bs-acts{gap:var(--s-4)}.bs-connect form,.bs-connect button{width:100%}}' +
  '</style>'

const bytes = (s: string) => Buffer.from(s, 'utf8')

/** A post's text as HTML: links, mentions and tags from its facets, the rest escaped. Facets that overlap or fall outside it are dropped. */
export function richText(text: string, facets: Facet[] | undefined): string {
  if (!facets?.length) return esc(text)
  const b = bytes(text)
  const sorted = [...facets].sort((x, y) => x.index.byteStart - y.index.byteStart)
  let at = 0
  let out = ''
  for (const f of sorted) {
    const { byteStart: s, byteEnd: e } = f.index
    if (!(Number.isInteger(s) && Number.isInteger(e)) || s < at || e <= s || e > b.length) continue
    const href = hrefOf(f)
    if (!href) continue
    out += esc(b.subarray(at, s).toString('utf8'))
    out += `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow">${esc(b.subarray(s, e).toString('utf8'))}</a>`
    at = e
  }
  return out + esc(b.subarray(at).toString('utf8'))
}

function hrefOf(f: Facet): string | undefined {
  for (const feat of f.features as { $type?: string; uri?: unknown; did?: unknown; tag?: unknown }[]) {
    if (feat.$type === 'app.bsky.richtext.facet#link' && typeof feat.uri === 'string' && /^https?:\/\//i.test(feat.uri)) return feat.uri
    if (feat.$type === 'app.bsky.richtext.facet#mention' && typeof feat.did === 'string' && feat.did.startsWith('did:')) return `https://bsky.app/profile/${encodeURIComponent(feat.did)}`
    if (feat.$type === 'app.bsky.richtext.facet#tag' && typeof feat.tag === 'string' && feat.tag) return `https://bsky.app/hashtag/${encodeURIComponent(feat.tag)}`
  }
  return undefined
}

/** An account's picture: Bluesky's CDN thumbnail the AppView gave, else this service's /avatar/ (a blank when it has none). */
const avatar = (a: BskyAuthor, cls = 'bs-av') => `<img class="${cls}" src="${esc(a.avatar ?? `/avatar/${encodeURIComponent(a.did)}`)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
const profile = (a: BskyAuthor) => `https://bsky.app/profile/${encodeURIComponent(a.handle)}`
const count = (n: number) => (n ? (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n)) : '')
const hidden = (n: string, v: string) => `<input type="hidden" name="${esc(n)}" value="${esc(v)}">`

export interface BskyClientView {
  view: 'following' | 'notifications'
  handle: string
  /** Posts or notifications, or why there are none to show. */
  posts?: BskyPost[]
  notices?: BskyNotice[]
  cursor?: string
  /** This page's own cursor (for forms that come back to it). */
  at?: string
  /** The post whose reply form is open. */
  reply?: string
  /** A read that failed: what to say instead of the list. */
  error?: string
  /** The sign-in lacks what this page needs. */
  reconnect?: boolean
  draft?: string
  notice?: { text: string; error?: boolean }
  now?: number
}

/** The address of a view at a cursor, with a reply form open. */
export function viewHref(view: BskyClientView['view'], o: { cursor?: string; reply?: string } = {}): string {
  const q = new URLSearchParams()
  if (view === 'notifications') q.set('view', 'notifications')
  if (o.cursor) q.set('cursor', o.cursor)
  if (o.reply) q.set('reply', o.reply)
  const s = q.toString()
  return `${BSKY_CLIENT_PATH}${s ? `?${s}` : ''}`
}

function composer(o: { label: string; button: string; back: string; draft?: string; extra?: string; cancel?: string }): string {
  return (
    `<form class="bs-compose" method="post" action="${BSKY_CLIENT_PATH}">${hidden('action', 'post')}${hidden('back', o.back)}${o.extra ?? ''}` +
    `<textarea name="text" aria-label="${esc(o.label)}" placeholder="${esc(o.label)}" required data-max-graphemes="${MAX_GRAPHEMES}">${esc(o.draft ?? '')}</textarea>` +
    `<div class="row"><output aria-live="polite" data-count-for="text">${MAX_GRAPHEMES}</output>${o.cancel ? `<a href="${esc(o.cancel)}">Cancel</a>` : ''}<button class="k-primary">${esc(o.button)}</button></div></form>`
  )
}

function postHtml(p: BskyPost, v: BskyClientView, back: string): string {
  const link = postLink(p.uri, p.author.handle)
  const now = v.now ?? Date.now()
  const ctx = p.repostedBy ? `<p class="bs-ctx">${ICON_REPOST}<span>Reposted by ${esc(p.repostedBy.name)}</span></p>` : ''
  const to = p.replyTo ? `<p class="bs-to">Reply to ${esc(p.replyTo.handle)}</p>` : ''
  const images = p.images?.length
    ? `<div class="bs-imgs">${p.images.map((i) => `<a href="${esc(link ?? i.thumb)}" target="_blank" rel="noopener noreferrer"><img src="${esc(i.thumb)}" alt="${esc(i.alt)}" loading="lazy" referrerpolicy="no-referrer"></a>`).join('')}</div>`
    : ''
  const ext = p.external
    ? `<a class="bs-card" href="${esc(p.external.uri)}" target="_blank" rel="noopener noreferrer nofollow">${p.external.thumb ? `<img src="${esc(p.external.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}<div><b>${esc(p.external.title || p.external.uri)}</b><span>${esc(hostOf(p.external.uri))}</span></div></a>`
    : ''
  const quoteLink = p.quote ? postLink(p.quote.uri, p.quote.author.handle) : undefined
  const quote = p.quote
    ? `<${quoteLink ? `a href="${esc(quoteLink)}" target="_blank" rel="noopener noreferrer"` : 'div'} class="bs-card"><div><b>${esc(p.quote.author.name)}</b><span>${esc(p.quote.author.handle)}</span>${p.quote.text ? `<p>${esc(p.quote.text)}</p>` : ''}</div></${quoteLink ? 'a' : 'div'}>`
    : ''
  const open = v.reply === p.uri
  const here = `${back}#${anchor(p.uri)}`
  const replyHref = `${viewHref(v.view, { cursor: v.at, reply: open ? undefined : p.uri })}#${anchor(p.uri)}`
  const toggle = (action: 'like' | 'repost', on: string | undefined, n: number, icon: string, onIcon: string, label: string) =>
    `<form method="post" action="${BSKY_CLIENT_PATH}">${hidden('action', on ? `un${action}` : action)}${hidden('back', here)}${hidden('uri', on ?? p.uri)}${on ? '' : hidden('cid', p.cid)}` +
    `<button aria-pressed="${on ? 'true' : 'false'}" aria-label="${esc(label)}${n ? ` (${n})` : ''}" title="${esc(label)}">${on ? onIcon : icon}<span>${count(n)}</span></button></form>`
  const acts =
    `<div class="bs-acts"><a href="${esc(replyHref)}" aria-label="Reply${p.replies ? ` (${p.replies})` : ''}" title="Reply">${ICON_REPLY}<span>${count(p.replies)}</span></a>` +
    toggle('repost', p.reposted, p.reposts, ICON_REPOST, ICON_REPOST, p.reposted ? 'Undo repost' : 'Repost') +
    toggle('like', p.liked, p.likes, ICON_LIKE, ICON_LIKED, p.liked ? 'Unlike' : 'Like') +
    `</div>`
  const reply = open
    ? `<div class="bs-reply">${composer({ label: `Reply to ${p.author.handle}`, button: 'Reply', back: here, draft: v.draft, cancel: `${viewHref(v.view, { cursor: v.at })}#${anchor(p.uri)}`, extra: hidden('parent', p.uri) + hidden('parentCid', p.cid) + hidden('root', p.root.uri) + hidden('rootCid', p.root.cid) })}</div>`
    : ''
  return (
    `<li id="${anchor(p.uri)}">${ctx}<article class="bs-post"><a href="${esc(profile(p.author))}" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">${avatar(p.author)}</a><div>` +
    `<p class="bs-by"><b>${esc(p.author.name)}</b><span class="h">${esc(p.author.handle)}</span>${link && p.at ? `<a class="t" href="${esc(link)}" target="_blank" rel="noopener noreferrer"><time datetime="${esc(p.at)}">${esc(ago(p.at, now))}</time></a>` : ''}</p>` +
    to +
    (p.text ? `<p class="bs-text">${richText(p.text, p.facets)}</p>` : '') +
    images + ext + quote + acts + reply +
    `</div></article></li>`
  )
}

function noticeHtml(n: BskyNotice, v: BskyClientView, back: string): string {
  const now = v.now ?? Date.now()
  const link = n.post ? postLink(n.post.uri, n.author.handle) : n.reason === 'follow' ? profile(n.author) : undefined
  const subjLink = n.subject ? postLink(n.subject.uri) : undefined
  const words = REASON_WORDS[n.reason]
  const subj = n.subject?.text && n.reason !== 'reply' && n.reason !== 'mention' ? `<p class="subj">${subjLink ? `<a href="${esc(subjLink)}" target="_blank" rel="noopener noreferrer">${esc(n.subject.text)}</a>` : esc(n.subject.text)}</p>` : ''
  const post = n.post
  let body = ''
  if (post) {
    const open = v.reply === post.uri
    const replyHref = `${viewHref(v.view, { cursor: v.at, reply: open ? undefined : post.uri })}#${anchor(n.uri)}`
    body =
      (post.text ? `<p class="bs-text">${richText(post.text, post.facets)}</p>` : '') +
      `<div class="bs-acts"><a href="${esc(replyHref)}" title="Reply" aria-label="Reply">${ICON_REPLY}</a></div>` +
      (open
        ? `<div class="bs-reply">${composer({ label: `Reply to ${n.author.handle}`, button: 'Reply', back: `${back}#${anchor(n.uri)}`, draft: v.draft, cancel: `${viewHref(v.view, { cursor: v.at })}#${anchor(n.uri)}`, extra: hidden('parent', post.uri) + hidden('parentCid', post.cid) + hidden('root', post.root.uri) + hidden('rootCid', post.root.cid) })}</div>`
        : '')
  }
  return (
    `<li id="${anchor(n.uri)}"${n.read ? '' : ' class="unread"'}><div class="bs-note"><span class="why" aria-hidden="true">${REASON_ICON[n.reason]}</span><div>` +
    `<p class="who">${avatar(n.author)}<span><b>${esc(n.author.name)}</b>${words ? ` ${esc(words)}` : ''}</span>${link ? `<a class="t" href="${esc(link)}" target="_blank" rel="noopener noreferrer"><time datetime="${esc(n.at)}">${esc(ago(n.at, now))}</time></a>` : `<time class="t" datetime="${esc(n.at)}">${esc(ago(n.at, now))}</time>`}</p>` +
    subj + body +
    `</div></div></li>`
  )
}

const hostOf = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, '')
  } catch {
    return u
  }
}

/** An element id for a post or notification, from its record key. */
const anchor = (uri: string) => `p-${(uri.slice(uri.lastIndexOf('/') + 1).replace(/[^A-Za-z0-9_-]/g, '') || 'x').slice(0, 64)}`

export function bskyClientPage(v: BskyClientView): Page {
  const tabs =
    `<nav class="k-seg" aria-label="Bluesky">` +
    `<a href="${BSKY_CLIENT_PATH}"${v.view === 'following' ? ' aria-current="page"' : ''}>Following</a>` +
    `<a href="${BSKY_CLIENT_PATH}?view=notifications"${v.view === 'notifications' ? ' aria-current="page"' : ''}>Notifications</a>` +
    `</nav>`
  const head = `<div class="k-head"><h1>Bluesky</h1><div class="k-acts">${v.reconnect ? '' : tabs}</div></div>`
  const back = viewHref(v.view, { cursor: v.at })
  let body: string
  if (v.reconnect) {
    body =
      `<div class="bs-connect"><span class="ic">${RAIL_BLUESKY}</span><h2>Reconnect ${esc(v.handle)}</h2>` +
      `<form method="post" action="${BSKY_CLIENT_PATH}">${hidden('action', 'reconnect')}<button class="k-primary">Reconnect</button></form></div>`
  } else if (v.error) {
    body = notice({ text: v.error, error: true })
  } else if (v.view === 'following') {
    const list = v.posts ?? []
    body =
      (v.reply ? '' : composer({ label: 'What’s up?', button: 'Post', back, draft: v.draft })) +
      (list.length ? `<ol class="bs-feed">${list.map((p) => postHtml(p, v, back)).join('')}</ol>` : `<p class="bs-empty">No posts yet.</p>`)
  } else {
    const list = v.notices ?? []
    body = list.length ? `<ol class="bs-feed">${list.map((n) => noticeHtml(n, v, back)).join('')}</ol>` : `<p class="bs-empty">No notifications yet.</p>`
  }
  const more = !v.reconnect && !v.error && v.cursor ? `<div class="bs-more"><a class="k-btn" href="${esc(viewHref(v.view, { cursor: v.cursor }))}">Load more</a></div>` : ''
  return page(200, 'Bluesky · Languid', KIT_CSS + CSS + `<div class="bs">${head}${toast(v.notice)}${body}${more}</div>`, {
    path: BSKY_CLIENT_PATH,
    app: true,
    ...(v.reconnect ? { formAction: "'self' https:" } : {}),
  })
}
