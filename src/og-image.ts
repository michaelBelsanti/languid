// Link-preview cards for the docs: a 1200×630 PNG per page, drawn from the page's entry in DOC_PAGES (layout A,
// "Page", Cameron 2026-11-26). satori lays the card out as SVG and resvg rasterises it, so no browser runs. Each
// card is drawn once per process and kept in memory: there are only as many as there are docs pages.
import fs from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
import satori from 'satori'
import { SNAIL_MARK } from './web.ts'

export interface CardPage {
  title: string
  section: string
  /** Shown at the foot, without the scheme: `languid.ai/docs/routines`. */
  address: string
}

const W = 1200
const H = 630
// Paper and ink in dark mode (docs/design-system.md, TOKENS_DARK in web.ts): cards are dark (Cameron, 2026-11-30).
const PAPER = '#131210'
const INK = '#d3cec5'
const MUTED = '#8a847b'
const LINE = '#3a3631'

// satori can't read variable fonts, so these are static cuts of src/fonts' own files, made with
// `fonttools varLib.instancer <font>.ttf wght=400 -o <font>-400.ttf` (and wght=500 for Libre Franklin).
const font = (file: string) => fs.readFileSync(new URL(`./fonts/${file}`, import.meta.url))
let fonts: { name: string; data: Buffer; weight: 400 | 500; style: 'normal' }[] | undefined
const loadFonts = () =>
  (fonts ??= [
    { name: 'Comfortaa', data: font('comfortaa-400.ttf'), weight: 400, style: 'normal' },
    { name: 'Libre Franklin', data: font('libre-franklin-400.ttf'), weight: 400, style: 'normal' },
    { name: 'Libre Franklin', data: font('libre-franklin-500.ttf'), weight: 500, style: 'normal' },
  ])

type Node = { type: string; props: Record<string, unknown> }
const h = (type: string, style: Record<string, unknown>, ...children: (Node | string)[]): Node => ({
  type,
  props: { style, children: children.length === 1 ? children[0] : children },
})

// The mark cropped to its ink, as the header's logo uses it.
const snail = `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="6.5 18.5 53.5 38.5" fill="none" stroke="${INK}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round">${SNAIL_MARK}</svg>`,
).toString('base64')}`

const PAD_X = 80
const TEXT_W = W - 2 * PAD_X
const TITLE_LEADING = 1.08
// Largest first: the card uses the biggest size at which the title fits in two lines between the margins.
const TITLE_SIZES = [104, 96, 88, 80, 72, 64, 56]

const titleStyle = (size: number) => ({
  fontFamily: 'Comfortaa',
  fontSize: size,
  lineHeight: TITLE_LEADING,
  letterSpacing: '-0.01em',
  wordBreak: 'break-word',
})

/** The title's size: satori lays it out alone at each size, and the height it comes to says how many lines it took. */
async function titleSize(title: string): Promise<number> {
  for (const size of TITLE_SIZES) {
    const svg = await satori(h('div', { display: 'flex', width: TEXT_W, ...titleStyle(size) }, title) as never, { width: TEXT_W, fonts: loadFonts() })
    const height = Number(/height="([\d.]+)"/.exec(svg)?.[1])
    if (height <= 2 * size * TITLE_LEADING + 2) return size
  }
  return TITLE_SIZES.at(-1)!
}

// The page's line isn't on the card: Bluesky and the rest show it under the card, so the title gets the room.
function card(p: CardPage, size: number): Node {
  return h(
    'div',
    { width: W, height: H, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', padding: `64px ${PAD_X}px 56px`, background: PAPER, color: INK, fontFamily: 'Libre Franklin' },
    // The lockup: snail at 0.75 of the type, half its height before the word.
    h(
      'div',
      { display: 'flex', alignItems: 'flex-end', fontFamily: 'Comfortaa', fontSize: 40, lineHeight: 1 },
      { type: 'img', props: { src: snail, width: 30 * (53.5 / 38.5), height: 30, style: { marginRight: 15, marginBottom: 2 } } },
      h('span', {}, 'Languid'),
      h('span', { color: MUTED }, '/docs'),
    ),
    // Section and title sit in the middle of the room between the lockup and the address.
    h(
      'div',
      { display: 'flex', flexDirection: 'column', flexGrow: 1, justifyContent: 'center', width: TEXT_W, gap: 20 },
      h('div', { display: 'flex', fontSize: 26, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: MUTED }, p.section),
      h('div', { display: 'flex', width: TEXT_W, ...titleStyle(size) }, p.title),
    ),
    h('div', { display: 'flex', paddingTop: 28, borderTop: `2px solid ${LINE}`, fontSize: 28, color: MUTED }, p.address),
  )
}

const cache = new Map<string, Buffer>()

/** The card for a page, as PNG. */
export async function cardPng(p: CardPage): Promise<Buffer> {
  const key = JSON.stringify(p)
  const hit = cache.get(key)
  if (hit) return hit
  const svg = await satori(card(p, await titleSize(p.title)) as never, { width: W, height: H, fonts: loadFonts() })
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: W } }).render().asPng()
  cache.set(key, png)
  return png
}
