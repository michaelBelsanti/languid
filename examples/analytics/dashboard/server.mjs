// A small dashboard for the demo project, from Languid Analytics' read API.
//
//   LANGUID_API_KEY=... LANGUID_PROJECT_ID=... node dashboard/server.mjs
//
// It runs on your computer because the read API takes your sign-in key, which must never reach a
// browser. The server calls the API; the page (index.html) asks the server for /data.json.

import { readFileSync } from 'node:fs'
import http from 'node:http'
import { api, env, need } from '../shared.mjs'

const PORT = Number(process.env.PORT ?? 3001)
const DAYS = Number(process.env.DAYS ?? 14)
const FUNNEL = (process.env.FUNNEL ?? '$pageview,cta_clicked,signed_up').split(',')
need('LANGUID_API_KEY', env.apiKey, 'make a sign-in key on Settings → API keys')
need('LANGUID_PROJECT_ID', env.projectId, 'run setup.mjs, then export the id it prints')

const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const base = `/api/analytics/projects/${env.projectId}`

async function data() {
  const project = await api('GET', base)
  const names = project.event_types.map((t) => t.name)
  // One trends call per event; feed_served is split by feed to show breakdowns.
  const trends = await Promise.all(
    names.map((event) => {
      const q = new URLSearchParams({ event, days: String(DAYS), ...(event === 'feed_served' ? { breakdown: 'feed' } : {}) })
      return api('GET', `${base}/trends?${q}`)
    }),
  )
  const steps = FUNNEL.filter((s) => names.includes(s))
  const funnel = steps.length >= 2 ? await api('GET', `${base}/funnel?${new URLSearchParams({ steps: steps.join(','), days: String(DAYS) })}`) : undefined
  return {
    project: { id: project.id, name: project.name, url: `${env.host}/analytics/${project.id}` },
    days: DAYS,
    events: project.event_types.map((t, i) => ({ name: t.name, description: t.description, class: t.class, trend: trends[i] })),
    funnel,
  }
}

http
  .createServer(async (req, res) => {
    if (req.url === '/data.json') {
      try {
        const body = JSON.stringify(await data())
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        return res.end(body)
      } catch (e) {
        res.writeHead(502, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: e.message }))
      }
    }
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(page)
    }
    res.writeHead(404).end()
  })
  .listen(PORT, '127.0.0.1', () => console.log(`Dashboard on http://localhost:${PORT}`))
