// An agent's settings page (`/agents/<name>/settings`): everything about the agent its owner can
// change, in one place. Its model and instructions, how it compacts long threads, whether it wakes
// for finished jobs, which computers it may use and what runs there without asking (per tool, and bash commands), which memory
// blocks it has (read and pinned on the memory page), which records its scripts may write, and (advanced) which methods they may call. Plain forms, no script, like
// the computers and Discord pages.

import type { CompactionSettings } from './compaction.ts'
import { DEFAULT_KEEP_RECENT_TOKENS, DEFAULT_RESERVE_TOKENS } from './compaction.ts'
import { COMMAND_LIMITS, RULE_TOOLS, toolMode, type ComputerRules } from './permissions.ts'
import type { PolicyRule } from './policy.ts'
import type { Block } from './records.ts'
import type { TelemetryStatus } from './telemetry.ts'
import { esc, page, type Page } from './web.ts'

type Notice = { text: string; error?: boolean }

export interface SettingsView {
  agent: string
  /** The display name the owner set, if any. */
  displayName?: string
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
  /** The owner's rules for each computer it may use (none saved means it asks before everything). */
  rules: { computer: string; rules: ComputerRules }[]
  blocks: Block[]
  /** The agent's own script policy as JSON, or undefined when it uses the default. */
  policy?: string
  defaultPolicy: string
  /** The record-write rules in its policy (see isWriteRule), in order. */
  writeRules: PolicyRule[]
  /** Its error reports and whether they're shared; undefined if they couldn't be read. */
  telemetry?: TelemetryStatus
  notice?: Notice
}

/** Bounds the save handler enforces; the form says the same. */
export const SETTINGS_LIMITS = {
  /** app.bsky.actor.profile's own limit on displayName, in characters (graphemes). */
  displayName: 64,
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
  '.rules-for{border-top:1px solid var(--line);padding-top:.6rem;margin-top:.8rem}.rules-for h3{margin:0 0 .3rem;font-size:.95rem}' +
  '.modes{display:grid;gap:.4rem;margin:.4rem 0}' +
  '.mode{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:space-between}.mode small{color:var(--muted);font-size:.85rem}' +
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

  const shown = v.displayName || v.agent

  // ---- name
  const nameCard =
    `<section class="card" id="name"><h2>Name</h2>` +
    `<p class="muted">What it's called in Languid and on its public profile, shown above its handle, <b>${esc(v.handle)}</b>. Its handle stays as it is. Leave it empty to use <b>${esc(v.agent)}</b>.</p>` +
    form(
      'name',
      `<div class="field"><input name="displayName" value="${esc(v.displayName ?? '')}" placeholder="${esc(v.agent)}" maxlength="${SETTINGS_LIMITS.displayName}" aria-label="Display name" autocomplete="off"><button class="small">Save</button></div>`,
    ) +
    `</section>`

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
  const computersCard =
    `<section class="card" id="computers"><h2>Computers</h2>` +
    `<p class="muted">Where it may read files and run commands. The same as on <a href="/computers">Computers</a>.</p>` +
    computerList +
    `</section>`

  // ---- what runs without asking, per computer
  const modeLabel = { ask: 'Ask me first', allow: 'Always allow', deny: 'Never allow' } as const
  const toolHelp: Record<string, string> = { bash: 'run commands', edit: 'edit files', write: 'write files' }
  const ruleForm = (c: { computer: string; rules: ComputerRules }) =>
    `<div class="rules-for"><h3>${esc(c.computer)}</h3>` +
    form(
      'rules',
      hidden('computer', c.computer) +
        `<div class="modes">` +
        RULE_TOOLS.map((tool) => {
          const mode = toolMode(c.rules, tool)
          return (
            `<label class="mode"><span><code>${tool}</code> <small>${toolHelp[tool]}</small></span>` +
            `<select name="tool:${tool}" aria-label="${tool} on ${esc(c.computer)}">` +
            (['ask', 'allow', 'deny'] as const).map((m) => `<option value="${m}"${m === mode ? ' selected' : ''}>${modeLabel[m]}</option>`).join('') +
            `</select></label>`
          )
        }).join('') +
        `</div>` +
        `<div class="num"><label for="allow-${esc(c.computer)}">Commands that run without asking</label>` +
        `<textarea class="code" id="allow-${esc(c.computer)}" name="allowCommands" rows="3" spellcheck="false" placeholder="git status&#10;npm test">${esc(c.rules.allowCommands.join('\n'))}</textarea>` +
        `<small>One per line, by its first words: <code>git status</code> covers <code>git status -s</code> but not <code>git push</code>. A chain (<code>a &amp;&amp; b</code>) runs only if every part is listed; anything with <code>$( )</code>, backticks or <code>&lt; &gt;</code> always asks. Allowing a program allows all it can do (<code>find</code> can delete).</small></div>` +
        `<div class="num"><label for="deny-${esc(c.computer)}">Commands it may never run</label>` +
        `<textarea class="code" id="deny-${esc(c.computer)}" name="denyCommands" rows="3" spellcheck="false" placeholder="rm -rf&#10;git push --force">${esc(c.rules.denyCommands.join('\n'))}</textarea>` +
        `<small>Refused without asking, even with "Allow all". A guard against slips, not a sandbox: it catches the command as written, not one hidden in a script.</small></div>` +
        `<p><button class="small">Save rules for ${esc(c.computer)}</button></p>`,
    ) +
    `</div>`
  const rulesCard =
    `<section class="card" id="rules"><h2>What runs without asking</h2>` +
    `<p class="muted">Reading files never asks. Changing a computer (<code>bash</code>, <code>edit</code>, <code>write</code>) asks you first, in the chat or on Discord, unless a rule here says otherwise. Never beats always, and anything no rule covers asks. "Always allow" on a question saves a rule here. Up to ${COMMAND_LIMITS.perList} commands a list.</p>` +
    (v.rules.length ? v.rules.map(ruleForm).join('') : `<p class="muted">It may use no computers yet, so there's nothing to set.</p>`) +
    `</section>`

  // ---- memory blocks: their own page
  const pinnedCount = v.blocks.filter((b) => b.pinned).length
  const blocksCard =
    `<section class="card" id="memory"><h2>Memory</h2>` +
    `<p>${v.blocks.length ? `${n(v.blocks.length)} block${v.blocks.length === 1 ? '' : 's'}, ${n(pinnedCount)} pinned.` : 'No blocks yet.'} <a href="${base}/memory">Read them and choose what's pinned</a> on its Memory page.</p>` +
    `</section>`

  // ---- record writes
  const whereLabel = (r: PolicyRule) => (r.repo === 'self' ? 'in its own space' : r.repo === 'network' ? 'in its public repo' : 'in its own space and its public repo')
  const writeList = v.writeRules.length
    ? `<ul class="rows">` +
      v.writeRules
        .map(
          (r) =>
            `<li><span class="what"><code>${esc(r.collection!)}${r.rkey ? `/${esc(r.rkey)}` : ''}</code>${r.effect === 'approve' ? '<span class="tag">asks first</span>' : '<span class="tag on">allowed</span>'}` +
            `<small>Create, replace and delete ${r.rkey ? 'that record' : 'these records'} ${whereLabel(r)}</small></span>` +
            form('write-remove', hidden('rule', JSON.stringify(r)) + `<button class="small">Remove</button>`) +
            `</li>`,
        )
        .join('') +
      `</ul>`
    : `<p class="muted">None: its scripts can't write records.</p>`
  const writesCard =
    `<section class="card" id="writes"><h2>Record writes</h2>` +
    `<p class="muted">Collections its scripts may write. Its own space is private to you and it; its public repo (@${esc(v.handle)}) is readable by anyone, so a post there is public. It can never write someone else's repo, or languid's own <code>ai.languid.*</code> records. "Ask me first" asks in the chat or on Discord, like a command.</p>` +
    writeList +
    form(
      'write-add',
      `<div class="num"><label for="write-collection">Collection</label><input id="write-collection" name="collection" placeholder="app.bsky.feed.post" spellcheck="false" autocapitalize="off" required>` +
        `<small>An NSID. <code>*</code> matches anything: <code>app.bsky.feed.*</code>.</small></div>` +
        `<div class="num"><label for="write-rkey">Record key (optional)</label><input id="write-rkey" name="rkey" placeholder="self" spellcheck="false" autocapitalize="off">` +
        `<small>Only this record, like <code>self</code> for a profile. Leave empty for any.</small></div>` +
        `<div class="field"><select name="where" aria-label="Where"><option value="network">In its public repo</option><option value="self">In its own space</option><option value="both">In both</option></select>` +
        `<select name="effect" aria-label="Ask first"><option value="approve">Ask me first</option><option value="allow">Without asking</option></select>` +
        `<button class="small">Allow writes</button></div>`,
    ) +
    `</section>`

  // ---- script permissions (advanced)
  const policyCard =
    `<section class="card" id="permissions"><details class="advanced"${v.notice?.text.startsWith('Script permissions') ? ' open' : ''}><summary>Script permissions (advanced)</summary>` +
    `<p class="muted">Which XRPC methods its scripts may call. Rules are checked in order and the first match decides: <code>allow</code>, <code>approve</code> (ask you first) or <code>deny</code>. Nothing matched means denied. <code>*</code> matches anything. Account, credential, identity and moderation methods, and generic writes to languid's own records, are never allowed, whatever these say.</p>` +
    `<p>${v.policy === undefined ? 'It uses the default rules.' : 'It uses its own rules.'}</p>` +
    form(
      'policy',
      `<textarea class="code" name="policy" rows="12" spellcheck="false" aria-label="Script permission rules, as JSON">${esc(v.policy ?? v.defaultPolicy)}</textarea>` +
        `<p class="muted" style="font-size:.85rem">Each rule: <code>{"method": "...", "effect": "allow"}</code>, with optional <code>"collection"</code>, <code>"rkey"</code> and <code>"repo": "self"</code> or <code>"network"</code>. Writes go to its own space (<code>self</code>) or its public repo (<code>network</code>), never anyone else's. At most ${SETTINGS_LIMITS.policyRules} rules.</p>` +
        `<p><button class="small">Save rules</button></p>`,
    ) +
    (v.policy === undefined ? '' : form('policy-default', `<button class="small" title="Forget its own rules and use the default">Use the default rules</button>`)) +
    `</details></section>`

  // ---- error reports
  const t = v.telemetry
  let reportsCard = ''
  if (t) {
    const who = `<b>@${esc(t.recipient.handle)}</b>`
    const state = t.shared
      ? `<p>Shared with ${who}, who maintains languid. They can read these reports, and nothing else of ${esc(v.agent)}'s.</p>` +
        form('telemetry-stop', `<button class="small">Stop sharing</button>`)
      : (t.sharing ? `<p>Not shared. You said no${t.sharing.decidedAt ? ` on ${esc(t.sharing.decidedAt.slice(0, 10))}` : ''}.</p>` : `<p><b>Share these with ${who}?</b> They maintain languid, and use reports like these to find and fix bugs.</p>`) +
        `<div class="field">` +
        form('telemetry-share', `<button class="small">Share error reports</button>`) +
        (t.sharing ? '' : form('telemetry-stop', `<button class="small">No thanks</button>`)) +
        `</div>`
    const list = t.recent.length
      ? `<ul class="rows">` +
        t.recent
          .map(
            (r) =>
              `<li><span class="what"><code>${esc(r.name)}</code><span class="tag">${esc(r.source)}</span> ${esc(r.message.length > 200 ? r.message.slice(0, 199) + '…' : r.message)}` +
              `<small>${esc(r.createdAt.replace('T', ' ').slice(0, 16))} UTC${r.method ? ` · ${esc(r.method)}` : ''}${r.provider ? ` · ${esc(r.provider)}/${esc(r.model ?? '')}` : ''}${r.version ? ` · ${esc(r.version)}` : ''}</small></span>` +
              (r.stack ? `<details><summary>Stack</summary><pre>${esc(r.stack)}</pre></details>` : '') +
              `</li>`,
          )
          .join('') +
        `</ul>` +
        (t.count > t.recent.length ? `<p class="muted">The latest ${t.recent.length} of ${n(t.count)}.</p>` : '') +
        form('telemetry-clear', `<button class="small">Delete all reports</button>`)
      : `<p class="muted">None so far.</p>`
    reportsCard =
      `<section class="card" id="errors"><h2>Error reports</h2>` +
      `<p class="muted">When something fails for ${esc(v.agent)} (a crash in the CLI, a failed run, an error from its model provider), languid keeps a short report in a space of its own, separate from its memory and messages. A report says what failed and where, with anything that looks like a key, token or password removed. It never holds your messages, prompts or tool output.</p>` +
      state +
      list +
      `</section>`
  }

  const about =
    `<section class="card" id="about"><h2>About</h2><dl class="facts">` +
    `<dt>Display name</dt><dd>${esc(shown)}</dd>` +
    `<dt>Handle</dt><dd>${esc(v.handle)}</dd>` +
    `<dt>Name</dt><dd>${esc(v.agent)}</dd>` +
    `<dt>DID</dt><dd><code>${esc(v.did)}</code></dd>` +
    `</dl></section>`

  return page(
    200,
    `Settings · ${shown} · Languid`,
    CSS +
      `<p class="crumbs"><a href="${base}">${esc(shown)}</a> /</p>` +
      `<h1>Settings</h1>` +
      `<nav class="jump" aria-label="Sections"><a href="#name">Name</a><a href="#model">Model</a><a href="#instructions">Instructions</a><a href="#long-threads">Long threads</a><a href="#jobs">Jobs</a><a href="#computers">Computers</a><a href="#rules">Without asking</a><a href="${base}/memory">Memory</a><a href="#writes">Record writes</a><a href="#permissions">Permissions</a>${t ? '<a href="#errors">Error reports</a>' : ''}</nav>` +
      noticeHtml(v.notice) +
      nameCard +
      modelCard +
      promptCard +
      compactionCard +
      jobsCard +
      computersCard +
      rulesCard +
      blocksCard +
      writesCard +
      policyCard +
      reportsCard +
      about +
      `<p><a href="${base}">Back to the chat</a></p>`,
    { path: `/agents/@${v.handle}/settings`, app: true },
  )
}
