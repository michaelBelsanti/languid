// A smoke check of a running service, signed out: the health endpoint (and the version it runs), the
// sign-in page and its stylesheet, the docs, and long ids where the service reads ids from outside
// (a 600-character path, query and clientMessageId must get a 4xx, never a 5xx or a hang).
//
// `just deploy-host` runs it against https://languid.ai after every deploy (scripts/smoke.ts), and
// the service runs it against itself a minute after boot, writing an ops event when it fails.

export interface SmokeOptions {
  /** The commit the service should report on /xrpc/_health; checked when given. */
  version?: string
  fetch?: typeof fetch
  timeoutMs?: number
}

const LONG = 'x'.repeat(600)

/** What failed, one line each; empty when everything passed. */
export async function smoke(base: string, o: SmokeOptions = {}): Promise<string[]> {
  const f = o.fetch ?? fetch
  const timeoutMs = o.timeoutMs ?? 10_000
  const failures: string[] = []
  const get = async (path: string, init: RequestInit = {}) => {
    const res = await f(new URL(path, base), { redirect: 'manual', ...init, signal: AbortSignal.timeout(timeoutMs) })
    return { status: res.status, text: await res.text() }
  }
  const check = async (what: string, fn: () => Promise<string | undefined>) => {
    try {
      const why = await fn()
      if (why) failures.push(`${what}: ${why}`)
    } catch (e) {
      failures.push(`${what}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  await check('/xrpc/_health', async () => {
    const r = await get('/xrpc/_health')
    if (r.status !== 200) return `status ${r.status}`
    const body = JSON.parse(r.text)
    if (body.ok !== true) return `ok is ${body.ok}`
    // A service that can't name its commit (no image label) passes: fly deploy already waited for the new machine.
    const v = typeof body.version === 'string' ? body.version : undefined
    if (o.version && v && !v.startsWith(o.version) && !o.version.startsWith(v)) return `runs ${v}, not ${o.version}`
    return undefined
  })
  await check('/', async () => {
    const r = await get('/')
    if (r.status !== 200) return `status ${r.status}`
    if (!/<html/i.test(r.text)) return 'not an HTML page'
    for (const css of r.text.match(/\/static\/[\w.-]+\.css/g) ?? []) {
      const s = await get(css)
      if (s.status !== 200) return `${css}: status ${s.status}`
    }
    return undefined
  })
  for (const path of ['/docs', '/llms.txt', '/forgot-password']) {
    await check(path, async () => {
      const r = await get(path)
      return r.status === 200 ? undefined : `status ${r.status}`
    })
  }
  const probes: [string, string, RequestInit?][] = [
    ['a 600-character path', `/${LONG}`],
    ['a 600-character agent name', `/agents/${LONG}`],
    ['a 600-character XRPC parameter', `/xrpc/ai.languid.agent.get?agent=${LONG}`],
    ['a 600-character clientMessageId', '/xrpc/ai.languid.agent.run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: LONG, prompt: 'smoke', clientMessageId: LONG }) }],
  ]
  for (const [what, path, init] of probes) {
    await check(what, async () => {
      const r = await get(path, init)
      return r.status >= 500 ? `status ${r.status}` : undefined
    })
  }
  return failures
}
