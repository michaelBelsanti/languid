// Client-side browser scripts and content-hashed asset URLs for web pages.

import crypto from 'node:crypto'
import { ATTACHMENTS_JS } from './attachments.ts'
import { LANGS_JSON, RULES_JS, SCAN_JS } from './highlight.ts'
import { MODEL_PICKER_JS } from './model-picker.ts'
import { REX_JS, REX_WARNING } from './rex-ui.ts'
import { INBOX_PATH, THREAD_PATH } from './nav-paths.ts'
import { REQUEST_SCOPES, scopeQuestion } from './scope-change.ts'
import { TILES_JS_HREF } from './tiles-js.ts'
import { XRPC_CALL } from './xrpc-view.ts'
import { SUGGEST_ALWAYS_AFTER } from './always-suggest.ts'
import {
  AGENT_ONLY_OUTPUT,
  COPY_INNER,
  ICON_ARCHIVE,
  ICON_INBOX,
  ICON_LATEST,
  ICON_RUN_END,
  ICON_SENT,
  ICON_SPIN,
  RULE_WORDS,
  THUMB_DOWN,
  THUMB_UP,
  TOOL_LABEL,
  WORK_CHEVRON,
  WORK_ICON,
  shellGlyph,
} from './web-assets.ts'

/**
 * The sidebar's one script: the agent switcher closes on a click anywhere else, or on Escape. Without scripts it still opens and
 * closes from its own row (a details element).
 */
export const NAV_JS = String.raw`(() => {
  const sw = document.getElementById('agent-switch')
  // This script runs inside the rail, before the main column. Restore its width before laying out the chat.
  const labels = document.querySelector('.rail-labels')
  if (labels) {
    const key = 'languid.rail.labels'
    const show = (on) => {
      document.body.toggleAttribute('data-rail-labels', on)
      labels.setAttribute('aria-expanded', String(on))
      labels.title = labels.querySelector('.rl').textContent = on ? 'Hide labels' : 'Show labels'
    }
    const restoreLabels = () => {
      try { show(localStorage.getItem(key) === '1') }
      catch (err) { console.debug('Navigation preference unavailable', err) }
    }
    restoreLabels()
    labels.hidden = false
    const items = document.querySelector('.rail-items')
    if (items) {
      const more = () => {
        const above = items.scrollTop > 1
        const below = items.scrollHeight > items.clientHeight + items.scrollTop + 1
        if (above || below) items.dataset.more = (above ? 't' : '') + (below ? 'b' : '')
        else delete items.dataset.more
      }
      const current = items.querySelector('[aria-current]')
      if (current && items.scrollHeight > items.clientHeight) {
        items.scrollTop = current.getBoundingClientRect().top - items.getBoundingClientRect().top - (items.clientHeight - current.offsetHeight) / 2
      }
      more()
      items.addEventListener('scroll', more, { passive: true })
      addEventListener('resize', more)
    }
    labels.addEventListener('click', () => {
      const on = !document.body.hasAttribute('data-rail-labels')
      show(on)
      try { localStorage.setItem(key, on ? '1' : '0') }
      catch (err) { console.debug('Navigation preference not saved', err) }
    })
    window.addEventListener('pageshow', (e) => { if (e.persisted) restoreLabels() })
  }
  const navOpen = () => document.getElementById('nav-open')
  const toggles = () => [...document.querySelectorAll('.nav-toggle')]
  const syncAria = () => {
    const open = !!navOpen()?.checked
    for (const b of toggles()) b.setAttribute('aria-expanded', open ? 'true' : 'false')
  }
  const setOpen = (open) => {
    const box = navOpen()
    if (!box) return
    box.checked = open
    syncAria()
    if (open) document.querySelector('.app-nav .nav-close')?.focus()
  }
  const syncInbox = () => {
    const count = document.querySelector('.app-nav a[href="/inbox"] .state.count')
    const onInbox = location.pathname === '/inbox'
    for (const b of toggles()) b.classList.toggle('has-needs', !!count)
    for (const link of document.querySelectorAll('.m-inbox')) {
      if (!count || onInbox) { link.hidden = true; continue }
      link.textContent = count.textContent.trim() + ' waiting'
      link.setAttribute('aria-label', count.title || 'Inbox')
      link.hidden = false
    }
  }
  // On a phone, the Settings sub-nav and an agent's tab rail scroll sideways: bring the current one into view.
  const showCurrent = () => {
    for (const rail of document.querySelectorAll('.set-nav,.tab-rail')) {
      const on = rail.querySelector('[aria-current]')
      if (on && rail.scrollWidth > rail.clientWidth) rail.scrollLeft = Math.max(0, on.getBoundingClientRect().left - rail.getBoundingClientRect().left + rail.scrollLeft - (rail.clientWidth - on.offsetWidth) / 2)
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { syncInbox(); syncAria(); showCurrent() }, { once: true })
  else { syncInbox(); syncAria(); showCurrent() }
  document.addEventListener('change', (e) => { if (e.target === navOpen()) syncAria() })
  // forms.js refreshed the rail's counts after an action in place.
  document.addEventListener('languid:counts', syncInbox)
  // A plain form post: mark it busy and ignore a second tap until the next page loads. Script-driven forms (the chat) cancel the submit and are left alone.
  // A menu that saves as it changes (Colibri's channel levels).
  document.addEventListener('change', (e) => { const s = e.target.closest?.('select[data-submit]'); if (s?.form) s.form.requestSubmit() })
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (e.defaultPrevented || form.target === '_blank') return
    if (form.getAttribute('aria-busy') === 'true') { e.preventDefault(); return }
    form.setAttribute('aria-busy', 'true')
    setTimeout(() => form.removeAttribute('aria-busy'), 8000)
  })
  window.addEventListener('pageshow', () => { for (const f of document.querySelectorAll('form[aria-busy]')) f.removeAttribute('aria-busy') })
  // Which sidebar control was used (its data-nav name) and the kind of page it was on, for owners who share usage
  // (the server marks the sidebar data-usage): no agent names, threads or anything typed.
  document.addEventListener('click', (e) => {
    const n = e.target.closest?.(':is(.app-nav,.agent-switch)[data-usage] [data-nav]')
    if (!n || e.button > 0) return
    try { fetch('/nav-click', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ item: n.dataset.nav, from: location.pathname }) }).catch(() => {}) } catch {}
  }, true)
  document.addEventListener('click', (e) => {
    const t = e.target
    if (navOpen()?.checked && t.closest?.('.app-nav a[href]')) setOpen(false)
    if (sw && sw.open && !sw.contains(t)) sw.open = false
  })
  // Send feedback: a small box by the megaphone (or the sidebar row), sent without leaving the page.
  // /feedback is the page for browsers without script; sending shares that agent's feedback, as the page says.
  let fb = null
  const closeFb = (focus) => {
    if (!fb) return
    const { el, link } = fb
    fb = null
    el.remove()
    link.setAttribute('aria-expanded', 'false')
    if (focus) link.focus()
  }
  // A link in a menu that closed as it was clicked (the chat's thread menu) has no box: the box goes by the menu's button.
  const anchorOf = (link) => {
    if (link.getClientRects().length) return link
    const menu = link.closest('[role=menu]')
    const btn = menu?.id && document.querySelector('[aria-controls="' + menu.id + '"]')
    return btn && btn.getClientRects().length ? btn : null
  }
  const placeFb = (el, link) => {
    if (matchMedia('(max-width:47.99rem)').matches) { el.classList.add('sheet'); return }
    const at = anchorOf(link) || link
    const r = at.getBoundingClientRect()
    const w = el.offsetWidth, h = el.offsetHeight
    let left = link.closest('.app-nav') || at !== link ? r.left : r.right - w
    left = Math.max(8, Math.min(left, innerWidth - w - 8))
    el.style.left = left + 'px'
    // Below the button; above it when there's no room, growing upward as the line under the box appears.
    if (r.bottom + 6 + h > innerHeight - 8 && r.top - h - 6 >= 8) { el.style.top = 'auto'; el.style.bottom = (innerHeight - r.top + 6) + 'px' }
    else { el.style.bottom = 'auto'; el.style.top = (r.bottom + 6) + 'px' }
  }
  const node = (tag, cls, text) => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text) n.textContent = text
    return n
  }
  const openFb = (link) => {
    closeFb(false)
    const from = location.pathname
    const el = node('div', 'fb-pop')
    el.setAttribute('role', 'dialog')
    el.setAttribute('aria-label', 'Send feedback')
    const form = node('form')
    const box = node('textarea')
    box.name = 'text'
    box.maxLength = 4000
    box.placeholder = 'What should we know?'
    box.setAttribute('aria-label', 'What should we know?')
    const note = node('p', 'fb-note')
    note.hidden = true
    const row = node('div', 'fb-row')
    const msg = node('span', 'fb-msg')
    msg.setAttribute('role', 'status')
    const send = node('button', 'fb-send', 'Send')
    send.type = 'submit'
    row.append(msg, send)
    form.append(box, note, row)
    el.append(form)
    document.body.append(el)
    placeFb(el, link)
    // From the account menu: the box stays where the row was, and the menu closes.
    link.closest('details[open]')?.removeAttribute('open')
    link.setAttribute('aria-expanded', 'true')
    fb = { el, link }
    box.focus()
    fetch('/feedback?from=' + encodeURIComponent(from), { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || fb?.el !== el) return
        if (!j.agent) { form.replaceWith(node('p', 'fb-done', 'Make an agent first, then send feedback here.')); return }
        if (!j.shared) { note.textContent = 'Sending also shares ' + j.name + '’s feedback with Languid.'; note.hidden = false }
      })
      .catch((err) => console.debug('feedback state not read', err && err.message))
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit() }
    })
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (!box.value.trim()) { box.focus(); return }
      send.disabled = true
      msg.textContent = ''
      msg.classList.remove('err')
      try {
        const r = await fetch('/feedback', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ text: box.value, from }) })
        const j = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(j.message || 'That didn’t send. Try again.')
        form.replaceWith(node('p', 'fb-done', 'Sent, thanks.'))
        setTimeout(() => { if (fb?.el === el) closeFb(false) }, 1500)
      } catch (err) {
        msg.textContent = err.message || 'That didn’t send. Try again.'
        msg.classList.add('err')
        send.disabled = false
      }
    })
  }
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[data-feedback]')
    if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault()
      if (fb?.link === link) closeFb(false)
      else openFb(link)
      return
    }
    if (fb && !fb.el.contains(e.target)) closeFb(false)
  })
  addEventListener('resize', () => { if (fb && anchorOf(fb.link)) placeFb(fb.el, fb.link) })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fb) { closeFb(true); return }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('label.nav-toggle,label.nav-close')) {
      e.preventDefault()
      setOpen(!navOpen()?.checked)
      return
    }
    if (e.key !== 'Escape') return
    if (sw && sw.open) { sw.open = false; sw.querySelector('summary')?.focus(); return }
    if (navOpen()?.checked) { setOpen(false); toggles()[0]?.focus() }
  })
  // Shortcuts: / goes to the message box, ⌘⇧O (Ctrl+Shift+O) starts a new thread.
  const typing = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.defaultPrevented) return
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target)) {
      const box = [...document.querySelectorAll('textarea[name=text]')].find((b) => b.getClientRects().length && !b.disabled)
      if (!box) return
      e.preventDefault()
      box.focus()
      box.setSelectionRange(box.value.length, box.value.length)
    } else if ((e.key === 'o' || e.key === 'O') && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.altKey) {
      const fresh = document.querySelector('.app-nav a.item.new, a.new-pill')
      if (!fresh) return
      e.preventDefault()
      fresh.click()
    }
  })
  // Rails that scroll sideways: the current item in view, and a fade at each edge with more past it.
  // This script runs from the sidebar, before the page's main part is parsed.
  const rails = () => { for (const rail of document.querySelectorAll('.tab-rail, nav.tabs, .set-nav')) {
    const more = () => {
      const l = rail.scrollLeft > 2
      const r = rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 2
      const v = (l ? 'l' : '') + (r ? 'r' : '')
      if (v) rail.dataset.more = v
      else delete rail.dataset.more
    }
    const cur = rail.querySelector('[aria-current]')
    if (cur && rail.scrollWidth > rail.clientWidth) {
      const a = cur.getBoundingClientRect()
      const b = rail.getBoundingClientRect()
      if (a.right > b.right || a.left < b.left) rail.scrollLeft += a.left - b.left - (b.width - a.width) / 2
    }
    more()
    rail.addEventListener('scroll', more, { passive: true })
    labels?.addEventListener('click', more)
    addEventListener('resize', more)
  } }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', rails)
  else rails()
  // How long ago, as the palette shows it (ago in web.ts).
  const ago = (iso) => {
    const t = Date.parse(iso)
    if (!t) return null
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 60) return 'now'
    if (s < 3600) return Math.floor(s / 60) + 'm'
    if (s < 86400) return Math.floor(s / 3600) + 'h'
    if (s < 7 * 86400) return Math.floor(s / 86400) + 'd'
    const d = new Date(t)
    return d.toLocaleDateString('en-US', d.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
  }
  // The agent's threads: the palette (⌘K) that searches them all.
  const nestBase = () => document.querySelector('.app-nav a[data-base]')?.dataset.base || ''
  const call = async (path, body) => {
    const r = await fetch(nestBase() + path, body
      ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }
      : { credentials: 'same-origin', headers: { accept: 'application/json' } })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.message ? j.message.charAt(0).toUpperCase() + j.message.slice(1) : 'That didn’t work. Try again.')
    return j
  }
  // The switcher: thread names and what was said in them, newest first. Nothing typed lists recent threads.
  // Built from text nodes only (node(), above): names and excerpts never go in as markup.
  // Plain text: no bold on what matched (Cameron, 2026-12-05).
  const marked = (cls, text) => node('span', cls, text)
  // The palette's icons, built as elements: a 16px column at each row's start.
  const svgIcon = (paths, circle) => {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'pi' })) svg.setAttribute(k, v)
    if (circle) { const c = svg.appendChild(document.createElementNS(ns, 'circle')); for (const [k, v] of Object.entries(circle)) c.setAttribute(k, v) }
    for (const d of paths) svg.appendChild(document.createElementNS(ns, 'path')).setAttribute('d', d)
    return svg
  }
  const ICONS = {
    thread: () => svgIcon([${JSON.stringify(THREAD_PATH)}]),
    plus: () => svgIcon(['M12 5v14M5 12h14']),
    inbox: () => svgIcon([${JSON.stringify(INBOX_PATH)}]),
    agent: () => svgIcon(['M5 20c1-3.5 3.8-5.5 7-5.5s6 2 7 5.5'], { cx: '12', cy: '9', r: '3.5' }),
    archive: () => svgIcon(['M5 5h14a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M5.5 9v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9M10 13h4']),
  }
  // Archive with Undo, wherever a thread is listed (the palette, the Threads page): the row gives way to a line with Undo,
  // which stays until it's used or the page changes. No timer (Cameron: no time pressure).
  const undoLine = (text, onUndo) => {
    const el = node('div', 'undo-line')
    el.setAttribute('role', 'status')
    const msg = el.appendChild(node('span', '', text))
    const b = el.appendChild(node('button', 'undo', 'Undo'))
    b.type = 'button'
    b.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      b.disabled = true
      // In the palette, typing carries on in its search box.
      const box = b.closest('dialog')
      try { await onUndo(); box?.querySelector('input')?.focus() } catch (err) { msg.textContent = err.message; b.disabled = false }
    })
    return el
  }
  const archiveRow = async (li, thread, name) => {
    const kept = [...li.childNodes]
    const role = li.getAttribute('role')
    try {
      await call('/threads/archive', { thread, archived: true })
    } catch (err) {
      li.querySelector('.undo-err')?.remove()
      li.append(node('span', 'undo-err', err.message))
      return false
    }
    li.classList.add('archived')
    if (role) li.setAttribute('role', 'none')
    li.removeAttribute('aria-selected')
    li.replaceChildren(undoLine('Archived “' + name + '”', async () => {
      await call('/threads/archive', { thread, archived: false })
      li.classList.remove('archived')
      if (role) li.setAttribute('role', role)
      li.replaceChildren(...kept)
    }))
    return true
  }
  // Go to: what the palette can do besides open a thread, each with its key (while the palette is open).
  const GOTO = [
    { label: 'New thread', key: '⌘N', k: 'n', icon: 'plus', href: (base) => base + '?new' },
    { label: 'Inbox', key: '⌘I', k: 'i', icon: 'inbox', href: () => '/inbox' },
    { label: 'Switch agent', key: '⌘J', k: 'j', icon: 'agent', switch: true },
  ]
  let dlg = null
  let picked = 0
  let seq = 0
  let timer = 0
  const options = () => [...dlg.querySelectorAll('[role=option]')]
  const pick = (i) => {
    const all = options()
    if (!all.length) return
    picked = (i + all.length) % all.length
    all.forEach((o, n) => o.setAttribute('aria-selected', n === picked ? 'true' : 'false'))
    all[picked].scrollIntoView({ block: 'nearest' })
    dlg.querySelector('input').setAttribute('aria-activedescendant', all[picked].id)
  }
  const render = (threads, q) => {
    const base = dlg.dataset.base
    const list = dlg.querySelector('.find-list')
    const none = dlg.querySelector('.find-none')
    list.replaceChildren()
    const label = (text) => {
      const li = list.appendChild(node('li', 'find-group', text))
      li.setAttribute('role', 'presentation')
    }
    const add = (href, icon, title, meta, more) => {
      const li = list.appendChild(node('li'))
      li.setAttribute('role', 'option')
      li.id = 'find-' + list.children.length
      const a = li.appendChild(node('a'))
      a.href = href
      a.tabIndex = -1
      a.append(ICONS[icon](), marked('t', title), meta)
      if (more) Object.assign(li.dataset, more)
    }
    if (threads.length) label('Threads')
    for (const t of threads) {
      const meta = node('span', 'm')
      if (t.archived) meta.append(node('span', 'tag', 'Archived'))
      const time = meta.appendChild(node('time', '', ago(t.updatedAt) || ''))
      time.dateTime = t.updatedAt
      add(base + '?thread=' + encodeURIComponent(t.thread), 'thread', t.name, meta, { thread: t.thread, name: t.name })
      if (!t.archived) {
        const b = list.lastElementChild.appendChild(node('button', 'find-archive'))
        b.type = 'button'
        b.tabIndex = -1
        b.title = 'Archive (⌘⌫)'
        b.setAttribute('aria-label', 'Archive thread: ' + t.name)
        b.append(ICONS.archive())
      }
    }
    if (!threads.length && q.trim()) {
      label('Threads')
      add(base + '?new&text=' + encodeURIComponent(q.trim()), 'plus', 'New thread: “' + q.trim() + '”', node('span', 'm'))
    }
    none.hidden = !!threads.length || !!q.trim()
    none.textContent = 'No threads yet.'
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const goto = GOTO.filter((g) => g.label !== 'Switch agent' || document.getElementById('agent-switch')).filter((g) => words.every((w) => g.label.toLowerCase().includes(w)))
    if (goto.length) label('Go to')
    for (const g of goto) add(g.switch ? '#' : g.href(base), g.icon, g.label, node('kbd', 'm', g.key), g.switch ? { switch: '' } : { key: g.k })
    picked = 0
    pick(0)
  }
  const search = (q) => {
    const n = ++seq
    call('/threads/search?q=' + encodeURIComponent(q))
      .then((j) => { if (n === seq && dlg.open) render(j.threads || [], q) })
      .catch((err) => { if (n === seq && dlg.open) { const none = dlg.querySelector('.find-none'); none.textContent = err.message; none.hidden = false } })
  }
  const switchAgent = () => {
    dlg.close()
    const sw = document.getElementById('agent-switch')
    if (sw) { sw.open = true; sw.querySelector('summary')?.focus() }
  }
  const go = (newTab) => {
    const o = options()[picked]
    if (o && 'switch' in o.dataset) return switchAgent()
    const a = o?.querySelector('a')
    if (!a) return
    if (newTab) window.open(a.href, '_blank', 'noopener')
    else location.href = a.href
  }
  const buildFind = () => {
    const d = node('dialog', 'find-dlg')
    d.setAttribute('aria-label', 'Threads')
    const form = d.appendChild(node('form', 'find-q'))
    form.method = 'dialog'
    const ns = 'http://www.w3.org/2000/svg'
    const svg = form.appendChild(document.createElementNS(ns, 'svg'))
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    const lens = svg.appendChild(document.createElementNS(ns, 'circle'))
    for (const [k, v] of Object.entries({ cx: '11', cy: '11', r: '6' })) lens.setAttribute(k, v)
    svg.appendChild(document.createElementNS(ns, 'path')).setAttribute('d', 'm15.5 15.5 4 4')
    const field = form.appendChild(node('input'))
    for (const [k, v] of Object.entries({ type: 'search', name: 'q', placeholder: 'Search threads', 'aria-label': 'Search threads', role: 'combobox', 'aria-controls': 'find-list', 'aria-expanded': 'true', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'go' })) field.setAttribute(k, v)
    const close = form.appendChild(node('button', 'find-x'))
    close.type = 'submit'
    close.value = 'close'
    close.append(node('span', 'k', 'Esc'), node('span', 'c', 'Cancel'))
    const none = d.appendChild(node('p', 'find-none'))
    none.hidden = true
    const list = d.appendChild(node('ul', 'find-list'))
    list.id = 'find-list'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', 'Threads and places')
    const foot = d.appendChild(node('p', 'find-foot'))
    foot.append(node('span', '', '↑↓ Move'), node('span', '', '↵ Open'), node('span', '', '⌘⌫ Archive'), node('span', '', 'esc Close'))
    document.body.appendChild(d)
    const input = d.querySelector('input')
    input.addEventListener('input', () => {
      clearTimeout(timer)
      timer = setTimeout(() => search(input.value), 120)
    })
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pick(picked + (e.key === 'ArrowDown' ? 1 : -1)) }
      else if (e.key === 'Enter') { e.preventDefault(); go(e.metaKey || e.ctrlKey) }
      else if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) {
        // ⌘⌫ archives the thread picked, if it is one that isn't archived.
        const o = options()[picked]
        if (!o?.querySelector('button.find-archive')) return
        e.preventDefault()
        archiveRow(o, o.dataset.thread, o.dataset.name).then((done) => { if (done) pick(picked) })
      }
      else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const g = GOTO.find((x) => x.k === e.key.toLowerCase())
        if (!g) return
        e.preventDefault()
        if (g.switch) switchAgent()
        else location.href = g.href(d.dataset.base)
      }
    })
    // A click on Switch agent opens the switcher in place of following the link.
    list.addEventListener('click', (e) => {
      const ab = e.target.closest('button.find-archive')
      if (ab) {
        e.preventDefault()
        const row = ab.closest('li')
        archiveRow(row, row.dataset.thread, row.dataset.name).then((done) => { if (done) pick(Math.min(picked, options().length - 1)) })
        d.querySelector('input').focus()
        return
      }
      const li = e.target.closest('li[role=option]')
      if (li && 'switch' in li.dataset) { e.preventDefault(); switchAgent() }
    })
    // A click on the dim around it closes it.
    d.addEventListener('click', (e) => { if (e.target === d) d.close() })
    // Opened with a click, the button it hands focus back to on close shows no focus ring (Escape would otherwise draw one).
    d.addEventListener('close', () => {
      const a = document.activeElement
      if (!d.dataset.pointer || !a || a === document.body) return
      a.blur()
      a.focus({ focusVisible: false })
    })
    return d
  }
  const openFind = (pointer = false) => {
    const base = nestBase()
    if (!base) return false
    if (!dlg) dlg = buildFind()
    if (dlg.open) { dlg.querySelector('input').select(); return true }
    dlg.dataset.base = base
    if (pointer) dlg.dataset.pointer = '1'
    else delete dlg.dataset.pointer
    const input = dlg.querySelector('input')
    input.value = ''
    dlg.querySelector('.find-list').replaceChildren()
    dlg.querySelector('.find-none').hidden = true
    if (navOpen()?.checked) setOpen(false)
    dlg.showModal()
    input.focus()
    search('')
    return true
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('.th-list button.th-archive')
    if (!b) return
    e.preventDefault()
    void archiveRow(b.closest('li'), b.dataset.thread, b.dataset.name)
  })
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-find]')
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
    if (openFind(e.detail > 0)) e.preventDefault()
  })
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !e.isComposing) {
      if (openFind()) e.preventDefault()
    }
  })
  // A link to ?find (the sidebar row without this script, or a bookmark) opens the switcher here.
  const here = new URL(location.href)
  if (here.searchParams.has('find')) {
    here.searchParams.delete('find')
    history.replaceState(history.state, '', here.pathname + (here.searchParams.toString() ? '?' + here.searchParams : '') + here.hash)
    openFind()
  }
  // A Messenger picture that fails to load goes, so its initial shows (the column comes after this script, so captured).
  document.addEventListener('error', (e) => {
    const img = e.target
    if (img instanceof HTMLImageElement && img.closest('.msgr .m-av')) img.remove()
  }, true)
  // The Messenger column's search: rows whose name or handle has what's typed (the column comes after this script, so delegated).
  document.addEventListener('input', (e) => {
    const box = e.target
    if (!(box instanceof HTMLInputElement) || !box.closest('.msgr .m-find')) return
    const q = box.value.trim().toLowerCase()
    for (const r of document.querySelectorAll('.msgr .m-item')) r.hidden = !!q && !(r.dataset.name || '').includes(q)
  })
  const startMessenger = () => {
    const list = document.querySelector('.msgr .m-rows')
    if (!list) return
    const search = document.querySelector('.msgr .m-find input')
    const selected = list.querySelector('[aria-current]')?.pathname
    const read = new Map()
    const mark = () => {
      const chat = document.getElementById('chat')
      for (const row of list.querySelectorAll('[data-incoming]')) {
        const { agent, thread, incoming } = row.dataset
        const key = 'messenger-read:' + agent + ':' + thread
        const open = !document.hidden && chat?.dataset.agent === agent && chat.dataset.thread === thread
        if (open) read.set(key, incoming)
        let seen = read.get(key)
        try {
          if (open) localStorage.setItem(key, incoming)
          else seen = localStorage.getItem(key) || seen
        } catch {}
        const unread = seen !== incoming
        row.classList.toggle('unread', unread)
        const dot = row.querySelector('.m-dot')
        if (!unread) dot?.remove()
        else if (!dot) {
          const badge = document.createElement('span')
          badge.className = 'm-dot'
          badge.setAttribute('role', 'img')
          badge.setAttribute('aria-label', 'Unread')
          row.querySelector('.m-nm').prepend(badge)
        }
      }
    }
    let busy = false, previous = ''
    const refresh = async () => {
      if (busy || document.hidden || !list.offsetWidth) return
      busy = true
      try {
        const response = await fetch('/messenger-list', { cache: 'no-store', redirect: 'error' })
        if (!response.ok) return
        const html = await response.text()
        if (html !== previous && !list.contains(document.activeElement)) {
          const template = document.createElement('template')
          template.innerHTML = html
          const next = template.content.querySelector('.msgr .m-rows')
          if (!next) return
          for (const row of next.querySelectorAll('a.m-row')) {
            if (new URL(row.getAttribute('href'), location.href).pathname === selected) row.setAttribute('aria-current', 'page')
          }
          list.replaceChildren(...next.children)
          search?.dispatchEvent(new Event('input', { bubbles: true }))
          previous = html
        }
        mark()
      } catch { /* Keep the last good list offline. */ }
      finally { busy = false }
    }
    mark()
    window.addEventListener('storage', mark)
    document.addEventListener('visibilitychange', refresh)
    setInterval(refresh, 5000)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startMessenger)
  else startMessenger()
})()`
export const NAV_JS_HREF = `/nav.js?v=${crypto.createHash('sha256').update(NAV_JS).digest('hex').slice(0, 10)}`


/**
 * Every app page: a plain form's button shows it's working the moment it's pressed (the running
 * spiral and "Adding…", at least as wide as before), and a second press doesn't send it again.
 * Forms a script handles itself (it prevents the default) and forms with data-no-busy are left alone.
 * Coming back with the back button puts the buttons back.
 */
export const FORMS_JS = String.raw`(() => {
  // Toasts (web.ts, toast()): stack them in the corner, above a composer docked at the bottom, each with a close button.
  // A success goes after 6 seconds, held while the pointer or focus is on it; an error, or one with a control in it,
  // stays until closed. The ?done=, ?error= and ?deleted= that carried them leave the address, so a reload doesn't repeat them.
  // showToasts: also for the toasts a page refreshed in place brings (below).
  let stack = null
  const showToasts = (items) => {
    if (items.length) {
      if (!stack || !stack.isConnected) {
        stack = document.createElement('div')
        stack.className = 'toasts'
        document.body.append(stack)
      }
      const lift = () => {
        const c = document.querySelector('form.composer')
        const r = c && c.getBoundingClientRect()
        const docked = r && r.height && r.bottom >= innerHeight - 40 && r.top > innerHeight / 2
        stack.style.setProperty('--toast-lift', docked ? Math.round(innerHeight - r.top) + 'px' : '0px')
      }
      lift()
      addEventListener('resize', lift)
      const still = matchMedia('(prefers-reduced-motion: reduce)')
      for (const t of items) {
        const x = document.createElement('button')
        x.type = 'button'
        x.className = 'toast-x'
        x.setAttribute('aria-label', 'Dismiss')
        x.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>'
        let timer = 0
        const go = () => {
          clearTimeout(timer)
          if (t.classList.contains('out')) return
          t.classList.add('out')
          setTimeout(() => {
            t.remove()
            if (!stack.children.length) stack.remove()
          }, still.matches ? 0 : 120)
        }
        x.addEventListener('click', go)
        t.append(x)
        stack.append(t)
        const stays = t.classList.contains('error') || t.querySelector('a,button:not(.toast-x),input,select,textarea')
        if (stays) continue
        const arm = () => {
          clearTimeout(timer)
          timer = setTimeout(go, 6000)
        }
        const hold = () => clearTimeout(timer)
        t.addEventListener('pointerenter', hold)
        t.addEventListener('pointerleave', arm)
        t.addEventListener('focusin', hold)
        t.addEventListener('focusout', arm)
        arm()
      }
    }
  }
  {
    showToasts([...document.querySelectorAll('p[data-toast]')])
    const u = new URL(location.href)
    const flash = ['done', 'error', 'deleted'].filter((k) => u.searchParams.has(k))
    if (flash.length) {
      for (const k of flash) u.searchParams.delete(k)
      // Not while the page's view transition in runs: the address changes once it has finished (or at once without one).
      let stripped = false
      const strip = () => {
        if (stripped) return
        stripped = true
        history.replaceState(history.state, '', u.pathname + u.search + u.hash)
      }
      let waiting = false
      if (typeof onpagereveal !== 'undefined') {
        addEventListener('pagereveal', (e) => {
          if (e.viewTransition) {
            waiting = true
            e.viewTransition.finished.then(strip, strip)
          } else strip()
        }, { once: true })
        setTimeout(() => waiting || strip(), 1000)
      } else strip()
    }
  }
  const SPIRAL = ${JSON.stringify(shellGlyph('running').replace(/ role="img" aria-label="[^"]*"/, ' aria-hidden="true"'))}
  const VERBS = { add: 'Adding', save: 'Saving', remove: 'Removing', delete: 'Deleting', unlink: 'Unlinking', link: 'Linking', connect: 'Connecting', disconnect: 'Disconnecting', send: 'Sending', open: 'Opening', create: 'Creating', update: 'Updating', buy: 'Opening checkout', subscribe: 'Opening checkout', pay: 'Opening checkout', cancel: 'Cancelling', invite: 'Inviting', allow: 'Allowing', deny: 'Denying', start: 'Starting', stop: 'Stopping', restore: 'Restoring', rename: 'Renaming', test: 'Testing', check: 'Checking', import: 'Importing', upload: 'Uploading', reply: 'Sending', approve: 'Approving', revoke: 'Revoking', turn: 'Saving', change: 'Saving', set: 'Saving', sign: 'Signing in', continue: 'Continuing', join: 'Joining', make: 'Making', mark: 'Saving', retry: 'Retrying', run: 'Starting', reset: 'Resetting', clear: 'Clearing', archive: 'Archiving' }
  const reset = (form) => {
    delete form.dataset.busy
    for (const b of form.querySelectorAll('button[aria-busy=true]')) {
      if (b.dataset.label !== undefined) b.innerHTML = b.dataset.label
      delete b.dataset.label
      b.removeAttribute('aria-busy')
      b.style.minWidth = ''
    }
  }
  // A copy-and-open link (a[data-copy-open], a plan's device code): the code goes on the clipboard as the provider's page opens.
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-copy-open]') : null
    if (a && navigator.clipboard) navigator.clipboard.writeText(a.dataset.copyOpen || '').catch(() => {})
  })
  // A copy button (button[data-copy-text], ui-kit copyButton) puts its text on the clipboard and turns to a check for a moment.
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button[data-copy-text]') : null
    if (!b || !navigator.clipboard) return
    navigator.clipboard.writeText(b.dataset.copyText || '').then(() => {
      if (!b.dataset.label) b.dataset.label = b.getAttribute('aria-label') || 'Copy'
      b.classList.add('done')
      b.title = 'Copied'
      b.setAttribute('aria-label', 'Copied')
      clearTimeout(b._reset)
      b._reset = setTimeout(() => { b.classList.remove('done'); b.title = 'Copy'; b.setAttribute('aria-label', b.dataset.label) }, 1500)
    }, () => {})
  })
  // A form that saves as you go (form[data-autosave], an agent's Settings): a select saves when picked, a field or box when you
  // leave it changed, Enter saves too. Its section's [data-saved] says Saving…, Saved or what went wrong. A change made while
  // one is saving goes after it. When the save moves the page (a new handle), it follows.
  const autosave = (form) => {
    if (form.dataset.saving) { form.dataset.again = '1'; return }
    // The nearest section that holds a status: the card's own, else its group's (a group named like its only card).
    let box = form.closest('section')
    while (box && !box.querySelector('[data-saved]')) box = box.parentElement && box.parentElement.closest('section')
    const status = box && box.querySelector('[data-saved]')
    const say = (text, err) => { if (status) { status.textContent = text; status.classList.toggle('err', !!err) } }
    form.dataset.saving = '1'
    say('Saving…')
    const body = new URLSearchParams(new FormData(form))
    fetch(form.getAttribute('action') || location.pathname, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body, credentials: 'same-origin', keepalive: body.toString().length < 60000 })
      .then((r) => r.json().catch(() => ({})).then((j) => {
        if (!r.ok || !j.ok) throw new Error(j.text || 'That didn’t save. Try again.')
        say('Saved')
        if (j.at && j.at !== location.pathname) location.replace(j.at + location.search + location.hash)
      }))
      .catch((x) => say(x && x.message && x.message !== 'Failed to fetch' ? x.message : 'That didn’t save. Try again.', true))
      .finally(() => {
        delete form.dataset.saving
        if (form.dataset.again) { delete form.dataset.again; autosave(form) }
      })
  }
  const SETTINGS_LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const SETTINGS_LEVEL_LABELS = { off: 'No reasoning', low: 'Low reasoning', medium: 'Medium reasoning', high: 'High reasoning', xhigh: 'X-high reasoning', max: 'Max reasoning' }
  document.addEventListener('change', (e) => {
    const target = e.target
    const form = target && target.form
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-autosave') || !window.fetch) return
    // Sync the reasoning dropdown to the chosen model's supported levels before saving (e.g. gpt-6.3-astra has no Off).
    if (target instanceof HTMLSelectElement && target.name === 'model') {
      const levelsRaw = target.selectedOptions[0]?.dataset.levels
      const rs = form.querySelector('select[name="reasoning"]')
      if (levelsRaw !== undefined && rs instanceof HTMLSelectElement) {
        const levels = levelsRaw ? levelsRaw.split(' ').filter((l) => l in SETTINGS_LEVEL_LABELS) : ['off']
        const want = rs.value
        const at = SETTINGS_LEVEL_ORDER.indexOf(want)
        const next = levels.includes(want)
          ? want
          : (at >= 0 ? SETTINGS_LEVEL_ORDER.slice(at).find((l) => levels.includes(l)) || SETTINGS_LEVEL_ORDER.slice(0, at).reverse().find((l) => levels.includes(l)) : undefined) || levels[0]
        rs.replaceChildren(...levels.map((l) => new Option(SETTINGS_LEVEL_LABELS[l], l, false, l === next)))
      }
    }
    autosave(form)
  })
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-autosave') || !window.fetch) return
    e.preventDefault()
    autosave(form)
  })
  // A form just saved (form[data-saved-form], Correct a reply): its button says Saved until the next edit, then Save correction again.
  document.addEventListener('input', (e) => {
    const form = e.target && e.target.form
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-saved-form')) return
    form.removeAttribute('data-saved-form')
    const b = form.querySelector('button[data-saved]')
    if (!b) return
    b.removeAttribute('data-saved')
    b.classList.remove('saved')
    b.textContent = 'Save correction'
  })
  // An index of a page's groups (nav[data-spy], an agent's Settings): the group in view is marked, and a phone's menu names it
  // and closes on a pick. ?tab= (an old link to a tab) starts at that group.
  const spies = document.querySelectorAll('nav[data-spy]')
  let spyWatch = () => undefined
  if (spies.length && 'IntersectionObserver' in window) {
    let groups = [...document.querySelectorAll('section.grp[id]')]
    const mark = (id) => {
      for (const nav of spies) for (const a of nav.querySelectorAll('a')) a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + id)
      const pick = document.querySelector('[data-spy-pick]')
      const a = pick && pick.querySelector('a[href="#' + id + '"]')
      if (a) {
        pick.querySelector('summary span').textContent = a.textContent
        pick.querySelector('summary').setAttribute('aria-label', 'Settings section: ' + a.textContent)
      }
    }
    const seen = new Set()
    const io = new IntersectionObserver((es) => {
      for (const e of es) e.isIntersecting ? seen.add(e.target.id) : seen.delete(e.target.id)
      const first = groups.find((g) => seen.has(g.id))
      if (first) mark(first.id)
    }, { rootMargin: '-80px 0px -55% 0px' })
    for (const g of groups) io.observe(g)
    // A page refreshed in place has new groups to watch.
    spyWatch = () => {
      io.disconnect()
      seen.clear()
      groups = [...document.querySelectorAll('section.grp[id]')]
      for (const g of groups) io.observe(g)
    }
    document.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('[data-spy-pick] a')
      if (a) a.closest('details').open = false
    })
    const start = document.querySelector('[data-start]')
    if (start && !location.hash) document.getElementById(start.dataset.start)?.scrollIntoView()
  }
  // A switch (form[data-switch], a routine's on/off) flips at once and saves in the background; the page
  // doesn't reload. The reply says what the row shows now; a failure flips it back and says so beside it.
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-switch') || !window.fetch) return
    e.preventDefault()
    const btn = form.querySelector('[role=switch]')
    const input = form.querySelector('input[name=action]')
    if (!btn || !input || form.dataset.saving) return
    const row = form.closest('.m-row')
    const was = btn.getAttribute('aria-checked') === 'true'
    const apply = (on, meta) => {
      btn.setAttribute('aria-checked', String(on))
      input.value = on ? 'off' : 'on'
      if (btn.hasAttribute('title')) {
        const what = (on ? 'Turn off ' : 'Turn on ') + (form.dataset.name || '')
        btn.title = what
        btn.setAttribute('aria-label', what)
      }
      const lbl = btn.querySelector('.lbl')
      if (lbl) lbl.textContent = on ? 'On' : 'Off'
      if (row) {
        row.classList.toggle('m-off', !on)
        if (on && meta) row.dataset.on = meta
        const m = row.querySelector('.k-meta')
        if (m) m.textContent = on ? row.dataset.on || '' : 'Off'
      }
    }
    const err = form.parentElement && form.parentElement.querySelector('.m-sw-err')
    if (err) err.remove()
    const body = new URLSearchParams({ action: was ? 'off' : 'on' })
    apply(!was)
    form.dataset.saving = '1'
    btn.setAttribute('aria-busy', 'true')
    // getAttribute: the form's own action field (name=action) hides form.action.
    fetch(form.getAttribute('action') || location.pathname, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body, credentials: 'same-origin' })
      .then((r) => r.json().catch(() => ({})).then((j) => {
        if (!r.ok || typeof j.enabled !== 'boolean') throw new Error(j.error || 'That didn’t save. Try again.')
        apply(j.enabled, j.meta)
      }))
      .catch((x) => {
        apply(was)
        const note = document.createElement('span')
        note.className = 'm-sw-err'
        note.setAttribute('role', 'alert')
        note.textContent = x && x.message && x.message !== 'Failed to fetch' ? x.message : 'That didn’t save. Try again.'
        form.insertAdjacentElement('beforebegin', note)
        setTimeout(() => note.remove(), 6000)
      })
      .finally(() => {
        delete form.dataset.saving
        btn.removeAttribute('aria-busy')
      })
  })
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || e.defaultPrevented || form.target === '_blank' || form.hasAttribute('data-no-busy')) return
    if (form.dataset.busy) return e.preventDefault()
    form.dataset.busy = '1'
    const b = e.submitter instanceof HTMLButtonElement ? e.submitter : form.querySelector('button:not([type=button]):not([type=reset])')
    if (b) {
      const label = b.textContent.trim()
      const verb = VERBS[(label.split(/\s+/)[0] || '').toLowerCase()]
      b.style.minWidth = b.offsetWidth + 'px'
      b.setAttribute('aria-busy', 'true')
      // Only buttons with words change; an icon button or a switch keeps its look and just says it's busy.
      // An account row (.acct) keeps its words too: its avatar turns into the arc (CSS).
      if (label && b.getAttribute('role') !== 'switch' && !b.classList.contains('acct')) {
        b.dataset.label = b.innerHTML
        b.innerHTML = SPIRAL + (verb ? verb + '…' : b.innerHTML)
      }
    }
    // A download or a response that doesn't leave the page: give the button back after a while.
    setTimeout(() => reset(form), 20000)
  })
  // A form that posts and comes back to this page (a toggle, Approve, a row's Delete) refreshes the page in place: the
  // post goes by fetch, the server answers its redirect as x-languid-location (src/inplace.ts), and the page's <main>
  // is swapped for the new one, keeping the scroll and focus. A redirect to another page goes there as it would have.
  // A page whose own script runs <main> reloads instead, back at the same scroll. Without a script, or with
  // data-navigate on the form, it's a plain post.
  const KEEP = 'languid:keep-scroll'
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEEP) || 'null')
    sessionStorage.removeItem(KEEP)
    if (kept && kept.path === location.pathname) scrollTo(0, kept.y)
  } catch {}
  const FLASH = ['done', 'error', 'deleted']
  const reload = (to) => {
    try { sessionStorage.setItem(KEEP, JSON.stringify({ path: to.pathname, y: scrollY })) } catch {}
    to.hash = ''
    location.assign(to.href)
  }
  // What a refreshed page brings besides <main>: its address (without the one-time notice), the rail's counts
  // (Inbox, Notifications, a group's) and its toasts.
  const settle = (doc, at, toasts, hash) => {
    if (doc.title) document.title = doc.title
    for (const k of FLASH) at.searchParams.delete(k)
    history.replaceState(history.state, '', at.pathname + at.search + (hash || location.hash))
    for (const a of document.querySelectorAll('.app-nav a[href]')) {
      const fresh = doc.querySelector('.app-nav a[href="' + CSS.escape(a.getAttribute('href')) + '"]')
      if (!fresh) continue
      const had = a.querySelector('.state.count'), has = fresh.querySelector('.state.count')
      if (had && has) had.replaceWith(has)
      else if (had) had.remove()
      else if (has) a.append(has)
    }
    document.dispatchEvent(new Event('languid:counts'))
    showToasts(toasts)
  }
  const arrive = (to, form, submitter) => {
    if (to.origin !== location.origin || to.pathname !== location.pathname) return location.assign(to.href)
    return fetch(to.href, { headers: { accept: 'text/html' }, credentials: 'same-origin' }).then((r) => {
      const at = new URL(r.url || to.href)
      // An explicit refresh (languidRefresh) may name a part of the page to open (#block-notes).
      const hash = form ? '' : to.hash
      if (at.pathname !== location.pathname) return location.assign(at.href)
      if (!r.ok || !(r.headers.get('content-type') || '').includes('text/html')) return reload(to)
      return r.text().then((html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html')
        const main = document.querySelector('main')
        const next = doc.querySelector('main')
        // Another shell (signed out, another account's rail) is another page.
        if (!main || !next || doc.body.className !== document.body.className) return reload(to)
        // A page's own script: one marked data-rerun runs again on the new <main> (it sets itself up again, safely); a
        // part that runs its own script (a card with its <script>, inside an element with an id) stays as it is, the
        // script's work and all. Any other script (a whole page's, the chat's) may take the refresh itself, from the
        // languid:inplace event; else the page reloads, back at the same scroll.
        const kept = []
        const boxOf = (sc) => sc.parentElement && sc.parentElement.closest('[id]')
        let fits = true
        for (const sc of main.querySelectorAll('script:not([data-rerun])')) {
          const box = boxOf(sc)
          const fresh = box && main.contains(box) && next.querySelector('#' + CSS.escape(box.id))
          if (!fresh) { fits = false; break }
          kept.push([fresh, box])
        }
        if (fits) for (const sc of next.querySelectorAll('script:not([data-rerun])')) {
          const box = boxOf(sc)
          if (!box || !next.contains(box) || !kept.some(([fresh]) => fresh === box)) { fits = false; break }
        }
        if (!fits) {
          const ev = new CustomEvent('languid:inplace', { cancelable: true, detail: { form, doc, at } })
          document.dispatchEvent(ev)
          if (!ev.defaultPrevented) return reload(to)
          if (form) reset(form)
          return settle(doc, at, [...next.querySelectorAll('p[data-toast]')], hash)
        }
        const sx = scrollX, sy = scrollY
        const focusId = document.activeElement && document.activeElement !== document.body ? document.activeElement.id : ''
        const inner = [...main.querySelectorAll('[id]')].filter((el) => el.scrollTop > 0).map((el) => [el.id, el.scrollTop])
        // Open rows stay open: by id, or by the row's own key (a memory block's label).
        const keyOf = (d) => (d.id ? '#' + d.id : d.dataset.label ? 'details[data-label="' + CSS.escape(d.dataset.label) + '"]' : '')
        const open = [...main.querySelectorAll('details[open]')].map(keyOf).filter(Boolean)
        const formAt = form ? [...main.querySelectorAll('form')].filter((g) => g.getAttribute('action') === form.getAttribute('action')).indexOf(form) : -1
        main.replaceWith(next)
        for (const [fresh, box] of kept) fresh.replaceWith(box)
        for (const key of open) { const d = next.querySelector(key); if (d && d.tagName === 'DETAILS') d.open = true }
        for (const [id, top] of inner) { const el = document.getElementById(id); if (el) el.scrollTop = top }
        scrollTo(sx, sy)
        initRoot(next)
        spyWatch()
        settle(doc, at, [...next.querySelectorAll('p[data-toast]')], hash)
        // A parsed script doesn't run: put a live copy in its place.
        for (const old of next.querySelectorAll('script[data-rerun]')) {
          const sc = document.createElement('script')
          for (const a of old.attributes) if (a.name !== 'defer' && a.name !== 'async') sc.setAttribute(a.name, a.value)
          sc.async = false
          if (!old.src) sc.textContent = old.textContent
          old.replaceWith(sc)
        }
        // Focus stays where it was: the same element, else the same form's button.
        let f = focusId && document.getElementById(focusId)
        if (!f && formAt >= 0) {
          const same = [...next.querySelectorAll('form')].filter((g) => g.getAttribute('action') === form.getAttribute('action'))[formAt]
          f = same && (submitter && submitter.name ? same.querySelector('button[name="' + CSS.escape(submitter.name) + '"]') : same.querySelector('button:not([type=button])'))
        }
        if (f && f.focus) f.focus({ preventScroll: true })
      })
    })
  }
  // For a page's own script that finished something and wants the page as the service now shows it (Memory's
  // correction, push notifications), in place: languidRefresh(address). It goes there instead when it's another page.
  globalThis.languidRefresh = (href) => {
    const to = new URL(href, location.href)
    if (typeof fetch !== 'function' || typeof DOMParser !== 'function') return Promise.resolve(location.assign(to.href))
    return Promise.resolve(arrive(to, null, null)).catch(() => reload(to))
  }
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || e.defaultPrevented || typeof fetch !== 'function' || typeof DOMParser !== 'function') return
    const submitter = e.submitter instanceof HTMLElement ? e.submitter : null
    const method = ((submitter && submitter.getAttribute('formmethod')) || form.getAttribute('method') || '').toLowerCase()
    if (method !== 'post' || form.target || (submitter && submitter.getAttribute('formtarget')) || form.hasAttribute('data-navigate') || form.hasAttribute('data-no-busy')) return
    let url
    try { url = new URL((submitter && submitter.getAttribute('formaction')) || form.getAttribute('action') || location.href, location.href) } catch { return }
    // Signing in, out or switching accounts changes the whole page.
    if (url.origin !== location.origin || url.pathname.startsWith('/oauth/')) return
    e.preventDefault()
    const data = new FormData(form)
    if (submitter && submitter.name) data.append(submitter.name, submitter.value || '')
    const multipart = ((submitter && submitter.getAttribute('formenctype')) || form.enctype) === 'multipart/form-data'
    const plain = () => {
      // The post didn't go: send it the ordinary way, with the pressed button's value.
      reset(form)
      if (submitter && submitter.name) {
        const h = document.createElement('input')
        h.type = 'hidden'
        h.name = submitter.name
        h.value = submitter.value || ''
        form.append(h)
      }
      form.setAttribute('data-navigate', '')
      HTMLFormElement.prototype.submit.call(form)
    }
    let sent
    try {
      sent = fetch(url.href, { method: 'POST', body: multipart ? data : new URLSearchParams(data), headers: { 'x-languid-inplace': '1', accept: 'text/html' }, credentials: 'same-origin' })
    } catch { return plain() }
    sent.then((r) => {
      const to = r.headers.get('x-languid-location')
      if (to) return arrive(new URL(to, url), form, submitter).then(() => form.isConnected && reset(form))
      // A page of its own (an error, a result, the waking page as an agent starts) shows as the post would have
      // shown it, written as it comes.
      const type = r.headers.get('content-type') || ''
      if (type.includes('text/html')) {
        if (!r.body || !window.TextDecoder) return r.text().then((html) => { document.open(); document.write(html); document.close() })
        const reader = r.body.getReader()
        const dec = new TextDecoder()
        document.open()
        const pump = () => reader.read().then(({ done, value }) => {
          if (done) { document.write(dec.decode()); document.close(); return }
          document.write(dec.decode(value, { stream: true }))
          return pump()
        })
        return pump()
      }
      return r.blob().then((b) => {
        const name = /filename="?([^";]+)"?/.exec(r.headers.get('content-disposition') || '')
        const a = document.createElement('a')
        a.href = URL.createObjectURL(b)
        if (name) a.download = name[1]
        document.body.append(a)
        a.click()
        a.remove()
        reset(form)
      })
    }, plain).catch(() => {
      // The post went but showing its result failed: reload, at the same scroll.
      reload(new URL(location.href))
    })
  })
  // A row's Delete asks first, in the row itself: the question and Cancel, then the real button (KIT_CSS .k-ask).
  document.addEventListener('click', (e) => {
    const ask = e.target.closest?.('[data-ask]')
    const cancel = e.target.closest?.('[data-cancel]')
    const row = (ask || cancel)?.closest('.k-row')
    if (!row) return
    row.classList.toggle('asking', !!ask)
    row.querySelector(ask ? '.k-do.k-ask button:not([data-cancel])' : '[data-ask]')?.focus()
  })
  document.addEventListener('keydown', (e) => {
    const row = e.key === 'Escape' && e.target.closest?.('.k-row.asking')
    if (!row) return
    row.classList.remove('asking')
    row.querySelector('[data-ask]')?.focus()
  })
  addEventListener('pageshow', (e) => { if (e.persisted) for (const f of document.querySelectorAll('form[data-busy]')) reset(f) })
  // A link that finishes elsewhere in a new tab (data-reload-on-return, Link Telegram): this page reloads,
  // without its one-time notice, once the owner comes back to it, so it shows what changed.
  let away = false
  document.addEventListener('click', (e) => { if (e.target.closest?.('[data-reload-on-return]')) away = true })
  document.addEventListener('visibilitychange', () => { if (away && document.visibilityState === 'visible') location.replace(location.pathname) })
  // The browser's time zone: remembered for pages that show times, and the start for a time zone
  // field the server had no saved zone for (an unsaved start moves to the next hour there).
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
  if (tz && !/(?:^|;\s*)languid_tz=/.test(document.cookie)) document.cookie = 'languid_tz=' + encodeURIComponent(tz) + '; Path=/; Max-Age=31536000; SameSite=Lax'
  // What a page's own content sets up; run again on what a page refreshed in place brings.
  const initRoot = (root) => {
  for (const sel of root.querySelectorAll('select[data-zone-guess]')) {
    if (!tz || ![...sel.options].some((o) => o.value === tz)) continue
    sel.value = tz
    const at = sel.form && sel.form.querySelector('input[data-next-hour]')
    if (at) {
      const d = new Date(Date.now() + 3600000)
      d.setMinutes(0, 0, 0)
      const p = (n) => String(n).padStart(2, '0')
      const day = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
      const time = at.type === 'date' && sel.form.querySelector('input[name=time]')
      if (time) {
        at.value = day
        time.value = p(d.getHours()) + ':00'
      } else at.value = day + 'T' + p(d.getHours()) + ':00'
    }
  }
  // A new grader's lines (eval-editor.ts): Enter goes to the next line or adds one, Add line adds one, x removes one; a line
  // past its soft length shows how long it is. Without a script, the page has an empty line to fill and blanks are dropped.
  for (const list of root.querySelectorAll('ul[data-items]')) {
    const max = Number(list.dataset.max) || 16
    const first = list.querySelector('li')
    if (!first) continue
    const blank = first.cloneNode(true)
    const input0 = blank.querySelector('input')
    input0.removeAttribute('value')
    input0.value = ''
    blank.querySelector('.ee-count').hidden = true
    const renumber = () => [...list.children].forEach((li, i) => {
      li.querySelector('input').setAttribute('aria-label', 'Line ' + (i + 1))
      li.querySelector('[data-item-remove]').setAttribute('aria-label', 'Remove line ' + (i + 1))
    })
    const add = (after) => {
      if (list.children.length >= max) return
      const li = blank.cloneNode(true)
      if (after) after.after(li)
      else list.append(li)
      renumber()
      li.querySelector('input').focus()
    }
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.matches('input')) return
      e.preventDefault()
      const li = e.target.closest('li')
      const next = li.nextElementSibling
      if (next && !next.querySelector('input').value) next.querySelector('input').focus()
      else add(li)
    })
    list.addEventListener('input', (e) => {
      const i = e.target
      if (!i.matches('input')) return
      const c = i.closest('li').querySelector('.ee-count')
      c.textContent = String(i.value.length)
      c.hidden = i.value.length <= Number(i.dataset.soft || 80)
    })
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-item-remove]')
      if (!b) return
      const li = b.closest('li')
      if (list.children.length > 1) {
        ;(li.previousElementSibling || li.nextElementSibling).querySelector('input').focus()
        li.remove()
        renumber()
      } else {
        li.querySelector('input').value = ''
        li.querySelector('.ee-count').hidden = true
      }
    })
    const addButton = list.parentElement.querySelector('[data-item-add]')
    if (addButton) addButton.addEventListener('click', () => add(null))
  }
  // A field with a grapheme limit (/bluesky's composer): the count left beside it, red past the limit, and its button off.
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    for (const field of root.querySelectorAll('textarea[data-max-graphemes]')) {
      const max = Number(field.dataset.maxGraphemes)
      const out = field.form && field.form.querySelector('output[data-count-for="' + field.name + '"]')
      const send = field.form && field.form.querySelector('button:not([type=button])')
      if (!out || !max) continue
      const count = () => {
        let n = 0
        for (const _ of seg.segment(field.value)) n++
        out.textContent = String(max - n)
        out.classList.toggle('over', n > max)
        if (send) send.disabled = n > max
      }
      field.addEventListener('input', count)
      count()
    }
  }
  }
  initRoot(document)
})()`
export const FORMS_JS_HREF = `/forms.js?v=${crypto.createHash('sha256').update(FORMS_JS).digest('hex').slice(0, 10)}`


/**
 * The welcome page's script: a card picks its choice when tapped or typed in, Another name fills in the next free
 * name, the handle follows the name until edited on its own, and a quiet check says whether the handle is free.
 */
export const WELCOME_JS = String.raw`(() => {
  // A copy-and-open link (a[data-copy-open], a plan's device code): the code goes on the clipboard as the provider's page opens.
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-copy-open]') : null
    if (a && navigator.clipboard) navigator.clipboard.writeText(a.dataset.copyOpen || '').catch(() => {})
  })
  const form = document.querySelector('form.wl-name')
  if (!form) return
  // A card is its choice: a tap anywhere on it, or typing in its field, picks it.
  for (const card of form.querySelectorAll('.wl-acct')) {
    const radio = card.querySelector('input[name=where][type=radio]')
    if (!radio) continue
    const pick = () => { if (!radio.checked) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })) } }
    card.addEventListener('focusin', (e) => { if (e.target !== radio) pick() })
    card.addEventListener('click', (e) => {
      if (e.target.closest('input,a,label')) return
      pick()
      const f = card.querySelector('.wl-res input')
      if (f) f.focus()
    })
    radio.addEventListener('change', () => { const f = radio.value === 'existing' && card.querySelector('#agent-account'); if (f) f.focus() })
  }
  const name = form.querySelector('#agent-name'), handle = form.querySelector('#agent-handle'), status = form.querySelector('.wl-handle-status')
  if (!name || !handle) return
  let manual = handle.value !== '' && handle.value !== slug(name.value)
  function slug(v) {
    let s = v.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (s && !/^[a-z]/.test(s)) s = 'a-' + s
    return s.slice(0, 31).replace(/-+$/, '')
  }
  const say = (text, state) => { status.textContent = text; status.dataset.state = state || '' }
  let timer = 0, asked = ''
  function check() {
    const h = handle.value
    clearTimeout(timer)
    if (!h) return say('', '')
    if (!/^[a-z][a-z0-9-]{2,30}$/.test(h) || h.endsWith('-') || h.includes('--')) return say('Use at least 3 lowercase letters, numbers and single dashes, starting with a letter.', 'bad')
    say('Checking…', 'wait')
    timer = setTimeout(async () => {
      asked = h
      try {
        const r = await fetch('/agents/available?handle=' + encodeURIComponent(h), { credentials: 'same-origin' })
        const j = await r.json()
        if (asked !== handle.value) return
        if (j.available) say('Available', 'ok')
        else say(j.suggestion ? 'Taken. Try ' + j.suggestion + '.' : 'Taken.', 'bad')
      } catch { if (asked === handle.value) say('', '') }
    }, 300)
  }
  function syncName() {
    if (!manual) { handle.value = slug(name.value.trim()); fit(); check() }
  }
  // The handle input is as wide as its text, so the domain sits right after it (CSS field-sizing where it's supported).
  const pen = document.createElement('canvas').getContext('2d')
  function fit() {
    if (window.CSS && CSS.supports('field-sizing', 'content')) return
    const cs = getComputedStyle(handle)
    pen.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily
    handle.style.width = Math.ceil(pen.measureText(handle.value || handle.placeholder).width) + 2 + 'px'
  }
  if (document.fonts) document.fonts.ready.then(fit)
  name.addEventListener('input', syncName)
  handle.addEventListener('input', () => {
    const v = handle.value.toLowerCase().replace(/[^a-z0-9-]/g, '-')
    if (v !== handle.value) handle.value = v
    manual = handle.value !== '' && handle.value !== slug(name.value)
    if (!handle.value) { manual = false; handle.value = slug(name.value) }
    fit(); check()
  })
  // Another name: the next free suggestion, round and round.
  const shuffle = form.querySelector('.wl-shuffle[data-names]')
  if (shuffle) {
    const names = shuffle.dataset.names.split(',').filter(Boolean)
    shuffle.addEventListener('click', (e) => {
      if (!names.length) return
      e.preventDefault()
      const at = names.indexOf(name.value.trim())
      name.value = names[(at + 1) % names.length]
      manual = false
      syncName()
    })
  }
  fit()
  if (handle.value) check()
})()`
export const WELCOME_JS_HREF = `/welcome.js?v=${crypto.createHash('sha256').update(WELCOME_JS).digest('hex').slice(0, 10)}`


/** The docs pages' script: copy buttons on the commands, the phone's page sheet, the section in view, and search (⌘K). */
export const DOCS_JS = String.raw`(() => {
  'use strict'
  // What belongs to the page shown: run again for each page the docs open in place (below).
  let pageDone = new AbortController()
  const initPage = () => {
    pageDone.abort()
    pageDone = new AbortController()
    const signal = pageDone.signal
  for (const button of document.querySelectorAll('.cmd .copy:not([data-copy-text]), .code-block .copy')) {
    button.hidden = false
    let timer
    const label = button.getAttribute('aria-label') || 'Copy'
    button.addEventListener('click', async () => {
      const code = button.closest('.cmd, .code-block').querySelector('code')
      try {
        await navigator.clipboard.writeText(code.textContent)
        button.classList.add('done')
        button.title = 'Copied'
        button.setAttribute('aria-label', 'Copied')
      } catch {
        const range = document.createRange()
        range.selectNodeContents(code)
        const sel = getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        button.classList.remove('done')
        button.title = 'Copy'
        button.setAttribute('aria-label', label)
      }, 1500)
    })
  }
  // "A turn, step by step": the steps under the map become a stepper, and each lights up its parts of the map.
  const map = document.querySelector('.turn-map')
  if (map) {
    const parts = JSON.parse(map.dataset.steps || '{}')
    const looping = JSON.parse(map.dataset.loop || '[]')
    const steps = []
    let el = map.nextElementSibling
    while (el && el.tagName !== 'H2' && !el.classList.contains('note')) {
      const after = el.nextElementSibling
      if (el.tagName === 'H3') {
        const step = document.createElement('div')
        step.className = 'turn-step'
        step.dataset.id = el.id
        el.before(step)
        steps.push(step)
      }
      if (steps.length) steps[steps.length - 1].appendChild(el)
      el = after
    }
    if (steps.length) {
      const box = document.createElement('div')
      box.className = 'turn-stepper'
      steps[0].before(box)
      for (const s of steps) box.appendChild(s)
      const controls = document.createElement('div')
      controls.className = 'turn-controls'
      const count = document.createElement('span')
      count.className = 'count'
      const dots = document.createElement('div')
      dots.className = 'turn-dots'
      dots.setAttribute('role', 'group')
      dots.setAttribute('aria-label', 'Steps')
      const btns = document.createElement('div')
      btns.className = 'turn-btns'
      const back = document.createElement('button')
      back.type = 'button'
      back.textContent = 'Back'
      const next = document.createElement('button')
      next.type = 'button'
      next.className = 'next'
      btns.append(back, next)
      controls.append(count, dots, btns)
      box.appendChild(controls)
      let at = 0
      const show = (n) => {
        at = Math.max(0, Math.min(steps.length - 1, n))
        const id = steps[at].dataset.id
        const p = parts[id] || { nodes: [], edges: [] }
        steps.forEach((s, k) => (s.hidden = k !== at))
        map.classList.add('stepping')
        for (const g of map.querySelectorAll('[data-node]')) g.classList.toggle('on', p.nodes.includes(g.dataset.node))
        for (const e of map.querySelectorAll('[data-edge]')) e.classList.toggle('on', p.edges.includes(e.dataset.edge))
        dots.querySelectorAll('button').forEach((d, k) => (k === at ? d.setAttribute('aria-current', 'step') : d.removeAttribute('aria-current')))
        count.textContent = 'Step ' + (at + 1) + ' of ' + steps.length
        back.disabled = at === 0
        next.textContent = at === steps.length - 1 ? 'Start over' : 'Next'
      }
      steps.forEach((s, k) => {
        const d = document.createElement('button')
        d.type = 'button'
        d.textContent = String(k + 1)
        d.className = looping.includes(s.dataset.id) ? 'dot loop' : 'dot'
        d.setAttribute('aria-label', 'Step ' + (k + 1) + ': ' + s.querySelector('h3').textContent)
        d.addEventListener('click', () => show(k))
        dots.appendChild(d)
      })
      back.addEventListener('click', () => show(at - 1))
      next.addEventListener('click', () => show(at === steps.length - 1 ? 0 : at + 1))
      box.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') show(at + 1)
        else if (e.key === 'ArrowLeft') show(at - 1)
      })
      const linked = steps.findIndex((s) => '#' + s.dataset.id === location.hash)
      show(linked < 0 ? 0 : linked)
    }
  }
  // On this page: the section in view is marked at the right (and named in the phone's row).
  const tocLinks = [...document.querySelectorAll('a[data-toc]')]
  const tocSections = [...new Set(tocLinks.map((a) => a.hash))].map((h) => document.getElementById(decodeURIComponent(h.slice(1)))).filter(Boolean)
  const otp = document.querySelector('.docs-otp')
  const otpCur = otp && otp.querySelector('.cur')
  if (tocSections.length) {
    let shown = ''
    const markToc = () => {
      let current = tocSections[0]
      for (const s of tocSections) if (s.getBoundingClientRect().top < innerHeight * 0.3) current = s
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = tocSections[tocSections.length - 1]
      if (current.id === shown) return
      shown = current.id
      for (const a of tocLinks) {
        const on = a.hash === '#' + current.id
        a.classList.toggle('on', on)
        if (on) a.setAttribute('aria-current', 'location')
        else a.removeAttribute('aria-current')
      }
      if (otpCur) otpCur.textContent = current.textContent
    }
    let queued = false
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; markToc() }) } }
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(queue, { rootMargin: '0px 0px -70% 0px' })
      for (const s of tocSections) io.observe(s)
      signal.addEventListener('abort', () => io.disconnect())
    }
    addEventListener('scroll', queue, { passive: true, signal })
    markToc()
  }
  if (otp) for (const a of otp.querySelectorAll('a')) a.addEventListener('click', () => { otp.open = false })
  }
  initPage()
  // Quick start used to be /docs: send its old anchors (/docs#2-install) on to /docs/quickstart.
  if (location.pathname === '/docs' && location.hash.length > 1 && !document.getElementById(decodeURIComponent(location.hash.slice(1)))) location.replace('/docs/quickstart' + location.hash)
  // The sign-in field's account suggestions (signInForm): asked for as you type, shown with avatars.
  // Arrows move, Enter or a click signs in as that account, Escape closes. Plain field without this.
  {
    const input = document.getElementById('handle')
    const list = document.getElementById('handle-list')
    if (input && list) {
      let items = [], active = -1, timer, seq = 0
      const close = () => { list.hidden = true; list.textContent = ''; items = []; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant') }
      const mark = (i) => {
        active = i
        items.forEach((li, j) => li.setAttribute('aria-selected', j === i ? 'true' : 'false'))
        if (i >= 0) input.setAttribute('aria-activedescendant', items[i].id)
        else input.removeAttribute('aria-activedescendant')
      }
      const choose = (handle) => { input.value = handle; close(); input.form.requestSubmit() }
      const show = (actors) => {
        list.textContent = ''
        items = actors.map((a, i) => {
          const li = document.createElement('li')
          li.id = 'handle-opt-' + i
          li.setAttribute('role', 'option')
          li.setAttribute('aria-selected', 'false')
          const av = document.createElement(a.avatar ? 'img' : 'span')
          av.className = 'av'
          if (a.avatar) { av.src = a.avatar; av.alt = ''; av.loading = 'lazy'; av.referrerPolicy = 'no-referrer' }
          const who = document.createElement('span')
          who.className = 'who'
          const name = document.createElement('b')
          name.textContent = a.displayName || a.handle
          const handle = document.createElement('span')
          handle.textContent = '@' + a.handle
          who.append(name, handle)
          li.append(av, who)
          li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(a.handle) })
          list.append(li)
          return li
        })
        active = -1
        list.hidden = !items.length
        input.setAttribute('aria-expanded', items.length ? 'true' : 'false')
      }
      input.addEventListener('input', () => {
        clearTimeout(timer)
        const q = input.value.trim().replace(/^@/, '')
        if (q.length < 2 || q.includes('://') || q.startsWith('did:')) { seq++; close(); return }
        timer = setTimeout(async () => {
          const mine = ++seq
          try {
            const r = await fetch('/oauth/typeahead?q=' + encodeURIComponent(q), { headers: { accept: 'application/json' } })
            const body = r.ok ? await r.json() : { actors: [] }
            if (mine === seq && document.activeElement === input) show(body.actors || [])
          } catch { if (mine === seq) close() }
        }, 150)
      })
      input.addEventListener('keydown', (e) => {
        if (list.hidden || !items.length) return
        if (e.key === 'ArrowDown') { e.preventDefault(); mark((active + 1) % items.length) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active <= 0 ? items.length - 1 : active - 1) }
        else if (e.key === 'Escape') { e.preventDefault(); close() }
        else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(items[active].querySelector('.who span').textContent.slice(1)) }
      })
      input.addEventListener('blur', () => setTimeout(close, 0))
    }
  }
  // The docs' page sheet on a phone (a checkbox, so it opens without this too): Enter and Space on the
  // menu button, Escape and any link close it, and aria-expanded follows.
  const navBox = document.getElementById('docs-nav')
  const menu = document.querySelector('.docs-menu')
  if (navBox && menu) {
    const sync = () => menu.setAttribute('aria-expanded', navBox.checked ? 'true' : 'false')
    navBox.addEventListener('change', sync)
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navBox.checked = !navBox.checked; sync() }
    })
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && navBox.checked) { navBox.checked = false; sync(); menu.focus() }
    })
    const panel = document.querySelector('.docs-panel')
    if (panel) panel.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a')) { navBox.checked = false; sync() } })
  }
  // The docs open their pages in place: a link to another docs page swaps the page, its sections and the sidebar's
  // marks, and the sidebar stays where it was scrolled. Back and Forward do the same. Anything else (a new tab, a
  // modifier key, the Markdown, a page that isn't the docs, a failure) is an ordinary load.
  let openDoc = (href) => location.assign(href)
  const side = document.querySelector('body.docs .docs-panel')
  if (side) {
    // The current page's row in view in the sidebar, where it was left on the last page if that shows it.
    const reveal = () => {
      const cur = side.querySelector('.docs-tree a[aria-current]')
      if (!cur || !side.clientHeight) return
      const top = cur.offsetTop, bottom = top + cur.offsetHeight
      if (top < side.scrollTop || bottom > side.scrollTop + side.clientHeight) side.scrollTop = Math.max(0, top - side.clientHeight / 3)
    }
    try {
      const kept = Number(sessionStorage.getItem('languid:docs-side'))
      if (kept > 0) side.scrollTop = kept
    } catch {}
    reveal()
    addEventListener('pagehide', () => { try { sessionStorage.setItem('languid:docs-side', String(side.scrollTop)) } catch {} })
    const isDoc = (u) => u.origin === location.origin && (u.pathname === '/docs' || u.pathname.startsWith('/docs/')) && !/\.(md|json|txt|png|svg|xml|js|mjs)$/i.test(u.pathname)
    if (window.fetch && window.DOMParser && history.pushState) {
      let shown = location.pathname + location.search
      let seq = 0
      const swap = (doc, at, how) => {
        const put = (sel, where) => {
          const old = document.querySelector(sel), next = doc.querySelector(sel)
          if (old && next) old.replaceWith(next)
          else if (old) old.remove()
          else if (next && where) where.before(next)
        }
        put('.docs-wrap')
        put('.docs-otp', document.querySelector('.docs-wrap'))
        put('.docs-prods')
        put('.docs-panel-foot')
        const md = document.querySelector('.docs-top .docs-md'), nextMd = doc.querySelector('.docs-top .docs-md')
        if (md && nextMd) md.setAttribute('href', nextMd.getAttribute('href'))
        const alt = document.querySelector('link[rel=alternate][type="text/markdown"]'), nextAlt = doc.querySelector('link[rel=alternate][type="text/markdown"]')
        if (alt && nextAlt) alt.setAttribute('href', nextAlt.getAttribute('href'))
        // The same product keeps its list and only moves the mark; another product brings its own list.
        const tree = side.querySelector('.docs-tree'), nextTree = doc.querySelector('.docs-tree')
        const hrefs = (t) => [...t.querySelectorAll('a')].map((a) => a.getAttribute('href')).join(' ')
        if (tree && nextTree && hrefs(tree) === hrefs(nextTree)) {
          const marked = new Set([...nextTree.querySelectorAll('a[aria-current]')].map((a) => a.getAttribute('href')))
          for (const a of tree.querySelectorAll('a')) {
            if (marked.has(a.getAttribute('href'))) a.setAttribute('aria-current', 'page')
            else a.removeAttribute('aria-current')
          }
        } else if (tree && nextTree) {
          tree.replaceWith(nextTree)
          side.scrollTop = 0
        }
        reveal()
        document.title = doc.title
        shown = at.pathname + at.search
        if (how.push) {
          history.replaceState({ ...(history.state || {}), y: scrollY }, '')
          history.pushState({ y: 0 }, '', at.pathname + at.search + at.hash)
        }
        initPage()
        const target = at.hash && document.getElementById(decodeURIComponent(at.hash.slice(1)))
        if (how.y !== undefined) scrollTo(0, how.y)
        else if (target) target.scrollIntoView()
        else scrollTo(0, 0)
        // Focus moves to the new page's heading, where a screen reader starts reading.
        const h1 = document.querySelector('article.docs h1')
        if (h1 && how.push) {
          h1.setAttribute('tabindex', '-1')
          h1.focus({ preventScroll: true })
        }
      }
      const go = (u, how) => {
        const mine = ++seq
        const fail = () => { if (mine === seq) how.push ? location.assign(u.href) : location.reload() }
        return fetch(u.pathname + u.search, { headers: { accept: 'text/html' }, credentials: 'same-origin' })
          .then((r) => {
            const at = new URL(r.url || u.href)
            at.hash = u.hash
            if (!r.ok || !(r.headers.get('content-type') || '').includes('text/html') || !isDoc(at)) return fail()
            return r.text().then((html) => {
              if (mine !== seq) return
              const doc = new DOMParser().parseFromString(html, 'text/html')
              if (!doc.body.classList.contains('docs') || !doc.querySelector('.docs-wrap')) return fail()
              history.scrollRestoration = 'manual'
              swap(doc, at, how)
            })
          })
          .catch(fail)
      }
      openDoc = (href) => {
        const u = new URL(href, location.href)
        if (!isDoc(u)) return location.assign(u.href)
        if (u.pathname + u.search === shown) {
          location.hash = u.hash
          return
        }
        go(u, { push: true })
      }
      document.addEventListener('click', (e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        const a = e.target instanceof Element ? e.target.closest('a[href]') : null
        if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return
        const u = new URL(a.href, location.href)
        // Within the page (a section, a heading's anchor), the browser does it.
        if (!isDoc(u) || u.pathname + u.search === shown) return
        e.preventDefault()
        go(u, { push: true })
      })
      addEventListener('popstate', (e) => {
        if (location.pathname + location.search === shown) return
        go(new URL(location.href), { push: false, y: (e.state && e.state.y) || 0 })
      })
    }
  }
  // Search (⌘K, Ctrl+K or /): pages, their headings, and the languid commands in them, from
  // /docs/search.json on first open. Enter opens a page or heading, or copies a command.
  const find = document.querySelector('dialog.docs-find')
  const findButton = document.querySelector('.docs-search')
  if (find && findButton && typeof find.showModal === 'function') {
    findButton.hidden = false
    if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) { const k = findButton.querySelector('kbd'); if (k) k.textContent = 'Ctrl K' }
    const q = find.querySelector('input')
    const list = find.querySelector('.list')
    let index, loading, items = [], active = -1, opener = null, missTimer
    const missed = new Set()
    const load = () => loading || (loading = fetch('/docs/search.json', { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((j) => { index = j; render() })
      .catch(() => { loading = undefined; list.textContent = ''; const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Search didn’t load. Try again.'; list.append(li) }))
    const score = (text, terms) => {
      const t = text.toLowerCase()
      let total = 0
      for (const term of terms) {
        const at = t.indexOf(term)
        if (at < 0) return 0
        total += at === 0 ? 3 : /[^a-z0-9]/.test(t[at - 1]) ? 2 : 1
      }
      return total
    }
    const top = (rows, key, terms, n) => rows
      .map((r, i) => ({ r, s: terms.length ? score(r[key], terms) : 1, i }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .slice(0, n)
      .map((x) => x.r)
    const mark = (i) => {
      active = i
      items.forEach((li, j) => li.setAttribute('aria-selected', j === i ? 'true' : 'false'))
      if (i >= 0) { q.setAttribute('aria-activedescendant', items[i].id); items[i].scrollIntoView({ block: 'nearest' }) }
      else q.removeAttribute('aria-activedescendant')
    }
    const close = () => { if (find.open) find.close() }
    const choose = async (li) => {
      if (li.dataset.copy) {
        try { await navigator.clipboard.writeText(li.dataset.copy); li.querySelector('.m').textContent = 'Copied' } catch { li.querySelector('.m').textContent = 'Select and copy it' }
        return
      }
      close()
      openDoc(li.dataset.href)
    }
    const render = () => {
      list.textContent = ''
      items = []
      if (!index) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Loading…'; list.append(li); return }
      const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean)
      const groups = [
        ['Pages', top(index.pages, 'title', terms, terms.length ? 6 : 8).map((p) => ({ t: p.title, m: p.section, href: p.href }))],
        ['Sections', terms.length ? top(index.sections, 'title', terms, 8).map((s) => ({ t: s.title, m: s.page, href: s.href })) : []],
        ['Commands', terms.length ? top(index.commands, 'command', terms, 5).map((c) => ({ t: c.command, m: 'Copy', copy: c.command, code: true })) : []],
      ]
      for (const [name, rows] of groups) {
        if (!rows.length) continue
        const head = document.createElement('li')
        head.className = 'g'
        head.setAttribute('role', 'presentation')
        head.textContent = name
        list.append(head)
        for (const row of rows) {
          const li = document.createElement('li')
          li.id = 'docs-find-' + items.length
          li.setAttribute('role', 'option')
          li.setAttribute('aria-selected', 'false')
          if (row.copy) li.dataset.copy = row.copy
          else li.dataset.href = row.href
          const t = document.createElement(row.code ? 'code' : 'span')
          t.className = 't'
          t.textContent = row.t
          const m = document.createElement('span')
          m.className = 'm'
          m.textContent = row.m
          li.append(t, m)
          li.addEventListener('mousedown', (e) => e.preventDefault())
          li.addEventListener('click', () => choose(li))
          li.addEventListener('mousemove', () => { if (active !== items.indexOf(li)) mark(items.indexOf(li)) })
          list.append(li)
          items.push(li)
        }
      }
      if (!items.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Nothing matches “' + q.value.trim() + '”'; list.append(li) }
      // A search that still finds nothing after a pause goes to the operator once, so missing docs show up (/api/docs-search-miss).
      clearTimeout(missTimer)
      const asked = q.value.trim().toLowerCase()
      if (!items.length && asked.length > 1 && !missed.has(asked)) missTimer = setTimeout(() => {
        if (q.value.trim().toLowerCase() !== asked || missed.has(asked)) return
        missed.add(asked)
        fetch('/api/docs-search-miss', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: asked }), keepalive: true }).catch(() => {})
      }, 1500)
      mark(items.length ? 0 : -1)
    }
    const open = () => {
      if (find.open) return
      opener = document.activeElement
      if (navBox && navBox.checked) { navBox.checked = false; menu && menu.setAttribute('aria-expanded', 'false') }
      find.showModal()
      q.select()
      render()
      load()
    }
    find.addEventListener('close', () => { if (opener && opener.focus) opener.focus() })
    find.addEventListener('click', (e) => { if (e.target === find) close() })
    findButton.addEventListener('click', open)
    q.addEventListener('input', render)
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); mark((active + 1) % items.length) }
      else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); mark(active <= 0 ? items.length - 1 : active - 1) }
      else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) choose(items[active]) }
      // A search field clears itself on Escape; here Escape closes, as everywhere else.
      else if (e.key === 'Escape') { e.preventDefault(); close() }
    })
    addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); find.open ? close() : open(); return }
      const el = document.activeElement
      const typing = el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
      if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); open() }
    })
  }
})()
`
export const DOCS_JS_HREF = `/docs.js?v=${crypto.createHash('sha256').update(DOCS_JS).digest('hex').slice(0, 10)}`


/**
 * The chat page's script: sends messages, polls the run, shows text, tool calls and approvals as they
 * come. Everything from the service goes in through textContent, never as HTML.
 */
export const CHAT_JS = String.raw`(() => {
  'use strict'
  const RULE_WORDS = ${JSON.stringify(RULE_WORDS)}
  const root = document.getElementById('chat')
  if (!root) return
  // The page places itself (at the latest message); a reload never restores an old position first.
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
  const base = root.dataset.base || '/agents/' + encodeURIComponent(root.dataset.agent)
  const log = document.getElementById('log')
  // A chat app's post shows its time in the viewer's zone.
  for (const t of log ? log.querySelectorAll('.ch-post time[datetime]') : []) {
    const d = new Date(t.dateTime)
    if (!isNaN(d)) t.textContent = d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }
  const form = document.getElementById('composer')
  const input = form.elements.text
  const sendButton = form.querySelector('button[type=submit]')
  const stopButton = document.getElementById('stop')
  const status = document.getElementById('status')
  // Messages queued during a run (see queueMessage), and the images each took, to show or put back.
  const queuedBox = document.getElementById('queued')
  const queuedPics = new Map()
  let thread = root.dataset.thread || ''
  let run = root.dataset.run || ''
  let since = Number(root.dataset.since || 0)
  // Tasks started here whose results haven't come back: while idle, the page asks every few seconds,
  // and reloads (or follows the run, if a message is being written) when a result wakes the thread.
  let tasksPending = Number(root.dataset.tasks || 0)
  // A Slow turn waiting at Sail: the page asks now and then until the run that takes the answer starts (watchTasks).
  let waitingSlow = root.hasAttribute('data-waiting')
  let working = null
  let failures = 0
  // The unsent text of each thread (and of a new one), kept in this browser until it is sent.
  function draftKey() { return 'languid:draft:' + (root.dataset.agent || base) + ':' + (thread || 'new') }
  function saveDraft() {
    try {
      const text = input.value
      if (text.trim()) localStorage.setItem(draftKey(), text)
      else localStorage.removeItem(draftKey())
    } catch { /* Storage blocked or full: the draft just isn't kept. */ }
  }
  // In a tab you aren't looking at, the title says when the agent finished or needs you.
  const pageTitle = document.title
  function attention(text) {
    if (document.hidden) document.title = text + ' · ' + pageTitle
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = pageTitle })
  // The browser's time zone: routine cards show times in it, and the Routines page starts from it.
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
  if (tz && !/(?:^|;\s*)languid_tz=/.test(document.cookie)) document.cookie = 'languid_tz=' + encodeURIComponent(tz) + '; Path=/; Max-Age=31536000; SameSite=Lax'

  // Errors from the service are written for the CLI and may start lowercase.
  const upper = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
  const el = (tag, cls, text) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = text
    return e
  }
  // Copy only the code, never the toolbar or fence markers. The fallback also supports HTTP dev.
  const copyText = async (text) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return
      }
    } catch { /* Clipboard permission denied: try the selection-based fallback. */ }
    const active = document.activeElement
    const selection = window.getSelection()
    const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : []
    const area = el('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;left:-9999px;top:0'
    document.body.appendChild(area)
    try {
      area.select()
      if (!document.execCommand('copy')) throw new Error('Copy failed')
    } finally {
      area.remove()
      active?.focus({ preventScroll: true })
      if (selection) {
        selection.removeAllRanges()
        for (const range of ranges) selection.addRange(range)
      }
    }
  }
  // Code is highlighted as the docs do it (src/highlight.ts, the same scanner), when the fence names a language it knows.
  const HL_RULES = ${RULES_JS}
  const HL_LANGS = ${LANGS_JSON}
  const scan = ${SCAN_JS}
  const codeText = (text, lang) => {
    const code = el('code')
    const rules = HL_RULES[HL_LANGS[(lang || '').toLowerCase()]]
    if (!rules) code.textContent = text
    else scan(text, rules, (cls, s) => code.appendChild(cls ? el('span', 'tk-' + cls, s) : document.createTextNode(s)))
    return code
  }
  // Only a region that scrolls needs a tab stop. Recheck when the column changes width
  // (including opening the details panel). A wrapped block keeps its Unwrap button.
  const fitBlock = (node) => {
    const wide = node.scrollWidth > node.clientWidth
    if (wide) node.setAttribute('tabindex', '0')
    else node.removeAttribute('tabindex')
    if (node.tagName === 'PRE') {
      const wrap = node.parentElement.querySelector('.code-wrap')
      wrap.hidden = !wide && !node.classList.contains('wrapped') && document.activeElement !== wrap
    }
  }
  const blockSizes = window.ResizeObserver && new ResizeObserver((entries) => {
    for (const entry of entries) fitBlock(entry.target)
  })
  const codeBlock = (text, lang) => {
    const block = el('div', 'code-block')
    const toolbar = block.appendChild(el('div', 'code-toolbar'))
    if (/^[a-z0-9][a-z0-9.+#_-]{0,23}$/i.test(lang || '')) toolbar.appendChild(el('span', 'code-lang', lang))
    const pre = block.appendChild(el('pre'))
    pre.appendChild(codeText(text, lang))
    pre.setAttribute('aria-label', 'Code')
    const wrap = toolbar.appendChild(el('button', 'code-wrap', 'Wrap'))
    wrap.type = 'button'
    wrap.hidden = !!blockSizes
    wrap.addEventListener('click', () => {
      const on = pre.classList.toggle('wrapped')
      wrap.textContent = on ? 'Unwrap' : 'Wrap'
      fitBlock(pre)
    })
    wrap.addEventListener('blur', () => fitBlock(pre))
    if (blockSizes) blockSizes.observe(pre)
    const button = toolbar.appendChild(el('button', 'code-copy'))
    button.insertAdjacentHTML('afterbegin', ${JSON.stringify(COPY_INNER)})
    button.type = 'button'
    button.setAttribute('aria-label', 'Copy code')
    button.title = 'Copy'
    const feedback = toolbar.appendChild(el('span', 'sr-only'))
    feedback.setAttribute('role', 'status')
    let reset
    button.addEventListener('click', async () => {
      clearTimeout(reset)
      button.disabled = true
      try {
        await copyText(text)
        button.classList.add('done')
        button.title = 'Copied'
        feedback.textContent = 'Code copied to clipboard'
      } catch {
        // A failure says so in words: rare, and the icon alone can't.
        button.textContent = 'Copy failed'
        feedback.textContent = 'Copy failed. Select it to copy manually.'
      } finally {
        button.disabled = false
        reset = setTimeout(() => {
          button.classList.remove('done')
          button.title = 'Copy'
          if (!button.firstElementChild) { button.textContent = ''; button.insertAdjacentHTML('afterbegin', ${JSON.stringify(COPY_INNER)}) }
          feedback.textContent = ''
        }, 2000)
      }
    })
    return block
  }
  // Markdown, the subset models write: paragraphs, headings, lists, fences, quotes, tables, rules,
  // and inline code, bold, italics and links. Builds nodes with textContent only; links must be
  // http(s) or mailto.
  const INLINE = /(\`+)([\s\S]*?[^\`])\1(?!\`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|(?<![\w*])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\w_])|\[([^\]\n]+)\]\(<?([^\s)>]+)>?\)|(https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]*_])/g
  const link = (href, label, bare) => {
    const a = /^(https?:\/\/|mailto:)/i.test(href) ? el('a') : document.createDocumentFragment()
    if (a.nodeName === 'A') {
      a.href = href
      a.rel = 'noopener noreferrer nofollow'
      a.target = '_blank'
    }
    if (bare) a.appendChild(document.createTextNode(label))
    else inline(a, label, true)
    return a
  }
  /** Inline markup into parent. Inside a link's text, bare URLs stay text. */
  function inline(parent, text, inLink) {
    const re = new RegExp(INLINE.source, 'g')
    let at = 0
    let m
    while ((m = re.exec(text))) {
      if (m.index > at) parent.appendChild(document.createTextNode(text.slice(at, m.index)))
      if (m[1]) {
        const c = m[2]
        parent.appendChild(el('code', null, /^ .*[^ ].* $/.test(c) ? c.slice(1, -1) : c))
      } else if (m[3] || m[4]) parent.appendChild(inline(el('strong'), m[3] || m[4], inLink))
      else if (m[5] || m[6]) parent.appendChild(inline(el('em'), m[5] || m[6], inLink))
      else if (m[7] && !inLink) parent.appendChild(link(m[8], m[7]))
      else if (m[9] && !inLink) parent.appendChild(link(m[9], m[9], true))
      else parent.appendChild(document.createTextNode(m[0]))
      at = re.lastIndex
    }
    if (at < text.length) parent.appendChild(document.createTextNode(text.slice(at)))
    return parent
  }
  const lines = (parent, ls) => {
    ls.forEach((l, i) => {
      if (i) parent.appendChild(el('br'))
      inline(parent, l)
    })
    return parent
  }
  const FENCE = /^ {0,3}(\`{3,}|~{3,})/
  const RULE = /^ {0,3}([-*_])( *\1){2,} *$/
  const HEADING = /^ {0,3}(#{1,6}) +(.*?)(?: +#+)? *$/
  const ITEM = /^( *)([-*+]|\d{1,9}[.)]) +(.*)$/
  const QUOTE = /^ {0,3}> ?(.*)$/
  const ROW = /^ *\|.*\| *$|^[^|]*\|[^|]*/
  const DIVIDER = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/
  const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
  const special = (l) => FENCE.test(l) || RULE.test(l) || HEADING.test(l) || ITEM.test(l) || QUOTE.test(l)

  function list(ls) {
    // ls: lines of one list block, items and their continuation lines. Nests by indent; a change
    // between bullets and numbers at the same depth starts a new list.
    const out = document.createDocumentFragment()
    const stack = []
    let last = null
    for (const l of ls) {
      const m = ITEM.exec(l)
      if (!m) {
        if (last) {
          last.appendChild(el('br'))
          inline(last, l.trim())
        }
        continue
      }
      const indent = m[1].length
      const ordered = /\d/.test(m[2])
      while (stack.length && indent < stack[stack.length - 1].indent) stack.pop()
      let cur = stack[stack.length - 1]
      if (cur && indent <= cur.indent + 1 && cur.ordered !== ordered) {
        stack.pop()
        cur = stack[stack.length - 1]
      }
      if (!cur || indent > cur.indent + 1) {
        const node = el(ordered ? 'ol' : 'ul')
        if (ordered && parseInt(m[2], 10) !== 1) node.start = parseInt(m[2], 10)
        ;(stack.length ? stack[stack.length - 1].li : out).appendChild(node)
        cur = { indent, ordered, node, li: null }
        stack.push(cur)
      }
      last = cur.li = inline(el('li'), m[3])
      cur.node.appendChild(last)
    }
    return out
  }

  function md(text) {
    const out = document.createDocumentFragment()
    const ls = text.replace(/\r\n?/g, '\n').split('\n')
    let i = 0
    while (i < ls.length) {
      const l = ls[i]
      let m
      if (!l.trim()) {
        i++
      } else if ((m = FENCE.exec(l))) {
        const close = new RegExp('^ {0,3}' + m[1][0] + '{' + m[1].length + ',} *$')
        const body = []
        const lang = l.slice(l.indexOf(m[1]) + m[1].length).trim().split(/\s/)[0]
        for (i++; i < ls.length && !close.test(ls[i]); i++) body.push(ls[i])
        i++
        out.appendChild(codeBlock(body.join('\n'), lang))
      } else if (RULE.test(l)) {
        out.appendChild(el('hr'))
        i++
      } else if ((m = HEADING.exec(l))) {
        out.appendChild(inline(el('h' + Math.min(5, m[1].length + 2)), m[2]))
        i++
      } else if (QUOTE.test(l)) {
        const body = []
        for (; i < ls.length && (m = QUOTE.exec(ls[i])); i++) body.push(m[1])
        out.appendChild(el('blockquote')).appendChild(md(body.join('\n')))
      } else if (ITEM.test(l)) {
        const body = []
        for (; i < ls.length; i++) {
          const x = ls[i]
          if (ITEM.test(x) || (x.trim() && /^\s/.test(x))) body.push(x)
          else if (!x.trim() && i + 1 < ls.length && (ITEM.test(ls[i + 1]) || /^\s+\S/.test(ls[i + 1]))) continue
          else break
        }
        out.appendChild(list(body))
      } else if (ROW.test(l) && i + 1 < ls.length && DIVIDER.test(ls[i + 1]) && ls[i + 1].includes('-')) {
        const wrap = el('div', 'table')
        wrap.setAttribute('role', 'group')
        wrap.setAttribute('aria-label', 'Table')
        if (blockSizes) blockSizes.observe(wrap)
        else wrap.setAttribute('tabindex', '0')
        const table = wrap.appendChild(el('table'))
        const align = cells(ls[i + 1]).map((s) => s.endsWith(':') ? (s.startsWith(':') ? 'align-center' : 'align-right') : '')
        const row = (group, line, tag) => {
          const tr = group.appendChild(el('tr'))
          cells(line).forEach((c, col) => {
            const cell = tr.appendChild(inline(el(tag, align[col]), c))
            if (tag === 'th') cell.setAttribute('scope', 'col')
          })
        }
        row(table.appendChild(el('thead')), l, 'th')
        const tbody = table.appendChild(el('tbody'))
        for (i += 2; i < ls.length && ls[i].trim() && ls[i].includes('|'); i++) row(tbody, ls[i], 'td')
        out.appendChild(wrap)
      } else {
        const body = []
        for (; i < ls.length && ls[i].trim() && !(body.length && special(ls[i])); i++) body.push(ls[i])
        out.appendChild(lines(el('p'), body))
      }
    }
    return out
  }
  // A bsky.app post link alone on its line becomes the post, read by the service (src/bsky-embed.ts) and drawn
  // like a channel post. The link stays when the post can't be read.
  const POST_LINK = /^https:\/\/bsky\.app\/profile\/[^\/\s]+\/post\/[A-Za-z0-9]+\/?$/
  const postsRead = new Map()
  const postTimeWords = (iso) => {
    const d = new Date(iso)
    return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' })
  }
  function postNode(post) {
    const box = el('div', 'ch-card bsky-embed')
    const by = box.appendChild(el('p', 'ch-by'))
    by.appendChild(el('span', 'ch-name', post.author.name))
    if (post.author.handle !== post.author.name) by.appendChild(el('span', 'ch-handle', '@' + post.author.handle))
    const time = by.appendChild(el('a', 'ch-time', post.at ? postTimeWords(post.at) : 'Bluesky'))
    time.href = post.url
    time.target = '_blank'
    time.rel = 'noopener noreferrer'
    if (post.text) box.appendChild(el('p', 'ch-text', post.text))
    if (post.images) {
      const pics = box.appendChild(el('div', 'bsky-pics'))
      pics.dataset.n = String(post.images.length)
      for (const i of post.images) {
        const img = pics.appendChild(el('img'))
        img.src = i.thumb
        img.alt = i.alt
        img.loading = 'lazy'
      }
    }
    const counts = [[post.replies, 'reply', 'replies'], [post.reposts, 'repost', 'reposts'], [post.likes, 'like', 'likes']].filter((c) => c[0])
    if (counts.length) box.appendChild(el('p', 'bsky-counts', counts.map((c) => c[0] + ' ' + (c[0] === 1 ? c[1] : c[2])).join(' · ')))
    return box
  }
  function embedPosts(node) {
    for (const p of node.querySelectorAll('p')) {
      const a = p.querySelector('a')
      if (!a || !POST_LINK.test(a.href) || ![...p.childNodes].every((n) => n === a || (n.nodeType === 3 && !n.textContent.trim()))) continue
      const url = a.href
      if (!postsRead.has(url)) postsRead.set(url, api('/bsky-post?url=' + encodeURIComponent(url)).catch((err) => {
        // The link stays as it is.
        console.debug('bsky post not shown', err.message)
        return null
      }))
      postsRead.get(url).then((post) => {
        if (!post || !p.isConnected) return
        const stick = atBottom()
        p.replaceWith(postNode(post))
        if (stick) toBottom()
      })
    }
  }
  // A Web Tile's at:// URI alone on its line becomes the tile, running (src/tiles.ts). The service reads the tile and hands
  // over its files; the page runs them with the tile loader (/tiles.js) in a frame on load.webtil.es, on an origin of the
  // tile's own, cut off from the network. A tile starts once it is on screen. The URI stays when the tile can't be read.
  const TILE_URI = /^at:\/\/did:[a-z]+:[A-Za-z0-9._:%-]+\/ing\.dasl\.masl\/[A-Za-z0-9._:~-]+$/
  let tileKit = null
  let tileN = 0
  const tileLib = () => tileKit || (tileKit = import(${JSON.stringify(TILES_JS_HREF)}).then((m) => {
    const ship = new m.TileMothership({ loadDomain: 'load.webtil.es' })
    ship.init()
    const mem = new m.MemoryTileLoader()
    ship.addLoader(mem)
    return { m, ship, mem }
  }))
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  async function runTile(p, uri) {
    const view = await api('/tile?uri=' + encodeURIComponent(uri))
    const { m, ship, mem } = await tileLib()
    if (!p.isConnected) return
    const resources = {}
    for (const [path, r] of Object.entries(view.resources)) resources[path] = { src: unb64(r.data), 'content-type': r.contentType }
    const id = 'tile' + ++tileN
    mem.addTile(id, { name: view.name, ...(view.description ? { description: view.description } : {}), ...(view.sizing ? { sizing: view.sizing } : {}), resources })
    const tile = await ship.loadTile('memory://' + id, {})
    const box = el('figure', 'tile-embed')
    const height = Math.min(720, Math.max(120, (view.sizing && view.sizing.height) || 360))
    const frame = tile.renderContent(height, { refuse: ['sync-xhr', 'picture-in-picture', 'gamepad'] })
    frame.title = view.name
    box.appendChild(frame)
    const cap = box.appendChild(el('figcaption', 'tile-cap'))
    const name = cap.appendChild(el('a', '', view.name))
    name.href = view.page
    name.target = '_blank'
    name.rel = 'noopener noreferrer'
    if (view.description) name.title = view.description
    const stick = atBottom()
    p.replaceWith(box)
    m.tileSize(tile, frame, { limits: { maxHeight: 720 } })
    m.tileLinks(tile, { frame, open: m.linkPrompt(document.body) })
    if (stick) toBottom()
  }
  const tileWatch = 'IntersectionObserver' in window ? new IntersectionObserver((seen) => {
    for (const e of seen) {
      if (!e.isIntersecting) continue
      tileWatch.unobserve(e.target)
      const uri = e.target.dataset.tile
      runTile(e.target, uri).catch((err) => {
        // The URI stays as it is.
        console.debug('tile not shown', err && err.message)
      })
    }
  }, { rootMargin: '200px' }) : null
  function embedTiles(node) {
    if (!tileWatch) return
    for (const p of node.querySelectorAll('p')) {
      const uri = p.textContent.trim()
      if (!TILE_URI.test(uri) || p.querySelector('a:not([href^="at:"])')) continue
      p.dataset.tile = uri
      tileWatch.observe(p)
    }
  }
  /** Shows text as markdown, or as plain text if rendering fails, and keeps the markdown for the reply's copy button. */
  const sources = new WeakMap()
  const render = (node, text) => {
    sources.set(node, text)
    try {
      node.replaceChildren(md(text))
      node.classList.add('md')
      embedPosts(node)
      embedTiles(node)
    } catch {
      node.textContent = text
      node.classList.remove('md')
    }
    return node
  }

  // Scrolling (the window scrolls). While the owner is at the bottom, what arrives keeps them there; once they
  // scroll up, nothing moves them, and a round button takes them back. A message they send goes near the top, just
  // under the bar, and the chat column holds a minimum height so the page ends exactly there: the reply grows into
  // room that is already on screen, and nothing that goes away mid-run (the working line, a closed fold) can pull
  // the page up under them. Never animated.
  const fromBottom = () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY
  const atBottom = () => fromBottom() < 80
  const toBottom = () => window.scrollTo(0, document.documentElement.scrollHeight)
  // The owner's latest message, held at the top while its reply comes.
  let anchor = null
  // Where the page scrolls to put the anchor under the bar. offsetTop, so its fade's rise doesn't count.
  const anchorAt = () => {
    const bar = document.querySelector('.rt-head')
    const under = bar && !bar.hidden ? Math.max(0, bar.getBoundingClientRect().bottom) : 0
    const top = log.getBoundingClientRect().top + window.scrollY + anchor.offsetTop - log.offsetTop
    return top - under - (parseFloat(getComputedStyle(log).rowGap) || 16)
  }
  function reserve() {
    if (!anchor || !anchor.isConnected) return
    const doc = document.documentElement.scrollHeight
    const outside = doc - root.getBoundingClientRect().height
    root.style.minHeight = Math.max(0, Math.ceil(anchorAt() + window.innerHeight - outside)) + 'px'
  }
  // After the page changes: keep an owner who was at the bottom there.
  function settle(stick) {
    if (stick) toBottom()
    showLatest()
  }
  // The owner's own message: it goes up under the bar, unless they are reading further up the thread.
  function hold(node, stick) {
    anchor = node
    reserve()
    if (stick) window.scrollTo(0, Math.max(0, anchorAt()))
    showLatest()
  }
  const latest = el('button', 'latest')
  latest.type = 'button'
  latest.hidden = true
  latest.setAttribute('aria-label', 'Jump to latest')
  latest.title = 'Jump to latest'
  latest.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_LATEST)})
  form.prepend(latest)
  function showLatest() {
    latest.hidden = fromBottom() < 160
  }
  latest.addEventListener('click', () => {
    toBottom()
    showLatest()
    input.focus({ preventScroll: true })
  })
  let scrollFrame = 0
  window.addEventListener('scroll', () => {
    if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; showLatest() })
  }, { passive: true })
  window.addEventListener('resize', () => {
    reserve()
    showLatest()
  })

  // Something new in the thread fades in (chat.css .arrive: the one fade Languid has). History never does.
  function arrive(node) {
    node.classList.add('arrive')
    const done = (ev) => {
      if (ev.target !== node) return
      node.classList.remove('arrive')
      node.removeEventListener('animationend', done)
    }
    node.addEventListener('animationend', done)
    return node
  }
  const add = (node) => {
    const stick = atBottom()
    log.querySelector('.empty')?.remove()
    if (working && working.parentNode === log) log.insertBefore(node, working)
    else log.appendChild(node)
    arrive(node)
    settle(stick)
    return node
  }
  const byId = (sel, id) => [...log.querySelectorAll(sel)].find((n) => n.dataset.id === id)
${MODEL_PICKER_JS}
  // The + menu (setupPlusMenu in model-picker.ts): Add image, then the model, computer and permissions.
  const plus = document.getElementById('plus')
  const plusMenu = document.getElementById('plus-menu')
  const plusTitle = plus?.title || ''
  /** Allow all is out of sight in the + menu, so + wears a dot while it is on. */
  function flagAllow(value) {
    if (!plus) return
    plus.classList.toggle('allow', value === 'allow')
    plus.title = value === 'allow' ? 'Allow all is on' : plusTitle
  }
  setupPlusMenu(plus, plusMenu, 'above')

  // The computer: sent with each message. Remembered per agent in this browser only.
  const picker = document.getElementById('computer')
  const pickerMenu = document.getElementById('computer-menu')
  const pickKey = 'languid.computer.' + root.dataset.agent
  if (picker) {
    try {
      const saved = localStorage.getItem(pickKey)
      if (saved !== null) setChoice(picker, pickerMenu, saved)
    } catch {}
    menu(picker, pickerMenu, (o) => {
      setChoice(picker, pickerMenu, o.dataset.value)
      try {
        localStorage.setItem(pickKey, o.dataset.value)
      } catch {}
    })
  }

  // Permissions: ask before each change, or allow them all. Saved on the agent, sent with each message, and changing it
  // while a run goes applies to that run's calls still to come; Allow all also says yes to any waiting now.
  const approvalPicker = document.getElementById('approval')
  const approvalMenu = document.getElementById('approval-menu')
  function choosePermission(value, runId) {
    // A thread someone outside wrote in never runs on Allow all: it runs on Auto (src/thread-origin.ts).
    if (approvalPicker?.dataset.outside && value === 'allow') value = 'auto'
    if (approvalPicker) setChoice(approvalPicker, approvalMenu, value)
    api('/approval-mode', { approval: value }).catch((err) => { status.textContent = upper(err.message) })
    if (!runId) return Promise.resolve()
    return api('/runs/' + encodeURIComponent(runId) + '/mode', { approval: value }).catch((err) => {
      if (err.status === 404) return
      status.textContent = upper(err.message)
    })
  }
  if (approvalPicker) {
    flagAllow(approvalPicker.dataset.value)
    menu(approvalPicker, approvalMenu, (o) => choosePermission(o.dataset.value, run))
  }

  // Saved "always allow" rules, listed in the permissions menu. "Ask again" removes one.
  const rules = approvalMenu?.querySelector('[data-rules]')
  // A saved rule, as ruleRow in web.ts draws one.
  function ruleNode(r) {
    const row = el('div', 'rule')
    row.dataset.computer = r.computer
    row.dataset.tool = r.tool
    const what = el('span', null, (RULE_WORDS[r.tool] || r.tool) + ' on ' + r.computer)
    const remove = el('button', 'rule-remove', 'Ask again')
    remove.type = 'button'
    remove.setAttribute('aria-label', 'Ask before ' + r.tool + ' on ' + r.computer + ' again')
    row.append(what, remove)
    return row
  }
  const ruleRows = () => [...(rules?.querySelectorAll('.rule') ?? [])]
  function addRule(r) {
    if (!rules || ruleRows().some((x) => x.dataset.computer === r.computer && x.dataset.tool === r.tool)) return
    rules.appendChild(ruleNode(r))
    rules.hidden = false
  }
  rules?.addEventListener('click', async (ev) => {
    const b = ev.target.closest('.rule-remove')
    if (!b) return
    const row = b.closest('.rule')
    b.disabled = true
    try {
      await api('/approvals/revoke', { computer: row.dataset.computer, tool: row.dataset.tool })
      row.remove()
      rules.hidden = !ruleRows().length
      status.textContent = 'Back to asking before ' + row.dataset.tool + ' on ' + row.dataset.computer
      if (!approvalMenu.hidden) (rules.querySelector('.rule-remove') || approvalMenu.querySelector('[role=option][aria-selected=true]'))?.focus()
    } catch (err) {
      b.disabled = false
      status.textContent = upper(err.message)
    }
  })

  // The model: this thread's, saved on the thread, or, before a new thread's first message, sent with it. The agent's
  // own model (its settings) is what threads start with. It can change mid-run: the run picks it up at its next step.
  let pickedModel = ''
  let pickedReasoning = ''
  let pickedSpeed = ''
  setupModelMenu(document.getElementById('model'), document.getElementById('model-menu'), {
    api,
    say: (text) => { status.textContent = text },
    changed: () => renderTray(),
    save: async (value, reasoning, speed) => {
      if (!thread) {
        pickedModel = value
        pickedReasoning = reasoning
        pickedSpeed = speed
        return 'Set for this thread'
      }
      const slash = value.indexOf('/')
      const retry = log.querySelector('.run-end button[data-resume]:enabled')
      if (retry) retry.disabled = true
      try {
        await api('/model', { provider: value.slice(0, slash), model: value.slice(slash + 1), thread, reasoning, speed })
        return 'Set for this thread'
      } finally {
        if (retry) retry.disabled = false
      }
    },
  })

${ATTACHMENTS_JS}
  // As in the desktop app: the mic whenever voice works here, Send once there's text or an image, and while a run
  // goes and there's nothing to queue, Stop in Send's place.
  const mic = document.getElementById('mic')
  let sending = false
  let micOn = false
  let listening = false
  const starters = root.querySelector('.starters')
  const canSend = () => {
    const empty = !input.value.trim() && !pending.length
    if (starters) starters.inert = !empty || sending || !!run
    if (mic) mic.hidden = !micOn
    sendButton.hidden = empty
    sendButton.disabled = sending
    stopButton.hidden = !run || !empty
  }
  // The mic: click to speak, click again (or wait out 5 minutes) and the words land in the box to edit.
  if (mic && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) {
    micOn = true
    canSend()
    const MAX_MS = 5 * 60 * 1000
    let rec = null
    let started = 0
    let ticker = 0
    const clock = (ms) => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0')
    const idle = () => {
      listening = false
      mic.setAttribute('aria-pressed', 'false')
      mic.setAttribute('aria-label', 'Speak')
      clearInterval(ticker)
      canSend()
    }
    const insert = (words) => {
      const at = input.selectionStart ?? input.value.length
      const end = input.selectionEnd ?? at
      const before = input.value.slice(0, at)
      const after = input.value.slice(end)
      const pad = before && !/\s$/.test(before) ? ' ' : ''
      const tail = after && !/^\s/.test(after) ? ' ' : ''
      input.value = before + pad + words + tail + after
      const caret = (before + pad + words).length
      input.focus()
      input.setSelectionRange(caret, caret)
      grow()
      canSend()
    }
    mic.addEventListener('click', async () => {
      if (rec) return rec.stop()
      let stream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        status.textContent = 'Allow the microphone for this site to speak a message'
        return
      }
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported?.(t))
      const r = (rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream))
      const chunks = []
      r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
      r.onstop = async () => {
        rec = null
        stream.getTracks().forEach((t) => t.stop())
        idle()
        const seconds = (Date.now() - started) / 1000
        const blob = new Blob(chunks, { type: (r.mimeType || type || 'audio/webm').split(';')[0] })
        if (seconds < 0.5 || !blob.size) {
          status.textContent = ''
          return
        }
        mic.disabled = true
        status.textContent = 'Turning speech into text'
        try {
          const j = await api('/transcribe', { audio: await readBase64(blob), mimeType: blob.type, seconds })
          if (j.text) insert(j.text)
          status.textContent = j.text ? '' : "Didn't catch any words"
        } catch (err) {
          status.textContent = err.message
        } finally {
          mic.disabled = false
          canSend()
        }
      }
      r.start()
      listening = true
      started = Date.now()
      mic.setAttribute('aria-pressed', 'true')
      mic.setAttribute('aria-label', 'Stop and transcribe')
      status.textContent = 'Listening 0:00'
      ticker = setInterval(() => {
        const ms = Date.now() - started
        if (ms >= MAX_MS && rec) return rec.stop()
        status.textContent = 'Listening ' + clock(ms)
      }, 250)
    })
  }

  const setBusy = (busy) => {
    canSend()
    for (const m of menus) m.close(false)
    if (picker) picker.disabled = busy
  }

  function sendFailed(err) {
    // Signed in as someone else in another tab: this page is stale, so offer Reload, not Retry.
    if (err.code === 'AccountChanged') {
      const reload = el('button', '', 'Reload')
      reload.type = 'button'
      reload.addEventListener('click', () => location.reload())
      status.replaceChildren(upper(err.message) + '. ', reload)
      return
    }
    const retry = el('button', '', 'Retry')
    retry.type = 'button'
    retry.addEventListener('click', () => form.requestSubmit())
    status.replaceChildren('Couldn’t send. ' + upper(err.message) + ' ', retry)
  }

  async function api(path, body) {
    const headers = { accept: 'application/json' }
    if (root.dataset.viewer) headers['x-languid-viewer'] = root.dataset.viewer
    const init = body === undefined
      ? { headers }
      : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }
    const r = await fetch(base + path, init)
    const j = await r.json().catch(() => ({}))
    const message = j.message || 'request failed (' + r.status + ')'
    // The service writes errors for the CLI, lowercase; the page shows them as sentences.
    if (!r.ok) throw Object.assign(new Error(message.charAt(0).toUpperCase() + message.slice(1)), { status: r.status, code: j.error })
    return j
  }

  // 👍/👎 under a reply: say what good looks like, and the moment is saved as an eval case.
  const UP = ${JSON.stringify(THUMB_UP)}
  const DOWN = ${JSON.stringify(THUMB_DOWN)}
  // ICON_COPY and ICON_COPIED as path data, built as elements: the script never writes HTML.
  const COPY = ['M11 8h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z', 'M15 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3']
  const COPIED = ['M4.5 12.5l5 5L19.5 7']
  const PENCIL = ['M5 19h3.5L18 9.5a2.1 2.1 0 0 0-3-3L5.5 16z', 'M13.5 8l2.5 2.5']
  const thumb = (...ds) => {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    for (const [k, v] of [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.5'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(k, v)
    for (const d of ds) svg.appendChild(document.createElementNS(NS, 'path')).setAttribute('d', d)
    return svg
  }
  function feedbackNode(rkey) {
    const d = el('div', 'feedback')
    d.dataset.message = rkey
    for (const [verdict, shape, label] of [['good', UP, 'Good reply'], ['bad', DOWN, 'Bad reply']]) {
      const b = d.appendChild(el('button'))
      b.type = 'button'
      b.dataset.verdict = verdict
      b.appendChild(thumb(shape))
      b.setAttribute('aria-label', label)
      b.title = label
    }
    const c = d.appendChild(el('button'))
    c.type = 'button'
    c.dataset.copy = ''
    c.setAttribute('aria-label', 'Copy reply')
    c.title = 'Copy'
    c.appendChild(thumb(...COPY))
    const x = d.appendChild(el('button'))
    x.type = 'button'
    x.dataset.correct = ''
    x.setAttribute('aria-label', 'Correct reply')
    x.title = 'Correct'
    x.appendChild(thumb(...PENCIL))
    return d
  }
  // Copy: the reply's markdown, or its text if the source isn't here. The check shows for a moment.
  log.addEventListener('click', async (ev) => {
    const b = ev.target.closest('.feedback > button[data-copy]')
    if (!b) return
    const msg = b.parentElement.previousElementSibling
    if (!msg || !msg.classList.contains('assistant')) return
    clearTimeout(b._reset)
    try {
      await copyText(sources.get(msg) ?? msg.innerText)
      b.replaceChildren(thumb(...COPIED))
      b.title = 'Copied'
      b.setAttribute('aria-label', 'Copied')
    } catch {
      b.title = 'Copy failed'
    }
    b._reset = setTimeout(() => {
      b.replaceChildren(thumb(...COPY))
      b.title = 'Copy'
      b.setAttribute('aria-label', 'Copy reply')
    }, 1500)
  })
  // Correct: the reply's own page, to write what it should have said (src/routes/correct.ts).
  log.addEventListener('click', (ev) => {
    const b = ev.target.closest('.feedback > button[data-correct]')
    if (!b) return
    location.href = '/correct?' + new URLSearchParams({ agent: root.dataset.agent || '', thread: thread || '', message: b.parentElement.dataset.message || '' })
  })
  log.addEventListener('click', (ev) => {
    const b = ev.target.closest('.feedback > button[data-verdict]')
    if (!b) return
    const box = b.parentElement
    const verdict = b.dataset.verdict
    for (const x of box.querySelectorAll(':scope > button[data-verdict]')) x.setAttribute('aria-pressed', String(x === b))
    box.querySelector('form')?.remove()
    box.querySelector('.said')?.remove()
    box.classList.add('open')
    const f = box.appendChild(el('form'))
    const who = root.dataset.name || root.dataset.agent
    const label = f.appendChild(el('label', '', verdict === 'good' ? 'What was good?' : 'What should ' + who + ' have done instead?'))
    const note = f.appendChild(el('textarea'))
    note.name = 'note'
    note.id = 'fb-' + box.dataset.message
    label.htmlFor = note.id
    note.maxLength = 2000
    const row = f.appendChild(el('div', 'row'))
    const reset = () => {
      box.classList.remove('open')
      for (const x of box.querySelectorAll(':scope > button[data-verdict]')) x.setAttribute('aria-pressed', 'false')
    }
    const cancel = row.appendChild(el('button', 'quiet', 'Cancel'))
    cancel.type = 'button'
    cancel.addEventListener('click', () => {
      f.remove()
      reset()
    })
    const save = row.appendChild(el('button', 'primary', 'Send feedback'))
    save.type = 'submit'
    save.style.marginLeft = '0'
    f.addEventListener('submit', async (sub) => {
      sub.preventDefault()
      save.disabled = true
      try {
        // Feedback always goes to the holdout: the owner's own test, which the agent never reads.
        const r = await api('/evals/save', { thread, message: box.dataset.message, verdict, note: note.value, holdout: true })
        f.remove()
        box.classList.remove('open')
        const said = box.appendChild(el('span', 'said'))
        said.setAttribute('role', 'status')
        said.append('Thanks. ' + who + ' will work on this overnight. ')
        const undo = said.appendChild(el('button', 'link', 'Undo'))
        undo.type = 'button'
        said.append(' · ')
        const view = said.appendChild(el('a', '', 'View'))
        view.href = base + '/evals/cases/' + encodeURIComponent(r.case) + (r.holdout ? '?by=holdout' : '')
        undo.addEventListener('click', async () => {
          undo.disabled = true
          try {
            await api('/evals/delete', { case: r.case, holdout: r.holdout })
            said.remove()
            reset()
          } catch (err) {
            undo.disabled = false
            said.replaceChildren('Couldn’t undo: ' + err.message + ' ', undo)
          }
        })
      } catch (err) {
        save.disabled = false
        let p = f.querySelector('.error') || f.appendChild(el('p', 'error'))
        p.textContent = err.message
      }
    })
    note.focus()
  })

  // The same labels as callIntention, callSummary and callDetail in web.ts.
  const parse = (args) => {
    try {
      const a = JSON.parse(args)
      return a && typeof a === 'object' && !Array.isArray(a) ? a : null
    } catch {
      return null
    }
  }
  function intention(args) {
    const v = parse(args)?.call_intention
    const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
    return t.length > 160 ? t.slice(0, 159) + '…' : t
  }
  function scriptMethods(code) {
    const out = []
    for (const m of code.matchAll(/tools\.([a-z][a-z0-9-]*(?:_[a-zA-Z0-9-]+){2,})\s*\(|\bnsid\s*:\s*['"${'`'}]([a-zA-Z0-9.-]+)['"${'`'}]/g)) {
      const nsid = m[1] ? m[1].replace(/_/g, '.') : m[2]
      if (nsid === 'ai.languid.xrpc.call' || out.includes(nsid)) continue
      out.push(nsid)
    }
    return out
  }
  function summary(tool, args) {
    let shown = args
    const a = parse(args)
    if (a) {
      const { call_intention, ...rest } = a
      if ((tool === 'bash' || tool === 'rex_run') && typeof a.command === 'string') shown = a.command
      else if (tool === 'send_message' && typeof a.text === 'string') shown = a.text
      else if (tool === 'feedback' && typeof a.text === 'string') shown = a.text
      else if (tool === 'feedback_share') shown = 'Share error reports and feedback with the Languid maintainer'
      else if (typeof a.path === 'string') shown = a.path
      else if (typeof a.label === 'string') shown = a.label
      else if (typeof a.query === 'string') shown = a.query
      else if (typeof a.url === 'string') shown = a.url
      else if ((tool === 'task' || tool === 'notify') && typeof a.title === 'string') shown = a.title
      else if (tool === 'xrpc' && typeof a.code === 'string') shown = scriptMethods(a.code).join(', ') || a.code
      else shown = JSON.stringify(rest)
    }
    shown = shown.replace(/\s+/g, ' ').trim()
    return shown.length > 120 ? shown.slice(0, 119) + '…' : shown
  }
  // As xrpcCallView in xrpc-view.ts.
  function xrpcView(args) {
    const a = parse(args)
    if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.nsid !== 'string' || !a.nsid) return undefined
    const service = typeof a.service === 'string' && a.service && a.service !== 'pds' ? a.service.replace(/^did:web:/, '').replace(/#.*$/, '') : ''
    const value = (v) => (Array.isArray(v) ? v.map(value).join(', ') : v && typeof v === 'object' ? JSON.stringify(v) : String(v))
    const lines = []
    if (a.params && typeof a.params === 'object' && !Array.isArray(a.params)) {
      for (const [k, v] of Object.entries(a.params)) if (v !== undefined && v !== null) lines.push(k + ': ' + value(v))
    }
    if (a.body !== undefined) lines.push('body: ' + (typeof a.body === 'string' ? a.body : JSON.stringify(a.body, null, 2)))
    return { nsid: a.nsid, host: service, write: a.method === 'POST' || a.body !== undefined, signedOut: a.auth === 'none', lines: lines.join('\n') }
  }
  function detail(tool, args) {
    const a = parse(args)
    if (!a) return args
    if ((tool === 'bash' || tool === 'rex_run') && typeof a.command === 'string') return a.command
    if (tool === 'send_message' && typeof a.text === 'string') return a.text
    if (tool === 'feedback' && typeof a.text === 'string') return a.text
    if (tool === 'xrpc' && typeof a.code === 'string') return a.code
    const { call_intention, ...rest } = a
    const keys = Object.keys(rest)
    if (keys.length && keys.every((k) => ['string', 'number', 'boolean'].includes(typeof rest[k]))) {
      return keys.length === 1 ? String(rest[keys[0]]) : keys.map((k) => k + ': ' + rest[k]).join('\n')
    }
    return JSON.stringify(rest, null, 2)
  }
  // The same as TOOL_LABEL, failReason and clipUrls in web.ts.
  const TOOL_LABEL = ${JSON.stringify({ ...TOOL_LABEL, rex_run: 'Rex' })}
  const AGENT_ONLY_OUTPUT = new Set(${JSON.stringify([...AGENT_ONLY_OUTPUT])})
  function failReason(output) {
    const t = String(output || '').split(/\n\s*Received arguments:/)[0].trim().split('\n')[0].replace(/^Error:\s*/i, '').trim()
    return t.length > 60 ? t.slice(0, 59) + '…' : t
  }
  const clipUrls = (s) => s.replace(/https?:\/\/(\S+)/g, (_, rest) => (rest.length > 48 ? rest.slice(0, 47) + '…' : rest))
  // As sentPlace and sentHtml in web.ts: a message sent on Discord or Telegram reads as a reply after
  // its turn's fold (after any sent before it), with where it went over it.
  function sentPlace(output) {
    const t = String(output || '').trim()
    const m = /^Sent on (Discord|Telegram)(?: in (.+?))?\.$/.exec(t)
    if (m) return m[2] ? m[1] + ' · ' + m[2] : m[1]
    const old = /^sent to (.+)$/.exec(t)
    if (!old) return 'Sent'
    if (old[1] === 'your owner on Telegram') return 'Telegram · your direct messages'
    return old[1].startsWith('#') || old[1] === 'your DMs' ? 'Discord · ' + old[1] : old[1]
  }
  function addSent(d, output) {
    if (byId('.sent-msg', d.dataset.id)) return
    const text = d.querySelector('.io>pre.args')?.textContent || ''
    if (!text.trim()) return
    const box = el('div', 'sent-msg')
    box.dataset.id = d.dataset.id
    const to = el('p', 'sent-to')
    to.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_SENT)})
    to.appendChild(el('span', null, sentPlace(output)))
    box.append(to, render(el('div', 'msg assistant'), text))
    let at = d.closest('details.work')
    while (at && at.nextElementSibling?.matches('.sent-msg')) at = at.nextElementSibling
    if (at) {
      const stick = atBottom()
      at.after(arrive(box))
      settle(stick)
    } else add(box)
  }

  // A change to a file, as changeHtml in web.ts draws it: the file and counts, then each hunk's lines.
  const DIFF_KIND = { ' ': 'ctx', '+': 'add', '-': 'del' }
  function changeNode(c) {
    const d = el('div', 'diff')
    const head = d.appendChild(el('div', 'diff-head'))
    const cut = c.path.lastIndexOf('/') + 1
    head.appendChild(el('span', 'diff-path')).append(el('span', 'dir', c.path.slice(0, cut)), c.path.slice(cut))
    head.appendChild(el('span', 'diff-n')).append(el('span', 'a', '+' + c.added), ' ', el('span', 'r', '−' + c.removed))
    for (const h of c.hunks) {
      const hunk = d.appendChild(el('div', 'diff-hunk'))
      for (const l of h) {
        const row = hunk.appendChild(el('div', 'dl ' + (l[0] === '…' ? 'fold' : DIFF_KIND[l[0]])))
        row.appendChild(el('span', 'dg', l[0] === '…' ? '' : l[0]))
        const t = row.appendChild(el('span', 'dt', l[0] === '…' ? l[1] + ' unchanged lines' : null))
        if (l[0] !== '…') for (const [text, changed] of l[1]) t.append(changed ? el('mark', null, text) : text)
      }
    }
    return d
  }
  // What a call does, as argsHtml in web.ts: the diff the service sent with it, else its detail.
  const argsNode = (e, cls) => (e.change ? changeNode(e.change) : el('pre', cls, detail(e.tool, e.arguments)))

  const agentName = root.dataset.name || root.dataset.agent
  // The owner's own account works as "Working", as workingLabel in web.ts says it.
  const workingText = 'you' in root.dataset ? 'Working' : agentName + ' is working'
  // Who an approval asks as, as agentAskLabel in web.ts says it.
  const askName = 'you' in root.dataset ? root.dataset.handle : agentName
  const lowerFirst = (t) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t)

  // A call's line, as callHtml in web.ts draws it: a dot for its state, its intention, the tool and computer.
  function callNode(e) {
    const d = el('details', 'tool live')
    d.dataset.id = e.id
    const s = el('summary')
    const dot = el('span', 'dot')
    dot.setAttribute('role', 'img')
    dot.setAttribute('aria-label', 'running')
    s.appendChild(dot)
    const said = intention(e.arguments)
    const what = s.appendChild(el('span', 'what', said || null))
    const shown = said ? '' : summary(e.tool, e.arguments)
    if (shown) what.appendChild(el('code', null, shown))
    s.appendChild(document.createTextNode(' '))
    const name = s.appendChild(el('span', 'tool-name'))
    if (TOOL_LABEL[e.tool]) name.appendChild(document.createTextNode(TOOL_LABEL[e.tool]))
    else name.appendChild(el('code', null, e.tool))
    if (e.computer) name.appendChild(document.createTextNode(' · ' + e.computer))
    const running = name.appendChild(el('span', 'call-running', ' · Running'))
    running.setAttribute('aria-hidden', 'true')
    const io = el('div', 'io')
    io.append(argsNode(e, 'args'), el('pre', 'out'))
    d.append(s, io)
    return d
  }

  // A run of calls that failed the same way, as repeatHtml in web.ts draws it: its line follows its latest call.
  function refreshGroup(g) {
    const calls = [...g.querySelectorAll(':scope>.list>details.tool')]
    const last = calls.findLast((c) => c.classList.contains('live')) || calls[calls.length - 1]
    if (!last) return
    g.querySelector(':scope>summary>.latest').replaceChildren(...[...last.querySelector(':scope>summary').childNodes].map((n) => n.cloneNode(true)))
    const count = g.querySelector(':scope>summary>.count')
    count.textContent = calls.length + ' calls'
    const fails = calls.filter((c) => c.classList.contains('err')).length
    if (fails) count.append(' · ', el('span', 'fails', fails + ' failed'))
    for (const c of ['live', 'awaiting', 'ok', 'err']) g.classList.toggle(c, last.classList.contains(c))
  }
  // A turn's calls fold into one line, as workHtml in web.ts draws it; what the agent says between calls stays out, between
  // folds. The fold in progress is the last one since the owner last spoke, with nothing the agent said after it.
  const turnStart = '.msg.user,.pics,details.task-result,.ch-post'
  const said = '.msg.assistant:not(.working)'
  function currentWork() {
    for (let n = log.lastElementChild; n; n = n.previousElementSibling) {
      if (n.matches('details.work')) return n
      if (n.matches(turnStart) || n.matches(said)) return null
    }
    return null
  }
  // A fold that words came after is done: it says Done and how many steps.
  function settleWork(except) {
    for (const w of log.querySelectorAll('details.work.live')) {
      if (w === except) continue
      w.classList.remove('live')
      w.classList.add('ok')
      refreshWork(w)
    }
  }
  function workNode() {
    const w = el('details', 'work live')
    const s = el('summary')
    const dot = el('span', 'dot')
    dot.setAttribute('role', 'img')
    dot.setAttribute('aria-label', 'running')
    dot.insertAdjacentHTML('afterbegin', ${JSON.stringify(WORK_ICON)})
    s.appendChild(dot)
    s.append(el('span', 'what'), el('span', 'count'))
    s.insertAdjacentHTML('beforeend', ${JSON.stringify(WORK_CHEVRON)})
    w.append(s, el('div', 'trail'))
    return w
  }
  // What the line says: while the run goes on, the step running now or else the latest; after, Done and how many steps.
  function refreshWork(w) {
    if (!w) return
    const calls = [...w.querySelectorAll('details.tool')]
    const fails = calls.filter((c) => c.classList.contains('err')).length
    const live = w.classList.contains('live')
    const now = calls.findLast((c) => c.classList.contains('live'))
    const what = w.querySelector(':scope>summary>.what')
    // Between steps it keeps the latest step's line; only before the first step does it say Working.
    const shown = now || calls[calls.length - 1]
    what.textContent = !live ? (shown ? shown.querySelector(':scope>summary>.what').textContent : 'Done') : now ? now.querySelector(':scope>summary>.what').textContent : calls.some((c) => c.classList.contains('awaiting')) ? 'Waiting for you' : shown ? shown.querySelector(':scope>summary>.what').textContent : workingText
    const count = w.querySelector(':scope>summary>.count')
    count.textContent = calls.length + (calls.length === 1 ? ' step' : ' steps')
    if (fails) count.append(' · ', el('span', 'fails', fails + ' failed'))
    w.querySelector(':scope>summary>.dot').setAttribute('aria-label', live ? 'running' : w.classList.contains('err') ? 'failed' : 'done')
  }
  // A call joins the turn's latest fold. Once the agent has said something since that fold, the words stay where they are
  // (Cameron, 2026-12-03: "useful information that was hidden in the work block") and the call starts a new fold after them.
  // Only the reply, after the last call, keeps 👍/👎 and copy.
  function addCall(d) {
    const stick = atBottom()
    let w = currentWork()
    if (!w) {
      for (let n = log.lastElementChild; n && !n.matches(turnStart); n = n.previousElementSibling) if (n.matches('.feedback')) n.remove()
      w = workNode()
      add(w)
      settleWork(w)
    }
    const trail = w.querySelector(':scope>.trail')
    // A step fades in only where it can be seen: in a closed fold it would fade the next time the fold opens.
    trail.appendChild(w.open ? arrive(d) : d)
    refreshWork(w)
    settle(stick)
    return d
  }

  // Nodes from the service's [tag, attributes, ...children] (CardNode in machine-card.ts): text stays text.
  function buildNode(n, svg) {
    if (typeof n === 'string') return document.createTextNode(n)
    const [tag, attrs, ...kids] = n
    const inSvg = svg || tag === 'svg'
    const node = inSvg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
    for (const [k, v] of Object.entries(attrs || {})) if (!/^on/i.test(k)) node.setAttribute(k, v === true ? '' : String(v))
    for (const c of kids) node.appendChild(buildNode(c, inSvg))
    return node
  }

  // The question about a call, as approvalHtml in web.ts draws it.
  function approvalNode(e) {
    // A Machine create or update comes from the service as its card's nodes (machineCard in machine-card.ts).
    if (Array.isArray(e.card)) return buildNode(e.card, false)
    const box = el('div', 'approval')
    box.dataset.id = e.id
    box.dataset.run = run
    const need = el('p', 'need', 'Approval request')
    need.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_INBOX)})
    box.appendChild(need)
    // As approvalHtml: said yes to this rule a few times already, Always allow comes first (src/always-suggest.ts).
    const hasAlways = !!(e.always && (e.computer || e.always.service || e.always.xrpc || e.always.domain || e.always.mcp))
    const suggest = hasAlways && (e.allowedBefore || 0) >= ${SUGGEST_ALWAYS_AFTER}
    if (suggest) need.appendChild(el('span', 'k-tag', 'Allowed ' + e.allowedBefore + ' times'))
    const said = intention(e.arguments)
    const x = e.tool === ${JSON.stringify(XRPC_CALL)} ? xrpcView(e.arguments) : undefined
    const sc = e.tool === ${JSON.stringify(REQUEST_SCOPES)} ? parse(e.arguments) : undefined
    // A record write: the service drew its card (recordCard in record-card.ts).
    if (Array.isArray(e.record)) box.appendChild(buildNode(e.record, false))
    else if (sc && sc.card && typeof sc.card.q === 'string') {
      // As scopeQuestionHtml in web.ts: the card the service wrote, drawn as is.
      const c = sc.card
      box.classList.add('acard')
      box.appendChild(el('p', 'q', c.q))
      const what = Array.isArray(c.what) ? c.what.map(String) : []
      if (what.length) {
        const ul = el('ul', 'what')
        for (const w of what) ul.appendChild(el('li', null, w))
        box.appendChild(ul)
      }
      if (typeof c.next === 'string') box.appendChild(el('p', 'next', c.next))
      const details = Array.isArray(c.details) ? c.details.map(String) : []
      if (details.length) {
        const raw = el('p', 'scopes')
        for (const d of details) raw.append(...(raw.childNodes.length ? [document.createElement('br')] : []), d.startsWith('Why: ') ? document.createTextNode(d) : el('code', null, d))
        const fold = el('details', 'raw')
        fold.append(el('summary', null, 'Details'), raw)
        box.appendChild(fold)
      }
    } else if (sc && Array.isArray(sc.summary)) {
      // As scopeQuestionHtml in web.ts: the service wrote each request's summary.
      const reqs = Array.isArray(sc.requests) ? sc.requests : []
      const every = (k) => reqs.length > 0 && reqs.every((r) => r && r.kind === k)
      const ask = reqs.some((r) => r && r.kind === 'oauth-scope') ? 'oauth' : every('space') ? 'space' : every('mcp-server') ? 'mcp-server' : 'mixed'
      // scopeQuestion's lines for each kind, the agent's name left out.
      const question = (${JSON.stringify(Object.fromEntries((['oauth', 'space', 'mcp-server', 'mixed'] as const).map((k) => [k, scopeQuestion('', k)])))})[ask]
      box.appendChild(el('p', 'q', askName + question.q))
      box.appendChild(el('p', 'sub', question.sub))
      if (typeof sc.reason === 'string' && sc.reason) box.appendChild(el('p', 'said', sc.reason))
      box.appendChild(el('pre', null, sc.summary.map(String).join('\n')))
      const raw = el('p', 'sub scopes')
      for (const r of Array.isArray(sc.requests) ? sc.requests : []) {
        const text = r && typeof r.scope === 'string' ? r.scope.replace(/%23/g, '#') : r && typeof r.space === 'string' ? r.space : r && typeof r.url === 'string' ? r.url : undefined
        if (text) raw.append(...(raw.childNodes.length ? [document.createElement('br')] : []), el('code', null, text))
      }
      // Behind a fold: protocol details for anyone who wants them, never the question itself.
      const fold = el('details', 'raw')
      fold.append(el('summary', null, 'Details'), raw)
      box.appendChild(fold)
    } else if (x) {
      // As xrpcQuestionHtml in web.ts.
      const q = el('p', 'q', askName + ' would like to call ')
      q.appendChild(el('code', null, x.nsid))
      box.appendChild(q)
      box.appendChild(el('p', 'sub', [x.host || 'own account', ...(x.signedOut ? ['without signing in'] : []), ...(x.write ? ['makes a change'] : [])].join(' · ')))
      if (said) box.appendChild(el('p', 'said', said))
      if (x.lines) box.appendChild(el('pre', null, x.lines))
    } else {
      box.appendChild(el('p', 'q', askName + ' would like to ' + (said ? clipUrls(lowerFirst(said)) : 'run ' + e.tool)))
      box.appendChild(el('p', 'sub', e.mcp ? (e.mcp.local ? e.mcp.tool + ' · MCP server ' + e.mcp.where : e.mcp.server + ' · ' + e.mcp.tool + ' · acts as you on ' + e.mcp.where) : (TOOL_LABEL[e.tool] || e.tool) + (e.computer ? ' on ' + e.computer : '')))
      if (e.tool === 'rex_run') box.appendChild(el('p', 'said', ${JSON.stringify(REX_WARNING)}))
      box.appendChild(argsNode(e))
    }
    const buttons = el('div', 'buttons')
    const yes = el('button', 'yes', 'Allow')
    yes.type = 'button'
    yes.dataset.approve = 'yes'
    const no = el('button', null, 'Deny')
    no.type = 'button'
    no.dataset.approve = 'no'
    if (!suggest) buttons.append(yes)
    // As alwaysButton in web.ts.
    if (hasAlways) {
      const always = el('button', null, 'Always allow')
      if (e.always.xrpc) {
        always.textContent = 'Always allow '
        always.appendChild(el('code', null, e.always.xrpc))
        always.title = 'Allow, and from now on let ' + askName + ' call ' + e.always.xrpc + ' without asking'
      } else if (e.always.mcp) {
        always.title = 'Allow, and from now on let ' + askName + ' run ' + e.tool + ' without asking'
      } else if (e.always.domain) {
        always.textContent = 'Always allow '
        always.appendChild(el('code', null, e.always.domain))
        always.title = 'Allow, and from now on let ' + askName + ' read ' + e.always.domain + ' without asking'
      } else if (e.always.service) {
        const label = e.always.service === 'pds' ? 'your agent’s own account' : e.always.service.startsWith('did:web:') ? e.always.service.slice(8) : e.always.service
        always.textContent = 'Always allow '
        always.appendChild(el('code', null, label))
        always.title = 'Allow, and from now on let ' + askName + ' make authenticated XRPC calls to ' + label + ' without asking'
      } else {
        const command = e.always.command
        if (command) {
          always.textContent = 'Always allow '
          always.appendChild(el('code', null, command))
        }
        always.title = 'Allow, and from now on let ' + askName + ' run ' + (command ? '“' + command + '”' : e.tool) + ' on ' + e.computer + ' without asking'
      }
      always.type = 'button'
      always.dataset.approve = 'always'
      if (suggest) {
        always.className = 'yes'
        yes.removeAttribute('class')
        buttons.append(always, yes)
      } else buttons.append(always)
    }
    buttons.append(no)
    box.appendChild(buttons)
    return box
  }

  // An answered question goes, once: its call's line in the fold says what you chose. A Machine card stays, answered.
  function settleApproval(box, approved, reason) {
    if (box.classList.contains('mcard')) return answered(box, approved, reason)
    if (!box.isConnected) return
    box.remove()
    const call = byId('details.tool', box.dataset.id)
    call?.querySelector('.tool-name')?.append(' · you ' + (approved ? 'allowed' : 'denied') + (reason ? ': ' + reason : ''))
    syncRunActivity()
  }

  function answered(box, approved, reason) {
    const buttons = box.querySelector('.buttons')
    if (!buttons) return
    if (box.classList.contains('mcard')) {
      // The card keeps the routine as it was asked; once set up, the thread shows its line on the next load.
      box.classList.remove('editing')
      for (const x of box.querySelectorAll('form.mc-edit,.mc-error')) x.remove()
      const done = box.dataset.machine === 'update' ? 'Saved' : 'Set up'
      buttons.replaceWith(el('div', 'answer', approved ? done + (reason ? ': ' + reason : '') : reason === 'not now' ? 'Not now' : 'Not ' + done.toLowerCase() + (reason ? ': ' + reason : '')))
      return
    }
    buttons.replaceWith(el('div', 'answer', (approved ? 'Allowed' : 'Denied') + (reason ? ': ' + reason : '')))
  }

  // A routine card's Edit: the Routines page's fields, inside the card. Set up then sends what changed.
  const MACHINE_UNITS = { minutes: 60, hours: 3600, days: 86400, weeks: 604800 }
  function syncWhen(f) {
    const when = f.elements.when.value
    for (const s of f.querySelectorAll('.mc-sub')) s.hidden = s.dataset.when !== when
    const every = f.elements.repeat.value === 'every'
    f.elements.every.hidden = !every
    f.elements.unit.hidden = !every
  }
  function machineEditing(box, open) {
    const f = box.querySelector('form.mc-edit')
    if (!f) return
    box.classList.toggle('editing', open)
    f.hidden = !open
    box.querySelector('[data-machine-edit]').hidden = open
    box.querySelector('[data-machine-cancel]').hidden = !open
    box.querySelector('[data-approve=no]').hidden = open
    const error = box.querySelector('.mc-error')
    if (error) error.hidden = true
    if (open) f.elements.name.focus()
    else {
      f.reset()
      syncWhen(f)
      box.querySelector('[data-machine-edit]').focus()
    }
  }
  // Only what the owner changed: a field left alone keeps the agent's value.
  function machineEdits(box) {
    const f = box.querySelector('form.mc-edit')
    if (!f || f.hidden) return undefined
    const v = (n) => f.elements[n]
    const changed = (n) => v(n) && (v(n).type === 'checkbox' ? v(n).checked !== v(n).defaultChecked : v(n).tagName === 'SELECT' ? !v(n).options[v(n).selectedIndex].defaultSelected : v(n).value !== v(n).defaultValue)
    const edits = {}
    if (changed('name')) edits.name = v('name').value
    if (changed('goal')) edits.goal = v('goal').value
    // "keep": the agent's trigger stays (when something changes, say); only a schedule is made here.
    if (['when', 'at', 'repeat', 'every', 'unit'].some(changed) && v('when').value === 'schedule') {
      {
        const at = new Date(v('at').value)
        if (Number.isNaN(at.getTime())) throw new Error('Pick when it starts.')
        edits.trigger = { type: 'schedule', startsAt: at.toISOString(), ...(v('repeat').value === 'every' ? { intervalSeconds: Number(v('every').value) * MACHINE_UNITS[v('unit').value] } : {}) }
      }
    }
    return Object.keys(edits).length ? edits : undefined
  }
  log.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-machine-edit],button[data-machine-cancel]')
    if (b) machineEditing(b.closest('.mcard'), b.matches('[data-machine-edit]'))
  })
  log.addEventListener('change', (ev) => {
    const f = ev.target.closest('form.mc-edit')
    if (f) syncWhen(f)
  })
  log.addEventListener('submit', (ev) => {
    if (!ev.target.matches('form.mc-edit')) return
    ev.preventDefault()
    ev.target.closest('.mcard').querySelector('button[data-approve=yes]')?.click()
  })

  function endCall(call, state) {
    call.classList.remove('live', 'awaiting')
    if (state !== 'no result') call.classList.add(state === 'failed' ? 'err' : 'ok')
    call.querySelector('.dot').setAttribute('aria-label', state)
    call.querySelector('.call-running')?.remove()
    if (state === 'failed' && !call.querySelector('.tool-name .why')) {
      const why = failReason(call.querySelector('.out')?.textContent)
      if (why) call.querySelector('.tool-name')?.append(' · ', el('span', 'why', why))
    }
    const group = call.closest('details.calls')
    if (group) refreshGroup(group)
    refreshWork(call.closest('details.work'))
  }

  function clearRunActivity() {
    clearPending()
    for (const call of log.querySelectorAll('details.tool:is(.live,.awaiting)')) endCall(call, 'no result')
    for (const box of log.querySelectorAll('.approval .buttons')) box.remove()
  }

  function handle(e) {
    if (e.type === 'queued_sent') {
      // A queued message is in the thread now: it moves into the conversation where the agent read it,
      // and goes up under the bar like one just sent.
      const stick = atBottom()
      for (const n of [...queuedBox.children]) if (n.dataset.id === e.id) n.remove()
      queuedBox.hidden = !queuedBox.children.length
      const pics = queuedPics.get(e.id) || []
      queuedPics.delete(e.id)
      let row = null
      if (pics.length) {
        row = el('div', 'pics')
        for (const p of pics) {
          const img = row.appendChild(el('img'))
          img.src = p.url
          img.alt = 'Image sent with the message'
        }
        add(row)
      }
      if (e.text) {
        const msg = el('div', 'msg user')
        msg.appendChild(el('span', 'who', 'You'))
        msg.appendChild(document.createTextNode(e.text))
        add(msg)
        row = row || msg
      }
      if (row) hold(row, stick)
      return
    }
    if (e.type === 'text') {
      clearPending()
      add(render(el('div', 'msg assistant'), e.text))
    } else if (e.type === 'saved') {
      const replies = log.querySelectorAll('.msg.assistant:not(.working):not(.sent-msg>.msg)')
      const last = replies[replies.length - 1]
      // Words said on the way (in a fold) get none: only the reply does.
      if (last && !last.classList.contains('note') && !(last.nextElementSibling && last.nextElementSibling.classList.contains('feedback'))) {
        const stick = atBottom()
        last.after(arrive(feedbackNode(e.message)))
        settle(stick)
      }
    } else if (e.type === 'tool_call') {
      if (!byId('details.tool', e.id)) addCall(callNode(e))
    } else if (e.type === 'tool_result') {
      const d = byId('details.tool', e.id) || addCall(callNode({ id: e.id, tool: e.tool, arguments: '' }))
      const out = e.output.length > 4000 ? e.output.slice(0, 4000) + '\n… (' + (e.output.length - 4000) + ' more characters)' : e.output
      d.querySelector('.out').textContent = AGENT_ONLY_OUTPUT.has(e.tool) && !e.isError ? '' : out
      const task = e.tool === 'task' ? /(?:^|\n)(?:Task|Helper) thread: ([a-z0-9]+)\s*$/.exec(e.output || '') : null
      if (task && !d.querySelector('.task-link')) {
        const a = el('a', null, 'Open thread')
        a.href = '?thread=' + encodeURIComponent(task[1])
        d.querySelector('.io').appendChild(el('p', 'task-link')).appendChild(a)
        tasksPending++
      }
      endCall(d, e.isError ? 'failed' : 'done')
      if (e.tool === 'send_message' && !e.isError) addSent(d, e.output)
    } else if (e.type === 'approval') {
      if (!byId('.approval', e.id)) { add(approvalNode(e)); attention('Waiting for approval') }
    } else if (e.type === 'decision') {
      const box = byId('.approval', e.id)
      if (box) settleApproval(box, e.approved, e.reason)
    }
  }

  // Between steps, hold the place where the next reply will land. A live call or approval
  // already says what is happening. Update once after each batch so the line never flashes between events.
  function syncRunActivity() {
    if (!run) return clearPending()
    const approvals = new Set([...log.querySelectorAll('.approval:has(.buttons)')].map((box) => box.dataset.id))
    const calls = log.querySelectorAll('details.tool:is(.live,.awaiting)')
    const groups = new Set()
    for (const call of calls) {
      const awaiting = approvals.has(call.dataset.id)
      if (awaiting === call.classList.contains('awaiting')) continue
      call.classList.toggle('awaiting', awaiting)
      call.classList.toggle('live', !awaiting)
      call.querySelector('.dot').setAttribute('aria-label', awaiting ? 'needs approval' : 'running')
      const group = call.closest('details.calls')
      if (group) groups.add(group)
    }
    for (const group of groups) refreshGroup(group)
    // Once the turn has a fold, its line says what's happening.
    const w = currentWork()
    if (w) {
      w.classList.add('live')
      w.classList.remove('ok', 'err')
      refreshWork(w)
      return clearPending()
    }
    if (calls.length || approvals.size) return clearPending()
    if (working?.parentNode === log) return
    working = el('div', 'msg assistant working')
    working.setAttribute('role', 'status')
    working.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_SPIN)})
    working.appendChild(el('span', 'what', workingText))
    add(working)
  }

  function clearPending() {
    working?.remove()
    working = null
  }

  async function poll() {
    if (!run) return
    const mine = run
    const nextPoll = () => { if (run === mine) poll() }
    let st
    try {
      st = await api('/runs/' + encodeURIComponent(run) + '?since=' + since + (tz ? '&tz=' + encodeURIComponent(tz) : ''))
      // A message sent as the run ended started another: this poll's run is over.
      if (run !== mine) return
      failures = 0
      if (status.textContent === 'Reconnecting') status.textContent = ''
    } catch (err) {
      if (run !== mine) return
      if (err.status === 404) return lost()
      failures++
      if (!status.textContent) status.textContent = 'Reconnecting'
      return setTimeout(nextPoll, Math.min(10000, 1000 * failures))
    }
    for (const e of st.events) handle(e)
    if (st.status === 'running') showQueued(st.queued || [])
    if (st.title && st.thread) renamed(st.thread, st.title)
    since = st.next
    if (st.status === 'running') {
      syncRunActivity()
      setTimeout(nextPoll, 500)
    } else finish(st)
  }

  function followRun() {
    failures = 0
    setBusy(true)
    syncRunActivity()
    poll()
  }

  function finish(st) {
    clearRunActivity()
    run = ''
    // The folds settle on Done, closed even when steps failed: failures happen all the time.
    settleWork(null)
    // Queued messages the run didn't take go back in the box, with their images, to send or change.
    const unsent = (st.unsent || []).filter((u) => queuedPics.has(u.id) || u.text)
    if (unsent.length) {
      for (const u of unsent) pending.push(...(queuedPics.get(u.id) || []))
      input.value = [...unsent.map((u) => u.text), input.value.trim()].filter(Boolean).join('\n\n')
      renderTray()
      grow()
    }
    queuedBox.replaceChildren()
    queuedBox.hidden = true
    queuedPics.clear()
    setBusy(false)
    if (status.textContent === 'Reconnecting') status.textContent = ''
    if (st.stopped || unsent.length) status.textContent = (st.stopped ? 'Stopped' : '') + (unsent.length ? (st.stopped ? '. ' : '') + 'Your queued ' + (unsent.length === 1 ? 'message is' : 'messages are') + ' back in the box' : '')
    if (st.status === 'error') {
      // The service words the error (src/run-error.ts) and says whether the thread can be picked up: Retry resumes it.
      const row = el('div', 'run-end ' + (st.errorTone === 'action' ? 'action' : 'quiet') + (st.retry ? ' resume' : ''))
      row.insertAdjacentHTML('beforeend', ${JSON.stringify(ICON_RUN_END)})
      row.appendChild(el('span', 'what', upper(st.error || 'Reply failed')))
      if (st.errorLink && st.errorLink.href) {
        const a = row.appendChild(el('a', '', st.errorLink.text))
        a.href = st.errorLink.href
        if (a.protocol === 'https:' && a.origin !== location.origin) {
          a.target = '_blank'
          a.rel = 'noopener noreferrer'
        }
      }
      if (st.retry && st.switchModel) {
        const change = row.appendChild(el('button', '', 'Switch model'))
        change.type = 'button'
        change.dataset.switchModel = ''
      }
      if (st.retry) {
        const b = row.appendChild(el('button', '', 'Retry'))
        b.type = 'button'
        b.dataset.resume = ''
      }
      add(row)
    }
    if (st.waiting) {
      const row = el('div', 'run-end waiting')
      row.setAttribute('role', 'status')
      row.appendChild(el('span', 'what', st.waiting.label))
      row.appendChild(el('span', 'speed-tag', st.waiting.tag))
      add(row)
      waitingSlow = true
    }
    attention(st.status === 'error' ? 'Failed' : st.stopped ? 'Stopped' : st.waiting ? st.waiting.label : 'Done')
    // A reply can finish while the owner is renaming the thread or reading earlier work.
    if (document.activeElement === document.body && matchMedia('(pointer: fine)').matches && atBottom()) input.focus({ preventScroll: true })
    watchTasks()
    watchGrades()
  }

  // With grading on, a finished reply is graded in the background (src/grading.ts): ask the service for this
  // thread's grades until none is waiting, and put each one's markup (the service's) in its reply's row.
  let gradeWatch = 0
  // A grade's markup is the service's (chat-page.ts gradeHtml, sent by gradeView): put in as it comes.
  // The tag opens its list: a popover by the tag, a sheet on a phone (CSS); Esc or a tap outside closes it.
  function closeGrade(pop, focus) {
    const b = pop && pop.querySelector('[data-grade-open]')
    const panel = pop && pop.querySelector('.grade-panel')
    if (!b || !panel || panel.hidden) return
    panel.hidden = true
    b.setAttribute('aria-expanded', 'false')
    if (focus) b.focus()
  }
  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null
    const open = t && t.closest('[data-grade-open]')
    const shut = t && t.closest('[data-grade-close]')
    for (const pop of document.querySelectorAll('.grade-pop')) if (!pop.contains(t) || shut) closeGrade(pop, !!shut && pop.contains(t))
    if (!open) return
    const pop = open.closest('.grade-pop')
    const panel = pop && pop.querySelector('.grade-panel')
    if (!panel) return
    if (!panel.hidden) return closeGrade(pop, true)
    panel.hidden = false
    open.setAttribute('aria-expanded', 'true')
    panel.focus()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    for (const pop of document.querySelectorAll('.grade-pop')) if (!pop.querySelector('.grade-panel[hidden]')) closeGrade(pop, true)
  })
  async function watchGrades() {
    if (!root.hasAttribute('data-grading') || !thread) return
    const mine = ++gradeWatch
    for (let tries = 0; tries < 40 && mine === gradeWatch; tries++) {
      await new Promise((r) => setTimeout(r, tries ? 3000 : 1500))
      if (mine !== gradeWatch || run) return
      if (document.hidden) continue
      let st
      try {
        st = await api('/grades?thread=' + encodeURIComponent(thread))
      } catch (err) {
        continue
      }
      for (const m of st.marks || []) {
        const row = [...log.querySelectorAll('.feedback')].find((f) => f.dataset.message === m.message)
        if (!row) continue
        for (const old of row.querySelectorAll(':scope>.grade-pop')) old.remove()
        for (const old of log.querySelectorAll('.grade-at')) if (old.dataset.message === m.message) old.remove()
        row.insertAdjacentHTML('beforeend', m.html)
        // The margin's box goes just before the reply, its top at the reply's first line.
        const reply = row.previousElementSibling
        if (m.margin) (reply && reply.classList.contains('msg') ? reply : row).insertAdjacentHTML('beforebegin', m.margin)
      }
      if (!st.pending && tries >= 1) return
    }
  }
  if (log && log.querySelector('.grades.pending')) watchGrades()
  // The margin's Turn on (form.g-enable) turns its graders on without leaving the conversation: the post goes by fetch,
  // the service answers its redirect as x-languid-location (src/inplace.ts), and the marks are asked for again. A refusal
  // (?error=) shows as the page would show it; a post that didn't go is sent the ordinary way.
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || !form.classList.contains('g-enable') || e.defaultPrevented) return
    e.preventDefault()
    const button = form.querySelector('button[type=submit]')
    if (button) button.disabled = true
    fetch(form.getAttribute('action'), { method: 'POST', body: new URLSearchParams(new FormData(form)), headers: { 'x-languid-inplace': '1', accept: 'text/html' }, credentials: 'same-origin' })
      .then((r) => {
        const to = r.headers.get('x-languid-location')
        if (!to) return location.reload()
        if (/[?&]error=/.test(to)) return location.assign(to)
        root.setAttribute('data-grading', '')
        // The reply's Not graded and its offer go (in the margin and by the reply); its grade comes in as it's made.
        const at = form.closest('.grade-at[data-message]')
        const row = at ? [...log.querySelectorAll('.feedback')].find((f) => f.dataset.message === at.dataset.message) : form.closest('.feedback')
        const message = at ? at.dataset.message : row && row.dataset.message
        for (const old of log.querySelectorAll('.grade-at')) if (old.dataset.message === message) old.remove()
        if (row) for (const old of row.querySelectorAll(':scope>.grade-pop')) old.remove()
        watchGrades()
      }, () => {
        if (button) button.disabled = false
        HTMLFormElement.prototype.submit.call(form)
      })
  })

  // While tasks started here are out, ask now and then whether one came back. A result wakes the
  // thread with a run: reload to show it, unless something is being written, then follow the run.
  let watching = false
  async function watchTasks() {
    if (watching || !thread) return
    watching = true
    while (tasksPending > 0 || waitingSlow) {
      await new Promise((r) => setTimeout(r, 4000))
      if (run || document.hidden) continue
      let st
      try {
        st = await api('/tasks?thread=' + encodeURIComponent(thread))
      } catch (err) {
        continue
      }
      if (run) continue
      const quiet = !input.value.trim() && !pending.length
      if (st.run) {
        if (quiet) return location.reload()
        run = st.run
        since = 0
        followRun()
      } else if (st.pending < tasksPending && quiet) return location.reload()
      tasksPending = st.pending
      waitingSlow = !!st.waiting
    }
    watching = false
  }

  // The service no longer has the run (it restarted): say so on any open question, and pick the
  // thread up, which asks again for whatever was waiting. The service resumes it too; whichever
  // asks first starts it and the other follows the same run.
  function lost() {
    // An open question outlives a restart: the service keeps it waiting under the run it picks up. The page reloads
    // to show it bound to that run, buttons and all (the draft is kept), rather than calling it unanswered
    // (Cameron, 2026-12-09: "Approvals should have absolutely nothing to do with restarts").
    if (log.querySelector('.approval .buttons')) {
      // Once a minute at most: if the reloaded page still can't find the run, the buttons stay and a press says so.
      let last = 0
      try { last = Number(sessionStorage.getItem('languid:lost-reload')) || 0 } catch {}
      if (!pending.length && Date.now() - last > 60000) {
        try { sessionStorage.setItem('languid:lost-reload', String(Date.now())) } catch {}
        return location.reload()
      }
      for (const box of log.querySelectorAll('.approval .buttons')) {
        const again = el('button', '', 'Show it again')
        again.type = 'button'
        again.addEventListener('click', () => location.reload())
        const row = el('div', 'buttons')
        row.appendChild(again)
        box.replaceWith(row)
      }
    }
    finish({ status: 'done' })
    if (log.querySelector('.resume')) return
    pickUp(add(resumeNode(true)))
  }
  function resumeNode(pending) {
    const box = el('div', 'resume')
    if (pending) {
      box.dataset.pending = ''
      box.appendChild(el('p', '', 'Languid restarted. ' + agentName + ' is picking up from there.'))
      return box
    }
    box.appendChild(el('p', '', agentName + ' stopped when Languid restarted.'))
    const b = box.appendChild(el('button', '', 'Continue'))
    b.type = 'button'
    b.dataset.resume = ''
    return box
  }
  // Resume the thread; box is its .resume line. If that fails, the line offers Continue instead.
  // While the service is still picking the thread up itself (503), ask again until its run is there.
  async function pickUp(box, tries = 0) {
    if (run) return
    const b = box.querySelector('button[data-resume]')
    if (b) b.disabled = true
    try {
      const body = { thread }
      if (picker && picker.dataset.value) body.computer = picker.dataset.value
      if (approvalPicker) body.approval = approvalPicker.dataset.value
      const r = await api('/resume', body)
      if (b) box.remove()
      run = r.run
      since = r.since || 0
      followRun()
    } catch (err) {
      // Nothing left to pick up (another tab did): show the thread as it is now.
      if (err.status === 409) return location.reload()
      if (err.status === 503 && tries < 40) {
        if (b) box.replaceWith((box = resumeNode(true)))
        return setTimeout(() => pickUp(box, tries + 1), Math.min(1000 * (tries + 1), 5000))
      }
      if (b) b.disabled = false
      else box.replaceWith(resumeNode(false))
      if (err.status !== 503) status.textContent = upper(err.message)
    }
  }
  log.addEventListener('click', (ev) => {
    if (ev.target.closest('button[data-switch-model]')) {
      ev.stopPropagation()
      document.getElementById('model')?.click()
      return
    }
    const b = ev.target.closest('button[data-resume]')
    if (b) pickUp(b.closest('.resume'))
  })
  { const box = log.querySelector('.resume[data-pending]'); if (box) pickUp(box) }

  log.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-approve]')
    if (!b) return
    const box = b.closest('.approval')
    const card = box.classList.contains('mcard')
    const cardError = box.querySelector('.mc-error')
    for (const x of box.querySelectorAll('button')) x.disabled = true
    if (b.dataset.approve === 'all') return choosePermission('allow', box.dataset.run)
    try {
      const always = b.dataset.approve === 'always'
      // A Machine card: Not now tells the agent so; Set up carries the owner's edits.
      const edits = card && b.dataset.approve === 'yes' ? machineEdits(box) : undefined
      const extra = card ? (b.dataset.approve === 'no' ? { notNow: true } : edits ? { edits } : {}) : {}
      const r = await api('/runs/' + encodeURIComponent(box.dataset.run) + '/approve', { id: box.dataset.id, approved: always || b.dataset.approve === 'yes', ...(always ? { always } : {}), ...extra })
      // More access for an agent on your own account: Allow goes on to signing in again as it, in this tab.
      if (r.signIn) return location.assign(r.signIn)
      // Only a computer's rule belongs in this list; a service or method rule lives in Settings → Permissions.
      if (r.rule && !r.rule.command && r.rule.computer) addRule(r.rule)
      // Answered: the question goes now, not when (or whether) the run's decision event reaches this page, so
      // the next one is where this one was (Cameron, 2026-12-09: approving didn't collapse them, so he had to scroll up).
      if (!card) settleApproval(box, always || b.dataset.approve === 'yes')
    } catch (err) {
      if (err.status === 404) return lost()
      for (const x of box.querySelectorAll('button')) x.disabled = false
      if (cardError) {
        cardError.textContent = upper(err.message)
        cardError.hidden = false
      } else status.textContent = upper(err.message)
    }
  })

  // Renaming a thread from the picker: the name is a record field, so every client sees it.
  // The link becomes a text field in place; Enter or leaving it saves, Escape cancels.
  document.addEventListener('click', async (ev) => {
    const button = ev.target.closest('.threads .rename')
    if (!button) return
    const item = button.parentElement
    const link = item?.querySelector('a')
    if (!item || !link || item.querySelector('.rename-input')) return
    const rkey = button.dataset.thread
    // In the panel the link also holds the time, so the name is its .t; elsewhere it's the whole link.
    const before = button.dataset.name || (link.querySelector('.t') || link).textContent || ''
    const field = el('input', 'rename-input')
    field.type = 'text'
    field.value = before
    field.maxLength = 200
    field.setAttribute('aria-label', 'Thread name')
    let done = false
    const finish = async (save) => {
      if (done) return
      done = true
      const title = field.value.replace(/\s+/g, ' ').trim()
      if (!save || !title || title === before) {
        field.replaceWith(link)
        button.hidden = false
        return
      }
      try {
        const saved = await api('/threads/rename', { thread: rkey, title })
        // The edited link is out of the page until finally puts it back, so name it here too.
        ;(link.querySelector('.t') || link).textContent = saved.title
        if (link.title) link.title = saved.title
        renamed(rkey, saved.title)
      } catch (err) {
        status.textContent = upper(err.message)
      } finally {
        field.replaceWith(link)
        button.hidden = false
      }
    }
    link.replaceWith(field)
    button.hidden = true
    field.focus()
    field.select()
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); void finish(false) }
    })
    field.addEventListener('blur', () => void finish(true))
  })

  stopButton.addEventListener('click', async () => {
    if (!run) return
    stopButton.disabled = true
    try {
      await api('/runs/' + encodeURIComponent(run) + '/stop', {})
    } catch (err) {
      status.textContent = upper(err.message)
    } finally {
      stopButton.disabled = false
    }
  })

  // Messages sent while the agent works wait under the chat until its next step takes them. Until
  // then each can be edited or removed; every open chat shows them (the run's status lists them).
  function queuedNode(q) {
    const box = el('div', 'msg user')
    box.dataset.id = q.id
    box.dataset.at = String(Date.now())
    box.appendChild(el('span', 'q-text', q.text))
    if (q.images) box.appendChild(el('span', 'q-pics', q.images === 1 ? '1 image' : q.images + ' images'))
    const bar = box.appendChild(el('span', 'q-bar'))
    bar.appendChild(el('span', 'q-label', 'Queued'))
    for (const [cls, label] of [['q-edit', 'Edit'], ['q-remove', 'Remove']]) {
      const b = bar.appendChild(el('button', cls, label))
      b.type = 'button'
    }
    return box
  }
  function showQueued(list) {
    const ids = new Set(list.map((q) => q.id))
    // One just sent may be newer than the status that's arriving: leave it a moment.
    for (const n of [...queuedBox.children]) if (!ids.has(n.dataset.id) && Date.now() - Number(n.dataset.at) > 3000) n.remove()
    for (const q of list) {
      const n = [...queuedBox.children].find((x) => x.dataset.id === q.id)
      if (!n) queuedBox.appendChild(queuedNode(q))
      else if (!n.classList.contains('editing')) n.querySelector('.q-text').textContent = q.text
    }
    queuedBox.hidden = !queuedBox.children.length
  }
  function editQueued(box) {
    if (box.classList.contains('editing')) return
    box.classList.add('editing')
    const shown = box.querySelector('.q-text')
    const field = el('textarea')
    field.value = shown.textContent
    field.setAttribute('aria-label', 'Edit queued message')
    shown.replaceWith(field)
    const bar = box.querySelector('.q-bar')
    const before = [...bar.children]
    const save = el('button', 'q-save', 'Save')
    const cancel = el('button', 'q-cancel', 'Cancel')
    save.type = cancel.type = 'button'
    bar.replaceChildren(el('span', 'q-label', 'Editing'), cancel, save)
    const done = (text) => {
      shown.textContent = text
      field.replaceWith(shown)
      bar.replaceChildren(...before)
      box.classList.remove('editing')
    }
    cancel.addEventListener('click', () => done(shown.textContent))
    save.addEventListener('click', async () => {
      save.disabled = true
      try {
        const r = await api('/queued', { thread, id: box.dataset.id, text: field.value })
        if (r.removed) return box.remove(), (queuedBox.hidden = !queuedBox.children.length)
        done(r.text)
      } catch (err) {
        save.disabled = false
        status.textContent = err.status === 409 ? 'Too late to edit: ' + agentName + ' already started on this' : upper(err.message)
        if (err.status === 409) done(shown.textContent)
      }
    })
    field.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); save.click() }
      else if (ev.key === 'Escape') { ev.preventDefault(); cancel.click() }
    })
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  }
  queuedBox.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button')
    const box = b && b.closest('#queued>.msg')
    if (!box) return
    if (b.classList.contains('q-edit')) return editQueued(box)
    if (!b.classList.contains('q-remove')) return
    b.disabled = true
    try {
      await api('/queued', { thread, id: box.dataset.id, remove: true })
      for (const p of queuedPics.get(box.dataset.id) || []) URL.revokeObjectURL(p.url)
      queuedPics.delete(box.dataset.id)
      box.remove()
      queuedBox.hidden = !queuedBox.children.length
    } catch (err) {
      b.disabled = false
      status.textContent = err.status === 409 ? 'Too late to remove: ' + agentName + ' already started on this' : upper(err.message)
    }
  })
  async function queueMessage(text) {
    const going = pending.slice()
    sending = true
    status.textContent = ''
    canSend()
    try {
      await Promise.all(going.map((p) => p.ready))
      const sent = going.filter((p) => p.data)
      if (!text && !sent.length) return
      const body = { text, thread, queue: true }
      if (sent.length) body.images = sent.map((p) => ({ data: p.data, mimeType: p.mimeType }))
      if (picker && picker.dataset.value) body.computer = picker.dataset.value
      if (approvalPicker) body.approval = approvalPicker.dataset.value
      const r = await api('/send', body)
      input.value = ''
      grow()
      pending = pending.filter((p) => !going.includes(p))
      renderTray()
      if (r.queued) {
        queuedPics.set(r.queued, sent)
        const stick = atBottom()
        queuedBox.appendChild(arrive(queuedNode({ id: r.queued, text, images: sent.length })))
        queuedBox.hidden = false
        settle(stick)
        return
      }
      // The run ended as the message went: it started a new one, which this page follows now.
      clearRunActivity()
      let mine = null
      if (sent.length) {
        const row = el('div', 'pics')
        for (const p of sent) {
          const img = row.appendChild(el('img'))
          img.src = p.url
          img.alt = 'Image sent with the message'
        }
        mine = add(row)
      }
      if (text) {
        const msg = el('div', 'msg user')
        msg.appendChild(el('span', 'who', 'You'))
        msg.appendChild(document.createTextNode(text))
        add(msg)
        mine = mine || msg
      }
      if (mine) hold(mine, true)
      run = r.run
      since = r.since || 0
      followRun()
    } catch (err) {
      sendFailed(err)
    } finally {
      sending = false
      canSend()
    }
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const text = input.value.trim()
    if ((!text && !pending.length) || sending) return
    if (run) return queueMessage(text)
    sending = true
    setBusy(true)
    status.textContent = 'Sending'
    try {
      await Promise.all(pending.map((p) => p.ready))
      const sent = pending.filter((p) => p.data)
      if (!text && !sent.length) {
        status.textContent = ''
        return setBusy(false)
      }
      const body = { text }
      if (sent.length) body.images = sent.map((p) => ({ data: p.data, mimeType: p.mimeType }))
      if (thread) body.thread = thread
      if (picker && picker.dataset.value) body.computer = picker.dataset.value
      if (approvalPicker) body.approval = approvalPicker.dataset.value
      if (!thread && pickedModel) {
        body.model = pickedModel
        body.reasoning = pickedReasoning
        if (pickedSpeed) body.speed = pickedSpeed
      }
      const r = await api('/send', body)
      starters?.remove()
      pickedModel = ''
      input.value = ''
      grow()
      canSend()
      let mine = null
      if (sent.length) {
        const pics = el('div', 'pics')
        for (const p of sent) {
          const img = pics.appendChild(el('img'))
          img.src = p.url
          img.alt = 'Image sent with the message'
        }
        mine = add(pics)
        pending = pending.filter((p) => !sent.includes(p))
        renderTray()
      }
      if (text) {
        const msg = el('div', 'msg user')
        msg.appendChild(el('span', 'who', 'You'))
        msg.appendChild(document.createTextNode(text))
        add(msg)
        mine = mine || msg
      }
      // The new message goes up under the bar, with the reply's room under it.
      if (mine) hold(mine, true)
      run = r.run
      since = r.since || 0
      if (r.thread !== thread) {
        thread = r.thread
        root.dataset.thread = thread
        history.replaceState(null, '', base + '?thread=' + encodeURIComponent(thread))
        listThread(thread, text || 'Image')
      } else {
        const time = document.querySelector('.app-nav ul.threads li.on time')
        if (time) {
          time.dateTime = new Date().toISOString()
          time.textContent = 'now'
        }
      }
      status.textContent = ''
      followRun()
    } catch (err) {
      setBusy(false)
      sendFailed(err)
    } finally {
      sending = false
      canSend()
    }
  })

  // The pencil beside a thread, as chatPage draws it.
  function renameButton(rkey, name) {
    const b = el('button', 'rename')
    b.type = 'button'
    b.dataset.thread = rkey
    b.dataset.name = name
    b.title = 'Rename'
    b.setAttribute('aria-label', 'Rename thread: ' + name)
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    for (const d of ['M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16z', 'M13.5 6.5l4 4']) {
      const path = document.createElementNS(ns, 'path')
      path.setAttribute('d', d)
      svg.appendChild(path)
    }
    b.appendChild(svg)
    return b
  }
  // The sidebar's archive button for a thread listed here (nav.js archives it).
  function archiveButton(rkey, name) {
    const b = el('button', 'archive')
    b.type = 'button'
    b.dataset.thread = rkey
    b.title = 'Archive'
    b.setAttribute('aria-label', 'Archive thread: ' + name)
    b.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_ARCHIVE)})
    return b
  }

  // The bar over the chat names the open thread; its name opens to a text field, as in the lists.
  const bar = document.querySelector('.rt-head')
  const titleButton = bar && bar.querySelector('.title-edit')
  function nameBar(rkey, name) {
    if (!titleButton || titleButton.dataset.thread !== rkey) return
    titleButton.textContent = name
    titleButton.dataset.name = name
  }
  /** A thread got a new name (here, or the agent's rename seen in a run): show it in the bar and in every list. */
  function renamed(rkey, name) {
    nameBar(rkey, name)
    for (const b of document.querySelectorAll('.threads .rename')) {
      if (b.dataset.thread !== rkey || b.dataset.name === name) continue
      const a = b.parentElement.querySelector('a')
      if (a) {
        ;(a.querySelector('.t') || a).textContent = name
        if (a.title) a.title = name
      }
      b.dataset.name = name
      b.setAttribute('aria-label', 'Rename thread: ' + name)
    }
  }
  // The header's thread button opens the thread's menu.
  const crumb = bar && bar.querySelector('.crumb-btn')
  const threadMenu = document.getElementById('thread-menu')
  ${REX_JS}
  const markButton = threadMenu?.querySelector('[data-mark]')
  const markStatus = el('span', 'mark-status')
  let markRequest, markAction
  // Only the service picks a completed reply. Hold on to that exact choice while the menu
  // is open, and to the saved cutoff for Undo, even if another reply arrives meanwhile.
  async function threadMark(body) {
    if (!markButton || !thread || body.thread !== thread || titleButton.dataset.thread !== thread) return
    // Opening the menu again supersedes a read, but must never race an outstanding save.
    if (markRequest?.thread === thread && markRequest.good !== undefined) return
    markRequest = body
    const writing = body.good !== undefined
    const current = () => markRequest === body && body.thread === thread && titleButton.dataset.thread === thread && (writing || !threadMenu.hidden)
    const label = markButton.querySelector('span')
    markButton.disabled = true
    markButton.removeAttribute('title')
    markAction = null
    label.textContent = !writing ? 'Checking mark…' : body.good ? 'Saving mark…' : 'Removing mark…'
    if (writing) {
      markStatus.textContent = label.textContent
      status.append(markStatus)
    }
    try {
      const saved = await api('/threads/mark', body)
      if (!current()) return
      if (saved.thread !== thread || typeof saved.marked !== 'boolean' || (saved.marked && !saved.through) ||
          (writing && (saved.marked !== body.good || (body.good && saved.through !== body.message)))) throw new Error('Open the thread menu to check the mark.')
      // Another tab may already have a reply this page has never shown. Never endorse it
      // unseen. Removing an old mark still works when its reply has scrolled out of history.
      const cutoff = saved.marked ? saved.through : saved.message
      const reply = cutoff && [...log.querySelectorAll('.feedback')].find((b) => b.dataset.message === cutoff)?.previousElementSibling
      if (reply) {
        const text = reply.textContent.trim().replace(/\s+/g, ' ')
        markButton.title = 'Through “' + (text.length > 80 ? text.slice(0, 79) + '…' : text) + '”'
      }
      if (saved.marked) markAction = { thread, good: false, through: saved.through }
      else if (reply) markAction = { thread, good: true, message: saved.message }
      label.textContent = saved.marked ? 'Remove good mark' : reply ? 'Mark as good' : saved.message ? 'Reload to mark' : 'No reply to mark'
      markButton.disabled = !markAction
      if (!writing) {
        if (!saved.marked || markStatus.dataset.through !== saved.through) markStatus.remove()
        return
      }
      if (saved.marked) {
        const remove = markAction
        markStatus.dataset.through = saved.through
        const undo = el('button', '', 'Undo')
        undo.type = 'button'
        undo.addEventListener('click', () => { crumb.focus(); void threadMark(remove) })
        markStatus.replaceChildren('Thread marked as good. ', undo)
      } else markStatus.textContent = 'Good mark removed.'
      status.append(markStatus)
    } catch (err) {
      if (!current()) return
      label.textContent = 'Mark unavailable'
      if (!writing && [401, 403, 404].includes(err.status)) { markButton.hidden = true; return }
      const what = !writing ? 'check' : body.good ? 'save' : 'remove'
      markStatus.textContent = 'Couldn’t ' + what + ' the mark. '
      if (err.code === 'SignInNeeded') inline(markStatus, err.message)
      else markStatus.append(err.status ? upper(err.message) : 'Open the thread menu to try again.')
      status.append(markStatus)
    } finally {
      if (markRequest === body) markRequest = null
    }
  }
  markButton?.addEventListener('click', () => {
    if (!markAction) return
    crumb.focus()
    void threadMark(markAction)
  })
  const threadItems = () => [...threadMenu.querySelectorAll('[role=menuitem]')].filter((item) => !item.disabled && item.getClientRects().length)
  const showMenu = (open, last = false) => {
    if (!crumb || !threadMenu) return
    threadMenu.hidden = !open
    crumb.setAttribute('aria-expanded', open ? 'true' : 'false')
    if (!open) return
    const currentRow = threadMenu.querySelector('.tp-row[aria-current]')
    if (currentRow && thread) {
      currentRow.hidden = false
      currentRow.href = base + '?thread=' + encodeURIComponent(thread)
      currentRow.querySelector('span').textContent = titleButton.dataset.name
      currentRow.querySelector('small').textContent = run ? 'Working' : ''
    }
    void refreshRex()
    if (markButton) {
      markButton.hidden = !thread
      if (thread) void threadMark({ thread })
    }
    threadItems().at(last ? -1 : 0)?.focus()
  }
  if (crumb && threadMenu) {
    crumb.addEventListener('click', () => showMenu(threadMenu.hidden))
    crumb.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      showMenu(true, e.key === 'ArrowUp')
    })
    threadMenu.addEventListener('keydown', (e) => {
      const items = threadItems()
      const i = items.indexOf(document.activeElement)
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key]
      if (to === undefined) return
      e.preventDefault()
      items[(to + items.length) % items.length]?.focus()
    })
    document.addEventListener('focusin', (e) => { if (!threadMenu.hidden && !e.target.closest('.crumb')) showMenu(false) })
    document.addEventListener('click', (e) => { if (!threadMenu.hidden && !e.target.closest('.crumb')) showMenu(false) })
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !threadMenu.hidden) { showMenu(false); crumb.focus() } })
    threadMenu.addEventListener('click', (e) => { if (e.target.closest('[role=menuitem]')) showMenu(false) })
  }
  // Rename: the crumb turns into a text field; Enter saves, Escape leaves it as it was.
  threadMenu?.querySelector('[data-rename]')?.addEventListener('click', () => {
    const rkey = titleButton.dataset.thread
    if (!rkey || !crumb) return
    const before = titleButton.dataset.name || titleButton.textContent || ''
    const field = el('input', 'title-input')
    field.type = 'text'
    field.value = before
    field.maxLength = 200
    field.setAttribute('aria-label', 'Thread name')
    let done = false
    const finish = async (save) => {
      if (done) return
      done = true
      const title = field.value.replace(/\s+/g, ' ').trim()
      field.replaceWith(crumb)
      if (!save || !title || title === before) return crumb.focus()
      try {
        const saved = await api('/threads/rename', { thread: rkey, title })
        renamed(rkey, saved.title)
      } catch (err) {
        status.textContent = upper(err.message)
      }
    }
    crumb.replaceWith(field)
    field.focus()
    field.select()
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void finish(false) }
    })
    field.addEventListener('blur', () => void finish(true))
  })
  // Archive: the thread leaves the lists; the page stays on it, with Undo in the status line.
  threadMenu?.querySelector('[data-archive]')?.addEventListener('click', async () => {
    const rkey = titleButton.dataset.thread
    if (!rkey) return
    try {
      await api('/threads/archive', { thread: rkey, archived: true })
      // Undo stays until it's used or the page changes: no timer.
      const undo = el('button', '', 'Undo')
      undo.type = 'button'
      undo.addEventListener('click', async () => {
        undo.disabled = true
        try {
          await api('/threads/archive', { thread: rkey, archived: false })
          status.textContent = ''
        } catch (err) {
          status.textContent = upper(err.message)
        }
      })
      status.replaceChildren('Archived. ', undo)
    } catch (err) {
      status.textContent = upper(err.message)
    }
  })
  // Thread details, at the right: the toggle remembers its state in this browser, per signed-in owner.
  const details = document.getElementById('details')
  const detailsToggle = document.getElementById('details-toggle')
  const detailsKey = 'languid:details:' + (root.dataset.viewer || '')
  const fillDetails = () => {
    const model = document.querySelector('#model>span')
    const computer = document.querySelector('#computer>span')
    const m = details.querySelector('[data-detail=model]')
    const c = details.querySelector('[data-detail=computer]')
    const note = document.querySelector('#model>.pill-note:not([hidden])')
    if (m && model) m.textContent = model.textContent + (note ? ' · ' + note.textContent : '')
    if (c && computer) c.textContent = computer.textContent
  }
  const showDetails = (open) => {
    if (!details || !detailsToggle) return
    details.hidden = !open
    detailsToggle.setAttribute('aria-pressed', open ? 'true' : 'false')
    if (open) fillDetails()
    try { localStorage.setItem(detailsKey, open ? '1' : '0') } catch { /* Storage blocked: it isn't remembered. */ }
  }
  if (details && detailsToggle) {
    let remembered = null
    try { remembered = localStorage.getItem(detailsKey) } catch { /* Storage blocked: closed. */ }
    if (remembered === '1') showDetails(true)
    detailsToggle.addEventListener('click', () => {
      if (details.hidden) void refreshRex()
      showDetails(details.hidden)
    })
  }
  // The box says who it's for: Answer while a question waits, Add to the queue while a run goes on.
  const who = root.dataset.who || root.dataset.name || ''
  const placeholder = () => {
    const asking = [...log.querySelectorAll('.approval')].some((b) => b.querySelector('.buttons button:not(:disabled)'))
    const text = asking ? 'Answer ' + who : !stopButton.hidden ? 'Add to the queue' : 'Message ' + who
    if (input.placeholder !== text) input.placeholder = text
  }
  new MutationObserver(placeholder).observe(log, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
  new MutationObserver(placeholder).observe(stopButton, { attributes: true, attributeFilter: ['hidden'] })
  placeholder()

  // A thread the first message just started: listed at the top of the thread lists, and marked as the one open.
  function listThread(rkey, text) {
    const href = base + '?thread=' + encodeURIComponent(rkey)
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 80)
    for (const n of document.querySelectorAll('.app-nav .new, .threads li.new')) n.classList.remove('on')
    for (const n of document.querySelectorAll('.app-nav .new[aria-current]')) n.removeAttribute('aria-current')
    for (const list of document.querySelectorAll('ul.threads:not(.rest)')) {
      for (const li of list.querySelectorAll('li.on')) li.classList.remove('on')
      for (const a of list.querySelectorAll('a[aria-current]')) a.removeAttribute('aria-current')
      const li = el('li', 'on')
      const a = el('a')
      a.href = href
      if (list.closest('.app-nav')) {
        a.title = preview
        a.setAttribute('aria-current', 'page')
        a.appendChild(el('span', 't', preview))
        const time = el('time', '', 'now')
        time.dateTime = new Date().toISOString()
        a.appendChild(time)
      } else {
        a.textContent = preview
      }
      li.appendChild(a)
      li.appendChild(renameButton(rkey, preview))
      if (list.closest('.app-nav')) li.appendChild(archiveButton(rkey, preview))
      const first = list.querySelector('li.new')
      let after = first
      if (list.closest('.app-nav')) {
        after = list.querySelector('li.group[data-group=day]')
        if (!after) {
          after = el('li', 'group', 'Past day')
          after.dataset.group = 'day'
          after.setAttribute('aria-hidden', 'true')
          list.insertBefore(after, list.firstChild)
        }
      }
      list.insertBefore(li, after ? after.nextSibling : list.firstChild)
    }
    if (bar && titleButton) {
      showMenu(false)
      titleButton.dataset.thread = rkey
      nameBar(rkey, preview)
      for (const b of document.querySelectorAll('#thread-menu [data-rename], #thread-menu [data-archive]')) b.hidden = false
    }
  }

  // The open thread, scrolled into view in the panel when the list is long.
  const openThread = document.querySelector('.app-nav li.on')
  if (openThread) openThread.scrollIntoView({ block: 'nearest' })

  // The open question: ⌘↵ (Ctrl+Enter) allows it, Esc denies it. Plain Enter only ever sends.
  const openQuestion = () => [...log.querySelectorAll('.approval')].find((b) => b.querySelector('.buttons button:not(:disabled)'))
  document.addEventListener('keydown', (ev) => {
    if (ev.defaultPrevented || ev.isComposing || ev.repeat) return
    if (ev.key !== 'Escape' && !(ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey))) return
    const box = openQuestion()
    if (!box) return
    // This listener runs before fields and menus see the key. Only the composer, the
    // page itself and the question being answered own these shortcuts.
    if (ev.target !== input && ev.target !== document.body && !box.contains(ev.target)) return
    if (document.querySelector('dialog[open], #nav-open:checked, #agent-switch[open], .fb-pop, #thread-menu:not([hidden]), form.composer .menu:not([hidden])')) return
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      // The filled button: Allow, or Always allow when the card offers it first.
      ;(box.querySelector('.buttons button.yes[data-approve]') ?? box.querySelector('button[data-approve=yes]'))?.click()
    } else if (ev.key === 'Escape' && box.classList.contains('editing')) {
      // Editing a Machine card: Esc leaves the fields as the agent wrote them.
      ev.preventDefault()
      box.querySelector('button[data-machine-cancel]')?.click()
    } else if (ev.key === 'Escape' && !(ev.target === input && input.value)) {
      ev.preventDefault()
      box.querySelector('button[data-approve=no]')?.click()
    }
  }, true)

  // Esc stops the run, as in the desktop app, when no question waits and no menu is open.
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || ev.defaultPrevented || ev.isComposing || stopButton.hidden) return
    if (ev.target !== input && ev.target !== document.body) return
    if (document.querySelector('dialog[open], #nav-open:checked, #agent-switch[open], .fb-pop, #thread-menu:not([hidden]), form.composer .menu:not([hidden])')) return
    ev.preventDefault()
    stopButton.click()
  })

  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) return
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault()
      form.requestSubmit()
    }
  })

  const grow = () => {
    input.style.height = ''
    // The cap is the stylesheet's max-height (five lines in the chat), 224px where none is set.
    const cap = parseFloat(getComputedStyle(input).maxHeight) || 224
    input.style.height = Math.min(input.scrollHeight, cap) + 'px'
    input.style.overflowY = input.scrollHeight > cap ? 'auto' : 'hidden'
    fadeAbove()
    saveDraft()
  }
  function fadeAbove() { input.classList.toggle('above', input.scrollTop > 1) }
  input.addEventListener('scroll', fadeAbove, { passive: true })
  input.addEventListener('input', () => {
    grow()
    canSend()
  })
  canSend()
  const card = document.getElementById('card')
  // Keep mobile/PWA composer aligned to the visual viewport when the virtual keyboard opens and closes.
  if (window.visualViewport) {
    const vv = window.visualViewport
    let prevH = vv.height
    const syncVv = () => {
      const h = Math.round(vv.height)
      if (Math.abs(h - window.innerHeight) < 8) document.documentElement.style.removeProperty('--vvh')
      else document.documentElement.style.setProperty('--vvh', h + 'px')
      if (h > prevH + 80) {
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
        if (window.scrollY > maxY) window.scrollTo(0, maxY)
      }
      prevH = h
    }
    vv.addEventListener('resize', syncVv)
    syncVv()
  }
  // The whole box is the place to type: a click on its padding focuses the text.
  card.addEventListener('click', (ev) => {
    if (!ev.target.closest('button, .menu')) input.focus()
  })

  for (const m of log.querySelectorAll('.msg.assistant')) render(m, m.textContent)

  // A new thread opened with words to start from (the switcher's "New thread: …"): they go in the box.
  const startText = new URL(location.href).searchParams.get('text')
  if (startText !== null) {
    const u = new URL(location.href)
    u.searchParams.delete('text')
    history.replaceState(history.state, '', u.pathname + (u.searchParams.toString() ? '?' + u.searchParams : '') + u.hash)
    if (!input.value && !thread) {
      input.value = startText.slice(0, 20000)
      grow()
      canSend()
    }
  }
  // What was typed and not sent comes back when the thread is opened again.
  if (!input.value) {
    let saved = null
    try { saved = localStorage.getItem(draftKey()) } catch { /* Storage blocked: start empty. */ }
    if (saved) {
      input.value = saved
      grow()
      canSend()
    }
  }
  // A starter fills the same editable, restorable draft as typing. Never submit or replace a draft.
  if (starters) {
    const fill = (text) => {
      if (!text || input.value.trim() || pending.length || sending || run) return
      input.value = text
      grow()
      canSend()
    }
    fill(starters.dataset.draft)
    for (const button of starters.querySelectorAll('button')) button.addEventListener('click', () => {
      fill(button.textContent)
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }
  // On a computer, the box is ready to type in.
  if (matchMedia('(pointer: fine)').matches && document.activeElement === document.body) {
    input.focus({ preventScroll: true })
    input.setSelectionRange(input.value.length, input.value.length)
  }

  // The thread opens at its latest message, at once. Fonts that arrive after can move it: until the owner scrolls
  // themselves, it stays at the end.
  toBottom()
  root.dataset.ready = ''
  let touched = false
  for (const type of ['wheel', 'touchmove', 'keydown', 'mousedown']) window.addEventListener(type, () => { touched = true }, { once: true, passive: true })
  document.fonts?.ready.then(() => { if (!touched) toBottom(); showLatest() })
  if (run) {
    followRun()
  } else {
    watchTasks()
  }
})()
`

/** The script's address carries a hash of it, so a changed script isn't served from an old cache. */
export const CHAT_JS_HREF = `/chat.js?v=${crypto.createHash('sha256').update(CHAT_JS).digest('hex').slice(0, 10)}`
