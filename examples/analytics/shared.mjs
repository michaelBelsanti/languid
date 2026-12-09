// Settings from the environment, and a small client for the read API, shared by the demos.

export const env = {
  host: (process.env.LANGUID_HOST ?? 'https://languid.ai').replace(/\/+$/, ''),
  apiKey: process.env.LANGUID_API_KEY ?? '',
  projectId: process.env.LANGUID_PROJECT_ID ?? '',
  projectKey: process.env.LANGUID_PROJECT_KEY ?? '',
}

/** Stop with a message when a setting is missing. */
export function need(name, value, how) {
  if (value) return value
  console.error(`Set ${name}: ${how}`)
  process.exit(1)
}

/** Call the read API (/api/analytics/...) as you, with your sign-in key. */
export async function api(method, path, body) {
  need('LANGUID_API_KEY', env.apiKey, 'make a sign-in key on Settings → API keys, then export LANGUID_API_KEY=...')
  const res = await fetch(env.host + path, {
    method,
    headers: { authorization: `Bearer ${env.apiKey}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.code ?? ''} ${json.detail ?? ''}`.trim())
  return json
}

/**
 * The Node client, downloaded once from your Languid server into languid-analytics.mjs, the way the
 * Node.js docs say to install it. Delete the file to fetch a newer one.
 */
export async function loadClient() {
  const { existsSync, writeFileSync } = await import('node:fs')
  const file = new URL('./languid-analytics.mjs', import.meta.url)
  if (!existsSync(file)) {
    const res = await fetch(`${env.host}/static/analytics-node.mjs`, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`Couldn't download the Node client from ${env.host}: HTTP ${res.status}`)
    writeFileSync(file, await res.text())
    console.log(`Saved the Node client from ${env.host}/static/analytics-node.mjs`)
  }
  return import(file.href)
}
