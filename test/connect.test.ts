import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { ChatGPTConnections, CODEX, XAI } from '../src/chatgpt.ts'
import { connectDevice, connectHint, connectionId, type ConnectionsApi, type ProviderConnection } from '../src/connect.ts'
import { LanguidClient } from '../src/client.ts'
import { hashToken } from '../src/hub.ts'
import { createService } from '../src/server.ts'
import type { State } from '../src/state.ts'

test('provider names, and the errors a sign-in fixes', () => {
  assert.equal(connectionId('ChatGPT'), 'chatgpt')
  assert.equal(connectionId('openai-codex'), 'chatgpt')
  assert.equal(connectionId('xai'), 'grok')
  assert.equal(connectionId('anthropic'), 'claude')
  assert.equal(connectionId('Google'), 'gemini')
  assert.equal(connectionId('vertex-ai'), 'vertex')
  assert.equal(connectionId('nope'), undefined)
  assert.equal(connectHint('Your ChatGPT sign-in has expired and couldn’t be renewed.'), '/connect chatgpt')
  assert.equal(connectHint('Your authentication token has expired. Please try refreshing it.', 'openai-codex'), '/connect chatgpt')
  assert.equal(connectHint('Your authentication token has expired.', 'anthropic'), undefined)
  assert.equal(connectHint('No API key for provider: xai'), '/connect grok')
  assert.equal(connectHint('rate limited'), undefined)
})

test('a device sign-in shows the code once, waits for approval, and cancels on abort', async () => {
  const base: ProviderConnection = { id: 'chatgpt', name: 'ChatGPT', kind: 'device', status: 'pending' }
  let polls = 0
  let removed = 0
  const api = (after: ProviderConnection['status']): ConnectionsApi => ({
    startConnection: async () => ({ ...base, code: 'ABCD-1234', url: 'https://auth.openai.com/codex/device' }),
    listConnections: async () => [++polls >= 3 ? { ...base, status: after } : { ...base, code: 'ABCD-1234', url: 'https://auth.openai.com/codex/device' }],
    setConnectionKey: async () => base,
    removeConnection: async () => (removed++, { ...base, status: 'disconnected' }),
  })
  const shown: string[] = []
  const done = await connectDevice(api('connected'), 'chatgpt', (code, url) => shown.push(`${code} ${url}`), { sleep: async () => undefined })
  assert.equal(done.status, 'connected')
  assert.deepEqual(shown, ['ABCD-1234 https://auth.openai.com/codex/device'])
  const controller = new AbortController()
  controller.abort()
  polls = -100
  const cancelled = await connectDevice(api('connected'), 'chatgpt', () => undefined, { signal: controller.signal, sleep: async () => undefined })
  assert.equal(cancelled.status, 'disconnected')
  assert.equal(removed, 1)
})

test('connection methods: list, device start with code, keys refused politely, remove; never a credential', async (t) => {
  const logins: string[] = []
  const connected = new Set<string>()
  const runtime = {
    listCredentials: async () => [...connected].map((providerId) => ({ providerId, type: 'oauth' })),
    logout: async (p: string) => connected.delete(p),
    login: async (provider: string, _type: string, interaction: { prompt: (q: object) => Promise<string>; notify: (e: object) => void; signal: AbortSignal }) => {
      logins.push(provider)
      await interaction.prompt({ type: 'select', options: [{ id: 'device_code' }] })
      interaction.notify({ type: 'device_code', userCode: 'WXYZ-9876', verificationUri: provider === CODEX ? 'https://auth.openai.com/codex/device' : 'https://accounts.x.ai/device' })
      await new Promise<void>((resolve, reject) => interaction.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }))
    },
  } as unknown as ModelRuntime
  const connections = new ChatGPTConnections(async () => runtime)
  const token = 'lgs_' + 'c'.repeat(43)
  const sessions = { [hashToken(token)]: { did: 'did:plc:alice', handle: 'alice.test', expiresAt: new Date(Date.now() + 60_000).toISOString() } }
  const service = createService({
    host: '127.0.0.1', port: 0, token: 'unused', url: 'http://127.0.0.1:2590',
    state: () => ({ agents: {}, runners: {}, sessions }) as unknown as State,
    oauth: { metadata: () => ({}), forget: async () => undefined } as unknown as Parameters<typeof createService>[0]['oauth'],
    chatgpt: connections, wakeups: false, limits: false,
  })
  const server = await service.listen()
  t.after(async () => { await connections.close(); await service.close() })
  const client = new LanguidClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, token, '')
  const list = await client.listConnections()
  assert.deepEqual(list.map((c) => `${c.id} ${c.kind} ${c.status}`), ['chatgpt device disconnected', 'grok device disconnected', 'claude key disconnected', 'openrouter key disconnected', 'gemini key disconnected', 'vertex key disconnected', 'sail key disconnected'])
  const started = await client.startConnection('chatgpt')
  assert.deepEqual(started, { id: 'chatgpt', name: 'ChatGPT', kind: 'device', status: 'pending', code: 'WXYZ-9876', url: 'https://auth.openai.com/codex/device' })
  assert.equal((await client.startConnection('grok')).code, 'WXYZ-9876')
  assert.deepEqual(logins, [CODEX, XAI])
  await assert.rejects(client.startConnection('claude'), /API key/)
  await assert.rejects(client.setConnectionKey('chatgpt', 'x'), /device code/)
  await assert.rejects(client.setConnectionKey('claude', 'not-a-key'), /key/i)
  await assert.rejects(client.setConnectionKey('gemini', 'not-a-key'), /a Gemini API key\. Keys start with AIza/)
  await assert.rejects(client.startConnection('vertex'), /API key/)
  assert.equal((await client.removeConnection('chatgpt')).status, 'disconnected')
  await assert.rejects(new LanguidClient(client.url, 'lgs_' + 'z'.repeat(43), '').listConnections())
})

test('pi-languid: /connect is a command, and a Languid session has a model before it attaches', async () => {
  const { default: languid } = await import('../packages/pi-languid/index.ts')
  const load = (argv: string[]) => {
    const providers: Record<string, { models: { id: string }[] }> = {}
    const commands: string[] = []
    const pi = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'registerProvider') return (name: string, config: { models: { id: string }[] }) => { providers[name] = config }
        if (prop === 'registerCommand') return (name: string) => { commands.push(name) }
        return () => undefined
      },
    })
    const saved = process.argv
    process.argv = [...saved.slice(0, 2), ...argv]
    try {
      languid(pi as Parameters<typeof languid>[0])
    } finally {
      process.argv = saved
    }
    return { providers, commands }
  }
  const attached = load(['--languid', 'kremlin'])
  assert.ok(attached.commands.includes('connect'))
  assert.deepEqual(attached.providers.languid.models.map((m) => m.id), ['languid/connecting'])
  assert.equal(load([]).providers.languid, undefined)
})

test('own servers print as one line with the model value to pick', async () => {
  const { serverLine } = await import('../src/connect.ts')
  const s = { id: 'abc123', name: 'Home GPU', baseUrl: 'https://models.example.com', auth: 'bearer' as const, hint: 'x7Qe', models: [{ id: 'm', name: 'M', value: 'custom-abc123/m' }], contextWindow: 200000, maxTokens: 8192, reasoning: false, images: false }
  assert.equal(serverLine(s), 'Home GPU (your server): https://models.example.com · key ending x7Qe · custom-abc123/m')
  assert.match(serverLine({ ...s, models: [...s.models, { id: 'n', name: 'N', value: 'custom-abc123/n' }] }), /· 2 models$/)
})
