// /settings/notifications: where an owner's agents reach them. Discord (their agents' bots), email
// through comail, and web push in the browsers they turn it on in. Plain forms, plus /notify.js for
// the one thing a form can't do: subscribe this browser to push. Also /sw.js, the service worker that
// shows a push, and the web search provider choice, which sits on the same settings page.

import { esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface NotifyView {
  discord: { bots: { agent: string; name: string }[]; on: boolean }
  email: { configured: boolean; address?: string; verified: boolean; pending: boolean; on: boolean }
  push: { configured: boolean; publicKey?: string; devices: { id: string; label: string; createdAt: string }[]; on: boolean }
  search: {
    providers: { id: string; name: string; blurb: string; priceUsd: number }[]
    selected?: string
    /** Every provider, and whether this service has its key. */
    all: { id: string; name: string; hosted: boolean }[]
    /** The owner's own keys, by provider. */
    own: Partial<Record<string, { hint: string; addedAt: string }>>
  }
  notice?: Notice
}

const CSS =
  '<style>' +
  '.card{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.card h2{margin:0 0 .4rem;font-size:1rem;display:flex;justify-content:space-between;align-items:center;gap:1rem}' +
  '.card p{margin:.4rem 0}' +
  '.muted{color:var(--muted)}' +
  '.field{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.5rem 0}' +
  '.field input[type=email],.field input[type=password],.field select,.field input[inputmode=numeric]{flex:1;min-width:12rem;width:auto}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  'button.danger:hover{background:#dc2626;color:#fff}' +
  '.toggle{display:inline-flex;gap:.4rem;align-items:center;font-size:.88rem;font-weight:400;cursor:pointer}' +
  '.toggle input{width:auto;margin:0;accent-color:var(--green)}' +
  '.notice{border-left:3px solid var(--green);padding:.25rem .75rem;margin:1rem 0}' +
  '.notice.error{border-color:#dc2626}' +
  'ul.devices{margin:.5rem 0;padding:0}ul.devices li{display:flex;justify-content:space-between;align-items:center;gap:.5rem;padding:.35rem 0;border-bottom:1px solid var(--line);text-indent:0}' +
  'ul.devices li::before{content:none}' +
  '.choice{display:flex;gap:.6rem;align-items:flex-start;margin:.5rem 0;cursor:pointer;font-weight:400}' +
  '.choice input{flex:none;width:auto;margin:.3rem 0 0;accent-color:var(--green)}' +
  '.choice small{display:block;color:var(--muted)}' +
  '[hidden]{display:none!important}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const ACTION = '/settings/notifications'
const form = (action: string, inner: string, cls = 'field') => `<form method="post" action="${ACTION}" class="${cls}">${hidden('action', action)}${inner}</form>`

/** The on/off switch in a card's heading: a one-checkbox form that saves on its own button. */
const toggle = (channel: string, on: boolean) =>
  `<form method="post" action="${ACTION}" class="toggle">${hidden('action', 'toggle')}${hidden('channel', channel)}${hidden('on', on ? 'off' : 'on')}` +
  `<button class="small" aria-pressed="${on}">${on ? 'On' : 'Off'}</button></form>`

const test = (channel: string) => form('test', `${hidden('channel', channel)}<button class="small">Send a test</button>`, 'field')

export function notifyPage(v: NotifyView): Page {
  const d = v.discord
  const discordCard =
    `<section class="card"><h2>Discord${d.bots.length ? toggle('discord', d.on) : ''}</h2>` +
    (d.bots.length
      ? `<p class="muted">Your agent's Discord bot sends you a direct message: ${d.bots.map((b) => `${esc(b.name)} for ${esc(b.agent)}`).join(', ')}.</p>${d.on ? test('discord') : ''}`
      : `<p class="muted">Give your agent a Discord bot first, on <a href="/discord">Discord</a>.</p>`) +
    `</section>`

  const e = v.email
  let emailBody: string
  if (!e.configured) emailBody = `<p class="muted">Email isn't available on this service yet.</p>`
  else if (e.verified)
    emailBody =
      `<p>Sending to <b>${esc(e.address ?? '')}</b>.</p>` +
      `<div class="field">${e.on ? test('email').replace('class="field"', 'style="display:inline"') : ''}` +
      form('email-remove', '<button class="small danger">Remove</button>', '').replace('class=""', 'style="display:inline"') +
      `</div>`
  else if (e.pending)
    emailBody =
      `<p>We sent a code to <b>${esc(e.address ?? '')}</b>. Enter it here.</p>` +
      form('email-verify', `<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-label="Code"><button class="small">Verify</button>`) +
      form('email-remove', '<button class="small">Use another address</button>')
  else
    emailBody =
      `<p class="muted">Add your address and we'll send a code to confirm it.</p>` +
      form('email-add', `<input type="email" name="email" autocomplete="email" required maxlength="254" aria-label="Email address"><button class="small">Send code</button>`)
  const emailCard = `<section class="card"><h2>Email${e.verified ? toggle('email', e.on) : ''}</h2>${emailBody}</section>`

  const p = v.push
  let pushBody: string
  if (!p.configured) pushBody = `<p class="muted">Browser notifications aren't available on this service yet.</p>`
  else
    pushBody =
      `<p class="muted">Notifications show up on this computer or phone, even with Languid closed. The text never passes through the push service.</p>` +
      (p.devices.length
        ? `<ul class="devices">${p.devices.map((x) => `<li><span>${esc(x.label)} <span class="muted">· added ${esc(x.createdAt.slice(0, 10))}</span></span>${form('push-remove', `${hidden('device', x.id)}<button class="small danger">Remove</button>`, '')}</li>`).join('')}</ul>`
        : '') +
      `<div class="field"><button type="button" class="small" id="push-on" data-key="${esc(p.publicKey ?? '')}">Turn on in this browser</button>${p.devices.length && p.on ? test('push').replace('class="field"', 'style="display:inline"') : ''}</div>` +
      `<p class="muted" id="push-status" role="status" hidden></p>`
  const pushCard = `<section class="card"><h2>Browser${p.devices.length ? toggle('push', p.on) : ''}</h2>${pushBody}</section>`

  const s = v.search
  const price = (x: { id: string; priceUsd: number }) =>
    s.own[x.id] ? 'your key' : `$${(x.priceUsd * 1000).toFixed(2)} per 1,000 searches`
  const ownList = s.all.filter((x) => s.own[x.id])
  const addable = s.all.filter((x) => !s.own[x.id])
  const inline = (html: string) => html.replace('class=""', 'style="display:inline"')
  const keysBody =
    `<h3 id="search-keys">Your own keys</h3>` +
    `<p class="muted">Searches on your own key cost no Languid credit, and apps you sign in to can search with it too.</p>` +
    (ownList.length
      ? `<ul class="devices">${ownList
          .map(
            (x) =>
              `<li><span>${esc(x.name)} <span class="muted">· ends ${esc(s.own[x.id]!.hint)} · added ${esc(s.own[x.id]!.addedAt.slice(0, 10))}</span></span><span>` +
              inline(form('search-key-test', `${hidden('provider', x.id)}<button class="small">Test</button>`, '')) +
              ' ' +
              inline(form('search-key-remove', `${hidden('provider', x.id)}<button class="small danger">Remove</button>`, '')) +
              `</span></li>`,
          )
          .join('')}</ul>`
      : '') +
    (addable.length
      ? form(
          'search-key-add',
          `<select name="provider" aria-label="Search service">${addable.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>` +
            `<input type="password" name="key" autocomplete="off" required maxlength="500" aria-label="API key" placeholder="API key"><button class="small">Add key</button>`,
        )
      : '')
  const searchCard =
    `<section class="card" id="search"><h2>Web search</h2>` +
    (s.providers.length
      ? form(
          'search-provider',
          `<div>${s.providers
            .map(
              (x) =>
                `<label class="choice"><input type="radio" name="provider" value="${esc(x.id)}"${x.id === s.selected ? ' checked' : ''}><span>${esc(x.name)} <span class="muted">· ${price(x)}</span><small>${esc(x.blurb)}</small></span></label>`,
            )
            .join('')}<p><button class="small">Save</button></p></div>`,
          '',
        ) + `<p class="muted">Your agents search with this. Searches on Languid's key are paid from your Languid credit.</p>`
      : `<p class="muted">Add a key below to turn on web search.</p>`) +
    keysBody +
    `</section>`

  return page(
    200,
    'Notifications · Languid',
    CSS +
      `<h1>Notifications</h1>` +
      `<p class="muted">Your agents can notify you from a chat or a Machine. Pick where those reach you.</p>` +
      (v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : '') +
      discordCard +
      emailCard +
      pushCard +
      searchCard +
      `<script src="/notify.js" defer></script>`,
    { path: ACTION, app: true, script: true },
  )
}

/** Subscribes this browser to push on the page's button. */
export const NOTIFY_JS = `(() => {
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
  btn.addEventListener('click', async () => {
    btn.disabled = true
    try {
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings, then try again.')
      const reg = await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
      let sub = await reg.pushManager.getSubscription()
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(btn.dataset.key) })
      const r = await fetch('/settings/notifications/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), label: label() }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.message || 'Could not turn it on.')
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
    for (const n of items) await self.registration.showNotification(n.from + ': ' + n.title, { body: n.text, tag: n.id, data: { url: n.url } })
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
