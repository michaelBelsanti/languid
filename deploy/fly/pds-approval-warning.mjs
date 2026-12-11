// Build step for pds-beta.Dockerfile, after pds-forgot-link.mjs: a warning on the PDS's consent page when an app asks to
// write ai.languid.tool.approval, an agent's approval answers (Cameron, 2026-12-11). A record an app writes there
// approves what the agent asked, commands on the owner's computers included.
//
// Like the forgot link it rides in the page HTML (never cached) as one more inline script, which the provider allows by
// its hash. The script watches for the collection's name in the page's permission list (each collection is a <code>)
// and then puts a banner above the page, outside the app's own root so React never meets it. pds-theme.css styles it.
// Fails the build if the provider's code moved.
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const NSID = 'ai.languid.tool.approval'
export const TEXT = 'This app can approve anything your agent asks, including commands on your computers.'
export const SCRIPT =
  `(function(){var N=${JSON.stringify(NSID)},T=${JSON.stringify(TEXT)};` +
  "function check(){if(document.getElementById('languid-approval-warning'))return;" +
  'if(![].some.call(document.querySelectorAll("code"),function(c){return c.textContent===N}))return;' +
  "var p=document.createElement('p');p.id='languid-approval-warning';p.className='languid-warn';p.setAttribute('role','alert');p.textContent=T;" +
  'document.body.insertBefore(p,document.body.firstChild)}' +
  "function start(){check();new MutationObserver(check).observe(document.body,{childList:true,subtree:true})}" +
  "if(document.body)start();else document.addEventListener('DOMContentLoaded',start)})()"
// Patches the provider only when run (the Dockerfile); test/pds-approval-warning.test.ts imports the script alone.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = execSync("find / -xdev -path '*@atproto/oauth-provider/dist/router/assets/assets.js' | head -1").toString().trim()
  if (!file) throw new Error('no oauth-provider router/assets/assets.js')
  let src = fs.readFileSync(file, 'utf8')
  const from = 'scripts: [script, ...LANGUID_FORGOT, ...assets.scripts],'
  if (src.split(from).length !== 2) throw new Error(`${file}: "${from}" moved (run pds-forgot-link.mjs first)`)
  src = src.replace(from, 'scripts: [script, ...LANGUID_FORGOT, LANGUID_APPROVAL_WARNING, ...assets.scripts],')
  src += `
  // Languid (deploy/fly/pds-approval-warning.mjs)
  const LANGUID_APPROVAL_WARNING = javascriptCode(${JSON.stringify(SCRIPT)});
  `
  fs.writeFileSync(file, src)
  console.log(`approval warning ${file}`)
}
