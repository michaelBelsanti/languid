// Whether a sign-in's granted scopes cover a scope Languid asked for, by meaning rather than by string. A host may
// grant a `space:` scope in another form than asked (parameters reordered, or folded into a broader grant it already
// holds, with the space type's collections written out), so comparing strings left an Inbox card asking for a sign-in
// the account had already given (Cameron, 2026-12-10: Void's training permission kept coming back after he signed in).

import { SpacePermission, type SpacePermissionMatch } from '@atproto/oauth-scopes'

/** Every operation a `space:` scope allows, one by one, for checking each against a grant. */
function operations(p: SpacePermission): SpacePermissionMatch[] {
  const ref = { spaceType: p.spaceType, authority: p.authority, skey: p.skey }
  const out: SpacePermissionMatch[] = []
  for (const action of p.action) {
    if (action === 'read' || action === 'read_self') out.push({ ...ref, action })
    else for (const collection of p.collection ?? ['*']) out.push({ ...ref, action, collection })
  }
  for (const manage of p.manage ?? []) out.push({ ...ref, manage })
  return out
}

/**
 * Whether `granted` (a sign-in's space-separated scopes) covers `scope`: the same string, or for a `space:` scope, every
 * operation it names allowed by some granted `space:` scope.
 */
export function grantCoversScope(granted: string, scope: string): boolean {
  const held = granted.split(' ').filter(Boolean)
  if (held.includes(scope)) return true
  if (!scope.startsWith('space:')) return false
  const want = SpacePermission.fromString(scope)
  if (!want) return false
  // A bare grant (no collection) covers only the collections written out when its token was made, which this string
  // doesn't say: it covers no named collection here, so a grant from before a collection was declared isn't counted.
  const have = held.filter((x) => x.startsWith('space:')).map((x) => SpacePermission.fromString(x)).filter((x): x is SpacePermission => !!x)
  return operations(want).every((op) => have.some((h) => h.matches(op)))
}
