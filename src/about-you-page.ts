// Settings, About you (/profile): one text box with what the owner wants their agents to know about them, which their
// agents read as written (OwnerProfile.note). It starts with their Getting to know you answers in their own voice.
// Share usage with Languid is a switch that saves on its own.

import { esc, page, toPds, type Page } from './web.ts'
import { ABOUT_LIMITS, ownerProfileVoice, type OwnerProfile } from './records.ts'
import { KIT_CSS, kv, notice } from './ui-kit.ts'

const CSS =
  '<style>' +
  '.ay-note{display:flex;flex-direction:column;align-items:flex-start;gap:var(--s-3);margin:0}' +
  '.app-body>main .ay-note textarea{display:block;width:100%;min-height:12rem;padding:var(--s-3) var(--s-4);font:inherit;font-size:var(--t-md);line-height:1.6;resize:vertical}' +
  '.ay-link{font-size:var(--t-sm);color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.ay-link:hover{color:var(--fg);text-decoration-color:currentColor}' +
  '</style>'

const section = (id: string, label: string, body: string) => `<section class="k-sec" id="${id}"><header><h2>${esc(label)}</h2></header>${body}</section>`

export function aboutYouPage(v: { current?: OwnerProfile; notice?: string; error?: string; draft?: string; sharing?: boolean; origin?: string }): Page {
  const text = v.draft ?? (v.current ? ownerProfileVoice(v.current) : '')
  const about = section(
    'about',
    'What your agents know',
    `<form class="ay-note" method="post" action="/profile"><input type="hidden" name="action" value="note">` +
      `<textarea id="about-note" name="note" aria-label="What your agents know about you" maxlength="${ABOUT_LIMITS.note}" placeholder="Your name, your work, your time zone, how you like to work">${esc(text)}</textarea>` +
      `<button class="k-primary">Save</button></form>`,
  )
  // Share usage with Languid (src/visits.ts, src/client-errors.ts): off until they turn it on. The switch posts at once.
  const on = !!v.sharing
  const sharing = section(
    'sharing',
    'Sharing',
    kv([
      [
        'Share usage with Languid',
        `<form method="post" action="/profile"><input type="hidden" name="action" value="telemetry"><input type="hidden" name="telemetry" value="${on ? 'off' : 'on'}">` +
          `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="Share usage with Languid"><span class="track" aria-hidden="true"></span><span class="lbl">${on ? 'On' : 'Off'}</span></button></form>` +
          `<a class="ay-link" href="/what-we-collect">What’s collected</a>`,
      ],
    ]),
  )
  const shown = v.error ? { text: v.error, error: true } : v.notice ? { text: v.notice } : undefined
  return page(200, 'About you · Languid', `${KIT_CSS}${CSS}<div class="k-head"><div><h1>About you</h1></div></div>${notice(shown)}${about}${sharing}`, {
    app: true,
    settings: true,
    ...(v.origin ? { formAction: toPds(v.origin) } : {}),
  })
}
