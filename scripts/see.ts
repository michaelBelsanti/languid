// `just see <feature|path>`: look at a page of this checkout, signed in, with something on it.
//
// On this checkout's dev stack (the recipe starts it), with the scripted model (src/faux-models.ts,
// test/seeds/faux.json): makes an owner and agent and the seed's thread or approval (test/seeds/), starts
// the service in this process, signs a browser in with a one-time sign-in link (ai.languid.admin.signInLink),
// and screenshots the page on a desktop and a phone, light and dark. Writes .evidence/<commit>/<feature>/:
// the PNGs, summary.md (console errors, failed requests, new error-stream signatures) and, with
// --publish, index.html with the images inside it, ready to host. Exits 1 when the page logged an error,
// a request failed with 5xx, or the error stream grew.
//
//   just see chat                       a feature from docs/context/features.json
//   just see /settings/models --seed owner
//   just see chat --phone --dark --publish

import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const HELP = `just see <feature|path> [--seed owner|thread|approval] [--desktop|--phone] [--light|--dark] [--click <text>] [--publish] [--out <dir>]

  Screenshots a page of this checkout, signed in as a seeded owner, on the dev stack with a scripted model.
  <feature>  a name from docs/context/features.json (chat, inbox, settings-models, …); its route and seed come from there
  <path>     a path such as /inbox or /agents/{agent}?thread={thread}; {agent} and {thread} are filled from the seed
  --seed     owner (owner + agent), thread (+ a conversation with a tool call), approval (+ an open approval).
             Default: the feature's seed, else thread
  --desktop, --phone, --light, --dark   only those (default: desktop and phone, light and dark: four PNGs)
  --publish  also write index.html with the screenshots inside, to host as one page
  --click    click the element with this exact text before each screenshot (a form's other choice, a tab)
  --out      where to write (default .evidence/<commit>/<feature>)

  Output: the PNGs and summary.md (console errors, 5xx responses, new error-stream signatures). Exit 1 when any.
  Features: node scripts/features.ts --list`

const root = path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log(HELP)
  process.exit(args.length ? 0 : 1)
}
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const valued = new Set(['--seed', '--out', '--click'])
const target = args.find((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? ''))
if (!target) {
  console.error(HELP)
  process.exit(1)
}

type Feature = { name: string; route: string; query?: string; module: string; seed: string; test: string }
const features: Feature[] = JSON.parse(fs.readFileSync(path.join(root, 'docs/context/features.json'), 'utf8')).features
const feature = target.startsWith('/') ? undefined : features.find((f) => f.name === target)
if (!target.startsWith('/') && !feature) {
  console.error(`no feature named ${target}. Features: ${features.map((f) => f.name).join(', ')}`)
  process.exit(1)
}
const route = feature ? feature.route + (feature.query ? `?${feature.query}` : '') : target
const seedName = (opt('--seed') ?? feature?.seed ?? 'thread') as 'owner' | 'thread' | 'approval'
if (!['owner', 'thread', 'approval'].includes(seedName)) {
  console.error(`--seed is owner, thread or approval, not ${seedName}`)
  process.exit(1)
}
const devices = args.includes('--phone') && !args.includes('--desktop') ? ['phone'] : args.includes('--desktop') && !args.includes('--phone') ? ['desktop'] : ['desktop', 'phone']
const schemes = args.includes('--dark') && !args.includes('--light') ? ['dark'] : args.includes('--light') && !args.includes('--dark') ? ['light'] : ['light', 'dark']
const sha = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() ? '-dirty' : ''
const slug = (feature?.name ?? route).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home'
const out = path.resolve(opt('--out') ?? path.join(root, '.evidence', sha + dirty, slug))
fs.mkdirSync(out, { recursive: true })

const chrome =
  process.env.CHROME ??
  ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/pw-browsers/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p))
if (!chrome) {
  console.error('no Chrome found: set CHROME to its path')
  process.exit(1)
}

const started = Date.now()
const t = () => `${((Date.now() - started) / 1000).toFixed(1)}s`
process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-see-'))
process.env.LANGUID_SELFHOST = '1'
process.env.LANGUID_TELEMETRY = 'off'
const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
if (!(await fetch(`${pds}/xrpc/_health`).then((r) => r.ok, () => false))) {
  console.error(`the dev PDS at ${pds} isn't answering: run through \`just see\`, which starts it`)
  process.exit(1)
}

const { FAUX_FIXTURE, seed, seedAccounts } = await import('../test/seeds/index.ts')
const { fauxModels, readFixture } = await import('../src/faux-models.ts')
const { createService } = await import('../src/server.ts')
const { deleteAccount } = await import('../src/manager.ts')
const { LanguidClient } = await import('../src/client.ts')
const { chromium } = await import('playwright-core')

const accounts = await seedAccounts()
const port = await new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as net.AddressInfo).port
    s.close(() => resolve(p))
  })
})
const url = `http://127.0.0.1:${port}`
const token = crypto.randomBytes(24).toString('base64url')
const models = fauxModels(readFixture(FAUX_FIXTURE))
const logs: string[] = []
const svc = createService({ host: '127.0.0.1', port, url, token, models: async () => models, log: (s) => logs.push(s), ops: true, discord: false, telegram: false, wakeups: false, limits: false })
await svc.listen()
let code = 0
const browser = await chromium.launch({ executablePath: chrome, headless: true })
try {
  const seeded = await seed(seedName, url, token, accounts)
  console.log(`${t()} seeded ${seedName}: ${seeded.owner.handle}, agent ${seeded.agent.handle}${seeded.thread ? `, thread ${seeded.thread}` : ''}${seeded.approval ? ', an open approval' : ''}`)
  const owner = new LanguidClient(url, token, seeded.agent.name)
  const errorsBefore = new Set((await owner.listErrors({ since: '1h', status: 'all', limit: 200 })).groups.map((g) => g.signature))

  // Sign in once with a one-time link, then reuse the cookie for every variant.
  const link = await owner.signInLink()
  const signIn = await browser.newContext()
  const p0 = await signIn.newPage()
  await p0.goto(link.url)
  await Promise.all([p0.waitForURL((u) => !u.pathname.startsWith('/oauth/web/link')), p0.getByRole('button', { name: 'Sign in' }).click()])
  const storageState = await signIn.storageState()
  await signIn.close()
  if (!storageState.cookies.some((c) => c.name === 'languid_session')) throw new Error('the sign-in link set no session cookie')

  const pathOf = route.replaceAll('{agent}', seeded.agent.handle).replaceAll('{thread}', seeded.thread ?? '')
  const problems: string[] = []
  const shots: { file: string; device: string; scheme: string }[] = []
  for (const device of devices) {
    for (const scheme of schemes) {
      const context = await browser.newContext({
        storageState,
        colorScheme: scheme as 'light' | 'dark',
        ...(device === 'phone' ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }),
      })
      const page = await context.newPage()
      const where = `${device} ${scheme}`
      page.on('console', (m) => {
        if (m.type() === 'error') problems.push(`${where}: console error: ${m.text().slice(0, 300)}`)
      })
      page.on('pageerror', (e) => problems.push(`${where}: page error: ${e.message.slice(0, 300)}`))
      page.on('response', (r) => {
        if (r.status() >= 500) problems.push(`${where}: ${r.status()} ${new URL(r.url()).pathname}`)
      })
      const res = await page.goto(url + pathOf, { waitUntil: 'load' })
      if (!res || res.status() >= 400) problems.push(`${where}: ${pathOf} answered ${res?.status()}`)
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => problems.push(`${where}: still loading after 5 s (polling is fine; noted)`))
      // --click: show a state behind a control, such as a form's other choice.
      const click = opt('--click')
      if (click) await page.getByText(click, { exact: true }).first().click().catch((e: unknown) => problems.push(`${where}: couldn't click ${click}: ${e instanceof Error ? e.message.split('\n')[0] : e}`))
      if (click) await page.waitForTimeout(400)
      const file = `${device}-${scheme}.png`
      await page.screenshot({ path: path.join(out, file) })
      shots.push({ file, device, scheme })
      await context.close()
    }
  }
  const newErrors = (await owner.listErrors({ since: '1h', status: 'all', limit: 200 })).groups.filter((g) => !errorsBefore.has(g.signature))
  const failing = problems.filter((p) => !p.includes('(polling is fine; noted)'))
  code = failing.length || newErrors.length ? 1 : 0
  const summary = [
    `# ${feature?.name ?? route} at ${sha}${dirty}`,
    '',
    `- Route: \`${route}\` → \`${pathOf}\``,
    `- Seed: ${seedName} (${seeded.owner.handle}, agent ${seeded.agent.handle})`,
    `- Screenshots: ${shots.map((s) => s.file).join(', ')}`,
    `- Took ${t()}`,
    '',
    '## Console errors and failed requests',
    '',
    ...(problems.length ? problems.map((p) => `- ${p}`) : ['None.']),
    '',
    '## New error-stream signatures (languid errors list)',
    '',
    ...(newErrors.length ? newErrors.map((g) => `- \`${g.signature}\` ${g.source} ${g.code}: ${g.sample.slice(0, 200)}`) : ['None.']),
    '',
  ].join('\n')
  fs.writeFileSync(path.join(out, 'summary.md'), summary)
  if (args.includes('--publish')) {
    const img = (f: string) => `data:image/png;base64,${fs.readFileSync(path.join(out, f)).toString('base64')}`
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
    fs.writeFileSync(
      path.join(out, 'index.html'),
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(feature?.name ?? route)} at ${sha}</title>` +
        `<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;margin:0 16px 48px;background:Canvas;color:CanvasText}main{max-width:1500px;margin:auto}` +
        `.grid{display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start}figure{margin:0}figure.desktop{flex:1 1 640px}figure.phone{flex:0 1 300px}img{width:100%;border:1px solid #8884;border-radius:8px}figcaption{opacity:.7;margin:4px 0}pre{white-space:pre-wrap}</style></head>` +
        `<body><main><h1>${esc(feature?.name ?? route)}</h1><p><code>${esc(pathOf)}</code> at ${sha}${dirty}, seed ${seedName}</p><div class="grid">` +
        shots.map((s) => `<figure class="${s.device}"><figcaption>${s.device}, ${s.scheme}</figcaption><img alt="${s.device} ${s.scheme}" src="${img(s.file)}"></figure>`).join('') +
        `</div><h2>Summary</h2><pre>${esc(summary)}</pre></main></body></html>`,
    )
  }
  console.log(summary)
  console.log(`${t()} wrote ${out}${args.includes('--publish') ? ' (index.html to host)' : ''}`)
  // Accounts go; their records stay on the dev PDS until it's reset, which is fine there.
  await Promise.all([seeded.agent.did, seeded.owner.did].map((did) => deleteAccount(pds, did).catch((e: unknown) => console.error(`couldn't delete ${did}: ${e instanceof Error ? e.message : e}`))))
} catch (e) {
  code = 1
  console.error(`see failed: ${e instanceof Error ? (e.stack ?? e.message) : e}`)
  console.error(`service log:\n${logs.slice(-30).join('\n')}`)
} finally {
  await browser.close()
  await svc.close()
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
}
process.exit(code)
