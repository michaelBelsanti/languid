import { createHmac, timingSafeEqual } from 'node:crypto'
import { getEnv } from './config.ts'

/** Private-space membership is not proof of service authorship (agent app passwords can write there). */
export type ChatProof = (collection: string, rkey: string, value: object) => string

export function chatProof(secret: string, space: string, agent: string): ChatProof {
  const key = createHmac('sha256', secret).update('languid/chat-recovery/v1').digest()
  return (collection, rkey, value) => {
    const { $type: _type, serviceProof: _proof, ...body } = value as Record<string, unknown>
    const data = JSON.stringify([space, agent, collection, rkey, body], (_key, item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
        : item,
    )
    return createHmac('sha256', key).update(data).digest('base64url')
  }
}

export function validChatProof(proof: ChatProof | undefined, collection: string, rkey: string, value: { serviceProof?: string }): boolean {
  if (!proof || typeof value?.serviceProof !== 'string' || !/^[\w-]{43}$/.test(value.serviceProof)) return false
  return timingSafeEqual(Buffer.from(value.serviceProof), Buffer.from(proof(collection, rkey, value)))
}

/** Main deployments use their stable host secret, independently of installation token rotation. */
export const chatProofSecret = (installationToken: string) => getEnv('LANGUID_SECRET_KEY') || installationToken

export const chatAdmissionKey = (space: string, thread: string) => `${space}/${thread}`
