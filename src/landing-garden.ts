/**
 * The garden behind the landing hero, drawn from the launch film's night garden ("The long way"): Marshell on a ground
 * line, and the way he came grown into daisies, buds, ferns and grass. Light mode is day (a sun), dark mode is night (a
 * crescent moon).
 *
 * Cameron, 2026-12-09, over three rounds: "I really like the lush, night garden design ... day and night modes ... with
 * some super gentle motion"; then "far too busy looking"; then "far too small. It should feel nestled in the garden."
 * So: tall plants frame the hero at both sides and meet low along the bottom, in faint thin lines, few of them, swaying
 * about half a degree. Nothing else moves, and nothing moves under prefers-reduced-motion. Placed by hand, not random.
 */

const f = (n: number) => (Math.round(n * 10) / 10).toString()

type Kind = 'grass' | 'blade' | 'daisy' | 'bud' | 'sprout' | 'fern' | 'dandelion'
/** One plant: where its foot is, what it is, how tall, its size (petal radius, or a scale for the rest), and a lean. */
type Plant = [x: number, kind: Kind, h: number, size: number, lean?: number]

function grass(x: number, g: number, h: number) {
  return `<path d="M${f(x)} ${g}q-1 ${f(-h * 0.6)} -3.5 ${f(-h * 0.85)}M${f(x + 1)} ${g}q0.5 ${f(-h * 0.7)} 0.5 ${f(-h)}M${f(x + 2)} ${g}q2 ${f(-h * 0.5)} 4.5 ${f(-h * 0.7)}"/>`
}

/** A single long blade of grass, curving over at the top. */
function blade(x: number, g: number, h: number, lean: number) {
  return `<path d="M${f(x)} ${g}Q${f(x + lean * 0.2)} ${f(g - h * 0.7)} ${f(x + lean)} ${f(g - h)}"/>`
}

function sprout(x: number, g: number, h: number, s: number) {
  const t = g - h
  return `<path d="M${f(x)} ${g}V${f(t)}M${f(x)} ${f(t + s)}q${f(-3 * s)} ${f(-0.5 * s)} ${f(-6.5 * s)} ${f(-5.5 * s)}q${f(4.5 * s)} 0 ${f(6.5 * s)} ${f(5.5 * s)}M${f(x)} ${f(t + s)}q${f(3 * s)} ${f(-0.5 * s)} ${f(6.5 * s)} ${f(-5.5 * s)}q${f(-4.5 * s)} 0 ${f(-6.5 * s)} ${f(5.5 * s)}"/>`
}

function bud(x: number, g: number, h: number, s: number, lean: number) {
  const t = g - h
  return `<path d="M${f(x)} ${g}Q${f(x + lean * 0.3)} ${f(g - h / 2)} ${f(x + lean)} ${f(t + 5 * s)}"/><ellipse cx="${f(x + lean)}" cy="${f(t)}" rx="${f(2.4 * s)}" ry="${f(5 * s)}"/>`
}

function daisy(x: number, g: number, h: number, r: number, lean: number) {
  const cx = x + lean
  const cy = g - h
  let petals = ''
  for (let i = 0; i < 8; i++) {
    const a = (i * 45 * Math.PI) / 180
    const px = cx + Math.cos(a) * r * 0.62
    const py = cy + Math.sin(a) * r * 0.62
    petals += `<ellipse cx="${f(px)}" cy="${f(py)}" rx="${f(r * 0.24)}" ry="${f(r * 0.42)}" transform="rotate(${i * 45 + 90} ${f(px)} ${f(py)})"/>`
  }
  return `<path d="M${f(x)} ${g}Q${f(x + lean * 0.2)} ${f(g - h / 2)} ${f(cx)} ${f(cy + r)}"/>${petals}<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r * 0.26)}"/>`
}

function fern(x: number, g: number, h: number, s: number, lean: number) {
  let leaves = ''
  for (let i = 1; i < 11; i++) {
    const k = i / 11
    const sx = x + lean * k * k
    const sy = g - h * k
    const len = 11 * s * (1 - k * 0.7)
    leaves += `M${f(sx)} ${f(sy)}q${f(-len * 0.6)} -2 ${f(-len)} ${f(-len * 0.7)}M${f(sx)} ${f(sy)}q${f(len * 0.6)} -2 ${f(len)} ${f(-len * 0.7)}`
  }
  return `<path d="M${f(x)} ${g}Q${f(x)} ${f(g - h / 2)} ${f(x + lean)} ${f(g - h)}${leaves}"/>`
}

function dandelion(x: number, g: number, h: number, s: number, lean: number) {
  const cx = x + lean
  const cy = g - h
  let rays = ''
  for (let i = 0; i < 20; i++) {
    const a = (i * 18 * Math.PI) / 180
    rays += `M${f(cx)} ${f(cy)}l${f(Math.cos(a) * 11 * s)} ${f(Math.sin(a) * 11 * s)}`
  }
  return `<path d="M${f(x)} ${g}Q${f(x + lean * 0.2)} ${f(g - h / 2)} ${f(cx)} ${f(cy)}${rays}"/><circle class="dot" cx="${f(cx)}" cy="${f(cy)}" r="${f(1.6 * s)}"/>`
}

function draw([x, kind, h, size, lean = 0]: Plant, g: number) {
  if (kind === 'daisy') return daisy(x, g, h, size, lean)
  if (kind === 'bud') return bud(x, g, h, size, lean)
  if (kind === 'sprout') return sprout(x, g, h, size)
  if (kind === 'fern') return fern(x, g, h, size, lean)
  if (kind === 'blade') return blade(x, g, h, lean)
  if (kind === 'dandelion') return dandelion(x, g, h, size, lean)
  return grass(x, g, h)
}

/** Each plant sways about its own foot, slowly and only a little; the delays are fixed so the page is the same every load. */
function sway(inner: string, i: number) {
  const d = 9 + ((i * 7) % 6)
  const a = 0.3 + ((i * 3) % 5) * 0.1
  return `<g class="sw" style="--d:${d}s;--a:${f(a)}deg;animation-delay:-${f((i * 2.3) % d)}s">${inner}</g>`
}

const plants = (list: Plant[], g: number) => list.map((p, i) => sway(draw(p, g), i)).join('')

/** The side clusters: 380 by 480, ground at the bottom, the tallest plants at the window's edge. x counts from that edge. */
const SIDE_W = 380
const SIDE_H = 480
const LEFT: Plant[] = [
  [16, 'fern', 410, 1.7, 18], [46, 'daisy', 345, 20, 10], [74, 'blade', 230, 0, 26], [92, 'bud', 270, 1.9, 6],
  [124, 'daisy', 232, 17, -6], [158, 'fern', 180, 1.25, -12], [190, 'blade', 110, 0, -18], [212, 'bud', 138, 1.5, 4],
  [246, 'daisy', 112, 13, 0], [282, 'grass', 34, 0], [312, 'sprout', 46, 1.5], [346, 'grass', 22, 0],
]
const RIGHT: Plant[] = [
  [22, 'daisy', 380, 22, 12], [52, 'blade', 290, 0, 30], [66, 'fern', 315, 1.6, 14], [104, 'dandelion', 255, 1.5, -4],
  [138, 'bud', 205, 1.7, 0], [164, 'blade', 150, 0, -20], [182, 'daisy', 170, 16, -8], [222, 'fern', 118, 1.1, -8],
  [254, 'bud', 92, 1.4, 0], [284, 'daisy', 74, 12, 0], [318, 'grass', 28, 0], [350, 'sprout', 32, 1.3],
]

function side(list: Plant[], cls: 'left' | 'right') {
  // The right cluster is drawn from its own edge too, then flipped, so x always counts from the window's edge.
  const flip = cls === 'right' ? ` transform="translate(${SIDE_W} 0) scale(-1 1)"` : ''
  return (
    `<svg class="side ${cls}" viewBox="0 0 ${SIDE_W} ${SIDE_H}" preserveAspectRatio="xMidYMax meet" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
    `<g class="plants"${flip}>${plants(list, SIDE_H)}</g></svg>`
  )
}

/** The bed along the bottom: 1600 wide, ground at y=104, sliced to the window's width. Marshell sits inside the middle 390 units, so a phone sees him too. */
const BED_W = 1600
const BED_H = 120
const G = 104
const SNAIL_X = 872
const SNAIL_SCALE = 0.8
/** What he has grown so far, low, running back toward the left cluster. */
const RIBBON: Plant[] = [
  [842, 'grass', 8, 0], [810, 'daisy', 38, 7], [780, 'grass', 7, 0], [744, 'bud', 34, 1], [702, 'sprout', 16, 1],
  [658, 'daisy', 54, 7], [620, 'grass', 9, 0], [572, 'bud', 44, 1], [520, 'fern', 62, 1], [470, 'daisy', 70, 8],
]

function bed(snail: string) {
  const sy = G - 54 * SNAIL_SCALE
  // Break the ground just left and right of Marshell (brand rule).
  const left = SNAIL_X + 9 * SNAIL_SCALE - 7
  const right = SNAIL_X + 57 * SNAIL_SCALE + 7
  return (
    `<svg class="bed" viewBox="0 0 ${BED_W} ${BED_H}" preserveAspectRatio="xMidYMax slice" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
    `<path class="ground" d="M0 ${G}H${f(left)}M${f(right)} ${G}H${BED_W}"/>` +
    `<g class="plants">${plants(RIBBON, G)}</g>` +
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
  '.hero{position:relative;isolation:isolate;padding-bottom:clamp(9.5rem,14vw,11rem)}',
  '.garden{position:absolute;z-index:-1;left:50%;width:100vw;margin-left:-50vw;top:calc(-1 * clamp(3rem,10vw,7rem));bottom:0;pointer-events:none;color:var(--fg)}',
  '.garden svg{position:absolute;display:block;overflow:visible}',
  '.garden :is(path,ellipse,circle){stroke-width:1px;vector-effect:non-scaling-stroke}',
  '.garden .dot{fill:currentColor;stroke:none}',
  '.garden .orb{top:clamp(.5rem,3vw,2rem);right:max(1.25rem,calc(50% - 30rem));width:52px;height:52px;opacity:.4}',
  '.garden .orb :is(circle,path){stroke-width:1.25px}',
  // The bed's ground sits 20px above the layer's foot (104 of 120 units, at 150px); the side clusters stand on it.
  '.garden .bed{left:0;right:0;bottom:0;width:100%;height:150px}',
  '.garden .side{bottom:20px;height:min(30rem,calc(100% - 3rem));aspect-ratio:380/480;width:auto}',
  '.garden .left{left:0}.garden .right{right:0}',
  '.garden .snail path{stroke-width:1.5px}.garden .snail{opacity:.7}',
  '.garden .ground{opacity:.35}',
  '.garden .plants{opacity:.42}',
  '.garden .sw{transform-box:fill-box;transform-origin:50% 100%;animation:garden-sway var(--d) ease-in-out infinite alternate}',
  '@keyframes garden-sway{from{transform:rotate(calc(var(--a) * -1))}to{transform:rotate(var(--a))}}',
  // Day in light mode, night in dark mode.
  '.garden .night{display:none}',
  '@media (prefers-color-scheme:dark){.garden .day{display:none}.garden .night{display:inline}.garden .plants{opacity:.38}}',
  '@media (prefers-reduced-motion:reduce){.garden .sw{animation:none}}',
  // On a phone there is no room beside the heading: the clusters stay low, in the corners by the sign-in.
  '@media (max-width:40rem){.garden .side{height:13rem}.garden .orb{width:40px;height:40px}.hero{padding-bottom:9.5rem}}',
].join('')
