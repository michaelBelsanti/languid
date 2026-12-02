// Build step for pds-beta.Dockerfile: the "Forgot?" link on the PDS's sign-in pages opens Languid's own
// password reset (LANGUID_FORGOT_PASSWORD_URL) instead of the PDS's, whose email goes to the account's
// <handle>@languid.invalid address and never arrives.
//
// The UI's scripts are cached as immutable under fixed names, so the change rides in the page HTML
// (never cached) as one more inline script; the provider allows each inline script by its hash. The
// script catches a click on the password field's link button (the only type=button with the link
// variant's `h-auto p-0` in a form with a password field) before the app sees it. Without the
// variable, pages are unchanged. Fails the build if the provider's code moved.
import fs from 'node:fs'
import { execSync } from 'node:child_process'

const file = execSync("find / -xdev -path '*@atproto/oauth-provider/dist/router/assets/assets.js' | head -1").toString().trim()
if (!file) throw new Error('no oauth-provider router/assets/assets.js')
let src = fs.readFileSync(file, 'utf8')
const swaps = [
  ["import { cssCode, html } from '../../lib/html/index.js';", "import { cssCode, html, javascriptCode } from '../../lib/html/index.js';"],
  ['scripts: [script, ...assets.scripts],', 'scripts: [script, ...LANGUID_FORGOT, ...assets.scripts],'],
]
for (const [from, to] of swaps) {
  if (src.split(from).length !== 2) throw new Error(`${file}: "${from}" moved`)
  src = src.replace(from, to)
}
// The click handler, with the URL (JSON) between the two halves.
const head =
  "document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('button[type=button].h-auto.p-0');" +
  "var f=b&&(b.form||b.closest('form'));if(!f||!f.querySelector('input[name=password]'))return;" +
  'e.preventDefault();e.stopImmediatePropagation();window.location.assign('
const tail = ')},true)'
src += `
// Languid (deploy/fly/pds-forgot-link.mjs)
const LANGUID_FORGOT_URL = process.env.LANGUID_FORGOT_PASSWORD_URL;
const LANGUID_FORGOT = LANGUID_FORGOT_URL && /^https:\\/\\//.test(LANGUID_FORGOT_URL) ? [javascriptCode(${JSON.stringify(head)} + JSON.stringify(LANGUID_FORGOT_URL) + ${JSON.stringify(tail)})] : [];
`
fs.writeFileSync(file, src)
console.log(`forgot link ${file}`)
