// An agent's settings page (`/agents/<name>/settings`): everything about the agent its owner can
// change, in one place. Its model and instructions, how it compacts long threads, whether it wakes
// for finished jobs, which computers it may use and what runs there without asking, which memory
// blocks are pinned, and (advanced) which methods its scripts may call. Plain forms, no script, like
// the computers and Discord pages.

import type { CompactionSettings } from './compaction.ts'
import { DEFAULT_KEEP_RECENT_TOKENS, DEFAULT_RESERVE_TOKENS } from './compaction.ts'
import type { Block } from './records.ts'
import { esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface SettingsView {
  agent: string
  handle: string
  did: string
  model: { provider: string; id: string }
  /** Models the service can call for this owner. */
  models: { provider: string; id: string; name: string; contextWindow?: number }[]
  systemPrompt: string
  compaction: { reserveTokens?: number; keepRecentTokens?: number }
  /** What compaction works out to with the current model, if it is known. */
  limits?: CompactionSettings
  wakeOnJobEnd: boolean
  computers: { name: string; online: boolean; allowed: boolean }[]
  alwaysAllowed: { computer: string; tool: string }[]
  blocks: Block[]
  /** The agent's own script policy as JSON, or undefined when it uses the default. */
  policy?: string
  defaultPolicy: string
  notice?: Notice
}

/** Bounds the save handler enforces; the form says the same. */
export const SETTINGS_LIMITS = {
  systemPrompt: 100_000,
  reserveTokens: { min: 1_000, max: 200_000 },
  keepRecentTokens: { min: 1_000, max: 500_000 },
  policyRules: 200,
}

const CSS =
  '<style>' +
  '.card{border:2px solid var(--line);border-radius:12px;padding:.9rem 1rem;margin:1rem 0}' +
  '.card h2{margin:0 0 .4rem;font-size:1rem}' +
  '.card > p.muted:first-of-type{margin-top:0}' +
  '.muted{color:var(--muted)}' +
  '.field{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.4rem 0}' +
  '.num label{display:block;margin:.8rem 0 .2rem;font-weight:500;font-size:.92rem}' +
  '.num input{width:10rem}' +
  '.num small,.choice small{display:block;color:var(--muted);font-size:.85rem;margin-top:.2rem}' +
  '.choice{display:flex;gap:.6rem;align-items:flex-start;margin:.5rem 0;cursor:pointer}' +
  '.choice input{flex:none;width:auto;margin:.3rem 0 0;accent-color:var(--green)}' +
  'select{font:inherit;padding:.25rem .5rem;border:2px solid var(--line);border-radius:8px;background:transparent;color:inherit;max-width:100%}' +
  'textarea{width:100%;box-sizing:border-box;font:inherit;font-size:.88rem;padding:.5rem .6rem;border:2px solid var(--line);border-radius:8px;background:transparent;color:inherit;resize:vertical}' +
  'textarea.code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem}' +
  'button.small{padding:.25rem .75rem;font-size:.88rem}' +
  'button.link{background:none;border:none;padding:0;color:var(--green);font:inherit;font-size:.85rem;cursor:pointer;text-decoration:underline}' +
  '.notice{border-left:3px solid var(--green);padding:.25rem .75rem;margin:1rem 0}' +
  '.notice.error{border-color:#dc2626}' +
  '.status{font-size:.85rem;color:var(--muted);white-space:nowrap}.status.up{color:var(--green)}' +
  '.dot{display:inline-block;width:.5rem;height:.5rem;border-radius:50%;background:var(--muted);margin-right:.35rem;vertical-align:.05rem}' +
  '.up .dot{background:var(--green)}' +
  '.rows{list-style:none;padding:0;margin:.5rem 0}' +
  '.rows li{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:baseline;justify-content:space-between;padding:.5rem 0;border-bottom:1px solid var(--line);text-indent:0;padding-left:0}' +
  '.rows li::before{content:none}.rows li:last-child{border-bottom:none}' +
  '.rows .what{flex:1 1 16rem;min-width:0}' +
  '.rows .what small{display:block;color:var(--muted);font-size:.85rem}' +
  '.rows details{flex-basis:100%}.rows details summary{font-size:.85rem;color:var(--muted);cursor:pointer}' +
  '.rows pre{white-space:pre-wrap;word-break:break-word;font-size:.8rem;max-height:20rem;overflow:auto}' +
  '.tag{display:inline-block;font-size:.75rem;padding:0 .4rem;border-radius:6px;border:1px solid var(--line);color:var(--muted);margin-left:.35rem}' +
  '.tag.on{border-color:var(--green);color:var(--green)}' +
  'dl.facts{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem;margin:.25rem 0;font-size:.9rem}' +
  'dl.facts dt{color:var(--muted)}dl.facts dd{margin:0;word-break:break-all}' +
  'details.advanced > summary{cursor:pointer;font-weight:600}' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  'nav.jump{display:flex;flex-wrap:wrap;gap:.25rem 1rem;font-size:.88rem;margin:.5rem 0 0}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const n = (x: number) => x.toLocaleString('en-US')
const noticeHtml = (v?: Notice) => (v ? `<p class="notice${v.error ? ' error' : ''}" role="${v.error ? 'alert' : 'status'}">${esc(v.text)}</p>` : '')

export function agentSettingsPage(v: SettingsView): Page {
  const base = `/agents/${encodeURIComponent(v.agent)}`
  const action = `${base}/settings`
  const form = (act: string, body: string, cls = '') => `<form method="post" action="${action}"${cls ? ` class="${cls}"` : ''}>${hidden('action', act)}${body}</form>`
  const current = `${v.model.provider}/${v.model.id}`
  const currentModel = v.models.find((m) => `${m.provider}/${m.id}` === current)

  // ---- model
  const providers = [...new Set(v.models.map((m) => m.provider))]
  const modelOptions =
    (currentModel ? '' : `<option value="${esc(current)}" selected>${esc(current)} (unavailable)</option>`) +
    providers
      .map(
        (p) =>
          `<optgroup label="${esc(p)}">` +
          v.models
            .filter((m) => m.provider === p)
            .map((m) => {
              const value = `${m.provider}/${m.id}`
              return `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(m.name)}${m.contextWindow ? ` · ${n(Math.round(m.contextWindow / 1000))}k` : ''}</option>`
            })
            .join('') +
          `</optgroup>`,
      )
      .join('')
  const modelCard =
    `<section class="card" id="model"><h2>Model</h2>` +
    `<p class="muted">What it thinks with, everywhere: the web chat, Discord, <code>languid run</code> and pi. Numbers are each model's context window, in tokens.</p>` +
    form('model', `<div class="field"><select name="model" aria-label="Model">${modelOptions}</select><button class="small">Save</button></div>`) +
    `</section>`

  // ---- instructions
  const promptCard =
    `<section class="card" id="instructions"><h2>Instructions</h2>` +
    `<p class="muted">Its system prompt: who it is and how it works, sent at the start of every turn, before its pinned memory blocks. Up to ${n(SETTINGS_LIMITS.systemPrompt)} characters.</p>` +
    form(
      'prompt',
      `<textarea name="systemPrompt" rows="14" maxlength="${SETTINGS_LIMITS.systemPrompt}" aria-label="System prompt" required>${esc(v.systemPrompt)}</textarea>` +
        `<p><button class="small">Save</button> <span class="muted">${n(v.systemPrompt.length)} characters now</span></p>`,
    ) +
    `</section>`

  // ---- long threads (compaction)
  const r = SETTINGS_LIMITS.reserveTokens
  const k = SETTINGS_LIMITS.keepRecentTokens
  const effective = v.limits
    ? `<p>With ${esc(currentModel?.name ?? current)}, whose window is ${n(v.limits.contextWindow)} tokens, a thread is summarized once it passes about <b>${n(v.limits.threshold)}</b> tokens, keeping the last <b>${n(v.limits.keepRecent)}</b> word for word. From about ${n(v.limits.pressure)} tokens the agent is reminded to save what matters to its memory blocks first.</p>`
    : `<p class="muted">Its model isn't one this service knows, so the numbers it works out to can't be shown.</p>`
  const compactionCard =
    `<section class="card" id="long-threads"><h2>Long threads</h2>` +
    `<p class="muted">When a thread nears the model's context window, its older messages are summarized so it can keep going. Nothing is deleted: the full thread stays in its records, and the summary only changes what the model is sent. The window is always the model's own.</p>` +
    effective +
    form(
      'compaction',
      `<div class="num"><label for="reserve">Room to leave free</label>` +
        `<input id="reserve" name="reserveTokens" type="number" inputmode="numeric" min="${r.min}" max="${r.max}" step="1" placeholder="${n(DEFAULT_RESERVE_TOKENS)} (default)" value="${v.compaction.reserveTokens ?? ''}">` +
        `<small>Summarize when the thread comes within this many tokens of the window, leaving room for the next reply. More room compacts sooner. Default ${n(DEFAULT_RESERVE_TOKENS)}; never more than a quarter of the window.</small></div>` +
        `<div class="num"><label for="keep">Recent history kept word for word</label>` +
        `<input id="keep" name="keepRecentTokens" type="number" inputmode="numeric" min="${k.min}" max="${k.max}" step="1" placeholder="${n(DEFAULT_KEEP_RECENT_TOKENS)} (default)" value="${v.compaction.keepRecentTokens ?? ''}">` +
        `<small>After summarizing, about this many tokens of the latest messages stay as they were; everything older becomes the summary. More keeps more detail but compacts again sooner. Default ${n(DEFAULT_KEEP_RECENT_TOKENS)}; never more than 30% of the window.</small></div>` +
        `<p class="muted" style="font-size:.85rem">Leave a box empty for the default.</p>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    `</section>`

  // ---- background jobs
  const jobsCard =
    `<section class="card" id="jobs"><h2>Background jobs</h2>` +
    form(
      'jobs',
      `<label class="choice"><input type="checkbox" name="wakeOnJobEnd" value="on"${v.wakeOnJobEnd ? ' checked' : ''}>` +
        `<span>Look over finished jobs<small>When a background job it started ends, it gets a short turn to read the result and note anything worth remembering. That turn can't use tools, and costs a little.</small></span></label>` +
        `<p><button class="small">Save</button></p>`,
    ) +
    `</section>`

  // ---- computers and always-allow rules
  const computerList = v.computers.length
    ? form(
        'computers',
        v.computers
          .map(
            (c) =>
              `<label class="choice"><input type="checkbox" name="computer" value="${esc(c.name)}"${c.allowed ? ' checked' : ''}>` +
              `<span>${esc(c.name)} <span class="status${c.online ? ' up' : ''}"><span class="dot"></span>${c.online ? 'online' : 'offline'}</span></span></label>`,
          )
          .join('') + `<p><button class="small">Save</button></p>`,
      )
    : `<p class="muted">You have no computers yet. <a href="/computers">Add one</a>.</p>`
  const rules = v.alwaysAllowed.length
    ? `<h2 style="margin-top:1rem">Runs without asking</h2>` +
      `<p class="muted">Tools you told it to always allow. Everything else that changes a computer (<code>bash</code>, <code>edit</code>, <code>write</code>) asks you first.</p>` +
      `<ul class="rows">` +
      v.alwaysAllowed
        .map(
          (a) =>
            `<li><span class="what"><code>${esc(a.tool)}</code> on ${esc(a.computer)}</span>` +
            form('revoke', hidden('computer', a.computer) + hidden('tool', a.tool) + `<button class="small" title="Ask before ${esc(a.tool)} on ${esc(a.computer)} again">Ask again</button>`) +
            `</li>`,
        )
        .join('') +
      `</ul>`
    : `<p class="muted" style="margin-top:.75rem">Nothing runs without asking: it asks you before each <code>bash</code>, <code>edit</code> or <code>write</code>.</p>`
  const computersCard =
    `<section class="card" id="computers"><h2>Computers</h2>` +
    `<p class="muted">Where it may read files and run commands. The same as on <a href="/computers">Computers</a>.</p>` +
    computerList +
    rules +
    `</section>`

  // ---- memory blocks
  const blocks = [...v.blocks].sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.label.localeCompare(b.label))
  const blockList = blocks.length
    ? `<ul class="rows">` +
      blocks
        .map(
          (b) =>
            `<li><span class="what"><b>${esc(b.label)}</b>${b.pinned ? '<span class="tag on">pinned</span>' : ''}${b.readOnly ? '<span class="tag">read-only</span>' : ''}` +
            `<small>${esc(b.description || 'No description.')} · ${n(b.value.length)} of ${n(b.limit)} characters</small></span>` +
            form('pin', hidden('label', b.label) + hidden('pinned', b.pinned ? 'off' : 'on') + `<button class="small">${b.pinned ? 'Unpin' : 'Pin'}</button>`) +
            `<details><summary>Show what it says</summary><pre>${esc(b.value) || '<span class="muted">(empty)</span>'}</pre></details></li>`,
        )
        .join('') +
      `</ul>`
    : `<p class="muted">No blocks yet. It makes them as it learns things worth keeping.</p>`
  const blocksCard =
    `<section class="card" id="memory"><h2>Memory blocks</h2>` +
    `<p class="muted">What it remembers across threads. Pinned blocks are shown to it in full every turn; the rest are listed by name, and it reads one when it needs it. The agent writes its blocks itself.</p>` +
    blockList +
    `</section>`

  // ---- script permissions (advanced)
  const policyCard =
    `<section class="card" id="permissions"><details class="advanced"${v.notice?.text.startsWith('Script permissions') ? ' open' : ''}><summary>Script permissions (advanced)</summary>` +
    `<p class="muted">Which XRPC methods its scripts may call. Rules are checked in order and the first match decides: <code>allow</code>, <code>approve</code> (ask you first) or <code>deny</code>. Nothing matched means denied. <code>*</code> matches anything. Account, credential, identity and moderation methods, and generic writes to languid's own records, are never allowed, whatever these say.</p>` +
    `<p>${v.policy === undefined ? 'It uses the default rules.' : 'It uses its own rules.'}</p>` +
    form(
      'policy',
      `<textarea class="code" name="policy" rows="12" spellcheck="false" aria-label="Script permission rules, as JSON">${esc(v.policy ?? v.defaultPolicy)}</textarea>` +
        `<p class="muted" style="font-size:.85rem">Each rule: <code>{"method": "...", "effect": "allow"}</code>, with optional <code>"collection"</code> and <code>"repo": "self"</code> or <code>"network"</code>. At most ${SETTINGS_LIMITS.policyRules} rules.</p>` +
        `<p><button class="small">Save rules</button></p>`,
    ) +
    (v.policy === undefined ? '' : form('policy-default', `<button class="small" title="Forget its own rules and use the default">Use the default rules</button>`)) +
    `</details></section>`

  const about =
    `<section class="card" id="about"><h2>About</h2><dl class="facts">` +
    `<dt>Handle</dt><dd>@${esc(v.handle)}</dd>` +
    `<dt>Name</dt><dd>${esc(v.agent)}</dd>` +
    `<dt>DID</dt><dd><code>${esc(v.did)}</code></dd>` +
    `</dl></section>`

  return page(
    200,
    `Settings · @${v.handle} · Languid`,
    CSS +
      `<p class="crumbs"><a href="${base}">@${esc(v.handle)}</a> /</p>` +
      `<h1>Settings</h1>` +
      `<nav class="jump" aria-label="Sections"><a href="#model">Model</a><a href="#instructions">Instructions</a><a href="#long-threads">Long threads</a><a href="#jobs">Jobs</a><a href="#computers">Computers</a><a href="#memory">Memory</a><a href="#permissions">Permissions</a></nav>` +
      noticeHtml(v.notice) +
      modelCard +
      promptCard +
      compactionCard +
      jobsCard +
      computersCard +
      blocksCard +
      policyCard +
      about +
      `<p><a href="${base}">Back to the chat</a></p>`,
    { path: `/agents/@${v.handle}/settings`, app: true },
  )
}
