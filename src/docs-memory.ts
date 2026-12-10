// The picture on the docs' agents page (docs/site/agents.md, `<!-- memory-map -->`): an agent's memory files on the
// left, what each turn's context gets from them on the right. Drawn in HTML and CSS with the page's own tokens, so it
// follows light and dark, and stacks on a phone. Only what ships: no search yet.

/** Comfortaa, as web.ts DISPLAY (not imported: web.ts loads the docs). */
const DISPLAY = 'Comfortaa,"Libre Franklin",system-ui,sans-serif'

const PIN = '<span class="mm-pin" title="Pinned"></span>'

/** A tree row: a name, then a quieter note. */
const row = (name: string, note = '', children = '') => `<li><span class="mm-name">${name}</span>${note}${children}`

const STYLE = [
  // Scoped under article.docs so the docs' own list and code rules don't reach in.
  'article.docs figure.mm{display:grid;grid-template-columns:minmax(0,1.1fr) 48px minmax(0,1fr);margin:1.5rem 0;align-items:stretch}',
  'article.docs .mm-col{border:1px solid var(--line);border-radius:18px;padding:1.1rem 1.25rem}',
  `article.docs .mm-col h4{font-family:${DISPLAY};font-weight:400;font-size:1.05rem;line-height:1.3;margin:0 0 .75rem;letter-spacing:0}`,
  'article.docs .mm-tree,article.docs .mm-tree ul{list-style:none;margin:0;padding:0}',
  'article.docs .mm-tree li{position:relative;margin:0;padding:.18rem 0 .18rem 1.4rem;text-indent:0;line-height:1.45;font-size:.9rem}',
  'article.docs .mm-tree li::before{content:"";position:absolute;left:.4rem;top:0;bottom:0;border-left:1px solid var(--line)}',
  'article.docs .mm-tree li::after{content:"";position:absolute;left:.4rem;top:.85rem;width:.7rem;border-top:1px solid var(--line)}',
  'article.docs .mm-tree li:last-child::before{bottom:auto;height:.85rem}',
  'article.docs .mm-tree ul{margin-top:.18rem}',
  'article.docs .mm-name{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85rem;color:var(--fg)}',
  'article.docs .mm-note{color:var(--muted);font-size:.8rem;margin-left:.5rem}',
  'article.docs .mm-pin{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--fg);margin-left:.5rem;vertical-align:1px}',
  'article.docs .mm-key{color:var(--muted);font-size:.8rem;margin:.75rem 0 0}',
  'article.docs .mm-key .mm-pin{margin:0 .4rem 0 0}',
  'article.docs .mm-arrow{display:flex;align-items:center;justify-content:center;color:var(--muted)}',
  'article.docs .mm-arrow svg{width:32px;height:20px}',
  'article.docs .mm-ctx>div{padding:.6rem 0;border-bottom:1px solid var(--hair)}',
  'article.docs .mm-ctx>div:first-child{padding-top:0}',
  'article.docs .mm-ctx>div:last-child{border:0;padding-bottom:0}',
  'article.docs .mm-ctx code{display:block;padding:0;border-radius:0;background:none;font-size:.85rem;color:var(--fg)}',
  'article.docs .mm-ctx span{display:block;margin-top:.1rem;font-size:.8rem;color:var(--muted)}',
  '@media (max-width:640px){article.docs figure.mm{grid-template-columns:minmax(0,1fr)}article.docs .mm-arrow{height:40px}article.docs .mm-arrow svg{transform:rotate(90deg)}}',
].join('')

const TREE =
  `<ul class="mm-tree">` +
  row('persona.md', PIN) +
  row('owner.md', PIN) +
  row('notes.md') +
  row('languid-system.md', '<span class="mm-note">read only</span>') +
  row('people/', '', `<ul>${row('alice.bsky.social.md', '<span class="mm-note">handle, last_seen</span>')}</ul>`) +
  row('projects/', '', `<ul>${row('launch.md', PIN)}</ul>`) +
  `</ul>`

const CONTEXT =
  `<div><code>&lt;pinned_files&gt;</code><span>persona.md, owner.md, projects/launch.md, in full</span></div>` +
  `<div><code>&lt;files&gt;</code><span>every other path, with its description</span></div>` +
  `<div><code>memory</code><span>view, create, str_replace, insert, rename, delete</span></div>`

const ARROW = '<svg viewBox="0 0 32 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10h25M21 4l7 6-7 6"/></svg>'

export const MEMORY_MAP_HTML =
  `<style>${STYLE}</style>` +
  `<figure class="mm" role="img" aria-label="An agent's memory files under ai.languid.file: persona.md, owner.md and projects/launch.md are pinned and go into each turn in full; the rest are listed by path, and the memory tool changes any of them.">` +
  `<div class="mm-col"><h4>ai.languid.file</h4>${TREE}<p class="mm-key">${PIN.replace('title="Pinned"', 'aria-hidden="true"')} pinned</p></div>` +
  `<div class="mm-arrow">${ARROW}</div>` +
  `<div class="mm-col"><h4>Each turn's context</h4><div class="mm-ctx">${CONTEXT}</div></div>` +
  `</figure>`
