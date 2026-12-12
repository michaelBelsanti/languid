// A resumed pi session gets its Languid model back: pi restores the model before pi-languid attaches,
// so the provider has to offer the agent's models from the last attach already.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager } from '@earendil-works/pi-coding-agent'
import { createModels } from '../src/models.ts'
import type { ServiceModel } from '../src/client.ts'

const inkling: ServiceModel = {
  provider: 'languid', id: 'inkling-2-small', name: 'Inkling 2 Small', reasoning: true, input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 32_000,
}

test('languidFlag reads the agent from pi\'s arguments', async () => {
  const { languidFlag } = await import('../src/pi-models.ts')
  assert.equal(languidFlag(['node', 'pi', '-e', 'x', '--languid', 'scout']), 'scout')
  assert.equal(languidFlag(['--languid=blip', '--languid-yes']), 'blip')
  assert.equal(languidFlag(['--languid', '--languid-yes']), '')
  assert.equal(languidFlag(['--languid-local', 'ollama/x']), undefined)
})

test('a resumed session restores the agent\'s Languid model without a fallback warning', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-pimodels-'))
  const saved = { home: process.env.LANGUID_HOME, argv: process.argv }
  process.env.LANGUID_HOME = path.join(dir, 'languid')
  process.argv = [...process.argv.slice(0, 2), '--languid', 'scout']
  t.after(() => {
    process.env.LANGUID_HOME = saved.home
    if (saved.home === undefined) delete process.env.LANGUID_HOME
    process.argv = saved.argv
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const { saveModels, savedModels } = await import('../src/pi-models.ts')
  saveModels('scout', [inkling])
  assert.deepEqual(savedModels('scout').map((m) => m.id), ['inkling-2-small'])
  assert.deepEqual(savedModels('blip'), [])

  const { default: extension } = await import('../packages/pi-languid/index.ts')
  // A session whose last turn ran on the agent's model, as pi saves it.
  const sessionManager = SessionManager.inMemory(dir)
  sessionManager.appendModelChange('languid', 'languid/inkling-2-small')
  sessionManager.appendMessage({ role: 'user', content: 'hi', timestamp: Date.now() })
  sessionManager.appendMessage({
    role: 'assistant', content: [{ type: 'text', text: 'hello' }], api: 'languid', provider: 'languid', model: 'languid/inkling-2-small',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop', timestamp: Date.now(),
  })
  const services = await createAgentSessionServices({
    cwd: dir,
    agentDir: path.join(dir, 'pi'),
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [extension] },
  })
  const created = await createAgentSessionFromServices({ services, sessionManager })
  t.after(() => created.session.dispose())
  assert.equal(created.modelFallbackMessage, undefined)
  assert.equal(created.session.model?.provider, 'languid')
  assert.equal(created.session.model?.id, 'languid/inkling-2-small')
})

test('pi-languid forwards thinkingLevelMap so GPT-6.3 Astra rejects thinking level off', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-pimodels-astra-'))
  const saved = { home: process.env.LANGUID_HOME, argv: process.argv }
  process.env.LANGUID_HOME = path.join(dir, 'languid')
  process.argv = [...process.argv.slice(0, 2), '--languid', 'scout']
  t.after(() => {
    process.env.LANGUID_HOME = saved.home
    if (saved.home === undefined) delete process.env.LANGUID_HOME
    process.argv = saved.argv
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const catalog = await createModels()
  const raw = catalog.getModel('openai', 'gpt-6.3-astra')!
  assert.ok(raw?.thinkingLevelMap)
  const astra: ServiceModel = {
    provider: raw.provider, id: raw.id, name: raw.name, reasoning: raw.reasoning, thinkingLevelMap: raw.thinkingLevelMap,
    input: raw.input, cost: raw.cost, contextWindow: raw.contextWindow, maxTokens: raw.maxTokens,
  }
  const { saveModels } = await import('../src/pi-models.ts')
  saveModels('scout', [astra])
  const { default: extension } = await import('../packages/pi-languid/index.ts')
  const sessionManager = SessionManager.inMemory(dir)
  sessionManager.appendModelChange('languid', 'openai/gpt-6.3-astra')
  sessionManager.appendMessage({ role: 'user', content: 'hi', timestamp: Date.now() })
  sessionManager.appendMessage({
    role: 'assistant', content: [{ type: 'text', text: 'hello' }], api: 'languid', provider: 'languid', model: 'openai/gpt-6.3-astra',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop', timestamp: Date.now(),
  })
  const services = await createAgentSessionServices({
    cwd: dir,
    agentDir: path.join(dir, 'pi'),
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [extension] },
  })
  const created = await createAgentSessionFromServices({ services, sessionManager })
  t.after(() => created.session.dispose())
  assert.equal(created.session.model?.id, 'openai/gpt-6.3-astra')
  assert.deepEqual(getSupportedThinkingLevels(created.session.model!), ['low', 'medium', 'high', 'xhigh', 'max'])
  created.session.setThinkingLevel('off')
  assert.equal(created.session.thinkingLevel, 'low')
})
