/**
 * The garden behind the landing hero, drawn from the launch film's night garden ("The long way"): Marshell on a ground
 * line among plants. Light mode is day (a sun), dark mode is night (a crescent moon).
 *
 * Cameron, 2026-12-09, over four rounds: "I really like the lush, night garden design ... day and night modes ... with
 * some super gentle motion"; "far too busy looking"; "far too small. It should feel nestled in the garden"; then
 * "Bigger, lusher, fewer. It's too tendril-y." So: three big plants at each edge of the window (broad leaves, a large
 * flower, tall blades), and only a slow half-degree sway. Bold, high-contrast ink in a woodcut look, no opacity anywhere (Cameron, 2026-12-10: "no opacity please"): depth comes
 * from overlap, every leaf filled with
 * the page colour (Cameron, 2026-12-10: "we lost a lot of the contrast that I was expecting"; Marshell must show). Placed by
 * hand. Nothing moves under prefers-reduced-motion.
 */

const f = (n: number) => (Math.round(n * 10) / 10).toString()
const rad = (deg: number) => (deg * Math.PI) / 180

/**
 * One broad leaf from (bx, by), pointing `deg` from straight up (positive leans right), `len` long and `w` wide at its
 * widest: two cubic sides meeting at the tip, and a midrib.
 */
function leaf(bx: number, by: number, deg: number, len: number, w: number) {
  const dx = Math.sin(rad(deg))
  const dy = -Math.cos(rad(deg))
  const nx = -dy
  const ny = dx
  const at = (t: number, side: number) => [bx + dx * len * t + nx * w * side, by + dy * len * t + ny * w * side]
  const [a1x, a1y] = at(0.22, 0.62)
  const [a2x, a2y] = at(0.7, 0.5)
  const [b1x, b1y] = at(0.7, -0.5)
  const [b2x, b2y] = at(0.22, -0.62)
  const tx = bx + dx * len
  const ty = by + dy * len
  return (
    `<path class="lf" d="M${f(bx)} ${f(by)}C${f(a1x)} ${f(a1y)} ${f(a2x)} ${f(a2y)} ${f(tx)} ${f(ty)}C${f(b1x)} ${f(b1y)} ${f(b2x)} ${f(b2y)} ${f(bx)} ${f(by)}Z"/>` +
    `<path d="M${f(bx)} ${f(by)}L${f(bx + dx * len * 0.82)} ${f(by + dy * len * 0.82)}"/>`
  )
}

/** A leafy clump: broad leaves fanned from one root, each on a short stalk. */
function clump(x: number, g: number, leaves: [deg: number, len: number][], width = 0.42) {
  let out = ''
  for (const [deg, len] of leaves) {
    const stalk = len * 0.18
    const sx = x + Math.sin(rad(deg)) * stalk
    const sy = g - Math.cos(rad(deg)) * stalk
    out += `<path d="M${f(x)} ${g}L${f(sx)} ${f(sy)}"/>` + leaf(sx, sy, deg, len, len * width)
  }
  return out
}

/** A big flower: one stem, two broad leaves on it, and a head of rounded petals. */
function flower(x: number, g: number, h: number, r: number, lean: number) {
  const hx = x + lean
  const hy = g - h
  const stem = `<path d="M${f(x)} ${g}C${f(x)} ${f(g - h * 0.45)} ${f(hx - lean * 0.2)} ${f(hy + h * 0.3)} ${f(hx)} ${f(hy + r * 0.3)}"/>`
  const pt = (t: number) => [x + lean * t * t, g - h * t]
  const [l1x, l1y] = pt(0.22)
  const [l2x, l2y] = pt(0.42)
  let petals = ''
  for (let i = 0; i < 8; i++) petals += leaf(hx, hy, i * 45 + 22.5, r, r * 0.6).replace(/<path d="M[^"]*"\/>$/, '')
  return (
    stem +
    leaf(l1x, l1y, -58, h * 0.3, h * 0.3 * 0.42) +
    leaf(l2x, l2y, 52, h * 0.24, h * 0.24 * 0.42) +
    petals +
    `<circle class="lf" cx="${f(hx)}" cy="${f(hy)}" r="${f(r * 0.3)}"/>`
  )
}

/** Tall broad blades from one root, like an iris without its flower. */
function blades(x: number, g: number, h: number, w: number) {
  return [[-14, 0.62], [-5, 1], [5, 0.84], [15, 0.55]].map(([deg, k]) => leaf(x + deg * 0.6, g, deg, h * k, w)).join('')
}

/** Each plant sways about its own foot, slowly and very little; fixed delays, so every load is the same. */
const sway = (inner: string, i: number) => {
  const d = 10 + ((i * 7) % 5)
  const a = 0.25 + ((i * 3) % 4) * 0.1
  return `<g class="sw" style="--d:${d}s;--a:${f(a)}deg;animation-delay:-${f((i * 2.9) % d)}s">${inner}</g>`
}

/** The side clusters: 420 by 520, ground at the bottom. x counts from the window's edge; the tallest stand nearest it. */
const SIDE_W = 420
const SIDE_H = 520
const LEFT = [
  blades(44, SIDE_H, 470, 30),
  flower(150, SIDE_H, 360, 44, 18),
  clump(250, SIDE_H, [[-62, 150], [-28, 190], [8, 170], [42, 140], [74, 105]]),
]
const RIGHT = [
  flower(70, SIDE_H, 430, 50, 22),
  clump(190, SIDE_H, [[-66, 140], [-34, 210], [0, 235], [32, 185], [66, 120]]),
  blades(330, SIDE_H, 190, 20),
]

function side(list: string[], cls: 'left' | 'right') {
  // The right cluster is drawn from its own edge too, then flipped, so x always counts from the window's edge.
  const flip = cls === 'right' ? ` transform="translate(${SIDE_W} 0) scale(-1 1)"` : ''
  return (
    `<svg class="side ${cls}" viewBox="0 0 ${SIDE_W} ${SIDE_H}" preserveAspectRatio="xMidYMax meet" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
    `<g class="plants"${flip}>${list.map((p, i) => sway(p, i + (cls === 'right' ? 3 : 0))).join('')}</g></svg>`
  )
}

/** The bed along the bottom: 1600 wide, ground at y=104, sliced to the window's width. Marshell sits inside the middle 390 units, so a phone sees him too. */
const BED_W = 1600
const BED_H = 120
const G = 104
const SNAIL_X = 872
const SNAIL_SCALE = 0.8
/** On a phone the right cluster covers x 868 to 956 of the bed: Marshell moves left, between the left cluster and the middle clump. */
const SNAIL_X_PHONE = 728
const SNAIL_Y = G - 58 * SNAIL_SCALE
/** Two low clumps and a small flower behind him: what he has grown so far. */
const RIBBON = [
  clump(820, G, [[-50, 30], [-12, 40], [24, 34], [60, 24]]),
  flower(700, G, 72, 13, 6),
  clump(590, G, [[-58, 36], [-22, 50], [14, 46], [50, 32]]),
]

function bed(snail: string) {
  // A few units above the ground: the ink band below is the ground now, and his foot must never merge with its edge.
  const sy = SNAIL_Y
  // Break the ground just left and right of Marshell (brand rule).
  const left = SNAIL_X + 9 * SNAIL_SCALE - 7
  const right = SNAIL_X + 57 * SNAIL_SCALE + 7
  return (
    `<svg class="bed" viewBox="0 0 ${BED_W} ${BED_H}" preserveAspectRatio="xMidYMax slice" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
    `<path class="ground" d="M0 ${G}H${f(left)}M${f(right)} ${G}H${BED_W}"/>` +
    `<g class="plants">${RIBBON.map((p, i) => sway(p, i + 6)).join('')}</g>` +
    // A page-coloured halo under Marshell, so plants behind him never cross his lines.
    `<g class="halo" transform="translate(${SNAIL_X} ${f(sy)}) scale(${SNAIL_SCALE})">${snail}</g>` +
    `<g class="snail" transform="translate(${SNAIL_X} ${f(sy)}) scale(${SNAIL_SCALE})">${snail}</g></svg>`
  )
}

/** Sun by day, moon by night, high in the right-hand corner. */
const ORB =
  `<svg class="orb" viewBox="-30 -30 60 60" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
  `<circle class="day" r="15"/><path class="night" d="M4 -15A15 15 0 1 0 12 9A12 12 0 0 1 4 -15Z"/></svg>`

export function landingGarden(snail: string): string {
  return `<div class="garden" aria-hidden="true">${ORB}${side(LEFT, 'left')}${side(RIGHT, 'right')}${bed(snail)}</div>`
}

/** The garden's styles: one layer behind the hero, the full width of the window. */
export const LANDING_GARDEN_STYLE = [
  // The layer is 100vw wide; clip the page sideways so a classic scrollbar can't make it scroll.
  'body.landing{overflow-x:clip}',
  '.hero{position:relative;isolation:isolate;padding-bottom:clamp(7rem,9vw,8rem)}',
  '.garden{position:absolute;z-index:-1;left:50%;width:100vw;margin-left:-50vw;top:calc(-1 * clamp(2rem,min(10vw,9vh),7rem));bottom:0;pointer-events:none;color:var(--fg)}',
  '.garden svg{position:absolute;display:block;overflow:visible}',
  '.garden :is(path,circle){stroke-width:2.2px;vector-effect:non-scaling-stroke}',
  // Woodcut: leaves and petals are filled with the page colour, so the nearer ones cover the ones behind.
  '.garden .lf{fill:var(--bg)}',
  '.garden .orb{top:clamp(.5rem,3vw,2rem);right:max(1.25rem,calc(50% - 30rem));width:52px;height:52px}',
  // The bed's ground sits 20px above the layer's foot (104 of 120 units, at 150px); the side clusters stand on it.
  '.garden .bed{left:0;right:0;bottom:0;width:100%;height:150px}',
  // Each side cluster stays at least 2.5rem clear of the sign-in column (22rem wide, centred): 520/420 turns that width into height.
  '.garden .side{bottom:20px;height:min(33rem,calc(100% - 2rem),calc((50vw - 13.5rem) * 1.238));aspect-ratio:420/520;width:auto}',
  '.garden .left{left:0}.garden .right{right:0}',
  '.garden .snail path{stroke-width:2.6px}.garden .halo path{stroke:var(--bg);stroke-width:12px}',
  '.garden .ground{display:none}',
  '.garden .sw{transform-box:fill-box;transform-origin:50% 100%;animation:garden-sway var(--d) ease-in-out infinite alternate}',
  '@keyframes garden-sway{from{transform:rotate(calc(var(--a) * -1))}to{transform:rotate(var(--a))}}',
  // Day in light mode, night in dark mode.
  '.garden .night{display:none}',
  '@media (prefers-color-scheme:dark){.garden .day{display:none}.garden .night{display:inline}}',
  '@media (prefers-reduced-motion:reduce){.garden .sw{animation:none}}',
  // On a phone there is no room beside the heading: the clusters stay low, in the corners by the sign-in.
  // No sun or moon either: beside the heading it reads as a stray circle (2026-12-11). Marshell moves off the right cluster, so his lines never touch a plant's.
  `@media (max-width:40rem){.garden .side{height:8.5rem}.garden .orb{display:none}.hero{padding-bottom:11rem}.garden .bed :is(.snail,.halo){transform:translate(${SNAIL_X_PHONE}px,${f(SNAIL_Y)}px) scale(${SNAIL_SCALE})}}`,
].join('')
