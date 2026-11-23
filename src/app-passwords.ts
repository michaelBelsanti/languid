import type { PdsCall } from './atproto/xrpc.ts'

export interface AppPasswordInfo {
  name: string
  createdAt: string
}

export interface CreatedAppPassword extends AppPasswordInfo {
  password: string
}

export const APP_PASSWORD_OPERATIONS = {
  GET: 'list', POST: 'create', DELETE: 'revoke',
} as const
export type AppPasswordOperation = (typeof APP_PASSWORD_OPERATIONS)[keyof typeof APP_PASSWORD_OPERATIONS]

export function appPasswordName(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length < 1 || input.length > 32 || input.trim() !== input || /[\x00-\x1f\x7f]/u.test(input)) return
  return input
}

/** Select only public-to-the-owner metadata, even if a PDS adds response fields. */
function metadata(value: AppPasswordInfo): AppPasswordInfo {
  return { name: value.name, createdAt: value.createdAt }
}

export async function manageAppPasswords(call: PdsCall, operation: AppPasswordOperation, name?: string) {
  if (operation === 'list') {
    const result = await call<{ passwords: AppPasswordInfo[] }>('com.atproto.server.listAppPasswords')
    return { passwords: result.passwords.map(metadata) }
  }
  if (operation === 'create') {
    const result = await call<CreatedAppPassword>('com.atproto.server.createAppPassword', { body: { name } })
    return { ...metadata(result), password: result.password }
  }
  await call('com.atproto.server.revokeAppPassword', { body: { name } })
  // No local copy or index: the PDS is the sole store.
  return { ok: true }
}

export const APP_PASSWORD_CREATE_DISABLED = 'CLI app password creation is temporarily disabled for security: an agent could see the password in tool output. Create it in your agent’s web Settings → General → App passwords. If you need CLI or agent-driven creation, leave Languid feedback and tell us what you’re trying to do. Do not include passwords or invite codes.'

export const APP_PASSWORD_NSIDS = {
  list: 'ai.languid.agent.listAppPasswords',
  create: 'ai.languid.agent.createAppPassword',
  revoke: 'ai.languid.agent.revokeAppPassword',
} as const
export const APP_PASSWORD_NAME_HELP = 'Enter a name from 1 to 32 characters, with no spaces at the beginning or end.'
