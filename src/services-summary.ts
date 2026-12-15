// One boot log line naming which optional outside services this install has keys for, and the
// setting that turns on each one that's off. Self-hosters read it in `docker logs languid` to see
// what works without guessing; docs/self-hosting.md has the same table.

import { colibriEnabled } from './colibri.ts'
import { decisionKey } from './auto-approve.ts'
import { canTranscribe } from './transcribe.ts'
import { comailConfig } from './notify.ts'
import { processEnv } from './config.ts'
import { privateHosts } from './private-hosts.ts'

/** Provider keys pi reads by their usual names: models the service itself can call. */
const MODEL_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'CEREBRAS_API_KEY', 'DEEPSEEK_API_KEY', 'FIREWORKS_API_KEY', 'MOONSHOT_API_KEY', 'ZAI_API_KEY', 'NVIDIA_API_KEY', 'TOGETHER_API_KEY']

const set = (env: NodeJS.ProcessEnv, ...names: string[]) => names.every((n) => !!env[n]?.trim())

/** `services: models …; on: …; off: … (SETTING), …` for the boot log. */
export function servicesSummary(env: NodeJS.ProcessEnv = processEnv()): string {
  const models = MODEL_KEYS.filter((k) => set(env, k)).map((k) => k.replace(/_API_KEY$/, '').toLowerCase())
  if (set(env, 'LANGUID_OPENAI_BASE_URL', 'LANGUID_OPENAI_MODELS')) models.push(env.LANGUID_OPENAI_PROVIDER?.trim() || 'local')
  const services: [name: string, on: boolean, needs: string][] = [
    ['cloud sandboxes', set(env, 'MODAL_TOKEN_ID', 'MODAL_TOKEN_SECRET'), 'MODAL_TOKEN_ID, MODAL_TOKEN_SECRET'],
    ['voice messages', canTranscribe(env), 'LANGUID_TRANSCRIBE_URL, OPENROUTER_API_KEY or TOGETHER_API_KEY'],
    ['Auto approvals', !!decisionKey(env), 'LANGUID_DECISION_URL and LANGUID_DECISION_MODEL, or OPENROUTER_API_KEY'],
    ['email', !!comailConfig(env), 'LANGUID_SMTP_URL, or COMAIL_API_KEY and COMAIL_DID'],
    ['web search on service keys', set(env, 'TAVILY_API_KEY') || set(env, 'PARALLEL_API_KEY'), 'TAVILY_API_KEY or PARALLEL_API_KEY'],
    ['browser notifications', set(env, 'LANGUID_VAPID_PUBLIC_KEY', 'LANGUID_VAPID_PRIVATE_KEY'), 'LANGUID_VAPID_PUBLIC_KEY, LANGUID_VAPID_PRIVATE_KEY'],
    ['selling credit', set(env, 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'), 'STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET'],
    ['groups', env.LANGUID_GROUPS === '1', 'LANGUID_GROUPS=1'],
    ['Colibri', colibriEnabled(env), 'remove LANGUID_COLIBRI=0'],
  ]
  const on = services.filter((s) => s[1]).map((s) => s[0])
  const off = services.filter((s) => !s[1]).map((s) => `${s[0]} (${s[2]})`)
  const priv = privateHosts(env)
  return [
    `services: models on ${models.length ? models.join(', ') : 'no service keys (owners connect their own in Settings → Models)'}`,
    `on: ${on.join(', ') || 'none'}`,
    `off: ${off.join(', ') || 'none'}`,
    // Off Fly only: which private and tailnet hosts agents and owners' servers may reach (src/private-hosts.ts).
    ...(priv.hint ? [`private hosts: ${priv.summary === 'none' ? 'none (LANGUID_PRIVATE_HOSTS)' : priv.summary}`] : []),
  ].join('; ')
}
