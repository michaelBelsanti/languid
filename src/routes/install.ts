// What a computer or the CLI fetches to install Languid: /install (/install.sh, /install.ps1), with
// this service's address filled in, /client-release.json, the release the install pins, and
// /android/languid.apk, the signed Android app (`just android-release --publish` puts it on the host's volume),
// and the desktop app's downloads (src/desktop-release.ts; `just desktop-release --publish`).
import fs from 'node:fs'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { publishedClientRelease } from '../client-release.ts'
import { desktopDir, desktopRelease, isDesktopFile, isDesktopPlatform, readDesktopBuild } from '../desktop-release.ts'
import { installScript } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'
import { getEnv } from '../config.ts'

const INSTALL_PATHS = new Set(['/install', '/install.sh', '/install.ps1'])
export const ANDROID_APK_PATH = '/android/languid.apk'

/** Where the published APK lives: LANGUID_HOME/downloads/languid.apk. */
export function androidApkFile(home = getEnv('LANGUID_HOME') ?? path.join(os.homedir(), '.languid')): string {
  return path.join(home, 'downloads', 'languid.apk')
}

export function installRoutes(ctx: PageCtx, deps: { computersOrigin: () => string }): Route[] {
  const { limit, tooMany, sendJson } = ctx
  const getOrHead = (req: http.IncomingMessage) => req.method === 'GET' || req.method === 'HEAD'
  /** Under the page limit; otherwise answered here with a 429 (false). */
  const allowed = (res: http.ServerResponse, ip: string) => {
    const retry = limit('pages', ip)
    if (retry) {
      tooMany(res, retry)
      return false
    }
    return true
  }
  const write = (req: http.IncomingMessage, res: http.ServerResponse, type: string, cache: string, body: string) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff' })
    res.end(req.method === 'HEAD' ? undefined : body)
  }
  /** Streams a published file, or answers 404 when it isn't there. */
  const sendFile = async (req: http.IncomingMessage, res: http.ServerResponse, file: string, type: string, name: string, missing: string) => {
    let size: number
    try {
      size = (await fs.promises.stat(file)).size
    } catch {
      return sendJson(res, 404, { error: 'NotFound', message: missing })
    }
    res.writeHead(200, {
      'content-type': type,
      'content-length': String(size),
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    })
    if (req.method === 'HEAD') return void res.end()
    try {
      await pipeline(fs.createReadStream(file), res)
    } catch (e) {
      // The download was cut off, or the file was swapped mid-read: drop the connection.
      if (!res.destroyed) res.destroy(e instanceof Error ? e : undefined)
    }
  }
  return [
    {
      match: (url, req) => url.pathname === '/desktop/release.json' && getOrHead(req),
      handle: (url, req, res, ip) => {
        if (!allowed(res, ip)) return
        const body = desktopRelease({ platform: url.searchParams.get('platform'), version: url.searchParams.get('version') })
        return write(req, res, 'application/json; charset=utf-8', 'no-cache', JSON.stringify(body))
      },
    },
    {
      // A stable link to the current build: /desktop/download/windows, /macos or /linux.
      match: (url, req) => url.pathname.startsWith('/desktop/download/') && getOrHead(req),
      handle: (url, _req, res, ip) => {
        if (!allowed(res, ip)) return
        const platform = url.pathname.slice('/desktop/download/'.length)
        const build = isDesktopPlatform(platform) ? readDesktopBuild(platform) : null
        if (!build) return sendJson(res, 404, { error: 'NotFound', message: 'no desktop build has been published for this platform' })
        res.writeHead(302, { location: build.url, 'cache-control': 'no-cache' })
        res.end()
      },
    },
    {
      match: (url, req) => url.pathname.startsWith('/desktop/files/') && getOrHead(req),
      handle: async (url, req, res, ip) => {
        if (!allowed(res, ip)) return
        const name = url.pathname.slice('/desktop/files/'.length)
        if (!isDesktopFile(name)) return sendJson(res, 404, { error: 'NotFound', message: 'no such desktop build' })
        const type = name.endsWith('.zip') ? 'application/zip' : 'application/gzip'
        return sendFile(req, res, path.join(desktopDir(), name), type, name, 'no such desktop build')
      },
    },
    {
      match: (url, req) => url.pathname === ANDROID_APK_PATH && getOrHead(req),
      handle: async (_url, req, res, ip) => {
        if (!allowed(res, ip)) return
        return sendFile(req, res, androidApkFile(), 'application/vnd.android.package-archive', 'languid.apk', 'no Android app has been published')
      },
    },
    {
      match: (url, req) => url.pathname === '/client-release.json' && getOrHead(req),
      handle: (_url, req, res, ip) => {
        if (!allowed(res, ip)) return
        const release = publishedClientRelease()
        if (!release) return sendJson(res, 503, { error: 'ReleaseUnavailable', message: 'no client release has been published' })
        return write(req, res, 'application/json; charset=utf-8', 'public, max-age=300', JSON.stringify(release))
      },
    },
    {
      match: (url, req) => INSTALL_PATHS.has(url.pathname) && getOrHead(req),
      handle: (url, req, res, ip) => {
        if (!allowed(res, ip)) return
        const script = installScript(deps.computersOrigin(), url.pathname === '/install.ps1' ? 'ps1' : 'sh')
        if (!script) return sendJson(res, 404, { error: 'NotFound', message: 'this service has no install script' })
        return write(req, res, 'text/plain; charset=utf-8', 'no-cache', script)
      },
    },
  ]
}
