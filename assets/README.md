# assets

The snail as a square icon, for Discord servers and anywhere else that wants one. Discord crops
to a circle; the snail fits inside it with room to spare.

| file | colors |
| --- | --- |
| `languid-discord-dark.png` / `.svg` | `#f2f2f2` on `#242424`, the site's dark theme |
| `languid-discord-green.png` / `.svg` | `#4ade80` on `#242424`, the site's hover green |
| `languid-discord-light.png` / `.svg` | `#111111` on `#ffffff`, the site's light theme |
| `languid-discord-dark-transparent.png` / `.svg` | `#f2f2f2` on transparent, for dark backgrounds |
| `languid-discord-light-transparent.png` / `.svg` | `#111111` on transparent, for light backgrounds |

The PNGs are 1024x1024. The SVGs are the sources: the drawing is `SNAIL` in `src/web.ts`, centered
in a square 86 units wide around (33.25, 37.7), the middle of its ink. If `SNAIL` changes, these are
stale: regenerate them from it.
