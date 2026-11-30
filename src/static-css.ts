// The shared stylesheet as a file (STYLE_HREF in src/web.ts): /static/app.<hash>.css, cached for good at its
// own address and compressed once, off the event loop, the first time it's asked for. Fly's proxy compresses
// too, but a self-hosted service has nothing in front of it.

import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { STYLE_CSS, STYLE_HREF } from './web.ts'

export const STYLE_PATH = /^\/static\/app\.[0-9a-f]{10}\.css$/

const brotli = promisify(zlib.brotliCompress)
const gzip = promisify(zlib.gzip)
let packed: Promise<{ raw: Buffer; br: Buffer; gzip: Buffer }> | undefined
const pack = () =>
  (packed ??= (async () => {
    const raw = Buffer.from(STYLE_CSS)
    const [br, gz] = await Promise.all([
      brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
      gzip(raw, { level: 9 }),
    ])
    return { raw, br, gzip: gz }
  })())

/**
 * The response for a stylesheet address. The current one is immutable. An older hash (a page from before a
 * deploy, still open) gets today's sheet, unstyled being worse than restyled, but isn't cached under that address.
 */
export async function styleResponse(pathname: string, acceptEncoding: string | string[] | undefined): Promise<{ headers: Record<string, string | number>; body: Buffer }> {
  const p = await pack()
  const accepts = String(acceptEncoding ?? '')
  const [encoding, body] = /\bbr\b/.test(accepts) ? ['br', p.br] : /\bgzip\b/.test(accepts) ? ['gzip', p.gzip] : [undefined, p.raw]
  return {
    headers: {
      'content-type': 'text/css; charset=utf-8',
      'cache-control': pathname === STYLE_HREF ? 'public, max-age=31536000, immutable' : 'no-cache',
      vary: 'accept-encoding',
      'x-content-type-options': 'nosniff',
      'content-length': body.length,
      ...(encoding ? { 'content-encoding': encoding } : {}),
    },
    body,
  }
}
