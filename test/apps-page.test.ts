import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatAppsPage } from '../src/apps-page.ts'

test('Chat apps lists only where to talk to your agents from', () => {
  const html = String(
    chatAppsPage({
      agents: [
        { label: 'Void', handle: 'void.comind.network' },
        { label: 'Scout', handle: 'scout.languid.ai' },
      ],
      mcpUrl: 'https://languid.ai/mcp',
      chat: { discord: ['Void bot'], telegram: [] },
    }).body,
  )
  assert.match(html, /<h1[^>]*>Chat apps<\/h1>/)
  assert.match(html, />Talk to your agents from<\/h2>/)
  // Discord and Telegram open their pages under Chat apps.
  assert.match(html, /href="\/settings\/apps\/discord"[^]*Void bot/)
  assert.match(html, /href="\/settings\/apps\/telegram"[^]*Link Telegram/)
  // Clients copy their address or command; ACP has a line for each agent, no picker.
  assert.match(html, /data-copy-text="https:\/\/languid\.ai\/mcp"/)
  assert.match(html, /data-copy-text="languid acp void\.comind\.network"/)
  assert.match(html, /data-copy-text="languid acp scout\.languid\.ai"/)
  assert.match(html, /ACP · Scout/)
  // What an agent does in apps and its MCP servers live on the agent (its Apps, its Settings → Tools).
  assert.doesNotMatch(html, />Apps<\/h2>|>Tools<\/h2>|>Connect<\/h2>|class="ap-agents"|mcp-add/)
})

test('Chat apps with one agent names ACP plainly; with none, still says where to talk from', () => {
  const one = String(chatAppsPage({ agents: [{ label: 'Void', handle: 'void.comind.network' }], mcpUrl: 'https://languid.ai/mcp', chat: { discord: [], telegram: [] } }).body)
  assert.match(one, /pi, Zed and other ACP apps/)
  const none = String(chatAppsPage({ agents: [], mcpUrl: 'https://languid.ai/mcp', chat: { discord: [], telegram: [] } }).body)
  assert.match(none, /Talk to your agents from/)
  assert.doesNotMatch(none, /languid acp/)
})
