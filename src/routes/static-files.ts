// Files held in memory (the icon and the page scripts): one table, one handler. They cost nothing
// to send and aren't limited: every page loads them, and in a room on one address they'd use up
// its page budget.
import type http from 'node:http'
import { APP_PASSWORD_JS, APP_PASSWORD_JS_HREF } from '../agent-password-page.ts'
import { API_KEYS_JS, API_KEYS_JS_HREF } from '../api-keys.ts'
import { CLIENT_ERRORS_JS } from '../client-errors.ts'
import { HOME_JS } from '../home-page.ts'
import { ANNOTATE_JS } from '../annotate-page.ts'
import { DM_JS } from '../dm-page.ts'
import { MEMORY_JS } from '../memory-page.ts'
import { GRADER_EDITOR_JS } from '../grader-editor-js.ts'
import { NOTIFY_JS, SW_JS } from '../notify-page.ts'
import { TILES_JS } from '../tiles-js.ts'
import { APP_ICON, CHAT_JS, DOCS_JS, FAVICON, FORMS_JS, NAV_JS, WELCOME_JS } from '../web.ts'

interface StaticFile {
  type: string
  cache: string
  body: string | Buffer
  headers?: Record<string, string>
}

const JS = 'text/javascript; charset=utf-8'
const DAY = 'public, max-age=86400'

const FILES: Record<string, StaticFile> = {
  '/favicon.svg': { type: 'image/svg+xml', cache: DAY, body: FAVICON, headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } },
  '/icon.png': { type: 'image/png', cache: DAY, body: APP_ICON },
  '/chat.js': { type: JS, cache: DAY, body: CHAT_JS },
  '/errors.js': { type: JS, cache: DAY, body: CLIENT_ERRORS_JS },
  '/forms.js': { type: JS, cache: DAY, body: FORMS_JS },
  '/nav.js': { type: JS, cache: DAY, body: NAV_JS },
  '/welcome.js': { type: JS, cache: DAY, body: WELCOME_JS },
  '/memory.js': { type: JS, cache: DAY, body: MEMORY_JS },
  '/annotate.js': { type: JS, cache: DAY, body: ANNOTATE_JS },
  '/dm.js': { type: JS, cache: DAY, body: DM_JS },
  '/home.js': { type: JS, cache: DAY, body: HOME_JS },
  '/docs.js': { type: JS, cache: DAY, body: DOCS_JS },
  '/tiles.js': { type: JS, cache: DAY, body: TILES_JS },
  '/grader-editor.js': { type: JS, cache: DAY, body: GRADER_EDITOR_JS },
  [API_KEYS_JS_HREF]: { type: JS, cache: 'public, max-age=300', body: API_KEYS_JS },
  [APP_PASSWORD_JS_HREF]: { type: JS, cache: 'public, max-age=300', body: APP_PASSWORD_JS },
  '/notify.js': { type: JS, cache: 'public, max-age=3600', body: NOTIFY_JS },
  '/sw.js': { type: JS, cache: 'no-cache', body: SW_JS, headers: { 'service-worker-allowed': '/' } },
}

/** Answers a GET or HEAD for one of the in-memory files; false when the request isn't for one. */
export function serveStaticFile(url: URL, req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  const file = Object.hasOwn(FILES, url.pathname) ? FILES[url.pathname] : undefined
  if (!file) return false
  res.writeHead(200, { 'content-type': file.type, 'cache-control': file.cache, 'x-content-type-options': 'nosniff', ...file.headers })
  res.end(req.method === 'HEAD' ? undefined : file.body)
  return true
}
