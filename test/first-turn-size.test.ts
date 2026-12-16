// A brand-new agent's first turn stays lean: system prompt, pinned blocks (onboarding and
// languid-system included) and tool definitions, about 11k tokens in Nov 2026. Letta users
// complained of ~50k on a first turn; this fails long before Languid gets there. Raised from 15k to
// 15.25k when "owner" became "principal" (2026-12-16): about 90 tokens on a first turn already near 15k. 15.35k when
// <environment> began naming where the agent's records are (2026-12-16, Cameron: "Ship it"): its private space, public repo, inbox.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fileOfBlock, pathOfLabel } from '../src/files.ts'
import { AgentStore } from '../src/store.ts'
import { DEFAULT_SYSTEM_PROMPT, initialBlocks } from '../src/manager.ts'
import { languidSystemMemory, onboardingMemory, SYSTEM_DESCRIPTION, SYSTEM_LABEL, type Block } from '../src/records.ts'
import { DEFAULT_POLICY } from '../src/policy.ts'
import { MAINTAINER_TOOLS, threadToolSpecs } from '../src/tools.ts'

/** Rough tokens: four characters each. */
const tokens = (s: string) => Math.ceil(s.length / 4)

test('a new agent’s first-turn prompt stays under 15.35k tokens', () => {
  const origin = 'https://languid.ai'
  const onboarding = onboardingMemory({ origin, install: `curl -fsSL ${origin}/install.sh | sh`, sandboxes: true, first: true })
  const blocks = initialBlocks('basil', 'did:plc:agent', 'did:plc:owner', 'They want help planning their week.', onboarding)
  blocks.push({ label: SYSTEM_LABEL, description: SYSTEM_DESCRIPTION, value: languidSystemMemory({ origin }), limit: 5000, readOnly: true, pinned: true, updatedAt: '' } satisfies Block)
  // Only what renderSystemPrompt reads, as a new agent with no computers, jobs or Machines has it.
  const store = {
    systemSections: AgentStore.prototype.systemSections,
    files: new Map(blocks.map((b) => [pathOfLabel(b.label), { value: fileOfBlock(b, pathOfLabel(b.label), '') }])),
    config: { systemPrompt: DEFAULT_SYSTEM_PROMPT, provider: 'together', model: 'thinkingmachines/Inkling-2-Small' },
    policy: () => DEFAULT_POLICY,
    recordsOf: () => [],
    subjectAttrs: () => '',
    archiveCount: () => 0,
    pinnedRoom: () => Number.POSITIVE_INFINITY,
    handles: new Map(),
    relationOf: () => 'owner',
    computers: new Map(),
    runners: { online: () => false, skills: () => [] },
    hasDesktop: () => false,
    visibleJobs: () => [],
    runningLines: () => [],
    entry: { name: 'basil', agent: { handle: 'basil.languid.ai', did: 'did:plc:agent' }, owner: 'did:plc:owner', space: 'at:space/did:plc:owner/ai.languid.space.agent/basil' },
    state: { pds: 'https://pds.languid.ai' },
  }
  const prompt: string = AgentStore.prototype.renderSystemPrompt.call(store as unknown as AgentStore, {}, 'thread')
  assert.match(prompt, /<file path="ai\.languid\.file\/onboarding\.md"/)
  assert.match(prompt, /<file path="ai\.languid\.file\/languid-system\.md"/)
  const tools = threadToolSpecs({ bot: false, discordThread: false })
    // Keep counting the base shell tools, but not optional capabilities or unloaded packs (Harness.agentTools).
    .filter((s) => !s.desktop && !s.rex && !MAINTAINER_TOOLS.has(s.name) && !s.pack && !s.alias)
    .map(({ name, description, parameters }) => ({ name, description, parameters }))
  const total = tokens(prompt) + tokens(JSON.stringify(tools))
  assert.ok(total < 15_350, `first-turn prompt is ~${total} tokens (system ${tokens(prompt)}, tools ${tokens(JSON.stringify(tools))})`)
})
