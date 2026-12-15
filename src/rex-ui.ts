// The owner picks one job, even when there is only one. There is no terminal stream in the page.
export const REX_WARNING = 'Anyone with access to this Rex server can see the session and type in it.'

export const REX_DIALOG =
  '<style>' +
  'body.rt .thread-menu{max-height:calc(100dvh - 5rem - env(safe-area-inset-top));overflow-y:auto}' +
  '#rex-jobs{width:min(32rem,calc(100% - 2rem));max-height:min(34rem,calc(100dvh - 3rem));box-sizing:border-box;margin:auto;padding:0;border:var(--hairline) solid var(--line);border-radius:var(--r-panel);color:var(--fg);background:var(--bg);overflow-wrap:anywhere}' +
  '#rex-jobs[open]{display:flex;flex-direction:column}#rex-jobs::backdrop{background:color-mix(in srgb,var(--bg) 72%,transparent)}' +
  '#rex-jobs .rex-head,#rex-jobs li{display:flex;align-items:center;justify-content:space-between;gap:var(--s-3);padding:var(--s-3) var(--s-4);margin:0}' +
  '#rex-jobs h2{font-size:var(--d-sm);margin:0}#rex-jobs button,body.rt .rt-details [data-rex]{flex:none;margin:0;padding:0 var(--s-3);height:var(--control);font-size:var(--t-sm)}' +
  '#rex-jobs ul{overflow-y:auto;overscroll-behavior:contain;margin:0;padding:0;list-style:none}#rex-jobs li{border-top:var(--hairline) solid var(--hair);text-indent:0;font-size:var(--t-md)}#rex-jobs li::before{content:none}' +
  'body.rt .rt-details [data-rex]{align-self:flex-start;margin-top:var(--s-2)}' +
  '#rex-jobs small,#rex-jobs p{display:block;font-size:var(--t-sm);color:var(--muted)}#rex-jobs p{padding:0 var(--s-4) var(--s-3);margin:0;color:var(--fg)}#rex-jobs p:empty{display:none}#rex-jobs p.failed{color:var(--red)}' +
  '</style>' +
  '<dialog id="rex-jobs" aria-labelledby="rex-title"><div class="rex-head"><h2 id="rex-title">Open in Rex</h2><button type="button" autofocus>Close</button></div>' +
  '<p role="status"></p><ul aria-label="Jobs in this thread"></ul></dialog>'

// Part of chat.js. Only menu/details opens refresh the list. A new read supersedes an old
// one, but never replaces an open picker or races a write (including after Escape).
export const REX_JS = String.raw`
  const rexDialog = document.getElementById('rex-jobs')
  const rexButtons = document.querySelectorAll('[data-rex]')
  const rexList = rexDialog?.querySelector('ul')
  const rexNote = rexDialog?.querySelector('[role=status]')
  let rexRead, rexBusy = false
  const sameThread = (key) => key && key === thread && key === titleButton.dataset.thread
  async function refreshRex() {
    const key = thread
    if (!rexDialog || !sameThread(key) || rexDialog.open || rexBusy) return
    const read = { thread: key }
    rexRead = read
    rexList.replaceChildren()
    rexNote.className = ''
    rexNote.textContent = 'Checking jobs…'
    try {
      const { rexJobs } = await api('/rex?thread=' + encodeURIComponent(key))
      if (read !== rexRead || !sameThread(key)) return
      if (!Array.isArray(rexJobs)) throw new Error()
      for (const b of rexButtons) b.hidden = !rexJobs.length
      rexNote.textContent = rexJobs.length ? '' : 'No jobs available in this thread.'
      for (const item of rexJobs) {
        const row = el('li')
        const name = el('span', '', item.label)
        const meta = [item.computer, item.interactive ? 'Interactive' : 'Log only', item.running ? 'Running' : 'Finished']
        if (rexJobs.some((other) => item !== other && other.computer === item.computer && other.label === item.label)) meta.push(item.job)
        name.append(el('small', '', meta.join(' · ')))
        const open = el('button', '', 'Open')
        open.type = 'button'
        open.setAttribute('aria-label', 'Open ' + item.label + ' in Rex, ' + meta.join(', '))
        open.addEventListener('click', () => void openRex(key, item, open))
        row.append(name, open)
        rexList.append(row)
      }
    } catch (err) {
      if (read !== rexRead || !sameThread(key)) return
      if ([401, 403, 404].includes(err.status)) for (const b of rexButtons) b.hidden = true
      rexNote.className = 'failed'
      rexNote.textContent = err.status ? err.message : 'Couldn’t check the jobs in this thread.'
    }
  }
  async function openRex(key, item, open) {
    if (!sameThread(key) || rexBusy || open.disabled || !rexDialog.open || !rexList.contains(open)) return
    rexBusy = true
    // Leave this choice disabled until the owner reopens the list. A dropped response
    // doesn't tell us whether the computer already opened the job.
    open.disabled = true
    rexList.inert = true
    rexNote.className = ''
    rexNote.textContent = 'Opening on ' + item.computer + '…'
    try {
      const result = await api('/rex', { thread: key, job: item.job })
      if (!sameThread(key)) return
      if (!result.session || result.computer !== item.computer || !result.message) throw new Error()
      rexNote.textContent = result.message
    } catch (err) {
      if (!sameThread(key)) return
      rexNote.className = 'failed'
      rexNote.textContent = err.status ? err.message : 'Couldn’t confirm the result. Check Rex on ' + item.computer + ' before trying again.'
    } finally {
      rexBusy = false
      rexList.inert = false
      if (sameThread(key) && !rexDialog.open) status.append(el('span', '', rexNote.textContent))
    }
  }
  for (const button of rexButtons) button.addEventListener('click', () => {
    if (!sameThread(thread) || rexDialog.open) return
    if (threadMenu.contains(button)) crumb.focus()
    // The details panel can already be open when the page loads.
    if (rexRead?.thread !== thread) void refreshRex()
    rexDialog.showModal()
  })
  rexDialog?.addEventListener('close', () => { rexRead = null })
  rexDialog?.querySelector('button').addEventListener('click', () => rexDialog.close())
`
