// The tile loader the chat page runs Web Tiles with (src/vendor/tile-loader.js, chat.js runTile), served from memory at an
// address that changes with its contents.
import crypto from 'node:crypto'
import fs from 'node:fs'

export const TILES_JS = fs.readFileSync(new URL('./vendor/tile-loader.js', import.meta.url), 'utf8')
export const TILES_JS_HREF = `/tiles.js?v=${crypto.createHash('sha256').update(TILES_JS).digest('hex').slice(0, 10)}`
