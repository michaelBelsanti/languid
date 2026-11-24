// /settings/notifications: where an owner's agents reach them. Discord (their agents' bots), email
// through comail, and web push in the browsers they turn it on in. Plain forms, plus /notify.js for
// the one thing a form can't do: subscribe this browser to push. Also /sw.js, the service worker that
// shows a push. Web search settings live on Model connections (src/search-settings.ts).

import { esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface NotifyView {
  /** Each bot with its agent's display name (never the handle). */
  discord: { bots: { agent: string; name: string }[]; on: boolean }
  telegram: { linked: { agent: string; name: string }[]; on: boolean }
  email: { configured: boolean; address?: string; verified: boolean; pending: boolean; on: boolean }
  /** `key`: a hash of the device's push endpoint, so this browser can tell whether it's one of them. */
  push: { configured: boolean; publicKey?: string; devices: { id: string; label: string; createdAt: string; key?: string }[]; on: boolean }
  notice?: Notice
}

// Laid out like Billing: a narrow column, a hairline over each section, one control size.
const CSS =
  '<style>' +
  '.ntf{max-width:44rem}' +
  '.app-body>main .ntf h2{margin:var(--s-7) 0 var(--s-3);padding-top:var(--s-3);border-top:var(--hairline) solid var(--fg);font-size:var(--d-sm);line-height:1.3;display:flex;align-items:center;justify-content:space-between;gap:var(--s-3)}' +
  '.ntf .muted{color:var(--muted)}.ntf p{margin:var(--s-2) 0}' +
  '.ntf .notice{border-left:3px solid var(--fg);padding:.25rem .75rem;margin:var(--s-4) 0}.ntf .notice.error{border-color:var(--red);color:var(--red)}' +
  '.ntf .field{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center;margin:var(--s-3) 0 0}.ntf form{margin:0}' +
  '.ntf .field input:not([type=hidden]){flex:1;min-width:12rem;width:auto}' +
  '.app-body>main .ntf :is(button,input:not([type=hidden])){box-sizing:border-box;height:var(--control);padding:0 var(--s-4);font-size:var(--t-sm);line-height:1;border-radius:var(--r-pill);margin:0;vertical-align:middle}' +
  '.app-body>main .ntf input:not([type=hidden]){padding:0 var(--s-3)}' +
  '.ntf button.quiet{background:transparent;color:var(--muted);border:var(--hairline) solid var(--line)}.ntf button.quiet:hover{color:var(--fg);border-color:var(--fg)}' +
  // The switch: its label, then a thin pill whose knob sits right and fills with ink when on.
  '.app-body>main .ntf button.sw{display:inline-flex;align-items:center;gap:var(--s-2);padding:0;background:transparent;border:0;color:var(--fg);font-family:"Libre Franklin",system-ui,sans-serif;font-weight:var(--w-regular);cursor:pointer}.app-body>main .ntf button.sw:hover{background:transparent;color:var(--fg)}' +
  '.ntf .sw .track{position:relative;flex:none;width:2.25rem;height:1.25rem;border-radius:var(--r-pill);border:var(--hairline) solid var(--fg);background:transparent;transition:background .15s}' +
  '.ntf .sw .track::after{content:"";position:absolute;top:50%;left:.2rem;width:.8rem;height:.8rem;margin-top:-.4rem;border-radius:50%;background:var(--fg);transition:left .15s,background .15s}' +
  '.ntf .sw[aria-checked=true] .track{background:var(--fg)}.ntf .sw[aria-checked=true] .track::after{left:calc(100% - 1rem);background:var(--bg)}' +
  '.ntf .sw[aria-checked=false] .lbl{color:var(--muted)}' +
  '.ntf .sw:focus-visible{outline:1.5px solid var(--fg);outline-offset:3px;border-radius:var(--r-pill)}' +
  'ul.devices{margin:var(--s-3) 0 0;padding:0;list-style:none}ul.devices li{display:flex;justify-content:space-between;align-items:center;gap:var(--s-2);padding:var(--s-2) 0;border-top:var(--hairline) solid var(--hair);text-indent:0;font-size:var(--t-sm)}' +
  'ul.devices li::before{content:none}' +
  '[hidden]{display:none!important}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const ACTION = '/settings/notifications'
const form = (action: string, inner: string, cls = '') => `<form method="post" action="${ACTION}"${cls ? ` class="${cls}"` : ''}>${hidden('action', action)}${inner}</form>`

/** A section's switch, in its heading: a one-button form that flips it. */
const toggle = (channel: string, on: boolean) =>
  `<form method="post" action="${ACTION}">${hidden('action', 'toggle')}${hidden('channel', channel)}${hidden('on', on ? 'off' : 'on')}` +
  `<button class="sw" role="switch" aria-checked="${on}"><span class="lbl">Notify me here</span><span class="track" aria-hidden="true"></span></button></form>`

const testButton = (channel: string) => form('test', `${hidden('channel', channel)}<button>Send a test</button>`)

/** Who the direct messages come from: one agent by name, or all of them. */
const from = (names: string[], several: string) => (names.length === 1 ? esc(names[0]) : several)

export function notifyPage(v: NotifyView): Page {
  const d = v.discord
  const discordSection =
    `<h2>Discord${d.bots.length ? toggle('discord', d.on) : ''}</h2>` +
    (d.bots.length
      ? `<p class="muted">Direct messages from ${from(d.bots.map((b) => b.name), 'your agents&#8217; Discord bots')}.</p>${d.on ? `<div class="field">${testButton('discord')}</div>` : ''}`
      : `<p class="muted">Give an agent a Discord bot first, on <a href="/discord">Discord</a>.</p>`)

  const tg = v.telegram
  const telegramSection =
    `<h2>Telegram${tg.linked.length ? toggle('telegram', tg.on) : ''}</h2>` +
    (tg.linked.length
      ? `<p class="muted">Direct messages from ${from(tg.linked.map((b) => b.name), 'your agents')}.</p>${tg.on ? `<div class="field">${testButton('telegram')}</div>` : ''}`
      : `<p class="muted">Link your Telegram account first, on <a href="/telegram">Telegram</a>.</p>`)

  const e = v.email
  let emailBody: string
  if (!e.configured) emailBody = `<p class="muted">Email isn't available here yet.</p>`
  else if (e.verified)
    emailBody =
      `<p>Sending to <b>${esc(e.address ?? '')}</b>.</p>` +
      `<div class="field">${e.on ? testButton('email') : ''}${form('email-remove', '<button class="quiet">Remove</button>')}</div>`
  else if (e.pending)
    emailBody =
      `<p>We sent a code to <b>${esc(e.address ?? '')}</b>. Enter it here.</p>` +
      `<div class="field">${form('email-verify', `<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="123456" aria-label="Code"><button>Verify</button>`, 'field')}</div>` +
      `<div class="field">${form('email-remove', '<button class="quiet">Use another address</button>')}</div>`
  else
    emailBody =
      `<p class="muted">We'll send a code to confirm your address.</p>` +
      form('email-add', `<input type="email" name="email" autocomplete="email" required maxlength="254" placeholder="you@example.com" aria-label="Email address"><button>Send code</button>`, 'field')
  const emailSection = `<h2>Email${e.verified ? toggle('email', e.on) : ''}</h2>${emailBody}`

  const p = v.push
  let pushBody: string
  if (!p.configured) pushBody = `<p class="muted">Browser alerts aren't available here yet.</p>`
  else {
    const keys = Object.fromEntries(p.devices.filter((x) => x.key).map((x) => [x.key, x.id]))
    pushBody =
      `<p class="muted">Alerts on this device, even when Languid is closed.</p>` +
      `<div class="field"><button type="button" id="push-on" data-key="${esc(p.publicKey ?? '')}" data-devices="${esc(JSON.stringify(keys))}">Turn on</button>${p.devices.length && p.on ? testButton('push') : ''}</div>` +
      `<p class="muted" id="push-status" role="status" hidden></p>` +
      (p.devices.length
        ? `<ul class="devices">${p.devices.map((x) => `<li><span>${esc(x.label)} <span class="muted">· added ${esc(x.createdAt.slice(0, 10))}</span></span>${form('push-remove', `${hidden('device', x.id)}<button class="quiet">Remove</button>`)}</li>`).join('')}</ul>`
        : '')
  }
  const pushSection = `<h2>Browser${p.devices.length ? toggle('push', p.on) : ''}</h2>${pushBody}`

  return page(
    200,
    'Notifications · Languid',
    CSS +
      `<div class="ntf"><h1>Notifications</h1>` +
      `<p class="muted">Where your agents reach you when something needs you.</p>` +
      (v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : '') +
      discordSection +
      telegramSection +
      emailSection +
      pushSection +
      `</div><script src="/notify.js" defer></script>`,
    { path: ACTION, app: true, script: true, settings: true },
  )
}

/** Subscribes this browser to push on the page's button. */
export const NOTIFY_JS = `(() => {
  // Web search moved to Model connections; old links to its section land there.
  if (location.hash === '#search' || location.hash === '#search-keys') return location.replace('/settings/models' + location.hash)
  const btn = document.getElementById('push-on')
  const status = document.getElementById('push-status')
  if (!btn) return
  const say = (t) => { status.hidden = false; status.textContent = t }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    btn.disabled = true
    say("This browser can't get notifications. On iPhone, add Languid to your Home Screen first.")
    return
  }
  const key = (s) => {
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
    return Uint8Array.from(b, (c) => c.charCodeAt(0))
  }
  const label = () => {
    const ua = navigator.userAgent
    const browser = /Edg\\//.test(ua) ? 'Edge' : /Firefox\\//.test(ua) ? 'Firefox' : /Chrome\\//.test(ua) ? 'Chrome' : /Safari\\//.test(ua) ? 'Safari' : 'Browser'
    const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
    return os ? browser + ' on ' + os : browser
  }
  const devices = JSON.parse(btn.dataset.devices || '{}')
  const hash = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('')
  // This browser's device, when it's one of the listed ones: then the button turns it off.
  let mine
  ;(async () => {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js')
      const sub = reg && (await reg.pushManager.getSubscription())
      const id = sub && devices[await hash(sub.endpoint)]
      if (id) { mine = { sub, id }; btn.textContent = 'Turn off' }
    } catch {}
  })()
  const turnOff = async () => {
    await mine.sub.unsubscribe().catch(() => {})
    const f = document.createElement('form')
    f.method = 'post'
    f.action = '/settings/notifications'
    for (const [k, v] of [['action', 'push-remove'], ['device', mine.id]]) {
      const i = document.createElement('input')
      i.type = 'hidden'; i.name = k; i.value = v
      f.appendChild(i)
    }
    document.body.appendChild(f)
    f.submit()
  }
  btn.addEventListener('click', async () => {
    btn.disabled = true
    if (mine) return turnOff()
    try {
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings, then try again.')
      const reg = await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
      let sub = await reg.pushManager.getSubscription()
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(btn.dataset.key) })
      const r = await fetch('/settings/notifications/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), label: label() }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.message || "Couldn't turn it on.")
      location.href = '/settings/notifications?done=' + encodeURIComponent(j.notice)
    } catch (e) {
      say(e.message || String(e))
      btn.disabled = false
    }
  })
})()
`

/** The service worker: a push carries nothing, so it asks the service what to show. */
export const SW_JS = `const SEEN = 'languid-notify-seen'
async function lastSeen() {
  try { const r = await (await caches.open(SEEN)).match('/seen'); return r ? Number(await r.text()) || 0 : 0 } catch { return 0 }
}
async function setSeen(t) {
  try { await (await caches.open(SEEN)).put('/seen', new Response(String(t))) } catch {}
}
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    const since = await lastSeen()
    let items = []
    try {
      const r = await fetch('/notifications/pending?since=' + since, { credentials: 'same-origin', cache: 'no-store' })
      if (r.ok) items = (await r.json()).notifications || []
    } catch {}
    if (!items.length) {
      if (since === 0 || Date.now() - since > 60000) await self.registration.showNotification('Languid', { body: 'One of your agents sent you a notification. Sign in to read it.', tag: 'languid', data: { url: '/' } })
      return
    }
    for (const n of items) await self.registration.showNotification(n.title ? n.from + ': ' + n.title : n.from, { body: n.text, tag: n.id, data: { url: n.url } })
    await setSeen(Math.max(...items.map((n) => n.at)))
  })())
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || '/'
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const c of all) if (c.url === url && 'focus' in c) return c.focus()
    return self.clients.openWindow(url)
  })())
})
`
