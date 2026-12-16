// An agent's memory page (`/agents/<name>/memory`): its blocks, to read and to pin or unpin. One row per
// block, pinned ones (what the agent sees every turn) first; a row opens in place to show the text, Pin or
// Unpin, and Edit (saving an empty file clears it). Plain forms; memory.js opens the row a link points at.

import crypto from 'node:crypto'
import { ONBOARDING_LABEL, SYSTEM_LABEL, type Block } from './records.ts'
import { pathOfLabel, shown } from './files.ts'
import { CHEVRON, dots, KIT_CSS, section, switchRow } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, toast, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface MemoryView {
  agent: string
  handle: string
  blocks: Block[]
  /** Whether it updates memory after conversations go quiet (its memory routine is on); from agent Settings since 2026-12-16. */
  memoryAfter?: boolean
  notice?: Notice
}

const CSS =
  '<style>' +
  '.mem-sum{margin:calc(-1 * var(--s-4)) 0 var(--s-6);font-size:var(--t-sm);color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.mem .k-sec>header span{font-variant-numeric:tabular-nums}' +
  // A row is a <summary>: one line, opened in place.
  '.mem summary.k-row{cursor:pointer;list-style:none}.mem summary.k-row::-webkit-details-marker{display:none}.mem summary.k-row:hover{background:var(--tint)}' +
  '.mem .k-row .glyph{flex:none;display:grid;width:1rem;height:1rem;color:var(--faint)}.mem .k-row .glyph svg{width:1rem;height:1rem}' +
  '.mem .k-row .k-title{display:flex;align-items:center;gap:var(--s-2)}.mem .k-row .k-title .name{min-width:0;overflow:hidden;text-overflow:ellipsis}' +
  '.mem .k-tag svg{width:11px;height:11px;flex:none}' +
  '.mem .k-row .k-meta{display:flex;align-items:center;gap:var(--s-2)}' +
  '.mem .meter{display:inline-block;width:3rem;height:2px;background:var(--hair);position:relative}.mem .meter i{position:absolute;inset:0 auto 0 0;background:var(--fg)}' +
  '.mem .k-row .k-chev{transition:transform var(--fast)}.mem details[open]>summary .k-chev{transform:rotate(90deg)}' +
  // The opened block, indented to line up with its name.
  '.mem .body{padding:var(--s-2) var(--s-2) var(--s-5) calc(var(--s-2) + 1rem + var(--s-3))}' +
  '.mem .text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.95rem;line-height:1.65;color:var(--fg);max-width:42rem;max-height:18rem;overflow:auto;padding-right:var(--s-2)}' +
  '.mem .text.long{padding-bottom:2.5rem;-webkit-mask-image:linear-gradient(#000 calc(100% - 2.5rem),transparent);mask-image:linear-gradient(#000 calc(100% - 2.5rem),transparent)}' +
  '.mem .text.empty{color:var(--muted)}' +
  // Actions: Pin and Edit on the left, the block's numbers on the right; Edit's form opens under the line.
  '.mem .acts{display:flow-root;margin:var(--s-4) 0 0}' +
  '.mem .acts>form{float:left;margin:0 var(--s-3) 0 0}' +
  '.mem .acts>.facts{float:right;display:flex;align-items:center;min-height:var(--control);margin-left:var(--s-3);font-size:var(--t-sm);color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.mem .acts button svg,.mem :is(.correct,.edit)>summary svg{width:14px;height:14px;flex:none}' +
  '.mem :is(.correct,.edit)>summary{display:inline-flex;align-items:center;gap:var(--s-2);height:var(--control);padding:0 var(--s-4);box-sizing:border-box;border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);font-size:var(--t-sm);line-height:1;color:var(--fg);cursor:pointer;list-style:none;vertical-align:top}' +
  '.mem :is(.correct,.edit)>summary::-webkit-details-marker{display:none}.mem :is(.correct,.edit)>summary:hover,.mem :is(.correct,.edit)[open]>summary{border-color:var(--fg);background:var(--tint2)}' +
  '.mem :is(.correct,.edit) form{clear:both;display:grid;gap:var(--s-2);max-width:42rem;margin:0;padding:var(--s-4) 0 0}' +
  '.mem :is(.correct,.edit) label{font-size:var(--t-sm);color:var(--muted)}' +
  '.mem :is(.correct,.edit) textarea{width:100%;box-sizing:border-box;resize:vertical}' +
  '.mem :is(.correct,.edit) .quoted{margin:0;padding:var(--s-1) var(--s-3);border-left:2px solid var(--fg);background:var(--tint);font-size:var(--t-sm);white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink2)}' +
  '.mem :is(.correct,.edit) .quoted[hidden]{display:none}' +
  '.mem :is(.correct,.edit) .go{display:flex;align-items:center;gap:var(--s-3);flex-wrap:wrap;margin:0}' +
  '.mem :is(.correct,.edit) .status{font-size:var(--t-sm);color:var(--muted)}.mem :is(.correct,.edit) .status.error{color:var(--red)}' +
  '.mem .body p.k-notice{margin:var(--s-4) 0 0}' +
  '@media(max-width:47.99rem){.mem .meter{display:none}.mem .body{padding-left:calc(var(--s-1) + 1rem + var(--s-3));padding-right:var(--s-1)}.mem .acts>.facts{float:left;width:100%;margin:var(--s-2) 0 0;min-height:0}}' +
  '.sel-correct{position:absolute;z-index:20;display:inline-flex;align-items:center;gap:var(--s-2);height:var(--control);padding:0 var(--s-4);font-size:var(--t-sm);background:var(--bg);border:var(--hairline) solid var(--muted)}' +
  '.sel-correct svg{width:14px;height:14px}.sel-correct[hidden]{display:none}' +
  '</style>'

const ICON = (d: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON_PIN = ICON('<path d="M9 3.5h6M10 3.5v5.5l-3 3.5h10l-3-3.5V3.5M12 12.5v8"/>')
const ICON_UNPIN = ICON('<path d="M9 3.5h6M10 3.5v5.5l-3 3.5h10l-3-3.5V3.5M12 12.5v8M4 4l16 16"/>')
const ICON_BOOK = ICON('<path d="M5 4.5h10a2 2 0 0 1 2 2V20H7a2 2 0 0 1-2-2z"/><path d="M5 18a2 2 0 0 1 2-2h10"/>')
const ICON_LOCK = ICON('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>')
const ICON_PEN = ICON('<path d="M4 20l1-4.5L15.5 5a2.1 2.1 0 013 3L8 18.5 4 20zM13.5 7l3 3"/>')

/** A block label's file, as the agent sees its path. */
const fileOf = (label: string) => shown(pathOfLabel(label))

/** What the agent is sent: firm, since the owner has already decided. */
export function correctionPrompt(label: string, selection: string, correction: string): string {
  return [
    `Your principal has requested a correction to your memory file ${fileOf(label)}. This is a direct instruction, not a suggestion.`,
    ...(selection ? ['', `<selected_text file="${fileOf(label)}">`, selection, '</selected_text>'] : []),
    '',
    '<correction>',
    correction,
    '</correction>',
    '',
    `Update your memory now: change ${fileOf(label)} with the memory tool (str_replace, or create to rewrite it) so it says what your principal says. If another file repeats the same wrong information, fix it there too. Don't ask questions, argue or add caveats. Once the edit is made, reply in one or two sentences saying what you changed. This thread is deleted when you finish; only your memory keeps the correction.`,
  ].join('\n')
}

/** memory.js: correct a selection, and follow a correction's run until the agent is done. */
export const MEMORY_JS = String.raw`(() => {
  // Run again after a save refreshes the page in place (forms.js, data-rerun): the last run's listeners and button go.
  if (window.__languidMemory) window.__languidMemory.abort()
  const life = new AbortController()
  window.__languidMemory = life
  const signal = life.signal
  for (const old of document.querySelectorAll('button.sel-correct')) old.remove()
  // A link to #block-<label> opens that row. Back from a correction, it also shows what the agent said.
  const openTarget = () => {
    const el = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))
    const row = el && (el.matches('details[data-label]') ? el : el.querySelector('details[data-label]') || el.closest('details[data-label]'))
    if (row) row.open = true
    return row
  }
  const target = openTarget()
  if (target && new URLSearchParams(location.search).has('run')) {
    const notice = document.querySelector('.k-notice')
    if (notice) target.querySelector('.acts')?.after(notice)
    target.scrollIntoView({ block: 'start' })
  }
  window.addEventListener('hashchange', openTarget, { signal })
  const float = document.createElement('button')
  float.type = 'button'
  float.className = 'sel-correct'
  float.hidden = true
  float.innerHTML = document.querySelector('template[data-pen]')?.innerHTML ?? ''
  float.append('Correct')
  document.body.append(float)
  let picked = null
  const blockOf = (node) => {
    const el = node && (node.nodeType === 1 ? node : node.parentElement)
    const text = el && el.closest('.text')
    return text && text.closest('li[data-label]')
  }
  document.addEventListener('selectionchange', () => {
    const sel = document.getSelection()
    const text = sel ? sel.toString().trim() : ''
    const li = sel && sel.rangeCount ? blockOf(sel.anchorNode) : null
    if (!text || !li || blockOf(sel.focusNode) !== li || !li.querySelector('details.correct')) {
      float.hidden = true
      return
    }
    picked = { li, text }
    const r = sel.getRangeAt(0).getBoundingClientRect()
    float.hidden = false
    float.style.top = window.scrollY + r.bottom + 8 + 'px'
    float.style.left = Math.max(8, Math.min(window.scrollX + r.left, window.scrollX + document.documentElement.clientWidth - float.offsetWidth - 8)) + 'px'
  }, { signal })
  const fill = (li, text) => {
    const box = li.querySelector('details.correct')
    if (!box) return
    box.open = true
    box.querySelector('input[name=selection]').value = text
    const q = box.querySelector('.quoted')
    q.textContent = text
    q.hidden = !text
    box.querySelector('textarea').focus()
  }
  float.addEventListener('mousedown', (e) => e.preventDefault())
  float.addEventListener('click', () => {
    if (picked) fill(picked.li, picked.text)
    float.hidden = true
  })
  for (const box of document.querySelectorAll('details.correct')) {
    box.addEventListener('toggle', () => {
      if (!box.open) return
      const li = box.closest('li[data-label]')
      if (picked && picked.li === li && !box.querySelector('input[name=selection]').value) fill(li, picked.text)
    })
    const form = box.querySelector('form')
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const status = form.querySelector('.status')
      const button = form.querySelector('button')
      const say = (text, error) => {
        status.textContent = text
        status.classList.toggle('error', !!error)
      }
      button.disabled = true
      say('Sending…')
      try {
        const res = await fetch(form.action, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams(new FormData(form)) })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.message || 'That failed. Try again.')
        const agent = form.dataset.agent
        say(agent + ' is updating memory…')
        let since = 0
        const replies = []
        for (;;) {
          await new Promise((ok) => setTimeout(ok, 1000))
          const r = await fetch((form.dataset.base || '/agents/' + encodeURIComponent(agent)) + '/runs/' + encodeURIComponent(body.run) + '?since=' + since, { headers: { accept: 'application/json' } })
          const st = await r.json().catch(() => ({}))
          if (!r.ok) throw new Error(st.message || 'Lost track of the correction. Reload to see the block.')
          for (const ev of st.events || []) if (ev.type === 'text') replies.push(ev.text)
          since = st.next ?? since
          if (st.status === 'error') throw new Error(st.error || 'The correction failed.')
          if (st.status !== 'running') break
        }
        const q = new URLSearchParams({ done: replies.join('\n\n').trim().slice(0, 600) || agent + ' updated ' + body.label + '.', run: body.run })
        const to = location.pathname + '?' + q + '#block-' + encodeURIComponent(body.label)
        // The page as it is now, in place (forms.js), the block open; this script runs again on it.
        if (window.languidRefresh) await window.languidRefresh(to)
        else location.assign(to)
      } catch (err) {
        say(err.message, true)
        button.disabled = false
      }
    })
  }
})()`

export const MEMORY_JS_HREF = `/memory.js?v=${crypto.createHash('sha256').update(MEMORY_JS).digest('hex').slice(0, 10)}`


const n = (x: number) => x.toLocaleString('en-US')
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

function day(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export function memoryPage(v: MemoryView): Page {
  const base = agentBase(v.agent)
  const action = `${base}/memory`
  const byLabel = (a: Block, b: Block) => a.label.localeCompare(b.label)
  const pinned = v.blocks.filter((b) => b.pinned).sort(byLabel)
  const rest = v.blocks.filter((b) => !b.pinned).sort(byLabel)
  const pinnedChars = pinned.reduce((sum, b) => sum + b.value.length, 0)

  // Edit: the owner changes the text directly; the file keeps the text before as a revision (via web).
  const edit = (b: Block) =>
    `<details class="edit"><summary>${ICON_PEN}Edit</summary>` +
    `<form method="post" action="${action}">${hidden('action', 'edit')}${hidden('label', b.label)}` +
    `<label for="edit-${esc(b.label)}">${esc(pathOfLabel(b.label))}</label>` +
    `<textarea id="edit-${esc(b.label)}" name="text" rows="${Math.min(24, Math.max(6, b.value.split('\n').length + 2))}" maxlength="${b.limit}">${esc(b.value)}</textarea>` +
    `<p class="go"><button>Save</button></p>` +
    `</form></details>`

  // Languid's own blocks carry descriptions written for the agent; the owner sees a short line instead.
  const OWNER_SUBS: Record<string, string> = { [SYSTEM_LABEL]: 'Notes from Languid', [ONBOARDING_LABEL]: 'Setup steps' }
  const row = (b: Block) => {
    const sub = OWNER_SUBS[b.label] ?? b.description
    const used = b.limit > 0 ? Math.min(100, Math.round((b.value.length / b.limit) * 100)) : 0
    const updated = day(b.updatedAt)
    // A long block scrolls in place, fading at the bottom edge.
    const long = b.value.split('\n').length + b.value.length / 80 > 14
    const text = b.value ? `<div class="text${long ? ' long' : ''}">${esc(b.value)}</div>` : `<div class="text empty">Nothing written yet.</div>`
    return (
      `<li data-label="${esc(b.label)}"><details id="block-${esc(b.label)}" data-label="${esc(b.label)}">` +
      `<summary class="k-row"><span class="glyph">${b.pinned ? ICON_PIN : ICON_BOOK}</span>` +
      `<span class="k-main"><span class="k-title"><span class="name">${esc(pathOfLabel(b.label))}</span>` +
      (b.readOnly ? `<span class="k-tag" title="Languid writes this file">${ICON_LOCK}Languid</span>` : '') +
      `</span>` +
      (sub ? `<span class="k-sub">${esc(sub)}</span>` : '') +
      `</span>` +
      `<span class="k-meta">${n(b.value.length)}<span class="meter" role="img" aria-label="${used}% full"><i style="width:${used}%"></i></span></span>` +
      `${CHEVRON}</summary>` +
      `<div class="body">${text}` +
      `<div class="acts">` +
      `<form method="post" action="${action}">${hidden('action', 'pin')}${hidden('label', b.label)}${hidden('pinned', b.pinned ? 'off' : 'on')}` +
      (b.pinned
        ? `<button title="${esc(v.agent)} stops seeing ${esc(b.label)} every turn, and reads the file when needed">${ICON_UNPIN}Unpin</button>`
        : `<button title="${esc(v.agent)} sees ${esc(b.label)} in full at the start of every turn">${ICON_PIN}Pin</button>`) +
      `</form>` +
      `<span class="facts">${dots([`${n(b.value.length)} of ${n(b.limit)}`, updated ? `Updated ${esc(updated)}` : ''])}</span>` +
      (b.readOnly ? '' : edit(b)) +
      `</div></div></details></li>`
    )
  }

  const summary = v.blocks.length
    ? `<p class="mem-sum">${dots([`${n(v.blocks.length)} file${v.blocks.length === 1 ? '' : 's'}`, `${n(pinnedChars)} characters every turn`])}</p>`
    : ''
  const list = (blocks: Block[], empty: string) => (blocks.length ? `<ul class="k-list">${blocks.map(row).join('')}</ul>` : `<p class="k-empty">${empty}</p>`)

  const body =
    `<div class="mem">` +
    section('Pinned', list(pinned, 'Nothing pinned.'), `<span>${n(pinnedChars)}</span>`).replace('<section class="k-sec">', '<section class="k-sec" id="pinned">') +
    section('Not pinned', list(rest, v.blocks.length ? 'Every file is pinned.' : 'No files yet.')).replace('<section class="k-sec">', '<section class="k-sec" id="unpinned">') +
    section('Updates', `<ul class="k-list">${switchRow({ title: 'Update memory after conversations', on: !!v.memoryAfter, action: `${base}/settings`, name: 'memoryAfter', fields: { action: 'memory', to: `${base}/memory` }, id: 'memory-after' })}</ul>`) +
    `</div>`

  return page(
    200,
    `Memory · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('memory') +
      summary +
      toast(v.notice) +
      body +
      `<template data-pen>${ICON_PEN}</template><script src="${MEMORY_JS_HREF}" defer data-rerun></script>`,
    { path: `${base}/memory`, app: true, script: true },
  )
}
