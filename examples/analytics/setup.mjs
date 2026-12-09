// Make (or find) the demo project and define every event the three demos send.
//
//   LANGUID_API_KEY=... node setup.mjs [--name "Pebble demo"]
//
// LANGUID_API_KEY is a sign-in key from Settings → API keys on languid.ai. It can do anything you
// can, so keep it in your terminal: never put it in a page. Running this again is safe: it finds the
// project by name and defines each event again (a definition with the same name replaces the old one).

import { api, env } from './shared.mjs'

const nameArg = process.argv.indexOf('--name')
const name = nameArg > 0 ? process.argv[nameArg + 1] : 'Pebble demo'

// Every event the demos send, besides $pageview, which every project has.
const EVENTS = [
  {
    // web/: someone chose a button that leads to signing up. A usage event: saved only with consent.
    name: 'cta_clicked',
    description: 'Chose a sign-up button on the Pebble page.',
    class: 'usage',
    subject: 'pseudonym',
    properties: { cta: { type: 'enum', values: ['hero', 'pricing', 'footer'] }, plan: { type: 'enum', values: ['free', 'pro'] } },
    retention_days: 90,
  },
  {
    // web/: someone made an account. Essential: the app needs it to run, so it's saved without consent.
    name: 'signed_up',
    description: 'Made a Pebble account.',
    class: 'essential',
    subject: 'pseudonym',
    properties: { method: { type: 'enum', values: ['oauth', 'app_password'] }, plan: { type: 'enum', values: ['free', 'pro'] } },
    retention_days: 400,
    once: true,
  },
  {
    // feed/: the feed generator answered app.bsky.feed.getFeedSkeleton. About nobody: a count only.
    name: 'feed_served',
    description: 'A Pebble feed answered a request from a Bluesky app.',
    class: 'essential',
    subject: 'none',
    properties: { feed: { type: 'enum', values: ['picks', 'quiet'] }, paged: 'bool', items: 'int', latency: 'duration' },
    retention_days: 30,
  },
]

const { results } = await api('GET', '/api/analytics/projects')
let project = results.find((p) => p.name === name)
if (project) console.log(`Found ${project.name} (${project.id}).`)
else {
  project = await api('POST', '/api/analytics/projects', { name })
  console.log(`Made ${project.name} (${project.id}).`)
}
for (const e of EVENTS) {
  await api('POST', `/api/analytics/projects/${project.id}/event-types`, e)
  console.log(`  defined ${e.name}`)
}

console.log(`
Project page: ${env.host}/analytics/${project.id}

Use it in the other demos:

  export LANGUID_PROJECT_ID=${project.id}
  export LANGUID_PROJECT_KEY=${project.api_key}

The project key (lpk_…) only sends events, so it's fine in a web page.`)
