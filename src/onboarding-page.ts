// Sign-in, landing, welcome, account setup, new agent, invite, and error HTML pages.

import { pdsAccountsOpen } from './agent-tier.ts'
import fs from 'node:fs'
import { publishedClientRelease, renderClientInstaller } from './client-release.ts'
import { RISK_DOCS, RISK_LINES, RISK_TITLE } from './computer-risk.ts'
import { HOME_JS_HREF, homeMain, type HomeView } from './home-page.ts'
import { LANDING_GARDEN_STYLE, landingGarden } from './landing-garden.ts'
import { LANDING_VIGNETTES } from './landing-vignettes.ts'
import { DEFAULT_SERVICE } from './state.ts'
import {
  ART_404,
  COPY_INNER,
  DESCRIPTION,
  DISPLAY,
  FAVICON_HREF,
  ICON_CHECK,
  LOGO,
  MONO,
  PRELOAD,
  SANS,
  SNAIL,
  SOURCE_URL,
  STYLE_LINK,
  TOKENS_DARK,
  TOKENS_LIGHT,
  esc,
  headers,
  sentence,
  type Page,
} from './web-assets.ts'
import { DOCS_JS_HREF, WELCOME_JS_HREF } from './web-scripts.ts'
import { page } from './web.ts'
import { getEnv, processEnv } from './config.ts'

/**
 * New agent, on its own page (the switcher's last row): the welcome page's question and cards (accountChoices), so a
 * second agent is made the way the first was. A new account on Languid is picked; out of free agents, it's left out.
 */
export function newAgentPage(v: {
  error?: string
  /** Their own handle, when sign-in can run it as an agent and it doesn't already. */
  selfHandle?: string
  /** Why Languid won't make another account for them, if it won't. */
  refused?: { error: string; message: string }
  linkOffer?: boolean
  name?: string
  handle?: string
  suggestions?: string[]
  domain?: string
  where?: AgentHome
  account?: string
  /** What a new Familiar costs them, when it isn't free. */
  familiarPrice?: string
  /** A status line, like their Familiar plan having just started. */
  notice?: string
}): Page {
  const title = 'New agent · Languid'
  const error = v.error ? `<p class="notice error" role="alert">${esc(v.error)}</p>` : v.notice ? `<p class="notice" role="status">${esc(v.notice)}</p>` : ''
  // At the cap: say so, with no form.
  if (v.refused?.error === 'AgentLimit') return page(200, title, `<h1>New agent</h1><p class="notice">${esc(sentence(v.refused.message).replace(/([^.])$/, '$1.'))}</p>`, { app: true })
  const hosted = !v.refused
  const refusal = v.refused && !(v.refused.error === 'AgentAccountsClosed' && (v.selfHandle || v.linkOffer)) ? `<p class="notice">${esc(sentence(v.refused.message).replace(/([^.])$/, '$1.'))}</p>` : ''
  if (!hosted && !v.selfHandle && !v.linkOffer) return page(200, title, `<h1>New agent</h1>${error}${refusal}`, { app: true })
  // Their own account is the default whenever it's on offer (Cameron, 2026-12-03: push people to their own agent).
  const where: AgentHome =
    v.where === 'existing' && v.linkOffer ? 'existing' : v.where === 'new' && hosted ? 'new' : v.selfHandle ? 'self' : hosted ? 'new' : 'existing'
  const name = (v.name ?? '').trim() || v.suggestions?.[0] || ''
  const one = hosted && !v.selfHandle && !v.linkOffer
  const choices = accountChoices({
    name, handle: v.handle ?? handleFromName(name), where, base: '/agents/new', labelledBy: 'na-ask', hosted,
    ...(v.suggestions ? { suggestions: v.suggestions } : {}), ...(v.domain !== undefined ? { domain: v.domain } : {}), ...(v.account ? { account: v.account } : {}),
    ...(v.selfHandle ? { selfHandle: v.selfHandle } : {}), ...(v.linkOffer ? { linkOffer: true } : {}),
    ...(v.familiarPrice ? { familiarPrice: v.familiarPrice } : {}),
  })
  return page(
    200,
    title,
    `<style>${ACCOUNT_CHOICE_STYLE}.na-form{max-width:32rem}.na-form .wl-accts{margin-top:var(--s-5)}.na-foot{margin:var(--s-5) 0 0}</style>` +
      `<h1 id="na-ask">${one ? 'Name your agent.' : 'Where does your agent live?'}</h1>${error}${refusal}` +
      `<form class="wl-name na-form" id="new-agent" method="post" action="/agents/new">${choices}<p class="na-foot"><button class="k-primary">Make agent</button></p></form>` +
      `<script src="${WELCOME_JS_HREF}" defer></script>`,
    // Make agent may go on to Stripe Checkout (a Familiar) or the account's own host (Your account).
    { app: true, script: true, formAction: "'self' https:" },
  )
}


let handleExample = '.languid.ai'
/** The sign-in forms' example handle: you + this service's own handle domain (".test" on a dev PDS). */
export function setHandleExample(domain: string) {
  handleExample = domain.startsWith('.') ? domain : `.${domain}`
}

/** The two paths in: signing in with an account, or making one here first. Both end on the agent. */
const SIGN_IN_STEPS = ['Sign in', 'Allow Languid', 'Your agent']
const CREATE_STEPS = ['Create account', 'Sign in', 'Your agent']

/**
 * A stepped card: the steps in a rail (done ones checked, the current one marked), and a pane that is
 * one form, ending in a footer bar with Back and the one filled button (Enter submits it).
 */
export function flowPage(o: { title: string; steps: string[]; current: number; body: string; action: string; submit: string; back?: string; status?: number; formAction?: string; script?: 'signin'; method?: 'get' | 'post'; headers?: Record<string, string> }): Page {
  const rail = o.steps
    .map((name, i) => `<li${i < o.current ? ' class="done"' : ''}${i === o.current ? ' aria-current="step"' : ''}><span class="n" aria-hidden="true">${i < o.current ? ICON_CHECK : i + 1}</span>${esc(name)}</li>`)
    .join('')
  return page(
    o.status ?? 200,
    `${o.title} · Languid`,
    (o.steps.length ? `<div class="flow"><ol class="steps" aria-label="Steps">${rail}</ol>` : '<div class="flow single">') +
      `<form class="pane" method="${o.method ?? 'post'}" action="${esc(o.action)}">${o.body}` +
      `<div class="flow-foot"><a href="${esc(o.back ?? '/')}">Back</a><button>${esc(o.submit)}<kbd aria-hidden="true">↵</kbd></button></div></form></div>` +
      (o.script ? `<script src="${DOCS_JS_HREF}" defer></script>` : ''),
    { formAction: o.formAction, nav: '', path: '', footer: false, ...(o.script ? { script: o.script } : {}), ...(o.headers ? { headers: o.headers } : {}) },
  )
}

/** The handle field inside a stepped card: a label, an @, and the suggestions as you type. */
function flowHandleField(handle: string): string {
  return (
    `<label class="field" for="handle">Bluesky or Atmosphere handle<span class="affix handle-box"><span aria-hidden="true">@</span>` +
    `<input name="handle" id="handle" placeholder="you.bsky.social" value="${esc(handle)}" ` +
    `role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="handle-list" ` +
    `autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>` +
    `<ul class="suggest" id="handle-list" role="listbox" aria-label="Accounts" hidden></ul></span></label>`
  )
}

/**
 * The handle field: an @ before it, and suggestions from /oauth/typeahead as you type (docs.js), each
 * with its avatar, name and handle. A combobox: arrows move through them, Enter or a click signs in as
 * that account, Escape closes them. Without scripts it's a plain field.
 */
function signInForm(handle: string, next?: string): string {
  return (
    `<form class="signin" method="post" action="/oauth/web/start">` +
    (next ? `<input type="hidden" name="next" value="${esc(next)}">` : '') +
    // Names the account people already have (Cameron, 2026-12-11): any Bluesky handle signs in, nothing new to make.
    `<label class="account" for="handle">Sign in with your Bluesky or Atmosphere account</label>` +
    `<div class="handle-box"><span class="at" aria-hidden="true">@</span>` +
    `<input name="handle" id="handle" placeholder="you.bsky.social" value="${esc(handle)}" ` +
    `role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="handle-list" ` +
    `autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>` +
    `<ul class="suggest" id="handle-list" role="listbox" aria-label="Accounts" hidden></ul></div>` +
    `<button>Sign in</button></form>`
  )
}

/**
 * A new account for someone who has none: one quiet button to /signup, which makes it on this
 * service's own server and then signs in. (POST /oauth/web/create makes one at another host; no UI.)
 */
function createAccountForm(): string {
  // New accounts on Languid's PDS closed (Cameron, 2026-12-13): an account of their own, made at Bluesky.
  if (!pdsAccountsOpen()) return `<form class="create" method="get" action="https://bsky.app/"><button>Get a Bluesky account</button></form>`
  return `<form class="create" method="get" action="/signup"><button>Create an account</button></form>`
}

/**
 * The landing page. `signIn` is the service's origin when sign-in is on, or why it is off.
 * `error` and `handle` come back from a failed attempt so the form can be fixed and resent.
 */
/** Languid's communities, Discord first (Cameron, 2026-12-11): on the official service's front page. */
export const COMMUNITY_LINKS: [string, string][] = [['Discord', 'https://discord.gg/w9vX8B8Qs9'], ['Colibri', 'https://colibri.social/invite/did:plc:s3lu6wxefwrsqcz275qvrxc5/cgzs6Zz9oK']]

export function landingPage(
  signIn: { origin: string } | { reason: string } | { elsewhere: string },
  attempt: { error?: string; handle?: string; status?: number; add?: boolean; note?: string; notInvited?: boolean; /** A path on this site to go to once signed in (/plans). */ next?: string } = {},
): Page {
  let form: string
  let formAction: string | undefined
  if ('elsewhere' in signIn) {
    // Reached under another name (a tailnet address, say): sign-in only works on the service's origin.
    form = `<p>Sign in at <a href="${esc(signIn.elsewhere)}/">${esc(new URL(signIn.elsewhere).host)}</a>.</p>`
  } else if ('origin' in signIn) {
    // The form posts here, then the service redirects to the owner's PDS, which can be any HTTPS
    // origin (or http on a loopback dev stack).
    formAction = signIn.origin.startsWith('http:') ? "'self' https: http:" : "'self' https:"
    // One column (Cameron, 2026-12-08: "everything's just kind of weirdly aligned"): field, Sign in, Create an account, one width.
    form =
      `<div class="auth">` +
      (attempt.error ? `<p class="error" role="alert">${esc(sentence(attempt.error))}${attempt.notInvited && !INVITES_FROM ? ' Ask whoever runs this service for an invite.' : ''}</p>` : '') +
      (attempt.note ? `<p class="notice" role="status">${esc(attempt.note)}</p>` : '') +
      signInForm(attempt.handle ?? '', attempt.next) +
      // Open sign-in: anyone with an atproto account comes in, so a new person can make one on the way.
      (getEnv('LANGUID_OPEN_SIGNIN') === '1' ? createAccountForm() : '') +
      // The password is typed on the account's own sign-in page; accounts on this service's server reset it here.
      `<p class="forgot"><a href="/forgot-password">Forgot password?</a></p></div>`
  } else {
    form = `<p class="muted">Sign-in isn't available on this service: ${esc(signIn.reason)}.</p>`
  }
  if (attempt.add && 'origin' in signIn)
    return flowPage({
      title: 'Add another account',
      steps: SIGN_IN_STEPS,
      current: 0,
      status: attempt.status,
      action: '/oauth/web/start',
      submit: 'Sign in',
      formAction,
      script: 'signin',
      body: `<h1>Add another account</h1>` + (attempt.error ? `<p class="error" role="alert">${esc(sentence(attempt.error))}</p>` : '') + flowHandleField(attempt.handle ?? ''),
    })
  if (attempt.add) return page(attempt.status ?? 200, 'Languid', form, { nav: '', path: '', footer: false })
  const origin = 'origin' in signIn ? signIn.origin : DEFAULT_SERVICE
  const install = installCommand(origin)
  const nav = `<a href="/docs">Docs</a>` + (SOURCE_URL ? `<a href="${esc(SOURCE_URL)}">Source</a>` : '')
  return page(
    attempt.status ?? 200,
    'Languid',
    `<section class="hero" id="sign-in">${LANDING_GARDEN}<p class="lede">Your agent, everywhere.</p>` +
      `<h1>AI at a human pace</h1><p class="sub">Every conversation and memory in one place, on any model.</p>${form}` +
      // Without open sign-in (a self-hosted install), a new person gets in with an invite link (src/server.ts signupRequest).
      (getEnv('LANGUID_OPEN_SIGNIN') !== '1' && 'origin' in signIn
        ? `<p class="invite">New here? This Languid is invite-only. ${INVITES_FROM ? `Ask ${bluesky(INVITES_FROM)} for an invite link.` : 'Ask whoever runs it for an invite link.'}</p>`
        : '') +
      `</section>` +
      // Bands alternate down the page (Cameron, 2026-12-10: "light background above the ground line ... a large dark block underneath").
      `<div class="band"><ul class="units" aria-label="What you get">${LANDING_UNITS.map((u, i) => `<li>${LANDING_VIGNETTES[i] ?? ''}${esc(u)}</li>`).join('')}</ul>` +
      `<figure class="scene" aria-hidden="true">${LANDING_SCENE}</figure></div>` +
      `<section class="points" aria-label="What Languid is">${LANDING_POINTS.map(
        ([art, title, text]) => `<div class="point"><svg viewBox="0 0 100 100" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${art}</g></svg><h2>${esc(title)}</h2><p>${text}</p></div>`,
      ).join('')}</section>` +
      `<div class="band band-end">` +
      (install
        ? `<section class="start"><h2>Prefer the terminal?</h2><div class="cmd"><pre><code>${esc(install)}</code></pre><button type="button" class="copy" aria-label="Copy command" hidden>${COPY_INNER}</button></div>` +
          `<p>Optional: install the <code>languid</code> command to chat from a terminal and let your agent work on your computer. Everything else works in the browser.</p></section>`
        : '') +
      `<footer class="foot">${officialService() ? '' : `<p>A self-hosted install at ${esc(new URL(origin).host)}.</p>`}` +
      `<p class="links"><a href="/docs">Docs</a><a href="/llms.txt">llms.txt</a>` +
      (officialService() ? COMMUNITY_LINKS.map(([name, url]) => `<a href="${url}">${name}</a>`).join('') : '') +
      (SOURCE_URL ? `<span><a href="${esc(SOURCE_URL)}">Source code</a> · MIT</span>` : '') +
      `</p></footer></div><script src="${DOCS_JS_HREF}" defer></script>`,
    { formAction, nav, path: '', footer: false, bodyClass: 'landing', style: LANDING_STYLE + LANDING_GARDEN_STYLE, script: 'signin' },
  )
}

/** Three short units under the hero (Cameron, 2026-12-07). */
const LANDING_UNITS = ['Yours, wherever you go.', 'Long and short term memory.', 'At home in every app.']

/** What Languid does beyond the three units, one line each (Cameron, 2026-12-07). Icons on the Foot and shell grid. */
const LANDING_POINTS: [art: string, title: string, text: string][] = [
  [
    '<path d="M10 84H90"/><path d="M22 84V30M78 84V30"/><path d="M19 30Q22 25 25 30M75 30Q78 25 81 30"/><rect x="28" y="40" width="44" height="36" rx="2"/><path d="M39 40V76M50 40V76M61 40V76"/><path d="M72 55H83"/><circle cx="83" cy="55" r="2.5"/>',
    'Permissions for every app',
    'Always, Ask or Never, per app and per kind of data.',
  ],
  [
    '<path d="M26 34V28H84V66H80"/><rect x="18" y="34" width="62" height="44" rx="2"/><path d="M18 36 38 52M80 36 60 52"/><path d="M49 34V78M18 56H80"/><path d="M49 56C40 44 33 52 49 56C65 52 58 44 49 56"/><path d="M49 56 42 66M49 56 56 66"/>',
    'Your history, ready to train on',
    'Download any conversation as a trajectory.',
  ],
  [
    '<path d="M68 36 80 14"/><rect x="14" y="36" width="72" height="44" rx="9"/><circle cx="37" cy="58" r="13"/><path d="M29 53H45M27 58H47M29 63H45"/><circle cx="67" cy="52" r="7"/><path d="M67 52 71 47"/><circle cx="62" cy="70" r="2.5"/><circle cx="73" cy="70" r="2.5"/><path d="M24 80V86M76 80V86"/>',
    'Use the model you like',
    'Inkling 2 Small, or your ChatGPT, Grok, Anthropic or OpenRouter account.',
  ],
  [
    '<path d="M38 36Q34 26 44 26Q48 17 58 21Q68 19 68 28Q75 30 71 36Z"/><rect x="26" y="48" width="48" height="31" rx="2"/><path d="M19 80H81L87 86H13Z"/>',
    'Works on your computers',
    'Connect one with a single command. Hand coding work to Claude Code.',
  ],
  [
    '<path d="M72 12A12 12 0 1 0 85 30A9.5 9.5 0 1 1 72 12Z"/><circle cx="44" cy="58" r="24"/><path d="M44 58V43M44 58 54 64"/><path d="M44 36V39M44 77V80M22 58H25M63 58H66"/><path d="M32 84 28 89M56 84 60 89"/>',
    'Your agent works on a schedule',
    'A time, a change or a link wakes your agent.',
  ],
  [
    '<path d="M10 84H90"/><path d="M16 84V72H36V58H56V44H76V84"/><path d="M68 44V16"/><path d="M68 16 83 21.5 68 27"/>',
    'Tasks that finish',
    'Long jobs run in the background and report back.',
  ],
  [
    '<path d="M4 50H12"/><rect x="12" y="40" width="22" height="20" rx="4"/><path d="M34 45H42M34 55H42"/><rect x="56" y="38" width="24" height="24" rx="4"/><path d="M60 45H64M60 55H64"/><path d="M80 50H96"/><path d="M49 34 47 29M49 66 51 71"/>',
    'An open API',
    'Everything the web app does, your code can do.',
  ],
  [
    '<path d="M18 84V48L50 22 82 48V84Z"/><path d="M18 60H82"/><path d="M34 35V60M66 35V60M50 22V60"/><path d="M44 84V68H56V84"/><path d="M28 84Q28 76 24 72M28 84Q30 76 34 74"/>',
    'Host Languid yourself',
    'MIT.',
  ],
]

/**
 * The landing's drawing, in the vaguepost style: the tailless snail on the ground, a butterfly (a nod
 * to atproto's home, not its logo) away along a dotted trail, and a flower ahead. Pen-weight lines.
 */
const LANDING_SCENE =
  `<svg viewBox="0 0 720 160" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path class="thin" d="M16 152H704M60 152Q57 147 51 144M60 152Q60 146 60 141M60 152Q63 147 69 144M668 152Q665 147 659 144M668 152Q668 146 668 141M668 152Q671 147 677 144"/><g transform="translate(120 65.6) scale(1.6)"><path d="M24.12 32.05 L23.90 32.08 L23.68 32.12 L23.46 32.18 L23.24 32.26 L23.02 32.35 L22.80 32.46 L22.59 32.59 L22.38 32.73 L22.17 32.89 L21.98 33.06 L21.78 33.25 L21.60 33.45 L21.43 33.67 L21.27 33.90 L21.12 34.15 L20.98 34.41 L20.86 34.68 L20.76 34.96 L20.67 35.26 L20.59 35.56 L20.54 35.88 L20.50 36.20 L20.48 36.53 L20.48 36.86 L20.50 37.20 L20.54 37.54 L20.61 37.89 L20.69 38.23 L20.80 38.57 L20.93 38.92 L21.08 39.25 L21.25 39.59 L21.45 39.91 L21.67 40.23 L21.90 40.54 L22.16 40.84 L22.44 41.13 L22.75 41.40 L23.07 41.66 L23.40 41.90 L23.76 42.13 L24.14 42.34 L24.53 42.52 L24.93 42.69 L25.35 42.83 L25.78 42.95 L26.22 43.05 L26.68 43.12 L27.14 43.17 L27.61 43.19 L28.08 43.18 L28.56 43.14 L29.04 43.08 L29.52 42.99 L30.00 42.87 L30.48 42.72 L30.95 42.54 L31.42 42.33 L31.88 42.10 L32.33 41.83 L32.77 41.54 L33.19 41.22 L33.60 40.87 L34.00 40.49 L34.37 40.09 L34.72 39.67 L35.06 39.22 L35.37 38.75 L35.65 38.25 L35.91 37.74 L36.14 37.21 L36.34 36.66 L36.52 36.09 L36.66 35.52 L36.77 34.92 L36.84 34.32 L36.88 33.71 L36.89 33.10 L36.86 32.47 L36.80 31.85 L36.70 31.22 L36.56 30.60 L36.39 29.98 L36.18 29.37 L35.94 28.76 L35.66 28.16 L35.34 27.58 L34.99 27.01 L34.60 26.46 L34.18 25.92 L33.73 25.41 L33.24 24.92 L32.72 24.45 L32.18 24.01 L31.60 23.60 L31.00 23.22 L30.37 22.87 L29.72 22.55 L29.05 22.27 L28.36 22.03 L27.65 21.82 L26.92 21.65 L26.19 21.52 L25.44 21.44 L24.68 21.39 L23.91 21.39 L23.14 21.43 L22.37 21.52 L21.60 21.65 L20.83 21.82 L20.07 22.04 L19.32 22.30 L18.57 22.61 L17.85 22.96 L17.13 23.35 L16.44 23.78 L15.77 24.26 L15.12 24.78 L14.49 25.33 L13.90 25.93 L13.34 26.55 L12.80 27.22 L12.31 27.92 L11.85 28.65 L11.43 29.40 L11.05 30.19 L10.71 31.00 L10.42 31.83 L10.17 32.68 L9.97 33.55 L9.82 34.44 L9.72 35.34 L9.66 36.25 L9.66 37.16 L9.71 38.08 L9.81 39.00 L9.97 39.92 L10.17 40.83 L10.43 41.74 L10.74 42.63 L11.10 43.51 L11.51 44.38 L11.98 45.22 L12.49 46.04 L13.05 46.84 L13.65 47.61 L14.31 48.34 L15.00 49.04 L15.74 49.71 L16.52 50.34 L17.34 50.92 L18.19 51.47 L19.08 51.96 L19.99 52.41 L20.94 52.81 L21.91 53.16 L22.91 53.45 L23.92 53.69 L24.95 53.87 L26.00 54.00"/><path d="M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"/><path d="M53 45 C53 39 56 35 57 31"/></g><path class="dots" d="M221.2 105.2C250 70 300 118 340 84C372 56 360 34 392 30C412 28 428 38 446 36"/><g transform="rotate(-12 470 34)"><path d="M470 34C466.8 18 454 10 447.6 14.8C442.8 19.6 450.8 30.8 470 34"/><path d="M470 34C454 34 450.8 43.6 455.6 48.4C460.4 53.2 468.4 46.8 470 34"/><path d="M470 34C473.2 18 486 10 492.4 14.8C497.2 19.6 489.2 30.8 470 34"/><path d="M470 34C486 34 489.2 43.6 484.4 48.4C479.6 53.2 471.6 46.8 470 34"/></g><g transform="translate(590 152) scale(1.15) translate(-128 -144)"><path d="M128 144 C128 89 132 34 111 36 C105 37 100 42 97 48"/><path d="M128.5 114 C134 104 144 104 148 108 C142 116 134 116 128.5 114"/><path d="M102.00 55.12 C110.49 49.34 115.35 64.32 105.08 64.63 C113.21 70.91 100.47 80.17 97.00 70.50 C93.53 80.17 80.79 70.91 88.92 64.63 C78.65 64.32 83.51 49.34 92.00 55.12 C89.12 45.26 104.88 45.26 102.00 55.12 Z"/><circle cx="97" cy="62" r="1.8" fill="currentColor" stroke="none"/></g></svg>`

/** The garden behind the hero (src/landing-garden.ts): its ground line stands where the units' hairline was. */
const LANDING_GARDEN = landingGarden(SNAIL)

const LANDING_STYLE = [
  'body.landing{max-width:68rem;padding:1.5rem 1.5rem 2.5rem}',
  'body.landing>hr{display:none}',
  'body.landing header nav{display:flex;gap:var(--s-5);font-size:var(--t-sm)}',
  'body.landing header nav a{color:var(--muted);text-decoration:none}body.landing header nav a:hover{color:var(--fg)}',
  'body.landing a{transition:none}',
  // Centered (Cameron, 2026-12-09: "could we center this stuff"): kicker, heading and the sign-in column on the page's axis.
  '.hero{display:grid;justify-items:center;text-align:center;gap:var(--s-5);margin:clamp(2rem,min(10vw,9vh),7rem) 0 0}',
  '.hero .lede{margin:0 0 calc(var(--s-3) - var(--s-5));font-size:var(--t-lg);color:var(--ink2)}',
  `.hero h1{margin:0;font-family:${DISPLAY};font-weight:var(--w-regular);font-size:clamp(2.5rem,min(7vw,11vh),5.25rem);line-height:1.04;letter-spacing:-.01em;max-width:15ch;text-wrap:balance}`,
  // In a short window (a laptop, a zoomed browser) the hero tightens so Marshell stays on the first screen.
  '@media (max-height:52rem) and (min-width:40.01rem){.hero{gap:var(--s-4)}.hero h1{font-size:clamp(2.5rem,min(7vw,9vh),5.25rem)}.hero .sub{margin-top:0}}',
  '@media (max-height:40rem) and (min-width:40.01rem){.hero{gap:var(--s-3)}.hero h1{font-size:clamp(2.5rem,min(7vw,8vh),5.25rem)}.hero .sub{font-size:var(--t-md)}}',
  // Portability under the heading (Cameron, 2026-12-11: "ship it").
  '.hero .sub{margin:calc(var(--s-4) - var(--s-5)) 0 0;max-width:34ch;font-size:var(--t-lg);line-height:1.45;color:var(--ink2);text-wrap:balance}',
  // The sign-in block is one column: the field, Sign in (the one filled pill), Create an account (outline), all one width,
  // --s-2 apart; Forgot password? centered under them. A form's error or note sits at the top of the column.
  '.hero .auth{display:grid;gap:var(--s-2);width:100%;max-width:22rem;margin-top:var(--s-4);text-align:left}',
  '.hero .auth form{margin:0}.hero .auth form.signin{display:grid;gap:var(--s-2)}',
  '.hero .auth form.signin input{height:var(--control);font-size:var(--t-sm)}',
  '.hero .auth label.account{justify-self:center;margin:0 0 var(--s-1);padding:0 var(--s-2);background:var(--bg);text-align:center;font-size:var(--t-sm);font-weight:var(--w-medium);color:var(--fg)}',
  '.hero .auth button{width:100%;justify-content:center}',
  // The controls stand on the garden: solid page colour behind each, so no line shows through.
  '.hero .auth form.signin input{background:var(--bg)}',
  '.hero form.create button{border-color:var(--muted);background:var(--bg)}.hero form.create button:hover{border-color:var(--fg);background:linear-gradient(var(--tint),var(--tint)) var(--bg)}',,
  '.hero .auth :is(.error,.notice){margin:0 0 var(--s-2);justify-self:center}',
  '.hero .forgot{margin:var(--s-2) 0 0;text-align:center;font-size:var(--t-sm)}.hero .forgot a{color:var(--muted);text-decoration:none}.hero .forgot a:hover{color:var(--fg)}',
  '.hero .invite{margin:0;font-size:var(--t-sm);color:var(--muted)}',
  '.units{list-style:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s-6);margin:clamp(2.5rem,6vw,4rem) 0 0;padding:0}',
  `.units li{margin:0;font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-sm);line-height:1.2;color:var(--fg)}`,
  // Each unit's drawing stands in for the list dash.
  '.units>li{padding-left:0;text-indent:0}.units>li::before{content:none}',
  '.units li{text-align:center}.units li svg{display:block;width:128px;height:128px;margin:0 auto var(--s-3);color:var(--fg)}',
  '@media (max-width:47.99rem){.units{grid-template-columns:1fr;gap:var(--s-6)}.units li svg{width:104px;height:104px}}',
  '.scene{margin:clamp(2rem,6vw,4rem) 0 0;color:var(--fg)}',
  '.scene svg{display:block;width:100%;height:auto}',
  '.scene :is(path,circle){stroke-width:1.5px;vector-effect:non-scaling-stroke}',
  '.scene .thin{stroke-width:1px}.scene .dots{stroke-width:1.75px;stroke-dasharray:0 6}',
  '.points{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s-7) var(--s-6);margin:var(--s-7) 0 0;padding-top:var(--s-7);border-top:var(--hairline) solid var(--hair)}',
  '.point svg{display:block;width:56px;height:56px;color:var(--fg)}',
  `.point h2{margin:var(--s-3) 0 var(--s-2);font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-sm);line-height:1.2}`,
  '.point p{margin:0;color:var(--ink2);font-size:var(--t-md);max-width:34ch}',
  '.landing :not(pre)>code{font-family:' + MONO + ';font-size:.86em;background:var(--code);padding:.1em .4em;border-radius:6px}',
  '.start{margin:clamp(4rem,10vw,6rem) auto 0;max-width:36rem;text-align:center}.start .cmd pre{text-align:left}',
  `.start h2{margin:0 0 var(--s-4);font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-md)}`,
  '.start .cmd{margin:0}.start pre{padding:var(--s-3) var(--s-4);font-size:var(--t-sm);white-space:pre;overflow-x:auto}',
  '.start p{margin:var(--s-3) 0 0;color:var(--muted);font-size:var(--t-sm)}',
  '.foot{margin:clamp(4rem,10vw,6rem) 0 0;padding-top:var(--s-5);border-top:var(--hairline) solid var(--hair);display:flex;flex-wrap:wrap;justify-content:space-between;gap:var(--s-3) var(--s-6);font-size:var(--t-sm);color:var(--muted);text-align:left}',
  '.foot p{margin:0}.foot .links{display:flex;flex-wrap:wrap;gap:var(--s-5)}',
  '.foot a{color:var(--muted)}.foot a:hover{color:var(--fg)}',
  // Eight points: four across on a wide screen, two on a tablet, one on a phone, so no row is left half empty.
  '@media (min-width:56rem){.points{grid-template-columns:repeat(4,minmax(0,1fr))}}',
  '@media (max-width:40rem){body.landing{padding:1rem 1rem 2rem}.points{gap:var(--s-6);grid-template-columns:1fr}.point svg{width:48px;height:48px}}',
  // Bands: the page alternates contrast. Under the hero, an ink block whose top edge is the garden's ground (the bed's
  // ground sits max(20px, 1vw) above the hero's foot); the eight points on paper; the terminal and footer on ink again.
  // The same order in both schemes (Cameron, 2026-12-10, after seeing dark mode inverted: "light on top, dark below"):
  // the page is paper, and a band takes the ink tokens, so everything in it (lines, text, code, links) flips with it.
  // The garden still shows the moon in dark mode.
  `html:has(body.landing){color-scheme:light;${TOKENS_LIGHT}}`,
  `.band{position:relative;isolation:isolate;color:var(--fg);color-scheme:dark;padding:clamp(3rem,7vw,5rem) 0;${TOKENS_DARK}}`,
  '.band::before{content:"";position:absolute;z-index:-1;inset:0 auto;left:50%;width:100vw;margin-left:-50vw;background:var(--bg)}',
  '.hero+.band{margin-top:calc(-1 * max(20px,1vw))}.band .units{margin-top:0}',
  '.band+.points{margin-top:0;padding:clamp(3rem,7vw,5rem) 0;border-top:0}',
  '.band-end{padding-bottom:var(--s-6)}.band-end .start{margin-top:0}.band-end .foot{margin-top:clamp(3rem,7vw,5rem)}.band-end>.foot:first-child{margin-top:0;border-top:0;padding-top:0}',
  'body.landing{padding-bottom:0}',
].join('')

/** What connecting a computer exposes, shown before every command or button that connects one. */
export const riskNotice = () =>
  `<aside class="risk" aria-label="${esc(RISK_TITLE)}"><h3>${esc(RISK_TITLE)}</h3><p>${RISK_LINES.map(esc).join(' ')} <a href="${RISK_DOCS}">More</a></p></aside>`

/** How a terminal signs in to this service: plain `languid login` for the hosted one. */
export const loginCommand = (origin: string) => (origin === DEFAULT_SERVICE ? 'languid login' : `languid login --url ${origin}`)

/** Base for an owner's default first-agent name (`<base>-agent`, `<base>-agent-2` up to 31 chars). */
export function suggestedAgentBase(handle: string): string {
  const label = handle.split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-')
  return (/^[a-z]/.test(label) ? label : `a${label}`).slice(0, 23).replace(/-+$/, '')
}

export const suggestedAgentName = (handle: string) => `${suggestedAgentBase(handle)}-agent`

/** The page a signed-in owner sees at `/`: what needs them, then each agent with its shell. */
export function accountPage(who: {
  handle: string
  did: string
  /** The owner's agents, most recently active first. */
  agents: string[]
  /** Display names, where an agent has one. */
  displayNames?: Record<string, string>
  /** One line on what just happened, such as an agent deleted from its settings. */
  notice?: string
  /** An error a form sent back here. */
  error?: string
  /** Home's next actions (src/home-page.ts). */
  home: HomeView
  /** The agent Home is about: the one the sidebar shows. */
  homeAgent?: string
  /** Show the setup card even though they hid it (`/?setup=show`). */
  showSetup?: boolean
  /** Why Home's composer didn't start a thread. */
  sendError?: string
  /** A suggestion to fill Home's box with (`/?draft=`). */
  draft?: string
}): Page {
  const nameOf = (a: string) => who.displayNames?.[a] ?? a
  const agent = who.homeAgent && who.agents.includes(who.homeAgent) ? who.homeAgent : who.agents[0]
  return page(
    200,
    'Home · Languid',
    homeMain(who.home, { agent, name: nameOf(agent), notice: who.notice, error: who.error, sendError: who.sendError, handle: who.handle, showSetup: who.showSetup, ...(who.draft ? { draft: who.draft } : {}) }) +
      `<script src="${DOCS_JS_HREF}" defer></script><script src="${HOME_JS_HREF}" defer></script>`,
    // script: true, as the chat: the box previews pasted images from blob: URLs.
    { app: true, script: true },
  )
}

/** Forms that go on to the owner's PDS, which can be any HTTPS origin (or http on a loopback dev stack). */
export const toPds = (origin: string) => (origin.startsWith('http:') ? "'self' https: http:" : "'self' https:")

/** A handle label from a name: "Basil Bot" → "basil-bot". The welcome page's script does the same. */
export function handleFromName(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (/^[a-z]/.test(s) || !s ? s : `a-${s}`).slice(0, 31).replace(/-+$/, '')
}
/** Whether a handle label is one an agent can have here (the shape only; whether it's free is the server's call). */
export const handleShapeOk = (h: string) => /^[a-z][a-z0-9-]{2,30}$/.test(h) && !h.endsWith('-') && !h.includes('--')


/**
 * First messages for a new owner's first agent, sent for them so the chat opens with the reply already
 * arriving. The welcome page sends `hello` (no job to pick since 2026-11-30, no First message step since 2026-12-03);
 * the others still work from older `/?job=` links.
 */
export const FIRST_JOBS = {
  day: {
    title: 'Start my day',
    line: "A short note each morning with what's ahead.",
    icon: '<path d="M3.5 17.5h17M7.5 17.5a4.5 4.5 0 0 1 9 0"/><path d="M12 6v2.5M5.8 10.3l1.7 1.7M18.2 10.3l-1.7 1.7M6.5 20.5h11"/>',
    prompt: "Send me a short note every morning with what's on my plate and anything I asked you to remember. Ask me when I usually start my day and what a normal day looks like, then set it up.",
  },
  plan: {
    title: 'Plan my week',
    line: 'Lay out the week, then plan the next one together each Sunday.',
    icon: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4M7.5 13.5h3M7.5 16.5h6"/>',
    prompt: "Help me plan my week. Ask me what's coming up, lay out a simple plan, then check in every Sunday evening to plan the next one.",
  },
  remind: {
    title: 'Remind me',
    line: 'Say it once and get a nudge at the right time.',
    icon: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    prompt: 'Help me remember things. Ask me what I need to remember and when, then message me at the right time.',
  },
  habit: {
    title: 'Build a habit',
    line: 'Daily check-ins and a short weekly summary.',
    icon: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.6-4.9"/>',
    prompt: 'Help me keep up a habit. Ask me what it is and when to check in, then check in with me each day and send me a short summary every week.',
  },
  learn: {
    title: 'Learn something',
    line: 'Short lessons that build on what you already know.',
    icon: '<path d="M3.5 6.5c3-1.5 5.5-1.5 8.5.5v12c-3-2-5.5-2-8.5-.5zM20.5 6.5c-3-1.5-5.5-1.5-8.5.5v12c3-2 5.5-2 8.5-.5z"/>',
    prompt: "Teach me something new, a little at a time. Ask me what I'm curious about and what I already know, start the first lesson, then send me a short review every few days.",
  },
  computer: {
    title: 'Work on my computer',
    line: "Sort files, free up space, fix what's broken.",
    icon: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2"/><path d="M9 20h6M12 16v4"/>',
    prompt: "Help me with my computer. Walk me through connecting it, then ask what needs doing, like tidying files, freeing up space or fixing something that's broken.",
  },
  // For developers. The agent can't see their files until a computer is connected, so the prompt says so.
  code: {
    title: 'Work on my repo',
    line: 'Connect your computer, then read, change and test code together.',
    icon: '<path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5M13.5 5l-3 14"/>',
    prompt: "Help me work on a code repository. You can't see my files until I connect my computer, so first give me the exact steps to connect it. Then ask which repo and what I'd like done. If I'd rather not connect yet, I can paste code here and we start with that.",
  },
  // Web research: needs only web search and fetch, so it works before any computer is connected.
  research: {
    title: 'Compare options for me',
    line: 'Search the web, compare the top few and pick one.',
    icon: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
    prompt: "Help me choose between options, like libraries, tools, services or hosting. Ask me what I'm deciding and what matters to me, then search the web, compare the top three in a short table and tell me which you'd pick and why, with links.",
  },
  // A routine that reads public pages each morning: no computer needed.
  watch: {
    title: 'Watch a project for me',
    line: 'A short note each morning on what changed.',
    icon: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.5"/>',
    prompt: "Keep an eye on a project for me. Ask me which project, like a GitHub repo, a changelog or a status page, then set up a routine for each morning: read it and send me a short note on new releases, issues or changes worth knowing about. Read it once now so I can see what the note will look like. Tell me the first morning run asks me once in my Inbox, where Always allow lets every later run read that site without asking.",
  },
  // For someone just looking around: no schedule to set up, just a first conversation.
  hello: {
    title: 'Just say hello',
    line: 'Meet your agent and see what they can do.',
    icon: '<path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-8l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z"/>',
    prompt: "Hi! In two or three sentences, tell me who you are and what you can do for me right now with what's connected. Then look at what you can see about me, like my profile and recent posts, and suggest three specific things we could do today. Ask me which one to start with, or what's on my mind instead.",
  },
} as const
export type FirstJob = keyof typeof FIRST_JOBS | 'other'

/** The longest "something else" a new owner can type as their first job. */
export const FIRST_TASK_MAX = 500

/** What the agent's first message says for a job (and, for "something else", what they typed). */
export function firstJobPrompt(job: FirstJob, task?: string): string | undefined {
  if (job === 'other') return task?.trim() ? task.trim().slice(0, FIRST_TASK_MAX) : undefined
  return FIRST_JOBS[job]?.prompt
}
/**
 * What a first message's text means: empty is a hello, a job's title is that job, and anything else is sent as typed.
 */
export function firstJobFromText(text: string | null | undefined): { job: FirstJob; task?: string } {
  const typed = (text ?? '').replace(/[ \t]+/g, ' ').trim().slice(0, FIRST_TASK_MAX)
  if (!typed) return { job: 'hello' }
  const said = typed.toLowerCase().replace(/[.!]+$/, '')
  const named = (Object.keys(FIRST_JOBS) as (keyof typeof FIRST_JOBS)[]).find((k) => FIRST_JOBS[k].title.toLowerCase() === said)
  return named ? { job: named } : { job: 'other', task: typed }
}

export const isFirstJob = (v: unknown): v is FirstJob => v === 'other' || (typeof v === 'string' && Object.hasOwn(FIRST_JOBS, v))

/**
 * Where an agent lives, as one card per account it can live on, each showing the agent it makes (name and handle):
 * the welcome page's one step and New agent share it (`accountChoices`, `/welcome.js`).
 */
const ACCOUNT_CHOICE_STYLE = [
  '.wl-accts{display:flex;flex-direction:column;gap:.75rem;margin:1.75rem 0 0}',
  '.wl-acct{display:flex;flex-direction:column;gap:.6rem;padding:1rem 1.1rem;border:1px solid var(--hair);border-radius:var(--r-block);cursor:pointer;transition:border-color var(--fast)}',
  '.wl-acct:hover{border-color:var(--line)}.wl-acct:has(input[name=where]:checked){border-color:var(--fg)}',
  '.wl-acct:has(input[name=where]:focus-visible){outline:1.5px solid var(--fg);outline-offset:2px}',
  '.wl-pick{display:flex;align-items:flex-start;gap:.6rem;min-height:1.375rem;line-height:1.375rem;cursor:pointer}',
  '.wl-pick input{position:absolute;opacity:0;pointer-events:none}',
  '.wl-pick .ring{flex:none;width:1rem;height:1rem;margin-top:.1875rem;border:1.5px solid var(--faint);border-radius:50%}',
  '.wl-pick input:checked+.ring{border-color:var(--fg);box-shadow:inset 0 0 0 3px var(--bg);background:var(--fg)}',
  '.wl-pick b{font-weight:500}.wl-pick .k-tag{margin-left:auto}',
  '.k-tag{display:inline-flex;align-items:center;height:1.375rem;padding:0 var(--s-2);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);white-space:nowrap;letter-spacing:0}',
  // The agent each choice makes: its name over its handle, set in from the ring.
  '.wl-res{display:flex;flex-direction:column;gap:.15rem;min-width:0;padding-left:1.6rem}',
  '.wl-who{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;min-height:1.75rem;font-size:var(--t-lg);line-height:1.5}',
  `.wl-hd{display:flex;align-items:baseline;flex-wrap:wrap;margin:0;font-family:${MONO};font-size:var(--t-sm);line-height:1.5;color:var(--muted);overflow-wrap:anywhere}`,
  // Fields that look like the text they make: a dashed underline on hover, solid while typing.
  'body .wl-accts .wl-res input{font:inherit;color:var(--fg);background:none;border:0;border-bottom:1px dashed transparent;border-radius:0;height:auto;line-height:inherit;padding:0;margin:0;box-shadow:none}',
  'body .wl-accts .wl-res input:hover{border-bottom-color:var(--line)}body .wl-accts .wl-res input:focus{outline:none;border-bottom:1px solid var(--fg)}body .wl-accts .wl-res input::placeholder{color:var(--faint);opacity:1}',
  'body .wl-accts .wl-acct:has(input[name=where]:checked) .wl-res input:not(:focus){border-bottom-color:var(--line)}',
  'body .wl-accts .wl-who input{flex:1;min-width:0;width:100%}',
  'body .wl-accts .wl-hd input{min-width:4ch;max-width:100%;flex:none;field-sizing:content}body .wl-accts .wl-hd input.wide{flex:1;width:100%}',
  '.wl-shuffle{flex:none;color:var(--muted);font-size:var(--t-sm);text-decoration:none;white-space:nowrap}.wl-shuffle:hover,.wl-shuffle:focus-visible{color:var(--fg)}',
  '.wl-handle-status{margin:.2rem 0 0;font-size:.82rem;color:var(--faint)}.wl-handle-status:empty{display:none}.wl-handle-status[data-state=ok]{color:var(--ink2)}.wl-handle-status[data-state=bad]{color:var(--red)}',
  // A lone choice isn't a choice: no card, and the name is big.
  '.wl-accts.one .wl-acct{padding:0;border:0;cursor:auto}.wl-accts.one .wl-res{padding:0}',
  `.wl-accts.one .wl-who{font-family:${DISPLAY};font-size:2rem;line-height:1.4}.wl-accts.one .wl-hd{font-size:var(--t-md)}.wl-accts.one .wl-shuffle{font-family:${SANS}}`,
  'body .wl-accts.one .wl-who input{border-bottom:1.5px solid var(--fg)}body .wl-accts.one .wl-who input:focus{border-bottom-style:dashed}',
].join('')

const WELCOME_STYLE = [
  'body.welcome{max-width:none;margin:0;padding:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}',
  '.wl-top{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1.4rem max(1.5rem,env(safe-area-inset-right)) 1rem max(1.5rem,env(safe-area-inset-left))}',
  `.wl-top .mark b{font-family:${DISPLAY};font-weight:400;font-size:1.15rem}`,
  '.wl-steps{display:flex;gap:.4rem}.wl-steps i{width:1.6rem;height:2px;border-radius:2px;background:var(--line)}.wl-steps i.on{background:var(--fg)}',
  '.wl-top form{margin:0}.wl-top button{border:0;padding:.3rem 0;color:var(--muted);font-size:.9rem;background:none}.wl-top button:hover{color:var(--fg);background:none}',
  '.wl{flex:1;display:flex;flex-direction:column;justify-content:center;width:100%;max-width:58rem;margin:0 auto;padding:1rem max(1.5rem,env(safe-area-inset-right)) 8vh max(1.5rem,env(safe-area-inset-left))}',
  `.wl h1{font-family:${DISPLAY};font-weight:400;font-size:clamp(1.8rem,3.6vw,2.5rem);line-height:1.15;letter-spacing:0;margin:0;text-wrap:balance}`,
  '.wl .error{margin:1rem 0 0;color:var(--red)}',
  '.wl .notice{margin:1rem 0 0;color:var(--muted)}',
  // One framed panel: the steps on the left, the question on the right, Start at its foot.
  '.wl-panel{display:grid;grid-template-columns:13rem minmax(0,1fr);border:1px solid var(--line);border-radius:var(--r-panel);min-height:30rem}',
  '.wl-rail{list-style:none;margin:0;padding:1.75rem 1.25rem;display:flex;flex-direction:column;gap:.35rem;border-right:1px solid var(--hair)}',
  '.wl-rail li{display:flex;align-items:center;gap:.65rem;padding:.5rem .6rem;border-radius:10px;color:var(--muted);font-size:.95rem}.wl-rail li::before{content:none}',
  '.wl-rail .dot{flex:none;display:grid;place-items:center;width:1.25rem;height:1.25rem;border:1.5px solid var(--line);border-radius:50%}.wl-rail .dot svg{width:.8rem;height:.8rem}',
  '.wl-rail .done .dot{background:var(--fg);border-color:var(--fg);color:var(--bg)}.wl-rail .now{background:var(--tint);color:var(--fg)}.wl-rail .now .dot{border-color:var(--fg)}',
  '.wl-body{display:flex;flex-direction:column;min-width:0}',
  '.wl-q{flex:1;display:flex;flex-direction:column;justify-content:center;width:100%;max-width:30rem;margin:0 auto;padding:2.5rem 1.5rem 1.5rem}',
  '.wl-foot{display:flex;align-items:center;justify-content:flex-end;gap:1rem;padding:1rem 1.5rem;border-top:1px solid var(--hair)}',
  'body .wl-foot button:not([data-control]):not([data-control]){display:inline-flex;align-items:center;gap:.5rem;height:2.5rem;padding:0 1.25rem;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);border-color:var(--fg);font-size:var(--t-md)}.wl-foot button:hover{opacity:.86}',
  '.wl-foot button kbd{font:inherit;font-size:.85em;opacity:.7}',
  // The credit step's two choices as links: Buy credit filled, Connect a model an outline, at Start's size.
  '.wl-foot .wl-btn{display:inline-flex;align-items:center;justify-content:center;height:2.5rem;padding:0 1.25rem;border:1px solid var(--muted);border-radius:var(--r-pill);color:var(--fg);font-size:var(--t-md);text-decoration:none}.wl-foot .wl-btn:hover{border-color:var(--fg)}',
  '.wl-foot .wl-btn.go{background:var(--fg);border-color:var(--fg);color:var(--bg)}.wl-foot .wl-btn.go:hover{color:var(--bg);opacity:.86}',
  // The credit step's connections: one button per provider, its mark beside its name, two to a row.
  '.wl-provs{list-style:none;margin:1.75rem 0 0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem}.wl-provs>li{margin:0;padding:0;text-indent:0}.wl-provs li::before{content:none}.wl-provs form{margin:0}',
  'body .wl-provs .wl-prov{display:flex;align-items:center;gap:.75rem;width:100%;height:auto;min-height:3.75rem;margin:0;padding:.7rem 1rem;border:1px solid var(--hair);border-radius:var(--r-block);background:none;color:var(--fg);font:inherit;font-size:var(--t-md);text-align:left;text-decoration:none;cursor:pointer;transition:border-color var(--fast)}',
  'body .wl-provs .wl-prov:hover{border-color:var(--fg);background:none;color:var(--fg)}body .wl-provs .wl-prov:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}',
  '.wl-provs>li.wide{grid-column:1/-1;position:relative}.wl-provs>li.wide>.wl-prov{padding-right:3.25rem}',
  // The Languid tile's info bubble: an (i) at its right edge, the note below it on hover or tap.
  '.wl-info{position:absolute;top:0;right:0;bottom:0;display:flex;align-items:center;padding:0 .9rem}.wl-info>summary{list-style:none;display:grid;place-items:center;width:1.75rem;height:1.75rem;border-radius:50%;color:var(--muted);cursor:pointer}.wl-info>summary::-webkit-details-marker{display:none}',
  '.wl-info>summary:hover,.wl-info[open]>summary{color:var(--fg)}.wl-info>summary:focus-visible{outline:1.5px solid var(--fg);outline-offset:1px}.wl-info svg{width:1.1rem;height:1.1rem}',
  '.wl-info>p{position:absolute;z-index:2;top:calc(100% + .4rem);right:0;width:min(18rem,calc(100vw - 3rem));margin:0;padding:.7rem .9rem;border:1px solid var(--line);border-radius:var(--r-block);background:var(--bg);color:var(--fg);font-size:var(--t-sm);line-height:1.45;box-shadow:0 6px 20px rgb(0 0 0/.12)}',
  '.wl-info:not([open])>p{display:none}@media (hover:hover){.wl-info:hover>p{display:block}}',
  // A connection in progress: its mark beside the title, then a code, a key field or nothing.
  '.wl-conn{display:flex;align-items:center;gap:.9rem}.wl-conn svg{flex:none;width:2rem;height:2rem}',
  `.wl-code{margin:1.75rem 0 0}.wl-code dt{color:var(--muted);font-size:var(--t-sm)}.wl-code dd{margin:.3rem 0 0}.wl-code code{font-family:${MONO};font-size:2rem;letter-spacing:.08em;user-select:all;background:none;padding:0;border:0}`,
  '.wl-wait{margin:1rem 0 0;color:var(--muted);font-size:var(--t-sm)}.wl-wait::after{content:"…"}',
  '.wl-key{display:grid;gap:.5rem;margin:1.75rem 0 0}.wl-key input+label{margin-top:.5rem}.wl-key label{font-size:var(--t-sm);color:var(--muted)}body .wl-key input:not([data-control]){width:100%;height:2.75rem;padding:0 1rem;font-size:var(--t-md)}.wl-key a{justify-self:start;font-size:var(--t-sm);color:var(--muted)}.wl-key a:hover{color:var(--fg)}',
  'body .wl-foot form{margin:0}body .wl-foot form button.wl-btn:not([data-control]){background:none;color:var(--fg);border:1px solid var(--muted)}body .wl-foot form button.wl-btn:hover{border-color:var(--fg);opacity:1}',
  '.wl-prov svg{flex:none;width:1.4rem;height:1.4rem}.wl-prov span{display:flex;flex-direction:column;min-width:0}.wl-prov b{font-weight:500;line-height:1.3}.wl-prov small{color:var(--muted);font-size:var(--t-sm);line-height:1.3}',
  ACCOUNT_CHOICE_STYLE,
  // Phones: no panel and no rail, just the question.
  '@media (max-width:47.99rem){.wl{justify-content:flex-start;padding-top:.5rem}.wl-panel{display:block;border:0;min-height:0}.wl-rail{display:none}.wl-q{padding:0;max-width:none}.wl-foot{padding:1.5rem 0 0;border:0}.wl-foot button{width:100%;justify-content:center}.wl-foot:has(.wl-btn){flex-direction:column-reverse;align-items:stretch;gap:.75rem}.wl-provs{grid-template-columns:minmax(0,1fr)}.wl-acct{padding:.9rem 1rem}.wl-accts.one .wl-who{font-size:1.8rem}}',
  // While the agent is made (a few seconds): the snail, winding, and its name.
  // The waking page: a line sun rising slowly over the ground line, the name under it (Cameron picked Sunrise, 2026-12-14).
  `.wl-wake{align-items:center;text-align:center}.wl-wake h1{margin:1.75rem 0 0;font-size:clamp(1.4rem,3vw,1.75rem);line-height:1.2;overflow-wrap:anywhere}.wl-wake h1 .dom{color:var(--muted)}`,
  `.wl-wake-sub{display:block;margin-top:.5rem;font-family:${SANS};font-size:1rem;color:var(--muted)}`,
  '.wl-sun{width:min(15rem,70%);height:auto;overflow:visible;stroke:var(--fg);stroke-width:2px;stroke-linecap:round}.wl-sun path,.wl-sun circle{vector-effect:non-scaling-stroke}.wl-sun circle{fill:var(--bg)}',
  '.wl-sun .rise{animation:wl-rise 5s ease-in-out infinite alternate}@keyframes wl-rise{from{transform:translateY(26px)}to{transform:translateY(0)}}',
  '.wl-sun .ray{stroke-dasharray:10 14;animation:wl-ray 5s ease-in-out infinite alternate}@keyframes wl-ray{0%,55%{stroke-dashoffset:13}100%{stroke-dashoffset:0}}',
  '@media (prefers-reduced-motion:reduce){.wl-sun .rise,.wl-sun .ray{animation:none}}',
].join('')

/** Where a new owner's first agent lives: a new account Languid hosts, an account they already have, or their own. */
export type AgentHome = 'new' | 'existing' | 'self'
export const isAgentHome = (v: unknown): v is AgentHome => v === 'new' || v === 'existing' || v === 'self'

const ICON_INFO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.75" r=".9" fill="currentColor" stroke="none"/></svg>'
const ICON_TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4 4 9-9"/></svg>'

/**
 * What an owner with no agents sees at `/`: one step in a framed panel, with no sidebar (Cameron, 2026-12-01, after
 * Colibri's onboarding). The question is which account the agent lives on, and each choice shows the agent it makes: a new
 * account on Languid (picked, with a free name filled in), their own account (shown as "You"), or another account they
 * own. Start makes the agent, sends a hello for them and opens the chat with the agent's answer arriving (Cameron,
 * 2026-12-03: no First message step). It's a plain form, so Enter gets a new owner to a chat with no script.
 */
export function welcomePage(v: {
  /** The name they typed (or tapped), if any; else the first suggestion. */
  name: string
  /** The handle label, from the name unless they edited it. */
  handle?: string
  /** Free names to shuffle through. */
  suggestions?: string[]
  /** The handle domain, such as `.languid.ai`. */
  domain?: string
  /** Where the agent's account lives, and for `existing` the account's handle. */
  where?: AgentHome
  account?: string
  /** The first message sent for them: a hello unless an older link named a job. */
  job?: FirstJob
  /** An older "Something else" link's text, sent as the first message. */
  task?: string
  error?: string
  /** A status line, like the last agent having just been deleted. */
  notice?: string
  /** Their own handle, offered as the agent itself (Your account), when sign-in can do that. */
  selfHandle?: string
  /** Whether an account they already have can be their agent (needs sign-in with Spaces). */
  linkOffer?: boolean
  /** What a new Familiar costs them, when it isn't free. */
  familiarPrice?: string
  /** Nothing pays for their agent's runs yet (open sign-in, no credit, no model connection): this step comes first. */
  creditStep?: boolean
  /** The Credit step offers OpenRouter's sign-in (the service has a public URL for it to return to). */
  openrouter?: boolean
  /** A connection the Credit step is making, shown in the card. */
  connecting?: CreditConnecting
}): Page {
  if (v.creditStep) return creditStepPage(v.error, { openrouter: v.openrouter, connecting: v.connecting })
  const job: FirstJob = v.job && (v.job !== 'other' || v.task?.trim()) ? v.job : 'hello'
  // Their own account is the default whenever it's on offer (Cameron, 2026-12-03: push people to their own agent).
  const where: AgentHome = v.where === 'existing' && v.linkOffer ? 'existing' : v.where === 'new' ? 'new' : v.selfHandle ? 'self' : 'new'
  const top =
    `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a>` +
    `<form method="post" action="/oauth/web/logout"><button>Sign out</button></form></header>`
  const error = (v.notice ? `<p class="notice" role="status">${esc(v.notice)}</p>` : '') + (v.error ? `<p class="error" role="alert">${esc(v.error)}</p>` : '')
  const display = v.name.trim() || v.suggestions?.[0] || ''
  const handle = v.handle ?? handleFromName(display)
  const account = (v.account ?? '').trim()
  const rail =
    `<ol class="wl-rail" aria-label="Steps"><li class="done"><span class="dot">${ICON_TICK}</span>Sign in</li>` +
    `<li class="now" aria-current="step"><span class="dot"></span>Agent</li></ol>`
  const one = !v.selfHandle && !v.linkOffer
  const choices = accountChoices({ ...v, where, name: display, handle, account, base: '/', labelledBy: 'wl-ask' })
  const hidden = [['job', job], ['task', job === 'other' ? (v.task ?? '') : '']].filter(([, val]) => val).map(([k, val]) => `<input type="hidden" name="${k}" value="${esc(val)}">`).join('')
  const body =
    `<form method="post" action="/agents/new" class="wl-body wl-name">${hidden}` +
    `<div class="wl-q"><h1 id="wl-ask">${one ? 'Name your agent.' : 'Where does your agent live?'}</h1>${choices}${error}</div>` +
    `<div class="wl-foot"><button>Start <kbd aria-hidden="true">↵</kbd></button></div></form>`
  const main = `<main class="wl"><div class="wl-panel">${rail}${body}</div></main>`
  // Start may go on to Stripe Checkout (a Familiar) or the account's own host (Your account).
  return { status: v.error ? 400 : 200, headers: headers("'self' https:", true), body: welcomeHead() + top + main + `<script src="${WELCOME_JS_HREF}" defer></script>` + '</html>' }
}

/**
 * Provider marks for the Credit step's buttons, one colour (currentColor) like every other icon here: OpenAI, Claude and
 * OpenRouter from Simple Icons (CC0), Grok from Lobe Icons (MIT). Each names the provider whose account it connects.
 */
const MARK_OPENAI = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg>'
const MARK_CLAUDE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/></svg>'
const MARK_OPENROUTER = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z"/></svg>'
const MARK_GROK = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"/></svg>'
/** A plain glyph for Modal (two slanted blocks), not its logo. */
const MARK_MODAL = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2.5 6h5.2l5 12H7.5zM11.3 6h5.2l5 12h-5.2z"/></svg>'

/** A connection the Credit step is part way through, in the card itself (Cameron, 2026-12-08: "if I'm in the sign-in page, we should be in the sign-in page"). */
export type CreditConnecting =
  | { provider: 'chatgpt' | 'grok'; status: 'disconnected' | 'pending' | 'connected' | 'expired' | 'error'; code?: string; url?: string }
  | { provider: 'claude' | 'openrouter' }
  /** Modal's form, its background check (waiting), or how the check failed with what the owner typed (no secrets). */
  | { provider: 'modal'; waiting?: boolean; error?: string; values?: { baseUrl?: string; proxyKey?: string; models?: string } }

/**
 * The welcome page's first step for an owner from open sign-in, who starts with no credit (Cameron, 2026-12-07): buy
 * credit or connect a model before the first agent. One tile per way, each with its mark (Cameron, 2026-12-08): Languid's
 * credit (Billing, then back here; an info bubble says it covers few models), and each connection Model connections offers. A connection
 * happens in this card, never on Model connections: ChatGPT and Grok start their device sign-in and show the code here
 * (the page looks again every 3 seconds), Claude asks for its key here, OpenRouter goes to its own sign-in from here.
 * Once one connects, `/` is the Agent step. Forms post to /settings/models with from=welcome, which answers back here.
 * OpenRouter only when this service has a public URL for it to return to.
 */
function creditStepPage(error?: string, o: { openrouter?: boolean; connecting?: CreditConnecting } = {}): Page {
  const top =
    `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a>` +
    `<form method="post" action="/oauth/web/logout"><button>Sign out</button></form></header>`
  const rail =
    `<ol class="wl-rail" aria-label="Steps"><li class="done"><span class="dot">${ICON_TICK}</span>Sign in</li>` +
    `<li class="now" aria-current="step"><span class="dot"></span>Model</li><li><span class="dot"></span>Agent</li></ol>`
  const alert = error ? `<p class="error" role="alert">${esc(error)}</p>` : ''
  const hidden = (action: string) => `<input type="hidden" name="action" value="${action}"><input type="hidden" name="from" value="welcome"><input type="hidden" name="next" value="/">`
  // https: for OpenRouter's sign-in, which the post redirects to; welcome.js for the device code's copy-and-open.
  const page = (body: string, status = 200): Page => ({ status, headers: headers("'self' https:", 'only'), body: welcomeHead() + top + `<main class="wl"><div class="wl-panel">${rail}${body}</div></main><script src="${WELCOME_JS_HREF}" defer></script></html>` })
  const c = o.connecting
  if (c) {
    const names = { chatgpt: ['ChatGPT', MARK_OPENAI], grok: ['Grok', MARK_GROK], claude: ['Claude', MARK_CLAUDE], openrouter: ['OpenRouter', MARK_OPENROUTER], modal: ['Modal', MARK_MODAL] } as const
    const [name, mark] = names[c.provider]
    const head = `<div class="wl-conn">${mark}<h1>Connecting ${name}</h1></div>`
    const back = `<a class="wl-btn" href="/">Back</a>`
    if (c.provider === 'claude') {
      return page(
        `<form method="post" action="/settings/models" class="wl-body">${hidden('claude-save')}<div class="wl-q">${head}` +
          `<div class="wl-key"><label for="claude-key">Anthropic API key</label><input id="claude-key" type="password" name="key" autocomplete="off" spellcheck="false" placeholder="sk-ant-…" required autofocus>` +
          `<a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">Get a key</a></div>${alert}</div>` +
          `<div class="wl-foot">${back}<button>Connect</button></div></form>`,
        error ? 400 : 200,
      )
    }
    if (c.provider === 'modal') {
      // The check runs in the background (a cold start can take minutes): this page looks again every 3 seconds.
      if (c.waiting) {
        const p = page(`<div class="wl-body"><div class="wl-q">${head}<p class="wl-wait" role="status">Waiting for Modal</p></div><div class="wl-foot">${back}</div></div>`)
        p.headers = { ...p.headers, refresh: '3; url=/?connect=modal' }
        return p
      }
      const v = c.values ?? {}
      const failed = c.error ? `<p class="error" role="alert">${esc(c.error)}</p>` : alert
      return page(
        `<form method="post" action="/settings/models" class="wl-body">${hidden('modal-save')}<div class="wl-q">${head}` +
          `<div class="wl-key"><label for="modal-url">Endpoint URL</label><input id="modal-url" name="baseUrl" type="url" inputmode="url" spellcheck="false" placeholder="https://workspace--app.modal.run" value="${esc(v.baseUrl ?? '')}" required autofocus>` +
          `<label for="modal-key">API key</label><input id="modal-key" type="password" name="key" autocomplete="off" spellcheck="false" placeholder="Optional">` +
          `<label for="modal-token">Proxy token ID</label><input id="modal-token" name="proxyKey" autocomplete="off" spellcheck="false" placeholder="wk-… (optional)" value="${esc(v.proxyKey ?? '')}">` +
          `<label for="modal-secret">Proxy token secret</label><input id="modal-secret" type="password" name="proxySecret" autocomplete="off" spellcheck="false" placeholder="ws-… (optional)">` +
          `<label for="modal-models">Model IDs</label><input id="modal-models" name="models" spellcheck="false" placeholder="Every model at /v1/models" value="${esc(v.models ?? '')}"></div>${failed}</div>` +
          `<div class="wl-foot">${back}<button>Connect</button></div></form>`,
        c.error ? 400 : 200,
      )
    }
    if (c.provider === 'openrouter') {
      return page(
        `<form method="post" action="/settings/models" class="wl-body">${hidden('openrouter-connect')}<div class="wl-q">${head}${alert}</div>` +
          `<div class="wl-foot">${back}<button>Sign in to OpenRouter</button></div></form>`,
      )
    }
    const d = c as Extract<CreditConnecting, { status: string }>
    const plan = d.provider === 'grok' ? { start: 'grok-connect', stop: 'grok-disconnect', site: 'xAI' } : { start: 'connect', stop: 'disconnect', site: 'OpenAI' }
    const cancel = `<form method="post" action="/settings/models">${hidden(plan.stop)}<button class="wl-btn">Back</button></form>`
    if (d.status === 'pending') {
      const code = d.code && d.url
        ? `<dl class="wl-code"><dt>Code</dt><dd><code>${esc(d.code)}</code></dd></dl><p class="wl-wait" role="status">Waiting for ${plan.site}</p>`
        : `<p class="wl-wait" role="status">Getting a code</p>`
      // One step: the code goes on the clipboard as the provider's page opens (welcome.js); this page looks again every 3 seconds.
      const open = d.code && d.url ? `<a class="wl-btn go" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer" data-copy-open="${esc(d.code)}">Copy code and open ${plan.site}</a>` : ''
      const p = page(`<div class="wl-body"><div class="wl-q">${head}${code}${alert}</div><div class="wl-foot">${cancel}${open}</div></div>`)
      p.headers = { ...p.headers, refresh: `3; url=/?connect=${d.provider}` }
      return p
    }
    const failed = d.status === 'expired' || d.status === 'error' ? `<p class="error" role="alert">${plan.site} didn’t connect. The code may have expired.</p>` : ''
    return page(
      `<form method="post" action="/settings/models" class="wl-body">${hidden(plan.start)}<div class="wl-q">${head}${failed || alert}</div>` +
        `<div class="wl-foot">${back}<button>${failed ? 'Try again' : 'Get a code'}</button></div></form>`,
    )
  }
  const face = (mark: string, name: string, sub: string) => `${mark}<span><b>${name}</b><small>${sub}</small></span>`
  const post = (action: string, mark: string, name: string, sub: string) =>
    `<li><form method="post" action="/settings/models">${hidden(action)}<button class="wl-prov">${face(mark, name, sub)}</button></form></li>`
  const link = (href: string, mark: string, name: string, sub: string, cls = '') => `<li${cls ? ` class="${cls}"` : ''}><a class="wl-prov" href="${href}">${face(mark, name, sub)}</a></li>`
  // Their own model first, Languid credit last (Cameron, 2026-12-13: lead people to their own accounts).
  const tiles =
    `<ul class="wl-provs" aria-label="Connect a model">` +
    post('connect', MARK_OPENAI, 'ChatGPT', 'Your plan') +
    link('/?connect=claude', MARK_CLAUDE, 'Claude', 'API key') +
    post('grok-connect', MARK_GROK, 'Grok', 'Your plan') +
    (o.openrouter ? link('/?connect=openrouter', MARK_OPENROUTER, 'OpenRouter', 'Your account') : '') +
    // Full width when it would be alone on its row (after OpenRouter's), so no tile sits beside a gap.
    link('/?connect=modal', MARK_MODAL, 'Modal', 'Your endpoint', o.openrouter ? 'wide' : '') +
    // Languid's credit covers few models (Cameron, 2026-12-08): said in an info bubble, a <details> so a tap opens it on phones too.
    `<li class="wide"><a class="wl-prov" href="/billing?next=/">${face(LOGO, 'Languid credit', 'Buy credit')}</a>` +
    `<details class="wl-info"><summary aria-label="About Languid credit">${ICON_INFO}</summary><p role="note">Languid credit covers a small set of models to keep it affordable. For other models, connect a provider.</p></details></li>` +
    `</ul>`
  return page(
    `<div class="wl-body"><div class="wl-q"><h1>Connect a model.</h1>${tiles}${alert}</div>` +
      `<div class="wl-foot"><a class="wl-btn" href="/settings/models?next=/">More options</a></div></div>`,
    error ? 400 : 200,
  )
}

/**
 * The account choices (ACCOUNT_CHOICE_STYLE): their own account as You (first and recommended when on offer:
 * Cameron, 2026-12-03, "we should push people towards ... their own self agent"), a new account on Languid with
 * its name and handle, another account by handle.
 */
export function accountChoices(v: {
  name: string
  handle: string
  suggestions?: string[]
  domain?: string
  where: AgentHome
  account?: string
  selfHandle?: string
  linkOffer?: boolean
  /** Whether a new account on Languid is on offer (not when they're out of free agents). */
  hosted?: boolean
  /** What a new Familiar costs them, when it isn't free (a tag on its card, such as "$10 a month"). */
  familiarPrice?: string
  /** The page Another name links to. */
  base: string
  /** The question the choices answer, by id. */
  labelledBy: string
}): string {
  const hostedOn = v.hosted !== false
  const names = v.suggestions ?? []
  const nextName = names.length ? names[(names.indexOf(v.name) + 1) % names.length] : undefined
  const shuffle = nextName ? `<a class="wl-shuffle" href="${esc(`${v.base}?name=${encodeURIComponent(nextName)}`)}" data-names="${esc(names.join(','))}">Another name</a>` : ''
  const one = hostedOn && !v.selfHandle && !v.linkOffer
  // A card: the choice (a ring, its label, a tag) over the agent it makes.
  const card = (value: AgentHome, label: string, result: string, extra = '') =>
    `<div class="wl-acct" data-where="${value}">` +
    (one
      ? `<input type="hidden" name="where" value="${value}">`
      : `<label class="wl-pick"><input type="radio" name="where" value="${value}"${value === v.where ? ' checked' : ''}><span class="ring" aria-hidden="true"></span><b>${esc(label)}</b>${extra}</label>`) +
    `<div class="wl-res">${result}</div></div>`
  const hosted = hostedOn
    ? card(
        'new',
        'New account',
        `<div class="wl-who"><input id="agent-name" name="name" aria-label="Your agent's name" placeholder="Name" value="${esc(v.name)}" maxlength="64" autocomplete="off" spellcheck="false">${shuffle}</div>` +
          `<p class="wl-hd"><input id="agent-handle" name="handle" aria-label="Handle" placeholder="handle" value="${esc(v.handle)}" maxlength="31" autocomplete="off" autocapitalize="none" spellcheck="false"><span>${esc(v.domain ?? '')}</span></p>` +
          `<p class="wl-handle-status" aria-live="polite"></p>`,
        (v.familiarPrice ? `<span class="k-tag">${esc(v.familiarPrice)}</span>` : '') + (v.selfHandle ? '' : `<span class="k-tag">Recommended</span>`),
      )
    : ''
  const self = v.selfHandle ? card('self', 'Your account', `<div class="wl-who">You</div><p class="wl-hd">${esc(v.selfHandle)}</p>`, `<span class="k-tag">Recommended</span>`) : ''
  const other = v.linkOffer
    ? card('existing', 'Another account', `<p class="wl-hd"><input class="wide" id="agent-account" name="account" aria-label="The account's handle" placeholder="handle.example.com" value="${esc(v.account ?? '')}" autocomplete="off" autocapitalize="none" spellcheck="false"></p>`)
    : ''
  return one ? `<div class="wl-accts one">${hosted}</div>` : `<div class="wl-accts" role="radiogroup" aria-labelledby="${esc(v.labelledBy)}">${self}${hosted}${other}</div>`
}

/** The head of a welcome-styled page (the welcome flow, /about): no app shell, the welcome styles and any of the page's own. */
export const welcomeHead = (title = 'Welcome · Languid', style = '') =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
  `<title>${esc(title)}</title><meta name="description" content="${esc(DESCRIPTION)}">` +
  `<link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml">${PRELOAD}${STYLE_LINK}<style>${WELCOME_STYLE}${style}</style><body class="welcome">`

/** The security headers of a page with no script and forms only to this service. */
export const plainPageHeaders = () => headers()

/**
 * The welcome page while the first agent is made: the service sends this at once, makes the agent,
 * then ends the page with `wakingEnd`, which moves the browser on. No script needed.
 */
export const wakingStart = (name: string) =>
  welcomeHead() +
  `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a></header>` +
  `<main class="wl wl-wake"><svg class="wl-sun" viewBox="0 0 240 90" fill="none" aria-hidden="true">` +
  `<clipPath id="wl-sky"><rect x="0" y="-60" width="240" height="130"/></clipPath>` +
  `<g clip-path="url(#wl-sky)"><g class="rise"><circle cx="120" cy="70" r="26"/>` +
  `<path class="ray" d="M90.6 53L81.9 48M103 40.6L98 31.9M120 36V26M137 40.6L142 31.9M149.4 53L158.1 48"/></g></g>` +
  `<path d="M4 70H236M40 82H92M150 82H200"/></svg>` +
  `<h1>${wakingName(name)}<span class="wl-wake-sub">is waking up</span></h1>`
/** The agent's name on the waking page: the part before the first dot in ink, the rest of a handle muted. */
const wakingName = (name: string) => {
  const dot = name.indexOf('.')
  return dot > 0 ? `${esc(name.slice(0, dot))}<span class="dom">${esc(name.slice(dot))}</span>` : esc(name)
}
/** The waking page's headers, sent before the page itself. */
export const wakingHeaders = () => headers()
/** Where to go once the agent is made (its chat) or wasn't (back to the form, with the reason). */
export const wakingEnd = (location: string) =>
  `<meta http-equiv="refresh" content="0;url=${esc(location)}"><p class="wl-fine"><a href="${esc(location)}">Continue</a></p></main></html>`

// The terminal's sign-in (`languid login`): one calm card. The code is the hero, under the same label the
// terminal prints it with ("Terminal code"), so whether they match is a glance rather than a sentence.
const TERMINAL_STYLE = [
  'body.tl-page{max-width:30rem}body.tl-page>hr{display:none}',
  '.tl{display:flex;flex-direction:column;gap:var(--s-5);margin:clamp(1.5rem,9vh,5rem) auto 0;padding:var(--s-6);border:1px solid var(--line);border-radius:var(--r-panel);text-align:center}',
  `.tl h1{margin:0;font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-md);line-height:1.2}`,
  '.tl p{margin:0}.tl .tl-sub{margin-top:calc(-1 * var(--s-3));color:var(--muted);font-size:var(--t-sm)}',
  '.tl-label{display:block;margin:0 0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  // The code: large monospace on the one filled surface, letter-spaced, selected whole with one click.
  `.tl-code code{display:block;padding:var(--s-5) var(--s-3);border-radius:var(--r-block);background:var(--code);font-family:${MONO};font-size:clamp(1.75rem,8.5vw,2.25rem);font-weight:var(--w-medium);line-height:1;letter-spacing:.16em;text-indent:.16em;color:var(--fg);white-space:nowrap;user-select:all;-webkit-user-select:all}`,
  '.tl-who{display:inline-flex;align-items:center;gap:var(--s-2);max-width:100%;font-size:var(--t-md);font-weight:var(--w-medium)}',
  '.tl-who .h{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.tl-av{display:grid;place-items:center;flex:none;width:1.75rem;height:1.75rem;border:1px solid var(--line);border-radius:50%;font-size:var(--t-xs);font-weight:var(--w-medium);color:var(--ink2)}',
  '.tl-act{display:grid;gap:var(--s-2)}',
  '.tl button{display:inline-flex;align-items:center;justify-content:center;height:var(--control);padding:0 var(--s-4);border-radius:var(--r-pill);font-size:var(--t-sm);line-height:1}',
  '.tl-act button{width:100%}.tl-act button+button{margin-left:0}',
  '.tl button.go{background:var(--fg);color:var(--bg);border-color:var(--fg)}.tl button.go:hover{background:var(--fg);color:var(--bg);border-color:var(--fg);opacity:.86}',
  '.tl button.quiet{border-color:transparent;color:var(--muted)}.tl button.quiet:hover{background:var(--tint);border-color:transparent;color:var(--fg)}',
  // Another account: a quiet link with a chevron that turns when the field opens under it.
  '.tl-other>summary{display:inline-flex;align-items:center;gap:var(--s-1);list-style:none;cursor:pointer;font-size:var(--t-sm);color:var(--muted)}',
  '.tl-other>summary::-webkit-details-marker{display:none}.tl-other>summary:hover{color:var(--fg)}',
  '.tl-other>summary svg{width:.9rem;height:.9rem;transition:transform .12s ease-out}.tl-other[open]>summary svg{transform:rotate(180deg)}',
  '.tl-other .tl-form{margin-top:var(--s-3)}',
  '.tl-form{display:flex;gap:var(--s-2);text-align:left}',
  '.tl-form input{flex:1;min-width:0;width:auto;height:var(--control);padding:0 var(--s-3);font-size:var(--t-sm);color:var(--fg)}',
  '.tl-err{color:var(--red);font-size:var(--t-sm)}',
  // Done or denied: the glyph in a hairline ring, the title, one muted line.
  '.tl-mark{display:grid;place-items:center;width:2.75rem;height:2.75rem;margin:0 auto;border:1px solid var(--line);border-radius:50%}.tl-mark svg{width:1.25rem;height:1.25rem}',
  '@media(max-width:47.99rem){.tl{margin-top:var(--s-4);padding:var(--s-5) var(--s-4)}.tl-form{flex-direction:column}.tl-form button{width:100%}}',
].join('')

const TL_CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>'
const TL_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"/></svg>'

/** A terminal sign-in page: the card alone under the mark, with no footer. */
function terminalPage(status: number, card: string, opts: { headers?: Record<string, string>; formAction?: string; title?: string; style?: string } = {}): Page {
  return page(status, opts.title ?? 'Sign in your terminal · Languid', `<section class="tl">${card}</section>`, {
    path: '',
    footer: false,
    bodyClass: 'tl-page',
    style: TERMINAL_STYLE + (opts.style ?? ''),
    ...(opts.headers ? { headers: opts.headers } : {}),
    ...(opts.formAction ? { formAction: opts.formAction } : {}),
  })
}

/** The handle form for a terminal's sign-in, posting to `/oauth/login/handle`. */
function terminalHandleForm(flow: string, handle = '', label = 'Continue', main = true) {
  return (
    `<form class="tl-form" method="post" action="/oauth/login/handle"><input type="hidden" name="flow" value="${esc(flow)}">` +
    `<input name="handle" aria-label="Your Bluesky or Atmosphere handle" placeholder="you${esc(handleExample)}" value="${esc(handle)}" ` +
    `autocomplete="username" autocapitalize="none" spellcheck="false" required>` +
    `<button${main ? ' class="go"' : ''}>${esc(label)}</button></form>`
  )
}

/** `languid login` without a handle, opened in a browser that isn't signed in here: which account? */
export function terminalHandlePage(
  v: { flow: string; origin: string; error?: string; handle?: string; status?: number },
  headers: Record<string, string> = {},
): Page {
  return terminalPage(
    v.status ?? 200,
    `<h1>Sign in your terminal</h1>` +
      (v.error ? `<p class="tl-err" role="alert">${esc(sentence(v.error))}</p>` : '') +
      `<div><span class="tl-label">Your Bluesky or Atmosphere handle</span>${terminalHandleForm(v.flow, v.handle)}</div>`,
    { headers, formAction: toPds(v.origin) },
  )
}

/**
 * Approve a terminal's sign-in: the code it should be showing, and the account it signs in as. Reached
 * from a browser already signed in here, it also offers another account.
 */
export function terminalConfirmPage(
  v: { flow: string; handle: string; did: string; code: string; origin: string; otherAccount: boolean },
  headers: Record<string, string> = {},
): Page {
  const initial = (v.handle.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()
  return terminalPage(
    200,
    `<h1>Sign in your terminal</h1>` +
      `<p class="tl-sub">Approve only if you just ran <code>languid login</code> and your terminal shows this code. The terminal gets full access to your account. If someone sent you this link, deny it.</p>` +
      `<div class="tl-code"><span class="tl-label" id="tl-code">Terminal code</span><code aria-labelledby="tl-code">${esc(v.code)}</code></div>` +
      `<div><span class="tl-label">Account</span><span class="tl-who" title="${esc(v.did)}"><span class="tl-av" aria-hidden="true">${esc(initial)}</span><span class="h">${esc(v.handle)}</span></span></div>` +
      `<form class="tl-act" method="post" action="/oauth/login/decide"><input type="hidden" name="flow" value="${esc(v.flow)}">` +
      `<button class="go" name="decision" value="approve">Approve</button><button class="quiet" name="decision" value="deny">Deny</button></form>` +
      (v.otherAccount
        ? `<details class="tl-other"><summary>Use another account${TL_CHEVRON}</summary>${terminalHandleForm(v.flow, '', 'Sign in', false)}</details>`
        : ''),
    { headers, formAction: v.otherAccount ? toPds(v.origin) : undefined },
  )
}

/** After the owner's decision: approved (the terminal is signed in) or denied. */
export function terminalDonePage(approved: boolean, headers: Record<string, string> = {}): Page {
  return terminalPage(
    200,
    `<span class="tl-mark">${approved ? ICON_CHECK : TL_X}</span>` +
      (approved ? `<h1>Your terminal is signed in</h1><p class="tl-sub">Close this tab.</p>` : `<h1>Sign-in denied</h1><p class="tl-sub">Nothing was shared.</p>`),
    { headers, title: `${approved ? 'Signed in' : 'Sign-in denied'} · Languid` },
  )
}

/**
 * An agent's request to join a Space (src/space-access.ts), at /space-requests/<agent DID>/<rkey>: who asks, which
 * Space, what access and why, and Approve or Deny, each signing in as the Space's owner first. Once decided, the answer.
 */
export function spaceRequestPage(
  v: {
    agent: string
    /** Who keeps the Space's members (space-access.ts spaceHostOf): its owner, Colibri's moderators, or a group's admins. */
    host?: 'members' | 'colibri' | 'group'
    space: { key: string; type: string; owner: string }
    access: 'read' | 'write'
    reason: string
    action: string
    origin: string
    decided?: { approved: boolean }
    error?: string
    /** What was typed in the handle field, shown again with an error. */
    handle?: string
    status?: number
  },
  headers: Record<string, string> = {},
): Page {
  const initial = (v.agent.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()
  const access = v.host === 'colibri' ? 'Member' : v.host === 'group' ? 'Member' : v.access === 'write' ? 'Read and write' : 'Read'
  const where = v.host === 'colibri' ? `Colibri · ${v.space.owner}` : v.host === 'group' ? `Atmosphere group · ${v.space.owner}` : `${v.space.type} · ${v.space.owner}`
  const signIn = v.host === 'colibri' ? 'Sign in as a moderator of this Space' : "Sign in as the Space's owner"
  const prefill = v.handle ?? (v.host === 'colibri' || v.space.owner.startsWith('did:') ? '' : v.space.owner)
  const decide =
    v.host === 'group'
      ? `<p class="tl-sub">The group's admins answer in the group's own app.</p>`
      : `<form class="tl-decide" method="post" action="${esc(v.action)}">` +
        `<label class="tl-label" for="sr-handle">${esc(signIn)}</label>` +
        `<input id="sr-handle" name="handle" placeholder="you${esc(handleExample)}" value="${esc(prefill)}" autocomplete="username" autocapitalize="none" spellcheck="false" required>` +
        `<div class="tl-act"><button class="go" name="decision" value="approve">Approve</button><button class="quiet" name="decision" value="deny">Deny</button></div></form>`
  if (v.decided) {
    return terminalPage(
      v.status ?? 200,
      `<span class="tl-mark">${v.decided.approved ? ICON_CHECK : TL_X}</span>` +
        (v.decided.approved
          ? `<h1>${esc(v.agent)} joined ${esc(v.host === 'colibri' || v.host === 'group' ? v.space.owner : v.space.key)}</h1><p class="tl-sub">${esc(access)}</p>`
          : `<h1>Request denied</h1><p class="tl-sub">${esc(v.agent)} didn't join ${esc(v.host === 'colibri' || v.host === 'group' ? v.space.owner : v.space.key)}.</p>`),
      { headers, title: `${v.decided.approved ? 'Approved' : 'Denied'} · Languid` },
    )
  }
  return terminalPage(
    v.status ?? 200,
    `<h1>Join a Space</h1>` +
      (v.error ? `<p class="tl-err" role="alert">${esc(sentence(v.error))}</p>` : '') +
      `<div><span class="tl-label">Agent</span><span class="tl-who"><span class="tl-av" aria-hidden="true">${esc(initial)}</span><span class="h">${esc(v.agent)}</span></span></div>` +
      `<div><span class="tl-label">Space</span><p class="tl-space">${esc(v.host === 'colibri' || v.host === 'group' ? v.space.owner : v.space.key)}</p><p class="tl-sub tl-meta">${esc(where)}</p></div>` +
      `<div><span class="tl-label">Access</span><p>${esc(access)}</p></div>` +
      `<div><span class="tl-label">Why</span><p class="tl-why">${esc(v.reason)}</p></div>` +
      decide,
    { headers, formAction: toPds(v.origin), title: 'Join a Space · Languid', style: SPACE_REQUEST_STYLE },
  )
}

const SPACE_REQUEST_STYLE = [
  '.tl-space{font-size:var(--t-md);font-weight:var(--w-medium);overflow-wrap:anywhere}',
  '.tl .tl-meta{margin-top:var(--s-1);overflow-wrap:anywhere}',
  '.tl-why{overflow-wrap:anywhere;white-space:pre-line}',
  '.tl-decide{display:grid;gap:var(--s-2);text-align:left}.tl-decide .tl-label{text-align:center}',
  '.tl-decide input{width:100%;height:var(--control);padding:0 var(--s-3);font-size:var(--t-sm);color:var(--fg)}',
  '.tl-decide .tl-act{margin-top:var(--s-2)}',
].join('')

/** The sign-up form an owner invite links to. POST /signup redirects straight to the PDS to sign in, so form-action must allow it. */
export function signupPage(code: string, domain: string, origin: string, attempt: { error?: string; handle?: string; status?: number; test?: boolean; password?: string; email?: string; emailOn?: boolean; open?: boolean } = {}): Page {
  // Without an invite (Create an account on the landing): the stepped card, three fields, nothing else.
  if (attempt.open)
    return flowPage({
      title: 'Create an account',
      steps: CREATE_STEPS,
      current: 0,
      status: attempt.status,
      action: '/signup',
      submit: 'Create account',
      formAction: toPds(origin),
      body:
        `<h1>Create an account</h1>` +
        (attempt.error ? `<p class="error" role="alert">${esc(attempt.error)}</p>` : '') +
        `<label class="field" for="handle">Handle<span class="affix"><span aria-hidden="true">@</span><input name="handle" id="handle" placeholder="you" value="${esc(attempt.handle ?? '')}" ` +
        `autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" minlength="3" maxlength="20" required><span>${esc(domain)}</span></span></label>` +
        (attempt.emailOn
          ? `<label class="field" for="email"><span>Email <span class="opt">(optional)</span></span><span class="affix"><input type="email" name="email" id="email" autocomplete="email" maxlength="254" value="${esc(attempt.email ?? '')}"></span></label>`
          : '') +
        `<label class="field" for="password">Password<span class="affix"><input type="password" name="password" id="password" autocomplete="new-password" minlength="10" required></span></label>`,
    })
  return page(
    attempt.status ?? 200,
    'Languid',
    `<h2>You're invited</h2>` +
      (attempt.test ? `<p class="notice" role="status">Test account. Copy the password.</p>` : '') +
      `<section class="box"><div class="box-title">Sign up</div>` +
      (attempt.error ? `<p class="error" role="alert">${esc(attempt.error)}</p>` : '') +
      `<form class="signup" method="post" action="/signup">` +
      `<input type="hidden" name="code" value="${esc(code)}">` +
      `<label>Handle<span class="handle"><input name="handle" aria-label="Handle" placeholder="you" value="${esc(attempt.handle ?? '')}" ` +
      `autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" required>` +
      `<span class="muted">${esc(domain)}</span></span></label>` +
      `<label>Password<input type="${attempt.test ? 'text' : 'password'}" name="password" aria-label="Password" autocomplete="new-password" minlength="10"${attempt.password ? ` value="${esc(attempt.password)}"` : ''} required></label>` +
      (attempt.emailOn
        ? `<label>Email <span class="muted">(optional)</span><input type="email" name="email" aria-label="Email" autocomplete="email" maxlength="254" placeholder="you@example.com" value="${esc(attempt.email ?? '')}"></label>`
        : '') +
      `<button>Make my account</button></form>` +
      `</section>`,
    { formAction: toPds(origin), path: '/signup' },
  )
}

/** After sign-up: the new account, and the way in. */
export function signupDonePage(handle: string, origin: string): Page {
  return page(
    201,
    'Languid',
    `<h2>Welcome</h2>` +
      `<p>Your account is <b>${esc(handle)}</b>. Sign in with your new password.</p>` +
      `<section class="box"><div class="box-title">Sign in</div>` +
      `<form class="signin" method="post" action="/oauth/web/start">` +
      `<input name="handle" aria-label="Your Bluesky or Atmosphere handle" value="${esc(handle)}" autocomplete="username" readonly>` +
      `<button>Sign in</button></form></section>` +
      `<p>Then make your first agent and talk with them here in your browser. There's nothing to install.</p>`,
    { formAction: toPds(origin), path: '/signup' },
  )
}

/** An invite link that was used, expired, or never existed. */
export function signupGonePage(): Page {
  return page(
    410,
    'Languid',
    `<h2>Invite used up</h2><p>This link was used, expired or never existed. Ask for a new one.</p><p><a href="/">Home</a></p>`,
    { path: '/signup' },
  )
}


/**
 * Who hands out invites, by Bluesky handle: the landing page and the not-invited page point there.
 * A service run by someone else changes it, or sets it to undefined to leave the line out.
 */
export const INVITES_FROM: string | undefined = getEnv('LANGUID_INVITES_FROM')?.trim() || undefined

/**
 * Whether this is languid.ai itself (or a dev checkout) rather than someone's self-hosted install,
 * whose pages shouldn't name Cameron. selfhost/ sets LANGUID_SELFHOST=1; otherwise a public URL other
 * than languid.ai's counts as self-hosted.
 */
function officialService(env: NodeJS.ProcessEnv = processEnv()): boolean {
  if (env.LANGUID_SELFHOST === '1') return false
  try {
    const host = new URL(env.LANGUID_URL?.trim() || 'https://languid.ai').hostname
    return host === 'languid.ai' || host === '127.0.0.1' || host === 'localhost'
  } catch {
    return true
  }
}

const bluesky = (handle: string) => `<a href="https://bsky.app/profile/${esc(handle)}">${esc(handle)}</a>`

/** Installers fetch the published, checksummed commit archive, never a moving branch. */
const SOURCE_TARBALL = publishedClientRelease()?.tarball

/** How to install the CLI: this service's own install script, when there's code to fetch. */
export const installCommand = (origin: string): string | undefined => (SOURCE_TARBALL ? `curl -fsSL ${origin}/install | sh` : undefined)

/**
 * The install script (scripts/install.sh), filled in with this service and where the code is.
 * Undefined when there's no code to point it at, or the values wouldn't be safe in a shell string.
 */
export function installScript(origin: string, kind: 'sh' | 'ps1' = 'sh'): string | undefined {
  const release = publishedClientRelease()
  if (!release) return undefined
  const template = (installTemplates[kind] ??= fs.readFileSync(new URL(`../scripts/install.${kind}`, import.meta.url), 'utf8'))
  try { return renderClientInstaller(template, origin, release) } catch { return undefined }
}
const installTemplates: { sh?: string; ps1?: string } = {}

/** How to install the CLI on Windows, in PowerShell: scripts/install.ps1. */
export const installCommandWindows = (origin: string): string | undefined => (SOURCE_TARBALL ? `irm ${origin}/install.ps1 | iex` : undefined)


/** A web sign-in by someone who isn't on this service's invite list. */
export function notInvitedPage(who: { handle: string; did: string }, extra: Record<string, string | string[]> = {}): Page {
  return page(
    403,
    'Languid',
    `<h2>Not invited</h2>` +
      `<p><b>${esc(who.handle)}</b> doesn't have a Languid account yet. Languid is invite-only for now.</p>` +
      (INVITES_FROM
        ? `<p>Ask ${bluesky(INVITES_FROM)} on Bluesky for an invite, and send this account ID:</p>`
        : `<p>Send this account ID to whoever runs the service:</p>`) +
      `<pre><code>${esc(who.did)}</code></pre>` +
      `<p><a href="/">Back</a></p>`,
    { headers: extra },
  )
}

/** An agent's own account tried to sign in as an owner: it can't, so say whose agent it is and who to sign in as. */
export function agentAccountPage(who: { handle: string; owner: string }, extra: Record<string, string | string[]> = {}): Page {
  return page(
    403,
    'Languid',
    `<h2>${esc(who.handle)} is an agent</h2>` +
      `<p>Sign in as <b>${esc(who.owner)}</b> to talk to ${esc(who.handle)}.</p>` +
      `<p><a href="/">Sign in</a></p>`,
    { headers: extra },
  )
}

/** Where an account is hosted, as a person would say it: Bluesky's own hosts are "Bluesky", others their host name. */
export function accountHost(pds: string | undefined): string | undefined {
  if (!pds) return undefined
  try {
    const host = new URL(pds).hostname
    return host === 'bsky.social' || host.endsWith('.host.bsky.network') ? 'Bluesky' : host
  } catch {
    return undefined
  }
}

/** A web sign-in from an account whose host doesn't support Spaces yet: signed in, and nothing Languid can do for it. */
export function noSpacesPage(who: { handle: string; did: string; pds?: string }, extra: Record<string, string | string[]> = {}): Page {
  const host = accountHost(who.pds)
  return page(
    200,
    'Languid',
    `<h2>Your account can’t use Languid yet</h2>` +
      `<p>You signed in as <b>${esc(who.handle)}</b>${host ? `, which is hosted by <b>${esc(host)}</b>` : ''}. That host doesn’t support atproto Spaces yet. Languid keeps an agent’s memory and conversations private in Spaces, so there’s nothing it can do for this account until the host turns them on.</p>` +
      `<p>The standard atproto server has Spaces from release 0.4.600 (December 2026), and Bluesky’s own hosts have them. Once your host runs a release with Spaces, sign in again. If you run your own server, update it.</p>` +
      `<p>Languid kept nothing from this sign-in.</p>` +
      `<p><a href="/">Back</a></p>`,
    { headers: extra },
  )
}

/** A browser asked for a page that doesn't exist. */
export function notFoundPage(path: string): Page {
  return page(
    404,
    'Languid',
    `<section class="box"><div class="box-title">404</div><pre class="art" aria-label="404">${esc(ART_404)}</pre></section>` +
      `<p class="center">Nothing at ${esc(path)}. <a href="/">Go home</a>.</p>`,
    { path },
  )
}

