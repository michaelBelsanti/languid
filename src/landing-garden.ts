/**
 * The garden behind the landing hero (Cameron, 2026-12-09: "I really like the lush, night garden design, but we could
 * have day and night modes in the background ... with some super gentle motion"). It borrows the launch film's night
 * garden: Marshell on a ground line, and behind him the way he came has grown into daisies, buds, sprouts and grass.
 * Light mode is day (a sun, two clouds), dark mode is night (a crescent moon, stars, fireflies). Plants sway a degree
 * or two, stars twinkle, seeds drift off the dandelion; all of it stops under prefers-reduced-motion.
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

function mushroom(x: number, s: number) {
  const top = G - 13 * s
  return (
    `<path d="M${f(x - 10 * s)} ${f(G - 8 * s)}Q${f(x)} ${f(top - 9 * s)} ${f(x + 10 * s)} ${f(G - 8 * s)}Z"/>` +
    `<path d="M${f(x - 3 * s)} ${f(G - 8 * s)}V${G}M${f(x + 3 * s)} ${f(G - 8 * s)}V${G}"/>` +
    `<circle class="dot" cx="${f(x - 3.5 * s)}" cy="${f(G - 12 * s)}" r="${f(1.3 * s)}"/><circle class="dot" cx="${f(x + 3 * s)}" cy="${f(G - 14 * s)}" r="${f(1.1 * s)}"/>`
  )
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
  const d = 5 + r() * 4
  const a = 0.8 + r() * 1.6
  return `<g class="sw" style="--d:${f(d)}s;--a:${f(a)}deg;animation-delay:-${f(r() * d)}s">${inner}</g>`
}

function bed(snail: string): string {
  const r = rng(20261209)
  let plants = ''
  // Behind Marshell (to his left), the garden he grew: dense and varied. Ahead of him, a little grass, then the dandelion.
  // Thickest far behind him, thinning toward him: the newest growth is the youngest.
  let x = 10
  while (x < SNAIL_X - 14) {
    const near = Math.max(0, (x - (SNAIL_X - 160)) / 160)
    const tall = 1 - near * 0.55
    const k = r()
    if (k < 0.22) plants += sway(grass(x, 7 + r() * 8), r)
    else if (k < 0.46) plants += sway(daisy(x, (30 + r() * 44) * tall, 6 + r() * 3.5), r)
    else if (k < 0.58) plants += sway(sprout(x, 10 + r() * 14), r)
    else if (k < 0.72) plants += sway(bud(x, (26 + r() * 34) * tall), r)
    else if (k < 0.8) plants += sway(fern(x, (46 + r() * 40) * tall, (r() - 0.5) * 18), r)
    else if (k < 0.85) plants += mushroom(x, 0.75 + r() * 0.5)
    else plants += sway(grass(x, 6 + r() * 6), r)
    if (r() < 0.5) plants += sway(grass(x + 5 + r() * 4, 5 + r() * 6), r)
    x += 9 + r() * 13 + near * 10
  }
  x = SNAIL_X + 60
  while (x < BED_W - 14) {
    if (Math.abs(x - DANDELION_X) > 18 && r() < 0.42) plants += sway(grass(x, 5 + r() * 6), r)
    x += 22 + r() * 40
  }
  plants += sway(dandelion(DANDELION_X, 84), r)
  // Marshell, small, ground broken just left and right of him (brand: break the line around him).
  const sx = SNAIL_X
  const sy = G - 54 * SNAIL_SCALE
  const left = sx + 9 * SNAIL_SCALE - 7
  const right = sx + 57 * SNAIL_SCALE + 7
  const marshell = `<g class="snail" transform="translate(${f(sx)} ${f(sy)}) scale(${SNAIL_SCALE})">${snail}</g>`
  const ground = `<path class="ground" d="M0 ${G}H${f(left)}M${f(right)} ${G}H${BED_W}"/>`
  // Seeds leaving the dandelion, and fireflies over the garden at night.
  let seeds = ''
  for (let i = 0; i < 3; i++)
    seeds += `<g class="seed" style="--d:${26 + i * 7}s;animation-delay:-${i * 11}s"><path d="M${DANDELION_X} ${G - 84}v7M${DANDELION_X} ${G - 84}l-3 -3M${DANDELION_X} ${G - 84}l3 -3M${DANDELION_X} ${G - 84}v-4"/></g>`
  let flies = ''
  for (let i = 0; i < 14; i++) {
    const fx = 40 + r() * (SNAIL_X - 60)
    const fy = G - 20 - r() * 60
    flies += `<circle class="fly" cx="${f(fx)}" cy="${f(fy)}" r="1.5" style="--d:${f(5 + r() * 5)}s;animation-delay:-${f(r() * 8)}s"/>`
  }
  return (
    `<svg class="bed" viewBox="0 0 ${BED_W} ${BED_H}" preserveAspectRatio="xMidYMax slice" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
    `${ground}<g class="plants">${plants}</g>${marshell}<g class="seeds">${seeds}</g><g class="night">${flies}</g></svg>`
  )
}

function sky(): string {
  const r = rng(1130)
  let stars = ''
  for (let i = 0; i < 90; i++) {
    const x = r() * 1600
    const y = r() * 560
    // Keep the middle, where the heading and the sign-in sit, clear.
    if (x > 470 && x < 1130 && y > 70 && y < 520) continue
    const big = r() < 0.15
    const tw = r() < 0.45
    stars += `<circle cx="${f(x)}" cy="${f(y)}" r="${big ? 1.5 : 1}"${tw ? ` class="tw" style="--d:${f(3.5 + r() * 5)}s;animation-delay:-${f(r() * 6)}s"` : ''}/>`
  }
  return `<svg class="sky night" viewBox="0 0 1600 600" preserveAspectRatio="xMidYMid slice" fill="currentColor" stroke="none">${stars}</svg>`
}

/** Sun by day, moon by night, and two clouds that drift by day: placed in the page's own corner, not the sky's box. */
const CELESTIAL =
  `<svg class="orb" viewBox="-30 -30 60 60" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
  `<circle class="day" r="15"/>` +
  `<path class="night" d="M4 -15A15 15 0 1 0 12 9A12 12 0 0 1 4 -15Z"/></svg>` +
  `<svg class="cloud ca day" viewBox="0 0 110 44" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
  `<path d="M14 38h70q8 0 8-8t-10-9q-2-12-16-12t-17 11q-4-4-10-3q-9 2-9 11q-16 0-16 10z"/></svg>` +
  `<svg class="cloud cb day" viewBox="0 0 110 44" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">` +
  `<path d="M14 38h70q8 0 8-8t-10-9q-2-12-16-12t-17 11q-4-4-10-3q-9 2-9 11q-16 0-16 10z"/></svg>`

export function landingGarden(snail: string): string {
  return `<div class="garden" aria-hidden="true">${sky()}${CELESTIAL}${bed(snail)}</div>`
}

/** The garden's styles: one layer behind the hero, the full width of the window. */
export const LANDING_GARDEN_STYLE = [
  // The layer is 100vw wide; clip the page sideways so a classic scrollbar can't make it scroll.
  'body.landing{overflow-x:clip}',
  '.hero{position:relative;isolation:isolate;padding-bottom:clamp(9.5rem,14vw,11rem)}',
  '.garden{position:absolute;z-index:-1;left:50%;width:100vw;margin-left:-50vw;top:calc(-1 * clamp(3rem,10vw,7rem));bottom:0;pointer-events:none;color:var(--fg)}',
  '.garden svg{position:absolute;display:block;overflow:visible}',
  '.garden .sky{inset:0 0 7.5rem;width:100%;height:calc(100% - 7.5rem);opacity:.55}',
  '.garden .orb{top:clamp(.5rem,3vw,2rem);right:max(1.25rem,calc(50% - 30rem));width:56px;height:56px;opacity:.7}',
  '.garden .orb :is(circle,path){stroke-width:1.5px}',
  '.garden .cloud{width:110px;height:44px;opacity:.45}',
  '.garden .cloud path{stroke-width:1.25px;animation:garden-drift 70s ease-in-out infinite alternate}',
  '.garden .ca{top:clamp(2.5rem,7vw,4.5rem);left:max(.5rem,calc(50% - 36rem))}',
  '.garden .cb{top:clamp(16rem,26vw,22rem);right:max(.5rem,calc(50% - 34rem));transform:scale(.8)}.garden .cb path{animation-duration:95s;animation-delay:-30s}',
  '.garden .bed{left:0;right:0;bottom:0;width:100%;height:150px}',
  '.garden .bed :is(path,ellipse,circle){stroke-width:1.25px;vector-effect:non-scaling-stroke}',
  '.garden .bed .dot{fill:currentColor;stroke:none}',
  '.garden .bed .snail path{stroke-width:1.75px}',
  '.garden .bed .ground{stroke-width:1px;opacity:.8}',
  '.garden .plants{opacity:.85}',
  '.garden .sw{transform-box:fill-box;transform-origin:50% 100%;animation:garden-sway var(--d) ease-in-out infinite alternate}',
  '.garden .seed{transform-box:view-box;animation:garden-seed var(--d) linear infinite;opacity:0}',
  '.garden .seed path{stroke-width:1px}',
  '.garden .fly{fill:currentColor;stroke:none;animation:garden-glow var(--d) ease-in-out infinite;opacity:0}',
  '.garden .tw{animation:garden-twinkle var(--d) ease-in-out infinite alternate}',
  '@keyframes garden-sway{from{transform:rotate(calc(var(--a) * -1))}to{transform:rotate(var(--a))}}',
  '@keyframes garden-twinkle{from{opacity:1}to{opacity:.25}}',
  '@keyframes garden-glow{0%,100%{opacity:0;transform:translate(0,0)}50%{opacity:.85;transform:translate(6px,-5px)}}',
  '@keyframes garden-seed{0%{opacity:0;transform:translate(0,0) rotate(0)}8%{opacity:.8}70%{opacity:.6}100%{opacity:0;transform:translate(-260px,-150px) rotate(-25deg)}}',
  '@keyframes garden-drift{from{transform:translateX(0)}to{transform:translateX(36px)}}',
  // Day in light mode, night in dark mode.
  '.garden .night{display:none}',
  '@media (prefers-color-scheme:dark){.garden .day{display:none}.garden .night{display:inline}.garden svg.night{display:block}.garden .plants{opacity:.8}}',
  '@media (prefers-reduced-motion:reduce){.garden *{animation:none!important}.garden .seed{display:none}.garden .fly{opacity:.6}}',
  // On a phone the hero is narrow: a lighter sky, and the bed a little lower.
  '@media (max-width:40rem){.garden .sky{opacity:.45}.garden .orb{width:40px;height:40px}.garden .cb{display:none}.garden .ca{top:.25rem;transform:scale(.7);transform-origin:0 0}.hero{padding-bottom:9.5rem}}',
].join('')
