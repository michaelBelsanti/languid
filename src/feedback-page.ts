// `/feedback`: the owner tells Languid's maintainer something, from any app page. It goes the way an
// agent's own feedback goes (src/telemetry.ts), saved with the agent the owner picks, marked as the
// owner's and with the page they came from. Plain form, no script.

import { FEEDBACK_KINDS, type FeedbackKind } from './telemetry.ts'
import { KIT_CSS, notice } from './ui-kit.ts'
import { agentBase, esc, page, type Page } from './web.ts'

export interface FeedbackView {
  /** The owner's agents, in sidebar order, with whether each one's feedback reaches the maintainer. */
  agents: { name: string; displayName: string; shared: boolean }[]
  /** The agent picked at first. */
  agent?: string
  /** The app page they came from, when known. */
  from?: string
  notice?: { text: string; error?: boolean }
}

const KIND_LABELS: Record<FeedbackKind, string> = { bug: 'Something broke', idea: 'An idea', other: 'Something else' }

const CSS =
  '<style>' +
  '.fb{max-width:46rem;display:grid;gap:var(--s-5)}' +
  '.fb textarea{display:block;width:100%;min-height:9rem;box-sizing:border-box}' +
  '.fb .k-kv select{min-width:12rem}' +
  '.app-body>main .fb .share{display:none;justify-content:flex-start;align-items:flex-start;gap:var(--s-3);margin:0;padding:0 var(--s-2);font-size:var(--t-sm);cursor:pointer}' +
  '.fb .share input{flex:none;width:1rem;margin:.2rem 0 0}.fb .share span{flex:1 1 auto;min-width:0}' +
  '.fb .share span small{display:block;color:var(--muted);font-size:var(--t-sm)}' +
  // The share box shows only while the picked agent's feedback isn't shared yet.
  '.app-body>main .fb:has(option[data-unshared]:checked) .share,.app-body>main .fb:has(input[name=agent][data-unshared]) .share{display:flex}' +
  '.fb .acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-4)}.fb .acts a{font-size:var(--t-sm);color:var(--muted)}' +
  '</style>'

export function feedbackPage(v: FeedbackView): Page {
  const back = v.from ? `<a href="${esc(v.from)}">Back to where you were</a>` : ''
  const head = `<div class="k-head"><div><h1>Send feedback</h1><p>Tell Languid what works, what breaks and what you’d like.</p></div></div>`
  if (!v.agents.length) {
    return page(200, 'Send feedback · Languid', KIT_CSS + CSS + head + notice(v.notice) + `<div class="k-next"><p><b>Make an agent first</b><span>Feedback goes along with one of your agents.</span></p><a class="k-btn k-primary" href="/agents/new">New agent</a></div>`, { path: '/feedback', app: true })
  }
  const picked = v.agents.find((a) => a.name === v.agent) ?? v.agents[0]
  const unshared = (a: { shared: boolean }) => (a.shared ? '' : ' data-unshared')
  const agentField =
    v.agents.length === 1
      ? `<input type="hidden" name="agent" value="${esc(picked.name)}"${unshared(picked)}>${esc(picked.displayName)}`
      : `<select name="agent" aria-label="Agent">${v.agents.map((a) => `<option value="${esc(a.name)}"${a === picked ? ' selected' : ''}${unshared(a)}>${esc(a.displayName)}</option>`).join('')}</select>`
  const kinds = `<select name="kind" aria-label="Kind">${FEEDBACK_KINDS.map((k) => `<option value="${k}"${k === 'other' ? ' selected' : ''}>${esc(KIND_LABELS[k])}</option>`).join('')}</select>`
  const settings = v.agents.length === 1 ? `${agentBase(picked.name)}/settings` : ''
  return page(
    200,
    'Send feedback · Languid',
    KIT_CSS +
      CSS +
      head +
      notice(v.notice) +
      `<form class="fb" method="post" action="/feedback">` +
      (v.from ? `<input type="hidden" name="from" value="${esc(v.from)}">` : '') +
      `<textarea name="text" aria-label="What should we know?" placeholder="What should we know?" maxlength="4000" required></textarea>` +
      `<dl class="k-kv"><div><dt>Kind</dt><dd>${kinds}</dd></div><div><dt>Agent</dt><dd>${agentField}</dd></div></dl>` +
      `<label class="share"><input type="checkbox" name="share" value="1" checked><span>Share this agent’s feedback and error reports with Languid` +
      `<small>You can turn this off in ${settings ? `<a href="${esc(settings)}">your agent’s settings</a>` : 'your agent’s settings'}.</small></span></label>` +
      `<div class="acts"><button class="k-primary">Send feedback</button>${back}</div>` +
      `</form>`,
    { path: '/feedback', app: true },
  )
}
