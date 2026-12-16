import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatAppsPage } from '../src/apps-page.ts'

test('Chat apps lists only where to talk to your agents from', () => {
  const html = String(
    chatAppsPage({
      agent: { label: 'Void', handle: 'void.comind.network' },
      mcpUrl: 'https://languid.ai/mcp',
      chat: { discord: ['Void bot'], telegram: [] },
    }).body,
  )
  assert.match(html, /<h1[^>]*>Chat apps<\/h1>/)
  assert.match(html, />Talk to your agents from<\/h2>/)
  // Discord and Telegram open their pages under Chat apps.
  assert.match(html, /href="\/settings\/apps\/discord"[^]*Void bot/)
  assert.match(html, /href="\/settings\/apps\/telegram"[^]*Link Telegram/)
  // Clients copy their address or command; ACP names the current agent only, never a line per agent.
  assert.match(html, /data-copy-text="https:\/\/languid\.ai\/mcp"/)
  assert.match(html, /data-copy-text="languid acp void\.comind\.network"/)
  assert.equal(html.match(/languid acp /g)?.length, 2)
  // What an agent does in apps and its MCP servers live on the agent (its Apps, its Settings → Tools).
  assert.doesNotMatch(html, />Apps<\/h2>|>Tools<\/h2>|>Connect<\/h2>|class="ap-agents"|mcp-add/)
})

test('Chat apps with no agent still says where to talk from', () => {
  const none = String(chatAppsPage({ mcpUrl: 'https://languid.ai/mcp', chat: { discord: [], telegram: [] } }).body)
  assert.match(none, /Talk to your agents from/)
  assert.doesNotMatch(none, /languid acp/)
})
