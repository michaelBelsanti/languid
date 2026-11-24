// `/feedback`: the no-script fallback for the feedback box app pages open from the megaphone (NAV_JS
// in src/web.ts). One box and Send; it goes with the agent the page they came from is about, else
// their first, the way an agent's own feedback goes (src/telemetry.ts).

import { KIT_CSS, notice } from './ui-kit.ts'
import { esc, page, type Page } from './web.ts'

export interface FeedbackView {
  /** The agent it goes with, and whether that agent's feedback is shared yet. */
  agent?: { name: string; displayName: string; shared: boolean }
  /** The app page they came from, when known. */
  from?: string
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.fb{max-width:32rem;display:grid;gap:var(--s-3)}' +
  '.fb textarea{display:block;width:100%;min-height:8rem;box-sizing:border-box}' +
  '.fb .k-tip{margin:0}.fb .acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-4)}.fb .acts a{font-size:var(--t-sm);color:var(--muted)}' +
  '</style>'

/** The line under the box while sending will also share the agent's feedback. */
export const shareLine = (name: string) => `Sending also shares ${name}’s feedback with Languid.`

export function feedbackPage(v: FeedbackView): Page {
  const back = v.from ? `<a href="${esc(v.from)}">Back</a>` : ''
  const head = `<div class="k-head"><div><h1>Send feedback</h1></div></div>`
  const body = v.agent
    ? `<form class="fb" method="post" action="/feedback">` +
      (v.from ? `<input type="hidden" name="from" value="${esc(v.from)}">` : '') +
      `<textarea name="text" aria-label="What should we know?" placeholder="What should we know?" maxlength="4000" required></textarea>` +
      (v.agent.shared ? '' : `<p class="k-tip">${esc(shareLine(v.agent.displayName))}</p>`) +
      `<div class="acts"><button class="k-primary">Send</button>${back}</div></form>`
    : `<div class="k-next"><p><b>Make an agent first</b><span>Feedback goes along with one of your agents.</span></p><a class="k-btn k-primary" href="/agents/new">New agent</a></div>`
  return page(200, 'Send feedback · Languid', KIT_CSS + CSS + head + notice(v.notice) + body, { path: '/feedback', app: true })
}
