// Languid product analytics for web pages (docs/site/analytics-js.md), served at /static/analytics.js.
// The snippet makes a small `languid` stub that queues calls; this script replaces it and runs them.
//
// Consent: essential events are always sent; usage events ($pageview included) only after
// opt_in_capturing(), or with opt_in_by_default. Until a person opts in, nothing is kept in their
// browser: the anonymous ID lives in memory and is new on each page load.
(function () {
  'use strict'
  var VERSION = '1.0.0'
  var w = window
  var d = document
  var stub = w.languid
  if (stub && stub.__loaded) return

  var cfg = { api_host: '', capture_pageview: true, persistence: 'localStorage', opt_in_by_default: false, debug: false }
  var key = ''
  var queue = []
  var timer = 0
  var mem = { id: '', identified: false, consent: 'pending' }
  var lastPath = ''

  function uuid() {
    if (w.crypto && w.crypto.randomUUID) return w.crypto.randomUUID()
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0
      return (c === 'x' ? r : (r & 3) | 8).toString(16)
    })
  }
  function storeKey() {
    return 'languid_' + key
  }
  function load() {
    if (cfg.persistence !== 'localStorage') return
    try {
      var saved = JSON.parse(w.localStorage.getItem(storeKey()) || 'null')
      if (saved && typeof saved.id === 'string') mem = { id: saved.id, identified: !!saved.identified, consent: saved.consent || 'pending' }
    } catch (e) {
      if (cfg.debug) console.warn('[languid] saved state unreadable', e)
    }
  }
  // Only a person who opted in has anything kept in their browser; an opt-out is kept so it lasts.
  function save() {
    if (cfg.persistence !== 'localStorage') return
    try {
      if (mem.consent === 'granted') w.localStorage.setItem(storeKey(), JSON.stringify(mem))
      else if (mem.consent === 'denied') w.localStorage.setItem(storeKey(), JSON.stringify({ id: '', consent: 'denied' }))
      else w.localStorage.removeItem(storeKey())
    } catch (e) {
      if (cfg.debug) console.warn('[languid] state not saved', e)
    }
  }
  function consented() {
    return mem.consent === 'granted' || (mem.consent === 'pending' && cfg.opt_in_by_default)
  }

  function device() {
    var ua = navigator.userAgent || ''
    var tablet = /iPad|Tablet|Nexus (7|9|10)/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
    var mobile = !tablet && /Mobi|Android|iPhone|iPod/i.test(ua)
    var browser = /Edg\//.test(ua) ? 'edge' : /OPR\/|Opera/.test(ua) ? 'opera' : /Firefox\//.test(ua) ? 'firefox' : /Chrome\/|CriOS/.test(ua) ? 'chrome' : /Safari\//.test(ua) ? 'safari' : 'other'
    var os = /Windows/.test(ua) ? 'windows' : /iPhone|iPad|iPod/.test(ua) || tablet && /Macintosh/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : /CrOS/.test(ua) ? 'chromeos' : /Mac OS X|Macintosh/.test(ua) ? 'macos' : /Linux/.test(ua) ? 'linux' : 'other'
    return { $device_type: tablet ? 'tablet' : mobile ? 'mobile' : 'desktop', $browser: browser, $os: os }
  }

  function send(events, beacon) {
    if (!events.length) return
    var body = JSON.stringify({ api_key: key, batch: events })
    var url = cfg.api_host + '/batch/'
    if (beacon && navigator.sendBeacon) {
      // text/plain sends without a CORS preflight; the service reads it as JSON.
      if (navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }))) return
    }
    fetch(url, { method: 'POST', body: body, headers: { 'Content-Type': 'text/plain' }, keepalive: body.length < 60000, credentials: 'omit' })
      .then(function (r) {
        if (r.ok) return
        return r.json().then(function (j) {
          var list = j && j.rejected ? j.rejected : [j]
          list.forEach(function (x) {
            var e = x && x.error ? x.error : x
            console.warn('[languid] event not saved: ' + (e && e.detail ? e.detail : 'HTTP ' + r.status))
          })
        })
      })
      .catch(function (e) {
        if (cfg.debug) console.warn('[languid] events not sent', e)
      })
  }
  function flush(beacon) {
    clearTimeout(timer)
    timer = 0
    var all = queue.splice(0)
    for (var i = 0; i < all.length; i += 500) send(all.slice(i, i + 500), beacon)
  }

  function capture(event, properties, options) {
    if (!key || typeof event !== 'string') return
    var props = {}
    for (var k in properties || {}) if (Object.prototype.hasOwnProperty.call(properties, k)) props[k] = properties[k]
    // Usage events are sent only with consent; the service checks the flag, and skips them without it.
    if (consented()) props.$consent = true
    else if (mem.consent === 'denied' && event === '$pageview') return
    props.$lib = 'languid-web'
    props.$lib_version = VERSION
    if (!mem.id) mem.id = uuid()
    queue.push({ event: event, distinct_id: mem.id, properties: props, timestamp: new Date().toISOString() })
    if (options && options.send_instantly) return flush(false)
    if (queue.length >= 20) return flush(false)
    if (!timer) timer = setTimeout(function () { flush(false) }, 2000)
  }

  function pageview() {
    var path = location.pathname
    if (path === lastPath) return
    lastPath = path
    if (!consented()) return
    var dev = device()
    capture('$pageview', { $pathname: path, $device_type: dev.$device_type, $browser: dev.$browser, $os: dev.$os })
  }

  function watchHistory() {
    ;['pushState', 'replaceState'].forEach(function (m) {
      var orig = history[m]
      history[m] = function () {
        var r = orig.apply(this, arguments)
        setTimeout(pageview, 0)
        return r
      }
    })
    w.addEventListener('popstate', pageview)
  }

  var api = {
    __loaded: true,
    version: VERSION,
    init: function (projectKey, options) {
      if (key) return
      key = String(projectKey || '')
      options = options || {}
      for (var k in options) if (Object.prototype.hasOwnProperty.call(options, k)) cfg[k] = options[k]
      if (!cfg.api_host) {
        var me = d.querySelector('script[src*="/static/analytics.js"]')
        cfg.api_host = me ? new URL(me.src).origin : location.origin
      }
      cfg.api_host = String(cfg.api_host).replace(/\/+$/, '')
      load()
      d.addEventListener('visibilitychange', function () {
        if (d.visibilityState === 'hidden') flush(true)
      })
      w.addEventListener('pagehide', function () { flush(true) })
      if (cfg.capture_pageview) {
        watchHistory()
        pageview()
      }
      if (typeof cfg.loaded === 'function') cfg.loaded(api)
    },
    capture: capture,
    identify: function (distinctId) {
      if (distinctId === undefined || distinctId === null || distinctId === '') return
      mem.id = String(distinctId)
      mem.identified = true
      save()
    },
    reset: function () {
      mem.id = uuid()
      mem.identified = false
      save()
    },
    get_distinct_id: function () {
      if (!mem.id) mem.id = uuid()
      return mem.id
    },
    opt_in_capturing: function () {
      mem.consent = 'granted'
      if (!mem.id) mem.id = uuid()
      save()
      if (cfg.capture_pageview) {
        lastPath = ''
        pageview()
      }
    },
    opt_out_capturing: function () {
      mem.consent = 'denied'
      queue = queue.filter(function (e) { return !e.properties.$consent })
      save()
    },
    has_opted_in_capturing: function () { return mem.consent === 'granted' },
    has_opted_out_capturing: function () { return mem.consent === 'denied' },
    flush: function () { flush(false) },
  }

  w.languid = api
  // Calls made before this script loaded, in order.
  var pending = stub && stub._q ? stub._q : []
  for (var i = 0; i < pending.length; i++) {
    var call = pending[i]
    if (api[call[0]]) api[call[0]].apply(api, call.slice(1))
  }
})()
