// Draws SNAIL (src/web.ts) as terminal text, for pi-languid's header (SNAIL_BRAILLE in src/banner.ts).
//   node scripts/snail-art.ts [rows] [braille|quadrant] [pen]
// Terminal cells are about twice as tall as wide: braille dots (2x4 per cell) come out square,
// quadrant pixels (2x2 per cell) twice as tall as wide.
import path from 'node:path'
import { snailPaths } from '../src/mac-app.ts'
import { snailSegments } from '../src/tray.ts'

const rows = Number(process.argv[2] ?? 6)
const kind = process.argv[3] ?? 'braille'
const pen = Number(process.argv[4] ?? 1)
const INK = { x: 6.5, y: 18.5, w: 53.5, h: 38.5 }
const segs = snailSegments(snailPaths(path.join(import.meta.dirname, '..')))
const [sx, sy] = kind === 'braille' ? [2, 4] : [2, 2]
// Height of the drawing in "cell widths": a cell is 1 wide, 2 tall.
const scale = (rows * 2) / INK.h
const cols = Math.ceil((INK.w * scale) / 1)
const dist = (px: number, py: number, [ax, ay, bx, by]: number[]) => {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}
// Stroke half-width in SNAIL units: the logo's 5.5 times pen.
const half = (5.5 * pen) / 2
const ink = (c: number, r: number, i: number, j: number) => {
  // centre of sub-pixel (i, j) of cell (c, r), in SNAIL units
  const x = INK.x + (c + (i + 0.5) / sx) / scale
  const y = INK.y + (r * 2 + ((j + 0.5) / sy) * 2) / scale
  return segs.some((s) => dist(x, y, s) <= half)
}
const BRAILLE = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]]
const QUAD = ' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█'
const lines: string[] = []
for (let r = 0; r < rows; r++) {
  let line = ''
  for (let c = 0; c < cols; c++) {
    if (kind === 'braille') {
      let bits = 0
      for (let j = 0; j < 4; j++) for (let i = 0; i < 2; i++) if (ink(c, r, i, j)) bits |= BRAILLE[j][i]
      line += String.fromCodePoint(0x2800 + bits)
    } else {
      const b = (ink(c, r, 0, 0) ? 1 : 0) | (ink(c, r, 1, 0) ? 2 : 0) | (ink(c, r, 0, 1) ? 4 : 0) | (ink(c, r, 1, 1) ? 8 : 0)
      line += QUAD[b]
    }
  }
  lines.push(line.replace(/[⠀ ]+$/, ''))
}
console.log(lines.map((l) => `'${l}',`).join('\n'))
