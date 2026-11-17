// An agent's memory page (`/agents/<name>/memory`): its blocks, to read and to pin or unpin. Pinned
// blocks come first, in full, the way the agent sees them every turn; the rest are listed by name and
// open to read, the way it reads them when it needs one. The agent writes its blocks itself, so the
// only change here is pinning. Plain forms, no script, like the settings page.

import type { Block } from './records.ts'
import { esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface MemoryView {
  agent: string
  handle: string
  blocks: Block[]
  notice?: Notice
}

const CSS =
  '<style>' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '.lede{font-size:1.05rem;color:var(--ink2);max-width:40rem;margin:0 0 .5rem}' +
  '.tally{font-size:.85rem;color:var(--muted);margin:0;font-variant-numeric:tabular-nums}' +
  '.notice{border-left:2px solid var(--fg);padding:.25rem .75rem;margin:1.5rem 0}.notice.error{border-color:var(--red)}' +
  '.mem h2{margin-bottom:.25rem}' +
  '.mem .why{color:var(--muted);font-size:.9rem;margin:0 0 .75rem}' +
  '.blocks{margin:0;padding:0;list-style:none;max-width:46rem}' +
  '.blocks>li{padding:1.5rem 0;border-top:1px solid var(--hair);text-indent:0}.blocks>li::before{content:none}' +
  '.blocks>li:target{background:var(--tint);margin:0 -1rem;padding-left:1rem;padding-right:1rem}' +
  '.bh{display:flex;align-items:center;gap:.5rem 1rem;flex-wrap:wrap}' +
  '.bh h3{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-weight:400;font-size:1.25rem;line-height:1.2;margin:0;letter-spacing:-.005em;overflow-wrap:anywhere}' +
  '.bh .tag{display:inline-block;font-size:.72rem;padding:0 .5rem;border:1px solid var(--line);border-radius:999px;color:var(--muted);white-space:nowrap}' +
  '.bh form{margin:0 0 0 auto}' +
  '.bh button{display:inline-flex;align-items:center;gap:.4rem;padding:.3rem .85rem;font-size:.85rem}' +
  '.bh button svg{width:14px;height:14px;flex:none}' +
  '.desc{margin:.3rem 0 0;color:var(--ink2);font-size:.92rem}' +
  '.meta{display:flex;align-items:center;gap:.6rem;flex-wrap:wrap;margin:.45rem 0 0;font-size:.8rem;color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.meter{display:inline-block;width:5rem;height:2px;background:var(--hair);position:relative;vertical-align:middle}' +
  '.meter i{position:absolute;inset:0 auto 0 0;background:var(--fg)}' +
  '.text{margin:1rem 0 0;padding:0 0 0 1.1rem;border-left:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere;font-size:.95rem;line-height:1.65;color:var(--fg);max-width:42rem}' +
  '.text.empty{color:var(--muted);font-style:italic}' +
  '.blocks details{margin:.75rem 0 0}' +
  '.blocks summary{width:fit-content;cursor:pointer;font-size:.85rem;color:var(--muted);list-style:none;display:inline-flex;align-items:center;gap:.4rem}' +
  '.blocks summary::-webkit-details-marker{display:none}.blocks summary:hover{color:var(--fg)}' +
  '.blocks summary svg{width:12px;height:12px}.blocks details[open] summary svg{transform:rotate(90deg)}' +
  '.blocks details[open] summary .open{display:none}.blocks details:not([open]) summary .close{display:none}' +
  '.none{color:var(--muted);font-size:.92rem;margin:.25rem 0 0}' +
  '</style>'

const ICON = (d: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON_PIN = ICON('<path d="M9 3.5h6M10 3.5v5.5l-3 3.5h10l-3-3.5V3.5M12 12.5v8"/>')
const ICON_UNPIN = ICON('<path d="M9 3.5h6M10 3.5v5.5l-3 3.5h10l-3-3.5V3.5M12 12.5v8M4 4l16 16"/>')
const ICON_CHEVRON = ICON('<path d="M9 6l6 6-6 6"/>')

const n = (x: number) => x.toLocaleString('en-US')
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

function day(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export function memoryPage(v: MemoryView): Page {
  const base = `/agents/${encodeURIComponent(v.agent)}`
  const action = `${base}/memory`
  const byLabel = (a: Block, b: Block) => a.label.localeCompare(b.label)
  const pinned = v.blocks.filter((b) => b.pinned).sort(byLabel)
  const rest = v.blocks.filter((b) => !b.pinned).sort(byLabel)
  const pinnedChars = pinned.reduce((sum, b) => sum + b.value.length, 0)

  const block = (b: Block) => {
    const used = b.limit > 0 ? Math.min(100, Math.round((b.value.length / b.limit) * 100)) : 0
    const updated = day(b.updatedAt)
    const text = b.value ? `<div class="text">${esc(b.value)}</div>` : `<div class="text empty">Nothing written yet.</div>`
    return (
      `<li id="block-${esc(b.label)}">` +
      `<div class="bh"><h3>${esc(b.label)}</h3>${b.readOnly ? '<span class="tag" title="The agent can read this block but not change it">read-only</span>' : ''}` +
      `<form method="post" action="${action}">${hidden('action', 'pin')}${hidden('label', b.label)}${hidden('pinned', b.pinned ? 'off' : 'on')}` +
      (b.pinned
        ? `<button title="It stops seeing ${esc(b.label)} every turn, and reads it when it needs it">${ICON_UNPIN}Unpin</button>`
        : `<button title="It sees ${esc(b.label)} in full at the start of every turn">${ICON_PIN}Pin</button>`) +
      `</form></div>` +
      (b.description ? `<p class="desc">${esc(b.description)}</p>` : '') +
      `<p class="meta"><span>${n(b.value.length)} of ${n(b.limit)} characters</span>` +
      `<span class="meter" role="img" aria-label="${used}% full"><i style="width:${used}%"></i></span>` +
      (updated ? `<span>Updated ${esc(updated)}</span>` : '') +
      `</p>` +
      (b.pinned ? text : `<details><summary>${ICON_CHEVRON}<span class="open">Read it</span><span class="close">Hide it</span></summary>${text}</details>`) +
      `</li>`
    )
  }

  const tally = v.blocks.length
    ? `<p class="tally">${n(v.blocks.length)} block${v.blocks.length === 1 ? '' : 's'} · ${n(pinned.length)} pinned, ${n(pinnedChars)} characters in front of it every turn</p>`
    : ''

  const body =
    `<section class="mem" id="pinned"><h2>Pinned</h2>` +
    `<p class="why">Shown to it in full at the start of every turn, in every thread.</p>` +
    (pinned.length ? `<ul class="blocks">${pinned.map(block).join('')}</ul>` : `<p class="none">Nothing pinned. It sees only the names of its blocks until it reads one.</p>`) +
    `</section>` +
    `<section class="mem" id="unpinned"><h2>Not pinned</h2>` +
    `<p class="why">Listed to it by name and description. It reads one when it needs it, which saves room for the conversation.</p>` +
    (rest.length ? `<ul class="blocks">${rest.map(block).join('')}</ul>` : `<p class="none">${v.blocks.length ? 'Every block is pinned.' : 'No blocks yet. It makes them as it learns things worth keeping.'}</p>`) +
    `</section>`

  return page(
    200,
    `Memory · ${v.handle} · Languid`,
    CSS +
      `<p class="crumbs"><a href="${base}">${esc(v.handle)}</a> /</p>` +
      `<h1>Memory</h1>` +
      `<p class="lede">What ${esc(v.agent)} remembers across threads. It writes these blocks itself; tell it in the chat what to remember or forget. Here you choose which ones it keeps in front of it.</p>` +
      tally +
      (v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : '') +
      body +
      `<p style="margin-top:3rem"><a href="${base}">Back to the chat</a> · <a href="${base}/settings">Settings</a> · <a href="${base}/records">Records</a> · <a href="${base}/evals">Evals</a></p>`,
    { path: `${base}/memory`, app: true },
  )
}
