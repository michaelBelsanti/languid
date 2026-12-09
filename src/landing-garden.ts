/**
 * The garden behind the landing hero (Cameron, 2026-12-09: "I really like the lush, night garden design, but we could
 * have day and night modes in the background ... with some super gentle motion"). It borrows the launch film's night
 * garden: Marshell on a ground line, and behind him the way he came has grown into daisies, buds, sprouts and grass.
 * Light mode is day (a sun), dark mode is night (a crescent moon). Kept quiet after the first version (Cameron, 2026-12-09:
 * "far too busy looking"): a short hand-placed ribbon of plants in faint thin lines, swaying half a degree or so, and
 * nothing else moving. All motion stops under prefers-reduced-motion.
 *
 * Drawn once at startup from a fixed seed, so every page load is the same picture. Flat thin ink lines only.
 */

/** A small fixed-seed generator (mulberry32), so the garden is the same on every load. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const f = (n: number) => (Math.round(n * 10) / 10).toString()

/** The bed's drawing box: 1600 wide, ground at y=104. Sliced to the screen's width, centred, at its own height. */
const BED_W = 1600
const BED_H = 120
const G = 104
/** Marshell's place in the bed: inside the middle 390 units, so a phone sees him too. */
const SNAIL_X = 872
const SNAIL_SCALE = 0.8
const DANDELION_X = 1330

function grass(x: number, h: number) {
  return `<path d="M${f(x)} ${G}q-1 ${f(-h * 0.6)} -3.5 ${f(-h * 0.85)}M${f(x + 1)} ${G}q0.5 ${f(-h * 0.7)} 0.5 ${f(-h)}M${f(x + 2)} ${G}q2 ${f(-h * 0.5)} 4.5 ${f(-h * 0.7)}"/>`
}

function sprout(x: number, h: number) {
  const t = G - h
  return `<path d="M${f(x)} ${G}V${f(t)}M${f(x)} ${f(t + 1)}q-3 -0.5 -6.5 -5.5q4.5 0 6.5 5.5M${f(x)} ${f(t + 1)}q3 -0.5 6.5 -5.5q-4.5 0 -6.5 5.5"/>`
}

function bud(x: number, h: number) {
  const t = G - h
  return `<path d="M${f(x)} ${G}Q${f(x + 1.5)} ${f(G - h / 2)} ${f(x)} ${f(t + 5)}"/><ellipse cx="${f(x)}" cy="${f(t)}" rx="2.4" ry="5"/>`
}

function daisy(x: number, h: number, r: number) {
  const cy = G - h
  let petals = ''
  for (let i = 0; i < 8; i++) {
    const a = (i * 45 * Math.PI) / 180
    const px = x + Math.cos(a) * r * 0.62
    const py = cy + Math.sin(a) * r * 0.62
    petals += `<ellipse cx="${f(px)}" cy="${f(py)}" rx="${f(r * 0.24)}" ry="${f(r * 0.42)}" transform="rotate(${i * 45 + 90} ${f(px)} ${f(py)})"/>`
  }
  return `<path d="M${f(x)} ${G}Q${f(x + 2)} ${f(G - h / 2)} ${f(x)} ${f(cy + r)}"/>${petals}<circle cx="${f(x)}" cy="${f(cy)}" r="${f(r * 0.26)}"/>`
}

function fern(x: number, h: number, lean: number) {
  const tx = x + lean
  const ty = G - h
  let leaves = ''
  for (let i = 1; i < 9; i++) {
    const k = i / 9
    const sx = x + lean * k * k
    const sy = G - h * k
    const len = 11 * (1 - k * 0.7)
    leaves += `M${f(sx)} ${f(sy)}q${f(-len * 0.6)} -2 ${f(-len)} ${f(-len * 0.7)}M${f(sx)} ${f(sy)}q${f(len * 0.6)} -2 ${f(len)} ${f(-len * 0.7)}`
  }
  return `<path d="M${f(x)} ${G}Q${f(x)} ${f(G - h / 2)} ${f(tx)} ${f(ty)}${leaves}"/>`
}

function dandelion(x: number, h: number) {
  const cy = G - h
  let rays = ''
  for (let i = 0; i < 20; i++) {
    const a = (i * 18 * Math.PI) / 180
    rays += `M${f(x)} ${f(cy)}l${f(Math.cos(a) * 11)} ${f(Math.sin(a) * 11)}`
  }
  return `<path d="M${f(x)} ${G}Q${f(x - 2)} ${f(G - h / 2)} ${f(x)} ${f(cy)}${rays}"/><circle class="dot" cx="${f(x)}" cy="${f(cy)}" r="1.6"/>`
}

/** One swaying plant: rotates about its own foot (fill-box bottom centre). */
function sway(inner: string, r: () => number) {
  const d = 9 + r() * 5
  const a = 0.4 + r() * 0.6
  return `<g class="sw" style="--d:${f(d)}s;--a:${f(a)}deg;animation-delay:-${f(r() * d)}s">${inner}</g>`
}

/**
 * A short ribbon of garden behind Marshell, placed by hand: what he has grown so far. Each entry is an offset to his left,
 * a kind and a height. The quiet level draws the first eight; calmer levels draw more.
 */
const RIBBON: [dx: number, kind: 'grass' | 'daisy' | 'bud' | 'sprout' | 'fern', h: number][] = [
  [30, 'grass', 8], [62, 'daisy', 38], [92, 'grass', 7], [128, 'bud', 34], [170, 'sprout', 16], [214, 'daisy', 54], [252, 'grass', 9], [300, 'bud', 44],
  [352, 'fern', 60], [404, 'grass', 8], [450, 'daisy', 46], [500, 'sprout', 14], [556, 'bud', 30], [612, 'grass', 7],
]

function plant(kind: string, x: number, h: number) {
  if (kind === 'daisy') return daisy(x, h, 7)
  if (kind === 'bud') return bud(x, h)
  if (kind === 'sprout') return sprout(x, h)
  if (kind === 'fern') return fern(x, h, 6)
  return grass(x, h)
}

/** Garden levels: 0 quiet (live), 1 a little more ribbon and a few still stars, 2 adds one drifting seed and a few fireflies. */
export type GardenLevel = 0 | 1 | 2

function bed(snail: string, level: GardenLevel): string {
  const r = rng(20261209)
  const count = level === 0 ? 8 : RIBBON.length
  let plants = ''
  for (const [dx, kind, h] of RIBBON.slice(0, count)) plants += sway(plant(kind, SNAIL_X - dx, h), r)
  plants += sway(dandelion(DANDELION_X, 84), r)
  // Marshell, small, ground broken just left and right of him (brand: break the line around him).
  const sx = SNAIL_X
  const sy = G - 54 * SNAIL_SCALE
  const left = sx + 9 * SNAIL_SCALE - 7
  const right = sx + 57 * SNAIL_SCALE + 7
  const marshell = `<g class="snail" transform="translate(${f(sx)} ${f(sy)}) scale(${SNAIL_SCALE})">${snail}</g>`
  const ground = `<path class="ground" d="M0 ${G}H${f(left)}M${f(right)} ${G}H${BED_W}"/>`
  let extra = ''
  if (level === 2) {
    extra += `<g class="seed" style="--d:40s"><path d="M${DANDELION_X} ${G - 84}v7M${DANDELION_X} ${G - 84}l-3 -3M${DANDELION_X} ${G - 84}l3 -3M${DANDELION_X} ${G - 84}v-4"/></g>`
    let flies = ''
    for (let i = 0; i < 4; i++) flies += `<circle class="fly" cx="${f(SNAIL_X - 80 - r() * 480)}" cy="${f(G - 25 - r() * 40)}" r="1.4" style="--d:${f(8 + r() * 4)}s;animation-delay:-${f(r() * 8)}s"/>`
    extra += `<g class="night">${flies}</g>`
  }
  return (
    `<svg class="bed" viewBox="0 0 ${BED_W} ${BED_H}" preserveAspectRatio="xMidYMax slice" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
    `${ground}<g class="plants">${plants}</g>${marshell}${extra}</svg>`
  )
}

/** A few still stars at the edges, well away from the heading and the sign-in. */
function sky(): string {
  const r = rng(1130)
  let stars = ''
  let n = 0
  while (n < 16) {
    const x = r() * 1600
    const y = r() * 520
    if (x > 380 && x < 1220) continue
    stars += `<circle cx="${f(x)}" cy="${f(y)}" r="1"/>`
    n++
  }
  return `<svg class="sky night" viewBox="0 0 1600 600" preserveAspectRatio="xMidYMid slice" fill="currentColor" stroke="none">${stars}</svg>`
}

/** Sun by day, moon by night, in the page's own corner. */
const ORB =
  `<svg class="orb" viewBox="-30 -30 60 60" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
  `<circle class="day" r="15"/>` +
  `<path class="night" d="M4 -15A15 15 0 1 0 12 9A12 12 0 0 1 4 -15Z"/></svg>`

/** Cameron, 2026-12-09, on the first version: "far too busy looking". Level 0 is the live one. */
export function landingGarden(snail: string, level: GardenLevel = 0): string {
  return `<div class="garden" aria-hidden="true">${level > 0 ? sky() : ''}${ORB}${bed(snail, level)}</div>`
}

/** The garden's styles: one layer behind the hero, the full width of the window. */
export const LANDING_GARDEN_STYLE = [
  // The layer is 100vw wide; clip the page sideways so a classic scrollbar can't make it scroll.
  'body.landing{overflow-x:clip}',
  '.hero{position:relative;isolation:isolate;padding-bottom:clamp(9.5rem,14vw,11rem)}',
  '.garden{position:absolute;z-index:-1;left:50%;width:100vw;margin-left:-50vw;top:calc(-1 * clamp(3rem,10vw,7rem));bottom:0;pointer-events:none;color:var(--fg)}',
  '.garden svg{position:absolute;display:block;overflow:visible}',
  '.garden .sky{inset:0 0 7.5rem;width:100%;height:calc(100% - 7.5rem);opacity:.35}',
  '.garden .orb{top:clamp(.5rem,3vw,2rem);right:max(1.25rem,calc(50% - 30rem));width:56px;height:56px;opacity:.4}',
  '.garden .orb :is(circle,path){stroke-width:1.25px}',
  '.garden .bed{left:0;right:0;bottom:0;width:100%;height:150px}',
  '.garden .bed :is(path,ellipse,circle){stroke-width:1px;vector-effect:non-scaling-stroke}',
  '.garden .bed .dot{fill:currentColor;stroke:none}',
  '.garden .bed .snail path{stroke-width:1.5px}.garden .bed .snail{opacity:.75}',
  '.garden .bed .ground{stroke-width:1px;opacity:.35}',
  '.garden .plants{opacity:.5}',
  '.garden .sw{transform-box:fill-box;transform-origin:50% 100%;animation:garden-sway var(--d) ease-in-out infinite alternate}',
  '.garden .seed{transform-box:view-box;animation:garden-seed var(--d) linear infinite;opacity:0}',
  '.garden .seed path{stroke-width:1px}',
  '.garden .fly{fill:currentColor;stroke:none;animation:garden-glow var(--d) ease-in-out infinite;opacity:0}',
  '@keyframes garden-sway{from{transform:rotate(calc(var(--a) * -1))}to{transform:rotate(var(--a))}}',
  '@keyframes garden-glow{0%,100%{opacity:0;transform:translate(0,0)}50%{opacity:.5;transform:translate(4px,-3px)}}',
  '@keyframes garden-seed{0%{opacity:0;transform:translate(0,0) rotate(0)}8%{opacity:.8}70%{opacity:.6}100%{opacity:0;transform:translate(-260px,-150px) rotate(-25deg)}}',
  // Day in light mode, night in dark mode.
  '.garden .night{display:none}',
  '@media (prefers-color-scheme:dark){.garden .day{display:none}.garden .night{display:inline}.garden svg.night{display:block}.garden .plants{opacity:.45}}',
  '@media (prefers-reduced-motion:reduce){.garden *{animation:none!important}.garden .seed{display:none}.garden .fly{opacity:.6}}',
  // On a phone the hero is narrow: a lighter sky, and the bed a little lower.
  '@media (max-width:40rem){.garden .sky{opacity:.45}.garden .orb{width:40px;height:40px}.hero{padding-bottom:9.5rem}}',
].join('')
