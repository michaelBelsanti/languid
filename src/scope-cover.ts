// Whether a sign-in's granted scopes cover a scope Languid asked for, by meaning rather than by string. A host may
// grant a `space:` scope in another form than asked (parameters reordered, or folded into a broader grant it already
// holds, with the space type's collections written out), so comparing strings left an Inbox card asking for a sign-in
// the account had already given (Cameron, 2026-12-10: Void's training permission kept coming back after he signed in).
// The host also writes the default authority (`self`) out as the account's DID when it issues the token
// (oauth-provider's buildTokenScope), and the matcher counts an unresolved `self` as matching nothing, so both sides
// are resolved to the signed-in DID first (2026-12-10: Void's Inbox card for deleting spaces never cleared).

import { SpacePermission, type SpacePermissionMatch } from '@atproto/oauth-scopes'

/**
 * Every operation a `space:` scope allows, one by one, for checking each against a grant. `manageOnly`: the scope names
 * `manage` and no `action`, which the grammar reads as every action too, but Languid asks it only for the managing
 * (evals.ts TRIAL_DELETE_SCOPE, `?manage=delete`): only that is checked.
 */
function operations(p: SpacePermission, manageOnly = false): SpacePermissionMatch[] {
  const ref = { spaceType: p.spaceType, authority: p.authority, skey: p.skey }
  const out: SpacePermissionMatch[] = []
  for (const action of manageOnly ? [] : p.action) {
    if (action === 'read' || action === 'read_self') out.push({ ...ref, action })
    else for (const collection of p.collection ?? ['*']) out.push({ ...ref, action, collection })
  }
  for (const manage of p.manage ?? []) out.push({ ...ref, manage })
  return out
}

/**
 * Whether `granted` (a sign-in's space-separated scopes) covers `scope`: the same string, or for a `space:` scope, every
 * operation it names allowed by some granted `space:` scope. `did` is the account that signed in: a `self` authority
 * on either side stands for it.
 */
export function grantCoversScope(granted: string, scope: string, did?: string): boolean {
  const held = granted.split(' ').filter(Boolean)
  if (held.includes(scope)) return true
  if (!scope.startsWith('space:')) return false
  const resolve = (p: SpacePermission) => (did?.startsWith('did:') ? p.withResolvedAuthority(did as `did:${string}:${string}`) : p)
  const parsed = SpacePermission.fromString(scope)
  if (!parsed) return false
  const want = resolve(parsed)
  // A bare grant (no collection) covers only the collections written out when its token was made, which this string
  // doesn't say: it covers no named collection here, so a grant from before a collection was declared isn't counted.
  const have = held.filter((x) => x.startsWith('space:')).map((x) => SpacePermission.fromString(x)).filter((x): x is SpacePermission => !!x).map(resolve)
  const query = new URLSearchParams(scope.includes('?') ? scope.slice(scope.indexOf('?') + 1) : '')
  const manageOnly = query.has('manage') && !query.has('action')
  return operations(want, manageOnly).every((op) => have.some((h) => h.matches(op)))
}
