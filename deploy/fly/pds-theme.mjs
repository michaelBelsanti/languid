// Build step for pds-beta.Dockerfile: Languid's look (pds-theme.css) on the PDS's sign-in and account
// pages. The UI's own stylesheet is cached as immutable (by browsers and Cloudflare) under a fixed name,
// so the theme rides in the page's inline customization style instead: the provider computes its CSP
// hash per page, and the HTML isn't cached. Selectors are `html:root`, so they win whatever the order.
import fs from 'node:fs'
import { execSync } from 'node:child_process'

const file = execSync("find / -xdev -path '*@atproto/oauth-provider/dist/customization/build-customization-css.js' | head -1").toString().trim()
if (!file) throw new Error('no build-customization-css.js')
const src = fs.readFileSync(file, 'utf8')
const from = 'export function buildCustomizationCss('
if (!src.includes(from)) throw new Error(`${file}: buildCustomizationCss moved`)
const theme = fs.readFileSync('/app/pds-theme.css', 'utf8')
fs.writeFileSync(
  file,
  `${src.replace(from, 'function buildCustomizationCssUpstream(')}
// Languid (deploy/fly/pds-theme.mjs)
const LANGUID_THEME = ${JSON.stringify(theme)};
export function buildCustomizationCss(options) {
    const upstream = buildCustomizationCssUpstream(options);
    return upstream ? \`\${upstream}\\n\${LANGUID_THEME}\` : LANGUID_THEME;
}
`,
)
console.log(`themed ${file}`)
