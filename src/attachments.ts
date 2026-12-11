// The composer's images, shared by the chat (web.ts CHAT_JS) and Home (home-page.ts HOME_JS), so pasting, dropping and
// picking images work the same in both (Cameron, 2026-12-10: pasting an image into Home's box did nothing). A module of
// its own for the same reason as model-picker.ts: home-page.ts loads before web.ts.

/** The tray and the hidden file input, for inside a composer form. ATTACHMENTS_JS finds them by id. */
export const ATTACH_TRAY = '<div class="tray" id="tray" hidden></div>'
export const ATTACH_FILE = '<input type="file" id="attach-file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden>'

/**
 * For inside a page script's function, which has in scope: form, input (the textarea), status (where a refused image is
 * said), el(tag, cls, text), upper(s) and canSend() (called whenever the tray changes). Declares pending (the images
 * waiting, each { url, mimeType, data, ready, el }), addImages and renderTray; #attach opens #attach-file.
 */
export const ATTACHMENTS_JS = String.raw`
  // Images pasted or dropped into the composer wait above the text as thumbnails until they're sent.
  // Big ones are scaled down here first, so a phone photo or a retina screenshot fits the 5 MB limit.
  const tray = document.getElementById('tray')
  const MAX_IMAGES = 4
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024
  const MAX_SIDE = 2048
  const SMALL_ENOUGH = 1.5 * 1024 * 1024
  let pending = []
  const readBase64 = (blob) => new Promise((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).slice(String(r.result).indexOf(',') + 1))
    r.onerror = () => fail(r.error)
    r.readAsDataURL(blob)
  })
  const encode = (canvas, type, quality) => new Promise((ok) => canvas.toBlob(ok, type, quality))
  async function shrink(file) {
    // A GIF may move, so it goes as it is.
    if (file.type === 'image/gif') return file
    const bitmap = await createImageBitmap(file).catch((e) => {
      console.warn('attachments: decode image failed', e)
      return null
    })
    if (!bitmap) return file
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && file.size <= SMALL_ENOUGH) {
      bitmap.close()
      return file
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    let out = await encode(canvas, file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.88)
    if (!out || out.size > SMALL_ENOUGH) {
      // JPEG has no transparency: paper behind it, not black.
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      out = await encode(canvas, 'image/jpeg', 0.85)
    }
    return out && out.size < file.size ? out : file
  }
  const removeIcon = () => {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', 'M7 7l10 10M17 7 7 17')
    svg.appendChild(path)
    return svg
  }
  // Whether the agent's model can see images, by the model menu's own option for it.
  const modelSees = () => {
    const picker = document.getElementById('model')
    const list = document.getElementById('model-menu')
    if (!picker || !list) return true
    const o = [...list.querySelectorAll('[role=option]')].find((x) => x.dataset.value === picker.dataset.value)
    return !o || 'image' in o.dataset
  }
  function renderTray() {
    if (!tray) return
    tray.replaceChildren(...pending.map((p) => p.el))
    tray.hidden = !pending.length
    input.required = !pending.length
    if (pending.length && !modelSees()) {
      const picker = document.getElementById('model')
      const note = tray.appendChild(el('p', 'tray-note', picker.querySelector('span').textContent + " can't see images. "))
      const pick = note.appendChild(el('button', '', 'Use a model that can'))
      pick.type = 'button'
      pick.addEventListener('click', () => picker.click())
    }
    canSend()
  }
  const drop = (p) => {
    pending = pending.filter((q) => q !== p)
    URL.revokeObjectURL(p.url)
    renderTray()
  }
  function addImages(files) {
    if (!tray) return
    for (const file of files) {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
        status.textContent = 'Images must be PNG, JPEG, GIF or WebP'
        continue
      }
      if (pending.length >= MAX_IMAGES) {
        status.textContent = 'A message takes at most ' + MAX_IMAGES + ' images'
        break
      }
      const p = { url: URL.createObjectURL(file), mimeType: file.type, data: null }
      p.el = el('div', 'thumb loading')
      const img = p.el.appendChild(el('img'))
      img.src = p.url
      img.alt = 'Pasted image'
      const x = p.el.appendChild(el('button', 'x'))
      x.type = 'button'
      x.title = 'Remove'
      x.setAttribute('aria-label', 'Remove image')
      x.appendChild(removeIcon())
      x.addEventListener('click', () => {
        drop(p)
        input.focus()
      })
      p.ready = shrink(file)
        .then(async (blob) => {
          if (blob.size > MAX_IMAGE_BYTES) throw new Error('That image is over 5 MB')
          p.mimeType = blob.type || file.type
          p.data = await readBase64(blob)
          p.el.classList.remove('loading')
        })
        .catch((err) => {
          drop(p)
          status.textContent = upper(err.message || 'That image could not be read')
        })
      pending.push(p)
    }
    renderTray()
  }
  const attach = document.getElementById('attach')
  const attachFile = document.getElementById('attach-file')
  if (attach && attachFile) {
    attach.addEventListener('click', () => attachFile.click())
    attachFile.addEventListener('change', () => {
      addImages([...attachFile.files])
      attachFile.value = ''
      input.focus()
    })
  }
  input.addEventListener('paste', (ev) => {
    const clipboard = ev.clipboardData
    if (!clipboard) return
    // Some clipboard sources expose images as items rather than in the file list. Prefer the
    // file list when present: browsers commonly expose the same image through both APIs.
    let files = [...(clipboard.files || [])].filter((f) => f.type.startsWith('image/'))
    if (!files.length) files = [...(clipboard.items || [])]
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile()).filter(Boolean)
    if (!files.length) return
    // An image copied with text beside it (from a page, say) pastes both.
    if (![...(clipboard.types || [])].includes('text/plain')) ev.preventDefault()
    addImages(files)
  })
  const carriesFiles = (ev) => [...(ev.dataTransfer?.types || [])].includes('Files')
  form.addEventListener('dragover', (ev) => {
    if (!carriesFiles(ev) || !tray) return
    ev.preventDefault()
    form.classList.add('dropping')
  })
  form.addEventListener('dragleave', (ev) => {
    if (!form.contains(ev.relatedTarget)) form.classList.remove('dropping')
  })
  form.addEventListener('drop', (ev) => {
    form.classList.remove('dropping')
    if (!carriesFiles(ev) || !tray) return
    ev.preventDefault()
    addImages([...ev.dataTransfer.files])
    input.focus()
  })

`
