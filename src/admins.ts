// Who may use /admin and the admin XRPC methods: the installation owner, plus any DIDs in
// LANGUID_ADMIN_DIDS (comma- or space-separated). Admins may also sign in, like invited owners.

/** The DIDs LANGUID_ADMIN_DIDS grants admin, without blanks or duplicates. */
import { getEnv } from './config.ts'

export function adminDids(env: string | undefined = getEnv('LANGUID_ADMIN_DIDS')): string[] {
  return [...new Set((env ?? '').split(/[\s,]+/).filter((d) => d.startsWith('did:')))]
}

/** Whether `did` is an admin here: the installation owner, or listed in LANGUID_ADMIN_DIDS. */
export function isAdmin(did: string | undefined, installOwner: string | undefined, env?: string): boolean {
  if (!did) return false
  return (!!installOwner && did === installOwner) || adminDids(env).includes(did)
}
