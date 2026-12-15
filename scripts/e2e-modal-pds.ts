// `just e2e-modal-pds`: Languid end to end on the Modal PDS (cpfiffer-pds--pds-gateway), as a dedicated test
// account (e2e.pds-test.languid.ai, its password E2E_MODAL_PDS_PASSWORD in the secrets source). Cameron, 2026-12-14:
// "Can we set it up so you can run it somehow?" instead of asking him to send "hi".
//
// Signs in the way `languid login` does (the browser step driven by Chrome), makes the account's agent if it has
// none, sends a message, waits for the run to finish with a reply, and checks the thread reads back through the
// service (which reads it from the agent's Space on the PDS) and is listed. Each step prints ok or FAIL; on any
// FAIL it exits 1 and writes an ops event (kind cli, method "cli e2e-modal-pds") to the service's error stream.
// `just deploy-host` runs it last and fails the deploy when it fails.
//
//   just e2e-modal-pds   (deploy/secrets.sh run -- node scripts/e2e-modal-pds.ts [--service URL] [--keep-going])
//
// The account was made on the PDS by its admin and runs on a little Languid credit (admin add-credit).
//
// Needs Chrome (CHROME overrides its path) and E2E_MODAL_PDS_PASSWORD.

import { chromium } from 'playwright-core'
import { reportCliFailure, stateServer } from '../src/cli-report.ts'
import { dropped } from '../src/dropped.ts'

const args = process.argv.slice(2)
const flag = (name: string, dflt: string) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}
const SERVICE = flag('--service', 'https://languid.ai').replace(/\/$/, '')
const HANDLE = flag('--handle', 'e2e.pds-test.languid.ai')
// Signs in by DID: the handle has no DNS record of its own (a DID works anywhere a handle does).
const ACCOUNT = flag('--account', 'did:plc:zknafsx66a5eaw6hw6tzvko7')
const PASSWORD = process.env.E2E_MODAL_PDS_PASSWORD
const CHROME =
  process.env.CHROME ??
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')

let failed = 0
let firstFailure = ''
/** Set once signed in: the e2e account's token, for the ops report when the installation owner isn't signed in here. */
let e2eToken: string | undefined
const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
  const started = Date.now()
  try {
    const out = await fn()
    console.log(`ok    ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
    return out
  } catch (e) {
    failed++
    const why = `${name}: ${e instanceof Error ? e.message : String(e)}`
    firstFailure ||= why
    console.log(`FAIL  ${why}`)
    if (!args.includes('--keep-going')) await finish(1)
    return undefined
  }
}

/** Waits that may run out: going on is the point either way. */
const settle = (p: Promise<unknown>) => p.then(
  () => true,
  () => false,
)

/** The service's XRPC, as the desktop app calls it. */
const xrpc = async (token: string, method: 'GET' | 'POST', nsid: string, params: Record<string, unknown> = {}) => {
  const url = new URL(`/xrpc/${nsid}`, SERVICE)
  if (method === 'GET') for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v))
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
    ...(method === 'POST' ? { body: JSON.stringify(params) } : {}),
    signal: AbortSignal.timeout(60_000),
  })
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { events?: Array<{ text?: unknown }>; next?: number; status?: string; run?: string; thread?: string; agents?: unknown[]; name?: string; error?: string; message?: string }
  if (!res.ok) throw new Error(`${nsid}: ${res.status} ${body.error ?? ''} ${body.message ?? ''}`.trim())
  return body
}

if (!PASSWORD) {
  console.log('FAIL  E2E_MODAL_PDS_PASSWORD is not set: run through deploy/secrets.sh run --')
  process.exit(1)
}

/** The PDS's sign-in and consent screens, until the browser is back on the service. */
async function atPds(page: import('playwright-core').Page, what: string) {
  // The form posts first: wait for the browser to leave the service before watching for its return.
  await settle(page.waitForURL((u) => !u.href.startsWith(SERVICE), { timeout: 30_000 }))
  const deadline = Date.now() + 90_000
  let typed = false
  while (Date.now() < deadline) {
    await page.waitForTimeout(700)
    if (page.url().startsWith(SERVICE) && !/\/oauth\/login\/handle/.test(page.url())) {
      await settle(page.waitForLoadState())
      return
    }
    // Pages navigate under us: a check that loses its page is simply tried again.
    try {
      const pw = page.locator('input[type=password]')
      if (!typed && (await pw.count())) {
        await pw.first().fill(PASSWORD!)
        await page.keyboard.press('Enter')
        typed = true
        continue
      }
      const allow = page.getByRole('button', { name: /^(authorize|accept|allow|continue)/i })
      if (await allow.count()) await allow.first().click({ timeout: 2000 })
    } catch (e) {
      dropped('navigated meanwhile', e)
    }
  }
  throw new Error(`${what} sign-in stuck on ${page.url()}: ${(await page.innerText('body').catch(() => '')).slice(0, 300).replace(/\s+/g, ' ')}`)
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
const page = await browser.newPage()
const finish = async (code: number): Promise<never> => {
  await settle(browser.close())
  if (code !== 0) {
    // Tell the service's error stream, as the owner signed in on this computer when that's the same service.
    const own = await stateServer()
    const server = own.url?.replace(/\/$/, '') === SERVICE && own.token ? own : { url: SERVICE, token: e2eToken }
    await reportCliFailure({ name: 'E2EFailed', message: `e2e-modal-pds failed against ${SERVICE} as ${HANDLE}: ${firstFailure || `${failed} step(s) failed`}`, command: 'e2e-modal-pds', bug: true }, server)
  }
  process.exit(code)
}

// 1. Sign in as `languid login` does: start, the browser step, then poll for the token.
const signedIn: string | undefined = await step(`sign in as ${HANDLE}`, async () => {
  const start = (await (await fetch(`${SERVICE}/oauth/login/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()) as {
    login: string
    secret: string
    code: string
    url: string
  }
  {
    // The web first: it makes the Languid account the first time (the terminal sign-in only signs in existing ones).
    await page.goto(`${SERVICE}/`)
    // The landing page's sign-in form, posted as it is (its fields may sit behind a menu at this width).
    await page.evaluate((account) => {
      const f = document.querySelector('form.signin') as HTMLFormElement
      ;(f.querySelector('input[name=handle]') as HTMLInputElement).value = account
      f.submit()
    }, ACCOUNT)
    await atPds(page, 'web')
    await settle(page.waitForLoadState('networkidle'))
    if (process.env.E2E_DEBUG) console.log('after web sign-in:', page.url(), (await page.innerText('body')).slice(0, 300).replace(/\s+/g, ' '))
    await page.goto(start.url)
    const handleBox = page.locator('input[name=handle]')
    if (await handleBox.isVisible()) {
      await handleBox.fill(ACCOUNT)
      await page.locator('button.go').click()
      await atPds(page, 'terminal')
    } else if (process.env.E2E_DEBUG) console.log('terminal page:', (await page.innerText('body')).slice(0, 300).replace(/\s+/g, ' '))
    // The service asks to approve the terminal by its code: only when it's this run's code.
    const body = await page.innerText('body')
    if (!body.includes(start.code)) throw new Error(`the approval page doesn't show this terminal's code ${start.code}`)
    await page.getByRole('button', { name: /^approve$/i }).click()
    await page.waitForLoadState()
    if (process.env.E2E_DEBUG) console.log('after terminal sign-in:', page.url(), (await page.innerText('body')).slice(0, 400).replace(/\s+/g, ' '))
  }
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${SERVICE}/oauth/login/poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: start.login, secret: start.secret }) })
    const v = (await res.json().catch(() => ({}))) as { status?: string; token?: string; message?: string }
    if (v.status === 'done' && v.token) return v.token
    if (v.status === 'denied') throw new Error(`denied: ${v.message}`)
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error('the sign-in never finished')
})
const token: string = signedIn ?? (await finish(1))
e2eToken = token

// 2. The account's agent: the one it has, or the account itself made into its agent ("Your own account" on the
// welcome page, as Cameron's is), through the browser that is signed in on the web.
const agentNames = async () => {
  const session = await xrpc(token, 'GET', 'ai.languid.session.get')
  return ((session.agents ?? []) as Array<string | { name: string }>).map((a) => (typeof a === 'string' ? a : a.name))
}
const agentReady: string | undefined = await step('agent ready', async () => {
  const names = await agentNames()
  if (names.length) return names[0]
  await page.goto(`${SERVICE}/`)
  if (/Connect a model/.test(await page.innerText('body'))) {
    throw new Error(`the account has no Languid credit or model: just remote admin add-credit ${ACCOUNT} 2`)
  }
  await page.evaluate(() => {
    const f = document.createElement('form')
    f.method = 'post'
    f.action = '/agents/new'
    for (const [k, v] of [['where', 'self'], ['job', 'hello']]) {
      const i = document.createElement('input')
      i.type = 'hidden'
      i.name = k
      i.value = v
      f.append(i)
    }
    document.body.append(f)
    f.submit()
  })
  await atPds(page, 'agent')
  for (let i = 0; i < 60; i++) {
    const now = await agentNames()
    if (now.length) return now[0]
    await page.waitForTimeout(2000)
  }
  throw new Error(`no agent after setup; the page says: ${(await page.innerText('body')).slice(0, 300).replace(/\s+/g, ' ')}`)
})
const agent: string = agentReady ?? (await finish(1))

// 3. A message, and its run to the end.
const word = `e2e-${Date.now().toString(36)}`
const started = await step(`send a message to ${agent}`, () =>
  xrpc(token, 'POST', 'ai.languid.agent.run', { agent, prompt: `Reply with exactly this word and nothing else: ${word}`, clientMessageId: word, via: 'desktop' }),
)
const run = started?.run as string | undefined
const thread = started?.thread as string | undefined
await step('the run finishes with a reply', async () => {
  if (!run) throw new Error('no run started')
  let since = 0
  let text = ''
  const deadline = Date.now() + 5 * 60_000
  while (Date.now() < deadline) {
    // A 5xx while waiting (a deploy restarting the service) is waited out, as the desktop app does.
    const r = await xrpc(token, 'GET', 'ai.languid.agent.getRun', { run, since }).catch((e: Error) => {
      if (/: 5\d\d\b/.test(e.message) && Date.now() < deadline) return { status: 'running', events: [], next: since }
      throw e
    })
    since = r.next ?? since
    for (const e of r.events ?? []) if (typeof e.text === 'string') text += e.text
    if (r.status && r.status !== 'running' && r.status !== 'waiting' && r.status !== 'queued') {
      if (r.status !== 'done') throw new Error(`run ended ${r.status}: ${JSON.stringify(r.events?.at(-1) ?? {}).slice(0, 200)}`)
      return text
    }
    await new Promise((res) => setTimeout(res, 2000))
  }
  throw new Error('still running after 5 minutes')
})

// 4. The thread reads back, with the reply in it (read from the agent's Space on the PDS).
await step('the thread reads back with the reply', async () => {
  if (!thread) throw new Error('no thread')
  const items = await xrpc(token, 'GET', 'ai.languid.thread.getItems', { agent, thread })
  const all = JSON.stringify(items)
  if (!all.includes(word)) throw new Error(`the thread doesn't mention ${word}`)
})

// 5. The agent's threads list, which Languid reads from the Space.
await step('the thread is listed', async () => {
  const list = await xrpc(token, 'GET', 'ai.languid.thread.list', { agent })
  if (!JSON.stringify(list).includes(thread ?? '\0')) throw new Error('the new thread is not in the list')
})

console.log(failed ? `${failed} step(s) failed` : `all steps passed against ${SERVICE} as ${HANDLE}`)
await finish(failed ? 1 : 0)
