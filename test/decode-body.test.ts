// A fetched body's bytes to text (src/decode-body.ts): BOM, header, <meta>, XML declaration, then sniffing.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeBody, metaCharset } from '../src/decode-body.ts'
import { webFetch } from '../src/web-search.ts'

// "Angéline" in ISO-8859-1, and 羅生門 in Shift_JIS.
const ANGELINE_LATIN1 = Buffer.from([0x41, 0x6e, 0x67, 0xe9, 0x6c, 0x69, 0x6e, 0x65])
const RASHOMON_SJIS = Buffer.from([0x97, 0x85, 0x90, 0xb6, 0x96, 0xe5])
const ascii = (s: string) => Buffer.from(s, 'latin1')

test('latin1 text/plain without a charset reads as windows-1252', () => {
  const r = decodeBody(Buffer.concat([ascii('Title: '), ANGELINE_LATIN1, ascii(' de Montbrun\n')]), 'text/plain')
  assert.equal(r.text, 'Title: Angéline de Montbrun\n')
  assert.equal(r.encoding, 'windows-1252')
})

test("the header's charset wins", () => {
  assert.equal(decodeBody(ANGELINE_LATIN1, 'text/plain; charset=ISO-8859-1').text, 'Angéline')
  assert.equal(decodeBody(ANGELINE_LATIN1, 'text/plain;charset="iso-8859-1"').text, 'Angéline')
  // Per the HTML spec the header beats a <meta>, even one that disagrees.
  const page = Buffer.concat([ascii('<meta charset="shift_jis"><title>'), Buffer.from('羅生門'), ascii('</title>')])
  assert.equal(decodeBody(page, 'text/html; charset=utf-8').encoding, 'utf-8')
  // A label Node doesn't know falls through to the next hint, then the sniff.
  assert.equal(decodeBody(ANGELINE_LATIN1, 'text/plain; charset=x-no-such-thing').text, 'Angéline')
})

test('Shift_JIS HTML that names its encoding only in <meta http-equiv>', () => {
  for (const content of ['text/html; charset=Shift_JIS', 'text/html;charset=Shift_JIS', "text/html; charset='shift_jis'"]) {
    const body = Buffer.concat([ascii(`<html><head><meta http-equiv="Content-Type" content="${content}"><title>`), RASHOMON_SJIS, ascii('</title></head></html>')])
    const r = decodeBody(body, 'text/html')
    assert.equal(r.encoding, 'shift_jis', content)
    assert.match(r.text, /<title>羅生門<\/title>/)
    // With no Content-Type at all, the page still reads as HTML.
    assert.match(decodeBody(body, '').text, /羅生門/)
  }
  assert.equal(metaCharset('<meta content="text/html; charset=EUC-JP" http-equiv="content-type">'), 'EUC-JP')
  assert.equal(metaCharset('<meta name="description" content="about charsets">'), undefined)
})

test('Shift_JIS HTML with <meta charset>, past the first 2 KB', () => {
  const body = Buffer.concat([ascii(`<!doctype html><html><head><!--${' '.repeat(3000)}--><meta charset=shift_jis><title>`), RASHOMON_SJIS, ascii('</title>')])
  assert.match(decodeBody(body, 'text/html').text, /<title>羅生門<\/title>/)
})

test('an XML declaration names the encoding', () => {
  const body = Buffer.concat([ascii('<?xml version="1.0" encoding="Shift_JIS"?><t>'), RASHOMON_SJIS, ascii('</t>')])
  assert.equal(decodeBody(body, 'application/rss+xml').text, '<?xml version="1.0" encoding="Shift_JIS"?><t>羅生門</t>')
})

test('a byte order mark wins and is dropped', () => {
  const r = decodeBody(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Angéline 羅生門')]), 'text/plain; charset=iso-8859-1')
  assert.equal(r.text, 'Angéline 羅生門')
  assert.equal(r.encoding, 'utf-8')
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('羅生門', 'utf16le')])
  assert.equal(decodeBody(le, 'text/plain').text, '羅生門')
})

test('valid UTF-8 without hints stays UTF-8, even cut mid-character', () => {
  const utf8 = Buffer.from('Angéline 羅生門')
  assert.deepEqual(decodeBody(utf8, 'text/plain'), { text: 'Angéline 羅生門', encoding: 'utf-8' })
  assert.equal(decodeBody(utf8, '').encoding, 'utf-8')
  // A body cut at the size limit in the middle of 門 is still UTF-8, not windows-1252 mojibake.
  const cut = decodeBody(utf8.subarray(0, utf8.length - 1), 'text/plain')
  assert.equal(cut.encoding, 'utf-8')
  assert.match(cut.text, /^Angéline 羅生/)
})

test('webFetch decodes through decodeBody: Gutenberg latin1 text and an aozora-style Shift_JIS page', async () => {
  const txt = await webFetch('https://example.org/17267-8.txt', 1000, undefined, async (url) => ({ status: 200, url, contentType: 'text/plain', body: Buffer.concat([ascii('Title: '), ANGELINE_LATIN1, ascii(' de Montbrun')]), truncated: false }))
  assert.equal(txt.text, 'Title: Angéline de Montbrun')
  const html = Buffer.concat([ascii('<html><head><meta http-equiv="Content-Type" content="text/html;charset=Shift_JIS"><title>'), RASHOMON_SJIS, ascii('</title></head><body><h1>'), RASHOMON_SJIS, ascii('</h1></body></html>')])
  const page = await webFetch('https://example.jp/127_15260.html', 1000, undefined, async (url) => ({ status: 200, url, contentType: 'text/html', body: html, truncated: false }))
  assert.equal(page.title, '羅生門')
  assert.match(page.text, /^# 羅生門/)
})
