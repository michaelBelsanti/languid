// /settings/notifications: where an owner's agents reach them. Discord (their agents' bots), email
// through comail, and web push in the browsers they turn it on in. Plain forms, plus /notify.js for
// the one thing a form can't do: subscribe this browser to push. Also /sw.js, the service worker that
// shows a push. Web search settings live on Model connections (src/search-settings.ts).

import { esc, toast, page, type Page } from './web.ts'
import { KIT_CSS, kv, notice, section, tag } from './ui-kit.ts'
import { shortWhen } from './activity-page.ts'

type Notice = { text: string; error?: boolean }

export interface NotifyView {
  /** Each bot with its agent's display name (never the handle). */
  discord: { bots: { agent: string; name: string }[]; on: boolean }
  telegram: { linked: { agent: string; name: string }[]; on: boolean }
  /** The owner's agents in a Colibri Space, each with its Colibri settings page. */
  colibri?: { name: string; href: string }[]
  /** The owner's account email (src/account-email.ts), which agents' email notifications also use. `linkSent`: sign-up sent a confirm link. */
  email: { configured: boolean; address?: string; verified: boolean; pending: boolean; on: boolean; linkSent?: boolean; /** A new address waiting on its code or link; `address` stays in use until then. */ newAddress?: string }
  /** `key`: a hash of the device's push endpoint, so this browser can tell whether it's one of them. */
  push: { configured: boolean; publicKey?: string; devices: { id: string; label: string; createdAt: string; key?: string }[]; on: boolean }
  /** The viewer's time zone, for when each browser was added. */
  zone?: string
  notice?: Notice
  /** Why the last Send code or Change didn't go through, shown under the address field instead of as a notice. */
  emailError?: string
}

// Built on the page kit (src/ui-kit.ts): one row per channel with its switch, and the browsers as a list.
const CSS =
  '<style>' +
  '.ntf-row{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2) var(--s-3)}.ntf-row form{margin:0}' +
  '.k-kv dd .ntf-row input:not([type=hidden]){flex:1 1 12rem;min-width:0;max-width:20rem}' +
  '.k-row .k-tag{flex:none}.k-row form{margin:0;flex:none}' +
  '[hidden]{display:none!important}' +
  '.app-body>main .k-sw:disabled{cursor:default;opacity:.45}' +
  '.ntf-err{flex-basis:100%;margin:0;font-size:var(--t-sm);color:var(--red)}.ntf-row input[aria-invalid=true]{border-color:var(--red)}' +
  '.ntf-add{color:var(--fg);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em;cursor:pointer;font-size:var(--t-sm)}.ntf-add:hover{text-decoration-color:currentColor}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const ACTION = '/settings/notifications'
const form = (action: string, inner: string, cls = '') => `<form method="post" action="${ACTION}"${cls ? ` class="${cls}"` : ''}>${hidden('action', action)}${inner}</form>`

/** A channel's switch: a one-button form that flips it. */
const toggle = (channel: string, label: string, on: boolean) =>
  `<form method="post" action="${ACTION}">${hidden('action', 'toggle')}${hidden('channel', channel)}${hidden('on', on ? 'off' : 'on')}` +
  `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="Notify me on ${esc(label)}"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`

/** A channel that isn't set up yet: its switch, off and unavailable. */
const offSwitch = (label: string) => `<button class="k-sw" role="switch" aria-checked="false" aria-label="Notify me on ${esc(label)}" disabled><span class="lbl">Off</span><span class="track" aria-hidden="true"></span></button>`

const testButton = (channel: string) => form('test', `${hidden('channel', channel)}<button class="small">Send a test</button>`)
const note = (html: string) => `<span class="k-note">${html}</span>`
const row = (html: string) => `<div class="ntf-row">${html}</div>`

/** Who the direct messages come from: one agent by name, or all of them. */
const from = (names: string[], several: string) => (names.length === 1 ? esc(names[0]) : several)

export function notifyPage(v: NotifyView): Page {
  const d = v.discord
  const discord = d.bots.length
    ? row(toggle('discord', 'Discord', d.on) + note(`Direct messages from ${from(d.bots.map((b) => b.name), 'your agents’ bots')}`) + (d.on ? testButton('discord') : ''))
    : row(offSwitch('Discord') + '<a class="ntf-add" href="/settings/apps/discord">Add a bot</a>')

  const tg = v.telegram
  const telegram = tg.linked.length
    ? row(toggle('telegram', 'Telegram', tg.on) + note(`Direct messages from ${from(tg.linked.map((b) => b.name), 'your agents')}`) + (tg.on ? testButton('telegram') : ''))
    : row(offSwitch('Telegram') + '<a class="ntf-add" href="/settings/apps/telegram">Link Telegram</a>')

  const e = v.email
  const err = v.emailError ?? ''
  /** The address field (Send code or Change), with the last send's error under it. */
  let errShown = false
  const addressForm = (placeholder: string, label: string, button: string) => {
    errShown = !!err
    return form(
      'email-add',
      `<input type="email" id="ntf-email" name="email" autocomplete="email" required maxlength="254" placeholder="${placeholder}" aria-label="${label}"${err ? ' aria-invalid="true" aria-describedby="ntf-email-err"' : ''}><button class="small">${button}</button>` +
        (err ? `<p class="ntf-err" id="ntf-email-err" role="alert">${esc(err)}</p>` : ''),
      'ntf-row',
    )
  }
  let account: string
  if (!e.configured) account = ''
  else if (e.verified && e.newAddress && e.pending)
    account =
      row(`<span>${esc(e.address ?? '')}</span>` + form('email-remove', '<button class="k-quiet">Remove</button>')) +
      form('email-verify', `<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="123456" aria-label="Code"><button class="small">Verify</button>`, 'ntf-row') +
      note(`Enter the code we sent to ${esc(e.newAddress)}. Until then, Languid keeps using ${esc(e.address ?? '')}.`) +
      form('email-cancel', `<button class="k-quiet">Keep ${esc(e.address ?? '')}</button>`)
  else if (e.verified)
    account =
      row(`<span>${esc(e.address ?? '')}</span>` + form('email-remove', '<button class="k-quiet">Remove</button>')) +
      addressForm('new@example.com', 'New email address', 'Change')
  else if (e.pending)
    account =
      form('email-verify', `<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required placeholder="123456" aria-label="Code"><button class="small">Verify</button>`, 'ntf-row') +
      note(`Enter the code we sent to ${esc(e.address ?? '')}.`) +
      form('email-remove', '<button class="k-quiet">Use another address</button>')
  else if (e.linkSent)
    account =
      note(`Open the link we sent to ${esc(e.address ?? '')} to confirm it.`) +
      row(form('email-add', `${hidden('email', e.address ?? '')}<button class="small">Send a code instead</button>`) + form('email-remove', '<button class="k-quiet">Use another address</button>'))
  else
    account =
      addressForm('you@example.com', 'Email address', 'Send code')
  // No confirmed address yet: the switch shows, off and unavailable, until there is one, with a link to the address field.
  const email = e.verified
    ? row(toggle('email', 'email', e.on) + note(esc(e.address ?? '')) + (e.on ? testButton('email') : ''))
    : row(
        offSwitch('email') +
          (e.pending || e.linkSent ? tag('Not confirmed') : '<label class="ntf-add" for="ntf-email">Add email</label>'),
      )

  // Colibri: where each agent in a Colibri Space posts, on its own settings page.
  // One agent's link, or a count: never a button for every agent (each agent's Apps → Colibri has its channels).
  const colibri = !v.colibri?.length ? note('Not in a Space') : v.colibri.length === 1 ? row(`<a class="k-btn" href="${esc(v.colibri[0].href)}">${esc(v.colibri[0].name)}</a>`) : note(`${v.colibri.length} agents in a Space`)

  const p = v.push
  let browser: string
  if (!p.configured) browser = note('Not available here yet.')
  else {
    const keys = Object.fromEntries(p.devices.filter((x) => x.key).map((x) => [x.key, x.id]))
    browser =
      row(
        (p.devices.length ? toggle('push', 'this browser', p.on) : '') +
          `<button type="button" class="small" id="push-on" data-key="${esc(p.publicKey ?? '')}" data-devices="${esc(JSON.stringify(keys))}">Turn on here</button>` +
          (p.devices.length && p.on ? testButton('push') : ''),
      ) + `<span class="k-note" id="push-status" role="status" hidden></span>`
  }

  // Channels this server can't offer aren't listed.
  const channels = kv([
    ['Discord', discord],
    ['Telegram', telegram],
    ['Colibri', colibri],
    ...(e.configured ? [['Email', email] as [string, string]] : []),
    ...(p.configured ? [['Browser', browser] as [string, string]] : []),
  ])

  const zone = v.zone ?? 'UTC'
  const devices =
    p.configured && p.devices.length
      ? section(
          'Browsers',
          `<ul class="k-list">${p.devices
            .map(
              (x) =>
                `<li><div class="k-row"><span class="k-main"><span class="k-title">${esc(x.label)}</span><span class="k-sub">Added ${esc(shortWhen(x.createdAt, zone))}</span></span>` +
                form('push-remove', `${hidden('device', x.id)}<button class="k-quiet">Remove</button>`) +
                `</div></li>`,
            )
            .join('')}</ul>`,
        )
      : ''

  return page(
    200,
    'Notifications · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Notifications</h1></div></div>` +
      toast(v.notice) + notice(err && !errShown ? { text: err, error: true } : undefined) +
      (e.configured ? section('Account email', account) : '') +
      section('Channels', channels) +
      devices +
      `<script src="/notify.js" defer data-rerun></script>`,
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
      if (id) { mine = { sub, id }; btn.textContent = 'Turn off here' }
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
    // requestSubmit fires submit, so forms.js sends it in place.
    if (f.requestSubmit) f.requestSubmit()
    else f.submit()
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
      const to = '/settings/notifications?done=' + encodeURIComponent(j.notice)
      if (window.languidRefresh) window.languidRefresh(to)
      else location.href = to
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
    // A notice about a thread the owner has open and focused is already in front of them.
    const open = await self.clients.matchAll({ type: 'window' }).catch(() => [])
    const showing = (url) => {
      try {
        const u = new URL(url)
        return open.some((c) => {
          if (!c.focused || c.visibilityState !== 'visible') return false
          const w = new URL(c.url)
          return w.origin === u.origin && w.pathname === u.pathname && u.searchParams.get('thread') !== null && w.searchParams.get('thread') === u.searchParams.get('thread')
        })
      } catch { return false }
    }
    for (const n of items) if (!showing(n.url)) await self.registration.showNotification(n.title ? n.from + ': ' + n.title : n.from, { body: n.text, tag: n.id, data: { url: n.url } })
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
