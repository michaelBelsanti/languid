/** The snail (SNAIL in src/web.ts) in quadrant blocks, 8 columns by 3 rows, for the CLI usage. Text goes to its right. */
export const SNAIL_ROWS = ['▗▛▀▜▙ ▄▗', '█▝█▄▛ ▜▛', '▝▜▄▄▄▄▟▘'] as const

/**
 * The snail in braille, 17 columns by 6 rows, for pi-languid's header: braille dots are square on a
 * terminal, so the strokes keep the logo's pen weight. Made by `node scripts/snail-art.ts 6 braille 0.8`.
 */
export const SNAIL_BRAILLE = [
  '⠀⠀⣠⣴⡶⠿⢶⣦⣄⠀⠀⠀⠀⠀⠀⠀⠀',
  '⢀⣾⠟⠁⠀⣀⠀⠈⢻⣧⠀⠀⢠⣤⠀⣠⡀',
  '⢸⡟⠀⢠⣿⠛⠀⠀⢠⣿⠀⠀⠈⣿⣶⣿⠁',
  '⢸⣷⠀⠈⢿⣦⣤⣴⡿⠋⠀⠀⠀⠸⣿⠇⠀',
  '⠀⠻⣷⣄⠀⠈⠉⠁⠀⠀⠀⠀⠀⢠⣿⠀⠀',
  '⠀⠀⠈⠛⠿⠷⣶⣶⣶⣶⣶⡶⠾⠿⠃⠀⠀',
] as const
