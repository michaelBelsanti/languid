// The model picker's script, shared by the chat (web.ts CHAT_JS) and Home (home-page.ts HOME_JS), so both list and
// choose models the same way. A module of its own: home-page.ts loads before web.ts (web.ts imports it), so a constant
// of web.ts isn't set yet when HOME_JS is built.

/** menu and setChoice (the pills' menus), setupPlusMenu and setupModelMenu, for inside a page script's function. */
export const MODEL_PICKER_JS = String.raw`
  // The pills open menus of options. Arrow keys move through them, Escape or a click elsewhere closes.
  const menus = []
  function menu(pill, list, choose) {
    if (!pill || !list) return
    const search = list.querySelector('input[type=search]')
    const options = () => [...list.querySelectorAll('[role=option]')].filter((o) => !o.hidden)
    const filter = () => {
      const terms = search.value.toLowerCase().trim().split(/\s+/)
      // Searching looks through every model, each once; otherwise the short list shows, groups as opened.
      const narrowed = search.value.trim() !== ''
      for (const o of list.querySelectorAll('[role=option]')) {
        const row = o.parentElement?.classList.contains('model-row') ? o.parentElement : null
        const text = (o.dataset.label + ' ' + o.dataset.value + ' ' + (row?.dataset.maker ?? '')).toLowerCase()
        // Slow lists only the models that run slow, at their slow price; Fast leaves out Languid's Slow-only picks.
        const slow = list.dataset?.speed === 'slow'
        const note = o.querySelector?.('.opt-note')
        if (note && row?.hasAttribute('data-slow')) note.textContent = slow ? row.dataset.slow : row.dataset.fast
        o.hidden = !terms.every((term) => text.includes(term)) || (narrowed && !!o.closest('[data-top]')) ||
          (!narrowed && !!row?.hasAttribute('data-extra') && !row.closest('[data-expanded]')) ||
          (!!row && (slow ? !row.hasAttribute('data-slow') : row.hasAttribute('data-slow-only')))
        if (row) row.hidden = o.hidden
      }
      for (const more of list.querySelectorAll('.menu-more')) more.hidden = narrowed || more.closest('[role=group]').hasAttribute('data-expanded')
      // The model groups only: the reasoning levels are a group of buttons, not options.
      for (const group of list.querySelectorAll('[role=group]:not(.levels):not(.speeds)')) {
        group.hidden = ![...group.querySelectorAll('[role=option], .menu-more')].some((o) => !o.hidden)
      }
      list.querySelector('.menu-empty').hidden = options().length > 0
    }
    search?.addEventListener('input', filter)
    // A row of the + menu opens its menu from the + button, which gets the focus back when it closes.
    const anchor = (pill.closest?.('[role=menu]') && document.getElementById('plus')) || pill
    const close = (refocus) => {
      if (list.hidden) return
      list.hidden = true
      pill.setAttribute('aria-expanded', 'false')
      if (refocus) anchor.focus()
    }
    // A menu grows out of its button: the same left edge, just below it when there's room,
    // otherwise just above it (over the text box), as if the button opened up.
    const place = () => {
      const box = list.offsetParent?.getBoundingClientRect()
      if (!box) return
      const p = anchor.getBoundingClientRect()
      // The model menu spans the box it chooses for: the chat's card or Home's ask box, edge to edge.
      const span = list.id === 'model-menu' && list.closest('form')?.querySelector('.card, .ask-box')
      const c = span && span.getBoundingClientRect()
      if (c) list.style.width = c.width + 'px'
      const left = c ? c.left - box.left : Math.max(8, Math.min(p.left - box.left, box.width - list.offsetWidth - 8))
      // Room above ends under a fixed or sticky header, so the menu's top is never off screen or under it.
      let topBound = 12
      for (const h of document.querySelectorAll('header')) {
        const pos = getComputedStyle(h).position
        const r = h.getBoundingClientRect()
        if ((pos === 'fixed' || pos === 'sticky') && r.bottom <= p.top) topBound = Math.max(topBound, r.bottom + 8)
      }
      const below = window.innerHeight - p.bottom - 18
      const above = p.top - topBound - 6
      // Its own height, uncapped: it opens below when that fits or there's more room there, and is capped to the room.
      list.style.maxHeight = 'none'
      const natural = Math.min(list.offsetHeight, 560)
      list.style.left = left + 'px'
      if (below >= natural || below >= above) {
        list.style.top = (p.bottom - box.top + 6) + 'px'
        list.style.bottom = 'auto'
        list.style.maxHeight = Math.max(160, Math.min(natural, below)) + 'px'
        list.dataset.side = 'below'
      } else {
        list.style.top = 'auto'
        list.style.bottom = (box.bottom - p.top + 6) + 'px'
        list.style.maxHeight = Math.min(natural, above) + 'px'
        list.dataset.side = 'above'
      }
    }
    globalThis.addEventListener?.('resize', () => { if (!list.hidden) place() })
    const open = () => {
      for (const m of menus) m.close(false)
      list.hidden = false
      place()
      pill.setAttribute('aria-expanded', 'true')
      if (search) {
        search.value = ''
        for (const g of list.querySelectorAll('[data-expanded]')) g.removeAttribute('data-expanded')
        filter()
      }
      // On a touch screen, focusing the search box would raise the keyboard over the list: focus the choice instead
      // and let them tap the box to search.
      if (search && !globalThis.matchMedia?.('(pointer:coarse)').matches) search.focus()
      else (options().find((o) => o.getAttribute('aria-selected') === 'true') || options()[0])?.focus()
    }
    // The chip toggles its menu. A tap on it while the menu is open first moves focus out of the menu, which closes it
    // (focusout below), so whether it was open is read at pointerdown: the tap then leaves it closed, not reopened.
    let openAtPress = false
    pill.addEventListener('pointerdown', () => { openAtPress = !list.hidden })
    pill.addEventListener('click', () => {
      const wasOpen = openAtPress || !list.hidden
      openAtPress = false
      if (wasOpen) close(true)
      else open()
    })
    // Escape closes it wherever the focus is (the chip, say), not only inside the menu.
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !list.hidden) {
        ev.preventDefault()
        close(true)
      }
    })
    // Safari (and some Chromium builds) don't focus a button on click: pressing one sends focus to
    // the body, the focusout below closes the menu, and the click lands on nothing. Keep focus put.
    list.addEventListener('mousedown', (ev) => {
      if (ev.target.closest('button')) ev.preventDefault()
    })
    list.addEventListener('click', (ev) => {
      // "Show all" under a group lists the rest of it.
      const more = ev.target.closest('.menu-more')
      if (more) {
        const group = more.closest('[role=group]')
        group.setAttribute('data-expanded', '')
        filter()
        group.querySelector('[role=option]:not([hidden])')?.focus()
        return
      }
      const o = ev.target.closest('[role=option]')
      if (!o) return
      close(true)
      choose(o)
    })
    list.addEventListener('keydown', (ev) => {
      const all = options()
      const i = all.indexOf(document.activeElement)
      const inSearch = document.activeElement === search
      const to = inSearch
        ? { ArrowDown: 0, ArrowUp: all.length - 1 }[ev.key]
        : { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[ev.key]
      if (ev.key === 'Enter' && inSearch) {
        ev.preventDefault()
        all[0]?.click()
      } else if (to !== undefined) {
        ev.preventDefault()
        all[(to + all.length) % all.length]?.focus()
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        close(true)
      }
    })
    list.addEventListener('focusout', () => {
      queueMicrotask(() => {
        if (!list.contains(document.activeElement)) close(false)
      })
    })
    document.addEventListener('click', (ev) => {
      if (!list.contains(ev.target) && !pill.contains(ev.target) && !anchor.contains(ev.target)) close(false)
    })
    menus.push({ close })
  }
  /** Show value as the pill's choice: its label, and the check in its menu. */
  function setChoice(pill, list, value) {
    const o = [...list.querySelectorAll('[role=option]')].find((x) => x.dataset.value === value)
    if (!o) return false
    pill.dataset.value = value
    pill.querySelector('span').textContent = o.dataset.label
    for (const x of list.querySelectorAll('[role=option]')) x.setAttribute('aria-selected', String(x.dataset.value === value))
    if (pill.id === 'approval' && typeof flagAllow === 'function') flagAllow(value)
    return true
  }
  /** The + button's menu, on the chat and on Home: Add image, then rows that each open their own menu (model, computer, permissions).
   * Arrow keys move through it, Enter picks, Escape or a click elsewhere closes it. side: where it opens, 'above' or 'below'. */
  function setupPlusMenu(plus, plusMenu, side) {
    if (!plus || !plusMenu) return
    const items = () => [...plusMenu.querySelectorAll('[role=menuitem]')].filter((b) => !b.hidden && !b.disabled)
    const closePlus = (refocus) => {
      if (plusMenu.hidden) return
      plusMenu.hidden = true
      plus.setAttribute('aria-expanded', 'false')
      if (refocus) plus.focus()
    }
    const openPlus = () => {
      for (const m of menus) m.close(false)
      plusMenu.hidden = false
      plusMenu.dataset.side = side
      plus.setAttribute('aria-expanded', 'true')
      items()[0]?.focus()
    }
    plus.addEventListener('click', () => (plusMenu.hidden ? openPlus() : closePlus(true)))
    plus.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return
      ev.preventDefault()
      openPlus()
    })
    // As in the other menus: keep the focus where it is on a press, so focusout doesn't close it first.
    plusMenu.addEventListener('mousedown', (ev) => {
      if (ev.target.closest('button')) ev.preventDefault()
    })
    // A row's own handler runs first (Add image opens the file picker, the others their menus); then this closes.
    plusMenu.addEventListener('click', (ev) => {
      if (ev.target.closest('[role=menuitem]')) closePlus(false)
    })
    plusMenu.addEventListener('keydown', (ev) => {
      const all = items()
      const i = all.indexOf(document.activeElement)
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[ev.key]
      if (to !== undefined) {
        ev.preventDefault()
        all[(to + all.length) % all.length]?.focus()
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        closePlus(true)
      } else if (ev.key === 'Tab') closePlus(false)
    })
    plusMenu.addEventListener('focusout', () => {
      queueMicrotask(() => {
        if (!plusMenu.contains(document.activeElement)) closePlus(false)
      })
    })
    document.addEventListener('click', (ev) => {
      if (!plusMenu.contains(ev.target) && !plus.contains(ev.target)) closePlus(false)
    })
    menus.push({ close: closePlus })
  }
  /**
   * The model menu (web.ts modelPickerHtml), on the chat and on Home alike. o.save(value, reasoning) saves a choice and
   * returns what to say, or throws to put the old choice back; o.api(path, body) calls the agent's API; o.say(text, error)
   * tells the owner; o.changed() runs when the choice changes.
   */
  function setupModelMenu(modelPicker, modelMenu, o) {
    if (!modelPicker || !modelMenu) return
    let restLoad
    const loadRest = () => {
      const url = modelMenu.dataset.rest
      if (!url || restLoad) return
      restLoad = fetch(url + '?model=' + encodeURIComponent(modelPicker.dataset.value || ''), { headers: { accept: 'application/json' } })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
        .then((j) => {
          for (const [connection, rows] of Object.entries(j.groups || {})) {
            const group = modelMenu.querySelector('[data-connection="' + CSS.escape(connection) + '"]')
            if (!group) continue
            const more = group.querySelector('.menu-more')
            if (more) more.insertAdjacentHTML('beforebegin', rows)
            else group.insertAdjacentHTML('beforeend', rows)
          }
          delete modelMenu.dataset.rest
          if (!modelMenu.hidden) modelMenu.querySelector('input[type=search]')?.dispatchEvent(new Event('input'))
        })
        .catch(() => { restLoad = undefined })
    }
    modelPicker.addEventListener('pointerenter', loadRest)
    modelPicker.addEventListener('focus', loadRest)
    modelPicker.addEventListener('click', loadRest)
    modelMenu.addEventListener('click', async (ev) => {
      const star = ev.target.closest('.model-favorite')
      if (!star || star.getAttribute('aria-disabled') === 'true') return
      const favorite = star.getAttribute('aria-pressed') !== 'true'
      star.setAttribute('aria-disabled', 'true')
      try {
        await o.api('/model-favorite', { value: star.dataset.value, favorite })
        const label = star.previousElementSibling.dataset.label
        const stars = [...modelMenu.querySelectorAll('.model-favorite')].filter((x) => x.dataset.value === star.dataset.value)
        for (const x of stars) {
          x.setAttribute('aria-pressed', String(favorite))
          x.setAttribute('aria-label', (favorite ? 'Remove ' : 'Add ') + label + (favorite ? ' from' : ' to') + ' favorites')
          x.title = (favorite ? 'Remove from' : 'Add to') + ' favorites'
          x.textContent = favorite ? '★' : '☆'
        }
        const group = modelMenu.querySelector('[data-favorites]')
        const kept = stars.find((x) => group.contains(x))
        if (favorite && !kept) {
          const copy = star.parentElement.cloneNode(true)
          copy.removeAttribute('data-extra')
          group.appendChild(copy)
        }
        else if (!favorite && kept) kept.parentElement.remove()
        modelMenu.querySelector('input[type=search]').dispatchEvent(new Event('input'))
        o.say(favorite ? 'Model added to favorites' : 'Model removed from favorites')
      } catch (err) {
        o.say(err.message, true)
      } finally {
        star.removeAttribute('aria-disabled')
        if (!modelMenu.hidden) star.focus()
      }
    })
    // How hard the model reasons, for models that can: saved with the model. A model that
    // can't do the level asked for gets the nearest it can, as the service does (clampThinkingLevel).
    const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const SHOWN_LEVELS = [...modelMenu.querySelectorAll('.levels .level')].map((b) => b.dataset.level)
    let reasoning = modelPicker.dataset.reasoning || 'off'
    let speed = modelPicker.dataset.speed || 'fast'
    const levelsOf = (value) => {
      const opt = [...modelMenu.querySelectorAll('[role=option]')].find((x) => x.dataset.value === value)
      const levels = opt?.parentElement?.dataset.levels
      return levels ? levels.split(' ').filter((l) => SHOWN_LEVELS.includes(l)) : []
    }
    const clampLevel = (levels, level) => {
      if (!levels.length) return 'off'
      if (levels.includes(level)) return level
      const at = LEVELS.indexOf(level)
      return LEVELS.slice(at).find((l) => levels.includes(l)) || LEVELS.slice(0, at).reverse().find((l) => levels.includes(l)) || 'off'
    }
    const showReasoning = () => {
      const levels = levelsOf(modelPicker.dataset.value)
      const level = clampLevel(levels, reasoning)
      const box = modelMenu.querySelector('.menu-reasoning')
      if (box) box.hidden = !levels.length
      for (const b of modelMenu.querySelectorAll('.levels .level')) {
        b.hidden = !levels.includes(b.dataset.level)
        b.setAttribute('aria-pressed', String(b.dataset.level === level))
      }
      const note = modelPicker.querySelector('.pill-note')
      if (note) {
        note.hidden = !levels.length || level === 'off'
        note.textContent = modelMenu.querySelector('.level[data-level="' + level + '"]')?.textContent || ''
      }
      // Fast or Slow: the pressed pill, and "Slow" on the chip.
      for (const b of modelMenu.querySelectorAll('.speeds .speed')) {
        b.setAttribute('aria-pressed', String(b.dataset.speed === speed))
        // What to expect at the picked speed, in the service's words (src/speed.ts).
        if (b.dataset.speed === speed) { const line = modelMenu.querySelector('.speed-expect'); if (line) line.textContent = b.dataset.expect || '' }
      }
      const slowNote = modelPicker.querySelector('.speed-note')
      if (slowNote) slowNote.hidden = speed !== 'slow'
      modelMenu.dataset.speed = speed
      modelPicker.dataset.speed = speed
    }
    // Save the model and level; a refusal puts the old ones back.
    const saveModel = async (value, before, beforeReasoning, beforeSpeed = speed) => {
      modelPicker.disabled = true
      try {
        const said = await o.save(value, reasoning, speed)
        if (said) o.say(said)
      } catch (err) {
        setChoice(modelPicker, modelMenu, before)
        reasoning = beforeReasoning
        speed = beforeSpeed
        showReasoning()
        o.changed?.()
        o.say(err.message, true)
      } finally {
        modelPicker.disabled = false
        // Disabling it while saving dropped the focus it had; give it back.
        if (document.activeElement === document.body) modelPicker.focus()
      }
    }
    modelMenu.querySelector('.levels')?.addEventListener('click', (ev) => {
      const b = ev.target.closest('.level')
      if (!b || b.getAttribute('aria-pressed') === 'true') return
      const before = reasoning
      reasoning = b.dataset.level
      showReasoning()
      saveModel(modelPicker.dataset.value, modelPicker.dataset.value, before)
    })
    // Fast or Slow (src/speed.ts), saved with the model. Slow with a model that can't run slow picks the first that can.
    modelMenu.querySelector('.speeds')?.addEventListener('click', (ev) => {
      const b = ev.target.closest('.speed')
      if (!b || b.getAttribute('aria-pressed') === 'true') return
      const before = modelPicker.dataset.value
      const beforeSpeed = speed
      speed = b.dataset.speed
      const rowOf = (value) => [...modelMenu.querySelectorAll('.model-row')].find((r) => r.querySelector('[role=option]')?.dataset.value === value)
      const fits = (r) => r && (speed === 'slow' ? r.hasAttribute('data-slow') : !r.hasAttribute('data-slow-only'))
      let value = before
      if (!fits(rowOf(value))) {
        const first = [...modelMenu.querySelectorAll('.model-row')].find(fits)
        if (first) value = first.querySelector('[role=option]').dataset.value
      }
      if (value !== before) setChoice(modelPicker, modelMenu, value)
      showReasoning()
      modelMenu.querySelector('input[type=search]')?.dispatchEvent(new Event('input'))
      o.changed?.()
      saveModel(value, before, reasoning, beforeSpeed)
    })
    menu(modelPicker, modelMenu, async (opt) => {
      const before = modelPicker.dataset.value
      const value = opt.dataset.value
      if (value === before) return
      setChoice(modelPicker, modelMenu, value)
      showReasoning()
      o.changed?.()
      await saveModel(value, before, reasoning)
    })
  }
`
