import type http from 'node:http'

/** The header a page's own form submit (forms.js) sends, so a redirect comes back readable. */
export const INPLACE_HEADER = 'x-languid-inplace'
/** Where the redirect went: forms.js reads it and either refreshes the page in place or goes there. */
export const INPLACE_LOCATION = 'x-languid-location'

/**
 * A form posted in place (forms.js, `x-languid-inplace: 1`): a redirect answers 204 with its target in
 * `x-languid-location` instead, because fetch can't read a redirect's target, and a followed one to another
 * site (checkout, a sign-in) fails. Every handler still answers as it always has; only the status changes.
 */
export function answerRedirectsInPlace(req: http.IncomingMessage, res: http.ServerResponse): void {
  if (req.method !== 'POST' || req.headers[INPLACE_HEADER] !== '1') return
  const writeHead = res.writeHead
  const patched = function (this: http.ServerResponse, status: number, ...rest: unknown[]) {
    if (status < 300 || status >= 400 || status === 304) return Reflect.apply(writeHead, this, [status, ...rest])
    const given = rest.find((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x))
    const headers: Record<string, unknown> = {}
    let location = res.getHeader('location')
    for (const [k, v] of Object.entries(given ?? {})) {
      if (k.toLowerCase() === 'location') location = v as string
      else headers[k] = v
    }
    res.removeHeader('location')
    if (typeof location !== 'string' || !location) return Reflect.apply(writeHead, this, [status, ...rest])
    headers[INPLACE_LOCATION] = location
    return Reflect.apply(writeHead, this, [204, headers])
  }
  res.writeHead = patched as typeof res.writeHead
}
