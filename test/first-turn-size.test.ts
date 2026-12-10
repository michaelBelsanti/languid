// A brand-new agent's first turn stays lean: system prompt, pinned blocks (onboarding and
// languid-system included) and tool definitions, about 11k tokens in Nov 2026. Letta users
// complained of ~50k on a first turn; this fails long before Languid gets there.
import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentStore } from '../src/store.ts'
import { DEFAULT_SYSTEM_PROMPT, initialBlocks } from '../src/manager.ts'
import { languidSystemMemory, onboardingMemory, SYSTEM_DESCRIPTION, SYSTEM_LABEL, type Block } from '../src/records.ts'
import { DEFAULT_POLICY } from '../src/policy.ts'
import { MAINTAINER_TOOLS, threadToolSpecs } from '../src/tools.ts'

/** Rough tokens: four characters each. */
const tokens = (s: string) => Math.ceil(s.length / 4)

test('a new agent’s first-turn prompt stays under 15k tokens', () => {
  const origin = 'https://languid.ai'
  const onboarding = onboardingMemory({ origin, install: `curl -fsSL ${origin}/install.sh | sh`, sandboxes: true, first: true })
  const blocks = initialBlocks('basil', 'did:plc:agent', 'did:plc:owner', 'They want help planning their week.', onboarding)
  blocks.push({ label: SYSTEM_LABEL, description: SYSTEM_DESCRIPTION, value: languidSystemMemory({ origin }), limit: 5000, readOnly: true, pinned: true, updatedAt: '' } satisfies Block)
  // Only what renderSystemPrompt reads, as a new agent with no computers, jobs or Machines has it.
  const store = {
    systemSections: AgentStore.prototype.systemSections,
    blocks: new Map(blocks.map((b) => [b.label, { value: b }])),
    config: { systemPrompt: DEFAULT_SYSTEM_PROMPT, provider: 'together', model: 'thinkingmachines/Inkling-2-Small' },
    policy: () => DEFAULT_POLICY,
    recordsOf: () => [],
    subjectAttrs: () => '',
    handles: new Map(),
    relationOf: () => 'owner',
    computers: new Map(),
    runners: { online: () => false, skills: () => [] },
    hasDesktop: () => false,
    visibleJobs: () => [],
    runningLines: () => [],
    entry: { name: 'basil', agent: { handle: 'basil.languid.ai', did: 'did:plc:agent' }, owner: 'did:plc:owner' },
    state: { pds: 'https://pds.languid.ai' },
  }
  const prompt: string = AgentStore.prototype.renderSystemPrompt.call(store as unknown as AgentStore, {}, 'thread')
  assert.match(prompt, /<block label="onboarding"/)
  assert.match(prompt, /<block label="languid-system"/)
  const tools = threadToolSpecs({ bot: false, discordThread: false })
    // Tool packs (TOOL_PACKS) aren't offered until a thread loads them.
    .filter((s) => !s.desktop && !MAINTAINER_TOOLS.has(s.name) && !s.pack)
    .map(({ name, description, parameters }) => ({ name, description, parameters }))
  const total = tokens(prompt) + tokens(JSON.stringify(tools))
  assert.ok(total < 15_000, `first-turn prompt is ~${total} tokens (system ${tokens(prompt)}, tools ${tokens(JSON.stringify(tools))})`)
})
