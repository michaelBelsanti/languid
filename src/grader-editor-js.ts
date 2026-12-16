// The grader editor's script (src/grader-editor.ts): lines that grow as they're typed, Enter for the next grader, the
// focused line open, and the service's answers put in as it renders them (hints, Check, Try, Split, save). It decides
// nothing: every tag, verdict and proposal is the service's markup.

import crypto from 'node:crypto'

export const GRADER_EDITOR_JS = String.raw`(() => {
  // Run again after a post refreshes the page in place (forms.js, data-rerun): the last run's window listeners go.
  if (window.__languidGe) window.__languidGe.abort()
  const life = new AbortController()
  window.__languidGe = life
  const signal = life.signal
  const ge = document.querySelector('[data-ge]')
  if (!ge) return
  ge.classList.add('js')
  const form = ge.querySelector('#ge-form')
  const lines = ge.querySelector('[data-ge-lines]')
  const state = ge.querySelector('[data-ge-state]')
  const self = ge.dataset.self
  let dirty = false
  const mark = (d, text) => {
    dirty = d
    if (state) {
      state.textContent = text || (d ? 'Unsaved changes' : 'Saved')
      state.classList.toggle('dirty', d)
    }
  }
  const grow = (t) => {
    t.style.height = 'auto'
    t.style.height = t.scrollHeight + 'px'
  }
  const growAll = (root) => root.querySelectorAll('textarea').forEach(grow)
  const lineOf = (el) => el && el.closest('.ge-line')
  const numOf = (li) => li && li.dataset.line
  const open = (li) => {
    if (!li || li.classList.contains('open')) return
    lines.querySelectorAll('.ge-line.open').forEach((x) => x.classList.remove('open'))
    li.classList.add('open')
    growAll(li)
  }
  const post = async (action, extra) => {
    const body = new URLSearchParams(new FormData(form))
    body.set('action', action)
    for (const [k, v] of Object.entries(extra || {})) {
      if (Array.isArray(v)) {
        body.delete(k)
        v.forEach((x) => body.append(k, x))
      } else body.set(k, v)
    }
    const r = await fetch(self, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body, credentials: 'same-origin' })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || j.error) throw new Error(j.error || 'That failed. Try again.')
    return j
  }
  const fill = (from, n) => {
    const tpl = ge.querySelector(from)
    return tpl ? tpl.innerHTML.replaceAll('__N__', String(n)) : ''
  }
  const addLine = (after) => {
    const n = Number(lines.dataset.next || lines.children.length)
    lines.dataset.next = String(n + 1)
    const tmp = document.createElement('ol')
    tmp.innerHTML = fill('[data-ge-line-tpl]', n)
    const li = tmp.firstElementChild
    if (after) after.after(li)
    else lines.append(li)
    open(li)
    li.querySelector('.ge-text').focus()
    mark(true)
    return li
  }
  const save = async () => {
    mark(dirty, 'Saving…')
    try {
      const j = await post('save')
      for (const [n, key] of Object.entries(j.keys || {})) {
        const k = form.querySelector('[name="g.' + n + '.key"]')
        if (k) k.value = key
      }
      if (j.self && j.self !== self) {
        ge.dataset.self = j.self
        form.action = j.self
        history.replaceState(null, '', j.self)
      }
      if (j.meta) ge.querySelector('[data-ge-meta]').textContent = j.meta
      mark(false)
      return true
    } catch (e) {
      mark(true, e.message)
      return false
    }
  }
  const hintTimers = new Map()
  const hints = (li) => {
    const n = numOf(li)
    clearTimeout(hintTimers.get(n))
    hintTimers.set(
      n,
      setTimeout(async () => {
        try {
          const j = await post('hints', { line: n })
          const tags = li.querySelector('[data-ge-tags]')
          if (tags && typeof j.html === 'string') tags.innerHTML = j.html
        } catch {}
      }, 500),
    )
  }

  growAll(form)
  window.addEventListener('resize', () => growAll(form), { signal })
  form.addEventListener('input', (e) => {
    if (e.target.tagName === 'TEXTAREA') grow(e.target)
    mark(true)
    const li = lineOf(e.target)
    if (li && (e.target.classList.contains('ge-text') || /\.(when|passWhen|failWhen|scope)$/.test(e.target.name))) hints(li)
  })
  form.addEventListener('change', (e) => {
    mark(true)
    if (/\.scope$/.test(e.target.name)) {
      const li = lineOf(e.target)
      const set = li.querySelector('[data-ge-scope-set]')
      if (set) set.value = '1'
      const inf = li.querySelector('.ge-inferred')
      if (inf) inf.hidden = true
      hints(li)
    }
  })
  form.addEventListener('focusin', (e) => open(lineOf(e.target)))
  form.addEventListener('keydown', (e) => {
    const t = e.target
    if (t.classList && t.classList.contains('ge-title') && e.key === 'Enter') {
      e.preventDefault()
      const f = lines.querySelector('.ge-text')
      if (f) f.focus()
      return
    }
    if (!t.classList || !t.classList.contains('ge-text')) return
    const li = lineOf(t)
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      addLine(li)
    } else if (e.key === 'Backspace' && !t.value && lines.children.length > 1 && !li.querySelector('[name$=".key"]').value) {
      e.preventDefault()
      const prev = li.previousElementSibling || li.nextElementSibling
      li.remove()
      const pt = prev && prev.querySelector('.ge-text')
      if (pt) {
        open(prev)
        pt.focus()
        pt.setSelectionRange(pt.value.length, pt.value.length)
      }
    }
  })
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault()
      save()
    }
  }, { signal })
  const back = ge.querySelector('.ge-back')
  back.addEventListener('click', async (e) => {
    if (!dirty) return
    e.preventDefault()
    if (await save()) location.href = back.href
  })
  form.addEventListener('submit', () => {
    dirty = false
  })
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault()
  }, { signal })

  const setMode = (m) => {
    ge.dataset.mode = m
    const r = ge.querySelector('input[name="ge-mode"][value="' + m + '"]')
    if (r) r.checked = true
  }
  ge.querySelectorAll('input[name="ge-mode"]').forEach((r) => r.addEventListener('change', () => setMode(r.value)))
  const focused = () => lines.querySelector('.ge-line.open') || lines.querySelector('.ge-line')

  ge.addEventListener('click', async (e) => {
    const b = e.target.closest('button,[data-ge-try-close]')
    if (!b) return
    const li = lineOf(b)
    if (b.matches('[data-ge-add]')) addLine(lines.lastElementChild)
    else if (b.matches('[data-ge-try-open]')) setMode('try')
    else if (b.matches('[data-ge-try-close]')) setMode('write')
    else if (b.matches('[data-ge-ex-add]') || b.matches('[data-ge-pick]')) {
      const target = b.matches('[data-ge-pick]') ? lineOf(b) : li
      const list = target.querySelector('[data-ge-exs]')
      const m = 1 + Math.max(-1, ...[...list.children].map((x) => Number(x.dataset.ex) || 0))
      const tmp = document.createElement('ul')
      tmp.innerHTML = fill('[data-ge-ex-tpl]', numOf(target)).replaceAll('__M__', String(m))
      const row = tmp.firstElementChild
      list.append(row)
      if (b.matches('[data-ge-pick]')) {
        const set = (k, v) => {
          const el = row.querySelector('[name$=".' + k + '"]')
          if (el) el.value = v || ''
        }
        set('message', b.dataset.message)
        set('reply', b.dataset.reply)
        set('uri', b.dataset.uri)
        set('cid', b.dataset.cid)
        const from = target.querySelector('.ge-from')
        if (from) from.remove()
      }
      growAll(row)
      mark(true)
      ;(row.querySelector('[name$=".reply"]') || row).focus()
    } else if (b.matches('[data-ge-from]')) {
      const had = li.querySelector('.ge-from')
      if (had) had.remove()
      else {
        const tmp = document.createElement('div')
        tmp.innerHTML = fill('[data-ge-picks-tpl]', numOf(li))
        b.closest('.ge-f').after(tmp.firstElementChild)
      }
    } else if (b.matches('[data-ge-ex-remove]')) {
      b.closest('.ge-ex').remove()
      mark(true)
    } else if (b.matches('[data-ge-use-code]')) {
      const c = form.querySelector('input[name="code"][value="' + b.dataset.geUseCode + '"]')
      if (c) {
        c.checked = true
        mark(true)
        c.closest('li').scrollIntoView({ block: 'center', behavior: 'smooth' })
      }
    } else if (b.matches('[data-ge-split]')) {
      const out = li.querySelector('[data-ge-split-out]')
      open(li)
      out.innerHTML = '<p class="ge-muted">Splitting…</p>'
      try {
        const j = await post('split-propose', { line: numOf(li) })
        out.innerHTML = j.html || ''
      } catch (err) {
        out.innerHTML = ''
        mark(dirty, err.message)
      }
    } else if (b.matches('[data-ge-split-cancel]')) li.querySelector('[data-ge-split-out]').innerHTML = ''
    else if (b.matches('[data-ge-split-go]')) {
      const parts = [...li.querySelectorAll('[name="split.part"]')].map((x) => x.value)
      b.disabled = true
      try {
        const j = await post('split', { line: numOf(li), 'split.part': parts })
        dirty = false
        location.href = j.href || location.href
      } catch (err) {
        b.disabled = false
        mark(dirty, err.message)
      }
    } else if (b.matches('[data-ge-check]')) {
      b.disabled = true
      mark(dirty, 'Checking…')
      try {
        const j = await post('check')
        for (const [n, html] of Object.entries(j.lines || {})) {
          const tags = lines.querySelector('.ge-line[data-line="' + n + '"] [data-ge-tags]')
          if (tags) tags.innerHTML = html
        }
        mark(dirty)
      } catch (err) {
        mark(dirty, err.message)
      }
      b.disabled = false
    } else if (b.matches('[data-ge-try]')) {
      const out = ge.querySelector('[data-ge-try-out]')
      const at = focused()
      b.disabled = true
      out.innerHTML = '<p class="ge-muted">Running…</p>'
      try {
        const j = await post('try', { line: numOf(at) })
        out.innerHTML = j.html || ''
      } catch (err) {
        out.innerHTML = '<p class="ge-err" role="alert"></p>'
        out.firstChild.textContent = err.message
      }
      b.disabled = false
    }
  })
  const first = lines.querySelector('.ge-line.open .ge-text')
  if (first && !first.value) first.focus()
})()
`

export const GRADER_EDITOR_JS_HREF = `/grader-editor.js?v=${crypto.createHash('sha256').update(GRADER_EDITOR_JS).digest('hex').slice(0, 10)}`
