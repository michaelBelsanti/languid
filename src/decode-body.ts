// A fetched body's bytes to text, in the encoding the page says it uses (web_fetch, src/web-search.ts).
//
// The order follows the WHATWG encoding sniffing algorithm, simplified: a byte order mark; the Content-Type
// header's charset; for HTML, a <meta charset> or <meta http-equiv="Content-Type" content="...; charset=...">
// in the first 4 KB; for XML (and XHTML), the <?xml encoding="..."?> declaration; then the bytes themselves:
// valid UTF-8 reads as UTF-8, anything else as windows-1252 (what browsers do with an unlabelled Latin-1
// file, such as Project Gutenberg's "-8.txt" editions). A label TextDecoder doesn't know is skipped.

/** How far into a page to look for a <meta> or XML declaration naming its encoding. */
const PRESCAN_BYTES = 4096

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml'])
const isXml = (type: string) => type === 'application/xml' || type === 'text/xml' || type.endsWith('+xml')

/** A TextDecoder for `label`, or undefined when the label names no encoding Node knows. */
function decoderFor(label: string | undefined): TextDecoder | undefined {
  if (!label) return undefined
  try {
    return new TextDecoder(label.trim().toLowerCase())
  } catch {
    return undefined
  }
}

/** The encoding a byte order mark names, and its length. */
function bomOf(b: Uint8Array): { label: string; skip: number } | undefined {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { label: 'utf-8', skip: 3 }
  if (b[0] === 0xfe && b[1] === 0xff) return { label: 'utf-16be', skip: 2 }
  if (b[0] === 0xff && b[1] === 0xfe) return { label: 'utf-16le', skip: 2 }
  return undefined
}

/** The charset a Content-Type value names. */
export const headerCharset = (contentType: string) => /;\s*charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType)?.[1]

/** The charset an HTML head names in a <meta charset> or http-equiv Content-Type, in `head` read as latin1. */
export function metaCharset(head: string): string | undefined {
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0]
    const direct = /\scharset\s*=\s*["']?\s*([^"'\s/>;]+)/i.exec(tag)?.[1]
    if (direct) return direct
    if (/http-equiv\s*=\s*["']?\s*content-type/i.test(tag)) {
      const content = /\scontent\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
      const named = /charset\s*=\s*["']?\s*([^"';\s]+)/i.exec(content?.[2] ?? content?.[3] ?? content?.[4] ?? '')?.[1]
      if (named) return named
    }
  }
  return undefined
}

/** The encoding an XML declaration names. */
export const xmlCharset = (head: string) => /^\s*<\?xml\b[^>]*?\sencoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1]

/** Whether `b` is valid UTF-8, an incomplete sequence at the very end allowed (a body cut at the size limit). */
function isUtf8(b: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: true })
    return true
  } catch {
    return false
  }
}

/**
 * `bytes` as text, and the encoding it was read in. `contentType` is the response's Content-Type header, as sent
 * (empty when there was none).
 */
export function decodeBody(bytes: Uint8Array, contentType = ''): { text: string; encoding: string } {
  const type = contentType.split(';')[0].trim().toLowerCase()
  const read = (d: TextDecoder, skip = 0) => ({ text: d.decode(skip ? bytes.subarray(skip) : bytes), encoding: d.encoding })

  const bom = bomOf(bytes)
  if (bom) return read(new TextDecoder(bom.label), bom.skip)

  const fromHeader = decoderFor(headerCharset(contentType))
  if (fromHeader) return read(fromHeader)

  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, PRESCAN_BYTES)).toString('latin1')
  const html = HTML_TYPES.has(type) || (!type && /<(!doctype\s+html|html|head|meta)[\s>]/i.test(head))
  if (html) {
    let fromMeta = decoderFor(metaCharset(head))
    // A page's own bytes can't name UTF-16 in ASCII; the HTML spec reads such a meta as UTF-8.
    if (fromMeta?.encoding.startsWith('utf-16')) fromMeta = new TextDecoder('utf-8')
    if (fromMeta) return read(fromMeta)
  }
  if (html || isXml(type) || !type) {
    const fromXml = decoderFor(xmlCharset(head))
    if (fromXml && !fromXml.encoding.startsWith('utf-16')) return read(fromXml)
  }

  return read(new TextDecoder(isUtf8(bytes) ? 'utf-8' : 'windows-1252'))
}
