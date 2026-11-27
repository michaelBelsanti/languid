// An agent's memory page (`/agents/<name>/memory`): its blocks, to read and to pin or unpin. Pinned
// blocks come first, in full, the way the agent sees them every turn; the rest are listed by name and
// open to read, the way it reads them when it needs one. The agent writes its blocks itself, so the
// change here is pinning, and corrections the owner sends, which the agent makes itself in a thread
// that is deleted afterward. Plain forms; memory.js adds correcting a selection and following the run.

import crypto from 'node:crypto'
import { ONBOARDING_LABEL, SYSTEM_LABEL, type Block } from './records.ts'
import { AGENT_HEAD, agentBase, esc, page, type Page } from './web.ts'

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
  '.blocks details.correct{margin:1rem 0 0}' +
  '.blocks details.correct>summary{display:inline-flex;align-items:center;gap:.4rem;padding:.3rem .85rem;border:1px solid var(--muted);border-radius:999px;color:var(--fg);font-size:.85rem}' +
  '.blocks details.correct>summary svg{width:14px;height:14px}.blocks details.correct[open]>summary svg{transform:none}' +
  '.correct form{margin:.75rem 0 0;max-width:42rem;display:grid;gap:.5rem}' +
  '.correct label{font-size:.88rem;color:var(--ink2)}' +
  '.correct textarea{width:100%;box-sizing:border-box;resize:vertical}' +
  '.correct .quoted{margin:0;padding:.35rem .75rem;border-left:2px solid var(--fg);background:var(--tint);font-size:.9rem;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink2)}' +
  '.correct .quoted[hidden]{display:none}' +
  '.correct .row{display:flex;align-items:center;gap:.75rem;flex-wrap:wrap;margin:0}' +
  '.correct .status{font-size:.85rem;color:var(--muted)}.correct .status.error{color:var(--red)}' +
  '.sel-correct{position:absolute;z-index:20;display:inline-flex;align-items:center;gap:.4rem;padding:.3rem .85rem;font-size:.85rem;background:var(--bg);box-shadow:0 2px 10px rgba(0,0,0,.15)}' +
  '.sel-correct svg{width:14px;height:14px}.sel-correct[hidden]{display:none}' +
  '</style>'

const ICON = (d: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
const ICON_PIN = ICON('<path d="M9 3.5h6M10 3.5v5.5l-3 3.5h10l-3-3.5V3.5M12 12.5v8"/>')
const ICON_UNPIN = ICON('<path d="M9 3.5h6M10 3.5v5.5l-3 3.5h10l-3-3.5V3.5M12 12.5v8M4 4l16 16"/>')
const ICON_CHEVRON = ICON('<path d="M9 6l6 6-6 6"/>')
const ICON_PEN = ICON('<path d="M4 20l1-4.5L15.5 5a2.1 2.1 0 013 3L8 18.5 4 20zM13.5 7l3 3"/>')

/** What the agent is sent: firm, since the owner has already decided. */
export function correctionPrompt(label: string, selection: string, correction: string): string {
  return [
    `Your owner has requested a correction to your memory block "${label}". This is a direct instruction, not a suggestion.`,
    ...(selection ? ['', `<selected_text block="${label}">`, selection, '</selected_text>'] : []),
    '',
    '<correction>',
    correction,
    '</correction>',
    '',
    `Update your memory now: change "${label}" with block_replace or block_rewrite so it says what your owner says. If another block repeats the same wrong information, fix it there too. Don't ask questions, argue or add caveats. Once the edit is made, reply in one or two sentences saying what you changed. This thread is deleted when you finish; only your memory keeps the correction.`,
  ].join('\n')
}

/** memory.js: correct a selection, and follow a correction's run until the agent is done. */
export const MEMORY_JS = String.raw`(() => {
  // Back from a correction: show the block, and what the agent said, together.
  const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)))
  if (target && new URLSearchParams(location.search).has('run')) {
    const read = target.querySelector('details:not(.correct)')
    if (read) read.open = true
    const notice = document.querySelector('.notice')
    if (notice) target.querySelector('.meta')?.after(notice)
    target.scrollIntoView({ block: 'start' })
  }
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
  })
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
        location.assign(location.pathname + '?' + q + '#block-' + encodeURIComponent(body.label))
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

  const correct = (b: Block) =>
    `<details class="correct"><summary title="Tell ${esc(v.agent)} what's wrong in ${esc(b.label)}, and ${esc(v.agent)} fixes it now">${ICON_PEN}Correct</summary>` +
    `<form method="post" action="${action}" data-agent="${esc(v.agent)}" data-base="${esc(base)}">${hidden('action', 'correct')}${hidden('label', b.label)}${hidden('selection', '')}` +
    `<blockquote class="quoted" hidden></blockquote>` +
    `<label for="correct-${esc(b.label)}">What should it say instead?</label>` +
    `<textarea id="correct-${esc(b.label)}" name="correction" rows="3" maxlength="4000" required></textarea>` +
    `<p class="row"><button>Send correction</button><span class="status" role="status"></span></p>` +
    `</form></details>`

  // Languid's own blocks carry descriptions written for the agent (with tool names); the owner reads these instead.
  const OWNER_DESCRIPTIONS: Record<string, string> = {
    [ONBOARDING_LABEL]: `Setup steps ${v.agent} walks you through. ${v.agent} unpins this block once setup is done, or when you don’t want help.`,
    [SYSTEM_LABEL]: `Notes from Languid, the same for every agent: how to reach Languid, send feedback, read the docs and help you set things up. Languid keeps it up to date. Unpinned, ${v.agent} still reads it when needed.`,
  }
  const block = (b: Block) => {
    const description = OWNER_DESCRIPTIONS[b.label] ?? b.description
    const used = b.limit > 0 ? Math.min(100, Math.round((b.value.length / b.limit) * 100)) : 0
    const updated = day(b.updatedAt)
    const text = b.value ? `<div class="text">${esc(b.value)}</div>` : `<div class="text empty">Nothing written yet.</div>`
    return (
      `<li id="block-${esc(b.label)}" data-label="${esc(b.label)}">` +
      `<div class="bh"><h3>${esc(b.label)}</h3>${b.readOnly ? `<span class="tag" title="Read only: ${esc(v.agent)} can read this block and can’t change it">read-only</span>` : ''}` +
      `<form method="post" action="${action}">${hidden('action', 'pin')}${hidden('label', b.label)}${hidden('pinned', b.pinned ? 'off' : 'on')}` +
      (b.pinned
        ? `<button title="${esc(v.agent)} stops seeing ${esc(b.label)} every turn, and reads the block when needed">${ICON_UNPIN}Unpin</button>`
        : `<button title="${esc(v.agent)} sees ${esc(b.label)} in full at the start of every turn">${ICON_PIN}Pin</button>`) +
      `</form></div>` +
      (description ? `<p class="desc">${esc(description)}</p>` : '') +
      `<p class="meta"><span>${n(b.value.length)} of ${n(b.limit)} characters</span>` +
      `<span class="meter" role="img" aria-label="${used}% full"><i style="width:${used}%"></i></span>` +
      (updated ? `<span>Updated ${esc(updated)}</span>` : '') +
      `</p>` +
      (b.pinned ? text : `<details><summary>${ICON_CHEVRON}<span class="open">Read it</span><span class="close">Hide it</span></summary>${text}</details>`) +
      (b.readOnly ? '' : correct(b)) +
      `</li>`
    )
  }

  const tally = v.blocks.length
    ? `<p class="tally">${n(v.blocks.length)} block${v.blocks.length === 1 ? '' : 's'} · ${n(pinned.length)} pinned, ${n(pinnedChars)} characters in front of ${esc(v.agent)} every turn</p>`
    : ''

  const body =
    `<section class="mem" id="pinned"><h2>Pinned</h2>` +
    `<p class="why">In full, every turn.</p>` +
    (pinned.length ? `<ul class="blocks">${pinned.map(block).join('')}</ul>` : `<p class="none">Nothing pinned.</p>`) +
    `</section>` +
    `<section class="mem" id="unpinned"><h2>Not pinned</h2>` +
    `<p class="why">Listed by name and description. ${esc(v.agent)} reads one when needed.</p>` +
    (rest.length ? `<ul class="blocks">${rest.map(block).join('')}</ul>` : `<p class="none">${v.blocks.length ? 'Every block is pinned.' : 'No blocks yet.'}</p>`) +
    `</section>`

  return page(
    200,
    `Memory · Languid`,
    CSS +
      AGENT_HEAD('memory') +
      `<p class="lede">What your agent remembers across threads. Your agent writes these; you choose what's pinned.</p>` +
      tally +
      (v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : '') +
      body +
      `<template data-pen>${ICON_PEN}</template><script src="${MEMORY_JS_HREF}" defer></script>`,
    { path: `${base}/memory`, app: true, script: true },
  )
}
