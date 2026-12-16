import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appsHubPage, type AppsView } from '../src/apps-page.ts'

const view: AppsView = {
  agents: [
    { name: 'void', label: 'Void' },
    { name: 'scout', label: 'Scout' },
  ],
  mcpUrl: 'https://languid.ai/mcp',
  chat: { discord: ['Void bot'], telegram: [] },
  agent: {
    name: 'void',
    label: 'Void',
    handle: 'void.comind.network',
    base: '/agent/void',
    bluesky: { wake: ['mention', 'reply'], post: 'ask' },
    colibri: { spaces: true },
    connect: [{ id: 'knotless', name: 'knotless', what: 'Code hosting', connected: false }],
    servers: [
      { slug: 'linear', host: 'mcp.linear.app', tools: 24, always: 6, status: 'ok' },
      { slug: 'notion', host: 'mcp.notion.com', status: 'auth' },
    ],
  },
}

test('Apps lists apps, tools and where to talk from', () => {
  const p = appsHubPage(view)
  const html = String(p.body)
  // Connect may redirect to the app's own sign-in page (an owner's own account): the browser must let the form go there.
  assert.match(String(p.headers?.['content-security-policy']), /form-action 'self' https:;/)
  // Where to talk from comes first, then Apps and Tools.
  const at = (s: string) => html.indexOf(s)
  assert.ok(at('>Talk to Void from</h2>') > 0)
  assert.ok(at('>Talk to Void from</h2>') < at('>Apps</h2>') && at('>Apps</h2>') < at('>Tools</h2>'))
  // Bluesky opens its page for this agent, with what it does in a line.
  assert.match(html, /href="\/settings\/apps\/bluesky\?agent=void"/)
  assert.match(html, /void\.comind\.network · Wakes on mentions and replies · Posts ask first/)
  assert.match(html, /href="\/agent\/void\/settings\/colibri"/)
  // knotless isn't connected: a Connect form to the agent's settings that comes back here.
  assert.match(html, /<form method="post" action="\/agent\/void\/settings"><input type="hidden" name="action" value="connect-app"><input type="hidden" name="app" value="knotless"><input type="hidden" name="to" value="\/settings\/apps">/)
  // MCP servers, a broken sign-in tagged; adding one comes back here.
  assert.match(html, /mcp\.linear\.app · 24 tools · 6 without asking/)
  assert.match(html, /notion[^]*Needs sign-in/)
  assert.match(html, /name="action" value="mcp-add"><input type="hidden" name="to" value="\/settings\/apps">/)
  // Discord and Telegram open their pages under Apps.
  assert.match(html, /href="\/settings\/apps\/discord"[^]*Void bot/)
  assert.match(html, /href="\/settings\/apps\/telegram"[^]*Link Telegram/)
  // Clients copy their address or command.
  assert.match(html, /data-copy-text="https:\/\/languid\.ai\/mcp"/)
  assert.match(html, /data-copy-text="languid acp void\.comind\.network"/)
  // Another agent is one pill away.
  assert.match(html, /href="\/settings\/apps\?agent=scout"/)
})

test('Apps without an agent still says where to talk from', () => {
  const html = String(appsHubPage({ agents: [], mcpUrl: 'https://languid.ai/mcp', chat: { discord: [], telegram: [] } }).body)
  assert.doesNotMatch(html, />Tools</)
  assert.match(html, /Talk to your agents from/)
  assert.doesNotMatch(html, /class="ap-agents"/)
})
