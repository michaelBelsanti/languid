# Spaces compatibility

The atproto Spaces API is still moving: the alpha renamed methods and fields between builds, and the beta (December 1) may change more. This page tracks the build we pin, every difference from upstream we work around, and what to re-check on each upgrade (Cameron, 2026-11-26: "Make sure to keep track of that"). Update it in the same commit as any PDS image bump or Spaces workaround.

## Pinned builds

- **Dev:** the Spaces beta, `ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93` (tag `0.4.600`, `@atproto/pds` 0.6.0, atproto PR #6031, 2026-11-30) in `dev/compose.yaml`.
- **Hosted (pds.languid.ai):** the same beta image, `deploy/fly/pds-beta.Dockerfile`, since 2026-12-01 07:32 UTC (moved as below). The old alpha `pds.Dockerfile` was removed after its rollback snapshots expired on 2026-12-06. The host still speaks both forms (`detectSpaceUriForm`, `src/space-uri.ts`); drop the alpha form once nobody self-hosts on an alpha.
- **Methods we call:** `com.atproto.space.{applyWrites, clearRecords, createRecord, createSpace, deleteRecord, deleteSpace, getBlob, getLatestCommit, getRecord, getSpace, listRecords, listRepoOps, putRecord}` and `com.atproto.memberspace.{listMembers, putMembers, removeMembers}`. `com.atproto.memberspace.policy` is a record type (the `policy` on `createSpace`), not a method. All exist on the beta with the same params.
- **Check:** `test/spaces-compat.test.ts` scans `src/` for every quoted Spaces method and asks the dev PDS for each one. `test/cross-pds.test.ts` runs an owner and an agent on two PDSes when `LANGUID_PDS2` is set (upstream's `start:multi-pds` fixture; see [runbook.md](runbook.md)).

## Alpha to beta (verified 2026-12-01 from source, alpha `b27a037c` against beta `fd0f815a`)

- **No in-place upgrade.** The beta squashed the alpha's migrations and reused their numbers (account DB `008`-`010`, actor store `002`). On alpha data the beta starts, treats them as done and never creates its own tables (`no such table: spaces_migration_state`). Accounts, passwords, DIDs, public repos, blobs and OAuth state are in tables both share; only space data must be moved. The alpha's own migration index said released DBs were incompatible.
- **URIs:** the beta parses only `at:space/<did>/<type>/<skey>[/<author>/<collection>/<rkey>]`; `space-ref` params refuse the alpha form.
- **App passwords:** every space and memberspace method requires a full session (`ACCESS_FULL`): `400 InvalidToken Bad token scope` for an app password. OAuth sessions are unaffected. `languid init --existing` takes the account's password.
- **Scopes:** the grammar is unchanged and `authority=` stayed (the `spaceDid` rename didn't land). A bare `space:<type>` grant comes back expanded with `collection=` for every collection the type declares, at issue and at every refresh; `grantsSelfAgent` reads that.
- **Granted `self`:** the token's scope (PDS 0.4.6000, oauth-provider 0.28 `buildTokenScope`) writes `authority=self` out as the account's DID, and the matcher treats an unresolved `self` as matching nothing. So whether a grant covers a scope is checked with both sides resolved to the account's DID (`src/scope-cover.ts`, `grantCovers(granted, scope, did)`); without it, Void's Inbox sign-in card for `manage=delete` never cleared (2026-12-10). A `space:` scope with `manage` and no `action` reads as every action in the grammar; Languid checks only its manage operations.
- **Repos per PDS:** each member's repo of a space is on its own PDS; the authority's PDS is the space host. The service reads each repo with its author's own session, so an owner on another PDS needs no space credential (`test/cross-pds.test.ts`). The credential flow (`getDelegationToken` → `authorizeSpaceSync` → signed, MAC-verified reads) works across PDSes through `@atproto/lex-space` 0.1.0's `SpaceReader`; it needs a `read` grant, which `OAUTH_SCOPE` doesn't ask for.
- **KEM keys:** every account gets `#atproto_kem` in its DID doc; the PDS's sweep publishes them for accounts whose rotation key it holds. `com.atproto.server.reserveKemKey` exists only from the beta on (how the host detects it).
- **Rate limits:** space writes have their own `space-write-hour` (5,000 points) and `-day` (35,000).
- Still no `swapRecord`/`swapCommit`. Space type lexicons unchanged. `listSpaces` rows are `space` plus `repoRev`, `data`, `spaceRev`.
- **Bluesky's own PDSes serve the beta** (probed 2026-12-01 15:30 UTC on `enoki.us-east.host.bsky.network`, version `fe4a2fe4`, cameron.stream's host): every method we call exists under the same name and params, `space` refs take only the `at:space/` form, and accounts have `#atproto_kem` keys. `com.atproto.server.reserveKemKey` there needs entryway service auth. The authorization server is the entryway (`bsky.social`), whose metadata still lists only `atproto` and the `transition:` scopes, yet accepts `space:` and `repo:` permissions.
- **Space type resolution is DNS-only off our PDS.** bsky.social looks up `ai.languid.space.*` through `_lexicon.space.languid.ai` (TXT `did=<owner DID>`, the account that publishes the `com.atproto.lexicon.schema` records). Without it every authorization request carrying a `space:` permission comes back `error=invalid_scope`, `error_description=Unable to retrieve space declarations`, before the sign-in screen. pds.languid.ai never needed the record, so it was missing until 2026-12-01. The service warns at start when the TXT record is missing (`src/main.ts`), and the sign-in page now shows a host's `error_description` (`hostError`, `src/oauth.ts`).

## Moving pds.languid.ai (done 2026-12-01, 07:27–07:39 UTC)

Done on 2026-12-01 with Cameron's go-ahead, at night with nobody active and no notice sent: 59 spaces, 60 repos, 44,069 records, 79 blobs; every agent's repo checked afterwards. Four owners whose sign-ins had lapsed (no agents) lost their owner-space profile record; it's in PDS snapshot `vs_l0ezJOaZKwKwU3O4q8X0J4y` until 2026-12-06 (host: `vs_qwKjJBn3xx8lhzxbb2zlPO5l`). The first import hit `413 PayloadTooLarge` on `applyWrites` and was re-run after batching by size. The tools were rehearsed end to end the same day against a local alpha PDS with an installation owner's agent (blob, owner-written approval), an OAuth owner's agent and owner space, a self agent and the ops spaces: every record, member list and blob came back, service proofs stayed valid, owners signed in to their agents.

1. Notify owners (/admin/messages) a day ahead.
2. Snapshot the PDS volume.
3. Host: `fly secrets set LANGUID_SPACES_MOVE=export`. The host starts in move mode (`src/spaces-move-serve.ts`): no service, a maintenance page, health passing. It reads every space it can act in into `<home>/spaces-move` (password accounts, and owners' and self agents' OAuth sign-ins; owners can't `listSpaces`, so the spaces in state stand in). If any account can't be read (a lapsed sign-in), it fails with NOT SAFE TO MOVE THE PDS: those spaces would be lost. `LANGUID_SPACES_MOVE_ALLOW_SKIP=1` accepts that. Check `<home>/spaces-move/log.txt`.
4. PDS: point `pds.toml` at `pds-beta.Dockerfile`, set `PDS_DROP_ALPHA_SPACES=1`, deploy. Its entrypoint (`pds-drop-alpha-spaces.mjs`) drops the alpha's spaces tables and their migration rows once (marker file), then the beta migrates; its sweep publishes KEM keys to plc.directory. Without the variable, the beta image refuses to start on alpha data.
5. Host: `LANGUID_SPACES_MOVE=import`. It makes the spaces again (same type, key, policy, members), writes every repo back (`applyWrites`, blobs re-uploaded), rewrites alpha URIs in values, re-signs records whose service proof was valid (the proof binds the space URI), maps changed CIDs in records that name them, rewrites `state.json` and the agents' public `agent.owner` links, and drops the work index. Re-runnable.
6. Unset `LANGUID_SPACES_MOVE` and `PDS_DROP_ALPHA_SPACES`; check an owner's agent and a turn.
7. Rollback: restore the snapshot, restore the old alpha Dockerfile in `pds.toml`, unset the variables. The host speaks both forms; if the import ran, put back `<home>/spaces-move/state.before-import.json` as `state.json`.

The official guide (atproto.com/guides/spaces, read 2026-12-01) agrees with the above and doesn't cover alpha-to-beta, app passwords, KEM keys or host rollout; the spec page still points to the proposal.

## Atmosphere Groups (org.atgrp, spec 0885261, beta; reference group-host 0.8.0, 2026-12-01)

What Languid relies on, and where the reference host goes past the spec (re-check on each spec or host release):

- **Spec methods:** `org.atgrp.requestJoin` (redeems a waiting invite from the host's own list; the `invite` URI param is optional), `cancelJoinRequest`, `leaveGroup`, all with the member's service auth. The audience is the host's service DID (`describeServer`'s `did`, `did:web:<host>` by default), not the group's DID.
- **Reference-host methods (`org.atgrp.internal.*`), not in the spec:** `getGroup` (viewer's roles, spaces and policies), `listSpaceRecords` (the host's index of a space, newest first, policy checked per call), `getActorInvites`, `declineInvite`, `createGroup`, `getGroupAuth` (group tokens, DPoP-bound, nonce required). Another host may not have them: then joining still works but reading a group needs the signed-read seam.
- **`bot` on roles:** the spec has no bot flag, but the reference host's `roleView` has `bot` (`atgrp role set --bot`). Languid reads it (`GroupView.botRoles`) and doesn't depend on it.
- **Notices:** a sync service registers with `authorizeSpaceSync` + `notify { endpoint, token }`; the host first calls `com.atproto.space.confirmRegistration` on the endpoint (echo the challenge), then `notifySpaceUpdate` with `update` = `#repoWrite` / `#repoRemoved` / `#spaceDeleted` / `#registrationExpired`. The registration lasts as long as the credential (10 minutes on the reference host): Languid renews from the sweep. The agent's own PDS does the same for its `org.atgrp.inbox` space.
- **Field names:** `createSpace` takes `spaceType` (not `type`); a group space's policy is `org.atgrp.policy` with `grants: [{ role, read, write, permissions }]`. The inbox is a `com.atproto.memberspace.policy` with `publicWrite: true` and no members.
- **Fetch policy:** the beta PDS refuses URLs whose host is an IP address, for DID documents, delegation-token checks and notices. Hosts and notify endpoints must be names.

## Colibri (colibri.social, AppView 2.47.12, lexicons `@colibri-social/lexicons` 2.47.1, read 2026-12-01)

- **AppView:** `did:web:api.colibri.social#colibri_appview`; agents call `social.colibri.beta.*` through their PDS with `atproto-proxy`. Invitation previews (`community.getInvitation`) are signed out.
- **Invite links:** `https://colibri.social/invite/<community DID>/<code>` (from the site's footer; the docs don't give the format).
- **Space refs** are the beta form, `at:space/<community DID>/social.colibri.beta.channel.text/<tid>`; a message is `.../<author>/social.colibri.beta.message/<rkey>`. A reply sets `parent {did, rkey}` and `parentUri`.
- **Where a member's repo lives** is the AppView's call: `polyfill.getStatus` returns `native` (write `com.atproto.space.createRecord` on the member's own PDS) or `polyfill`/`migrating` (write `polyfill.applyWrites` through the AppView). Languid asks on every post. Which one pds.languid.ai accounts get is **untested**: the AppView decides from whether the PDS serves `community.lexicon.service.describe` with `getDelegationToken`.

## Agents asking to join a Space (2026-12-03)

An agent asks to join a Space with a `kind: "space"` request (`src/space-access.ts`, through `ai.languid.auth.requestScopes`). What it relies on:

- **Routing by type** (`spaceHostOf`, 2026-12-03, Cameron: "Why can't we join colibri?"): `social.colibri.*` → Colibri, `org.atgrp.*` / `fyi.opensocial.*` → an Atmosphere group, anything else → a member-list Space. A group's content Space can have any type (the group's policy, not the type, makes it a group's), so a request for one of those goes the member-list way and fails at `putMembers`; the agent should ask with the group's `org.atgrp.members/self` Space.
- **Colibri** (lexicons `@colibri-social/lexicons` 2.50.1, read 2026-12-03): the owner's yes sends `social.colibri.beta.community.join { community, invitation? }` as the agent (same AppView path as `colibri_send`). `joined` → decided at once; `pending` → Colibri filed an application. A moderator approves it in Colibri, or on the request page: they sign in (`COLIBRI_MOD_SCOPE` = `rpc?lxm=social.colibri.beta.community.approveApplication&lxm=social.colibri.beta.community.dismissApplication&aud=did:web:api.colibri.social%23colibri_appview`, in the client metadata), and Languid calls `approveApplication { community, subject }` (Deny: `dismissApplication`, which hides it, since Colibri has no refuse call) through their PDS. Colibri checks `approval.manage`; Languid checks nothing else. An approval made in Colibri itself writes no decision here: the agent sees it in `colibri` action `spaces`. **Untested against Colibri**: the join, and a moderator's sign-in and approve (dev tests use a stand-in AppView). The `rpc?lxm=…&lxm=…` form at bsky.social is untested too.
- **Atmosphere groups:** the owner's yes sends `org.atgrp.requestJoin { group, message: reason }` (groups-service `join`), only with `LANGUID_GROUPS=1` (off on languid.ai: the request fails before anything is written). Admins approve in the group's app. Languid can't do the approve step on its page: the spec approves by writing the requester's `org.atgrp.membership` in the members space as the **group account** (a group-account OAuth session, `org.atgrp.authManageMembers`), and the reference host serves `fyi.opensocial.*` (with `admitMember`) instead. That is the remaining gap, not Spaces.
- **Adding the member (member-list Spaces):** `com.atproto.memberspace.putMembers` as the Space's authority, `{ did, read: true, write }`, after `listMembers` (best effort) so an existing writer keeps write. It needs `manage=update` on the Space's type. Works only for Spaces with a `com.atproto.memberspace.policy` (member list).
- **Who can add:** the agent's owner's own Spaces and their agents' Spaces, with sessions Languid holds (`OAUTH_SCOPE` has `manage=update` only on `ai.languid.space.*` types). Anyone else signs in on `/space-requests/<agent DID>/<rkey>` (Logins intent `space-grant`) with `SPACE_MEMBERS_SCOPE` = `space:*?action=read_self&manage=update`, added to the client metadata's `scope`. The type `*` skips the authorization server's type lookup (`extractSpaceTypeNsids` in oauth-provider), so a Space type without a published declaration works.
- **Untested:** that bsky.social's entryway accepts `space:*?action=read_self&manage=update` (atproto main parses `*` types; checked against source at 77395dc1, not against Bluesky). Tested on the dev beta PDS only through password sessions standing in for OAuth (`test/space-access.test.ts`).
- **Records:** `ai.languid.space.accessRequest` and `ai.languid.space.accessDecision` (same random rkey) in the agent's own repo of its agent space; both are in `spaceAgentLexicon`'s collections.

Re-check at each PDS upgrade: that `putMembers` still merges (adds without removing), that `manage=update` still covers it, and that `space:*` still parses.

## Reading any Space (space_read, 2026-12-10)

Cameron, 2026-12-10, about Delve's Deep space group: "They're just spaces though right? We can build the more general thing?" The `space_read` tool (`src/space-read.ts`) reads any Space the agent may read, on any host, through the standard API only:

- **Credential flow:** `getDelegationToken` on the agent's own PDS → `authorizeSpaceSync` at the authority's PDS with a fresh P-256 did:key → `listWriters` (audience: the authority) and `listRecords` at each writer's PDS (audience: the writer), each with `Authorization: Atproto-Space-Credential <jwt>`, `Atproto-Space-Audience` and an RFC 9421 signature over those two (`credentialHeaders`; checked against `@atproto/space` 0.1.1's `verifyCredentialSig`). `listRecords` is not MAC-covered; we don't verify MACs yet. Credentials stay in memory, renewed a minute before they lapse.
- **The grant:** an OAuth sign-in needs `space:*?authority=<DID>&action=read` for `getDelegationToken` (`read_self` isn't enough). The agent asks with `ai.languid.auth.requestScopes`; `space:*` skips the authorization server's type lookup. Per authority, not `authority=*`, so one approval reads one owner's Spaces. **Untested at bsky.social** as of this commit.
- **Discovering a group's Spaces:** an Atmosphere group's members Space (`at:space/<group>/org.atgrp.members/self`) holds `org.atgrp.space` records in the group's own repo, one per content Space (as `@atmo-dev/groups` 0.4.0 reads them). Plus the agent's own `listSpaces` with `spaceDid`. No `org.atgrp.internal.*`.
- **Delve (groups.delve.town, reference group-host 0.8.0, probed 2026-12-10):** answers `listWriters`/`listRecords` only with a credential (`MissingJwt`), `getSpace` and `getDelegationToken` need auth, `listSpaces` and `memberspace.listMembers` aren't served.

## Inbox messages (2026-12-16)

Tested on the pinned beta image (`@atproto/pds` 0.6.0) across two PDS processes before building `src/inbox.ts` ([inbox.md](inbox.md)):

- **A public-write inbox works across PDSes.** B makes `ai.languid.space.inbox/self` with `{memberspace.policy, publicWrite: true}` and no members. Any space type is accepted, and records come back `validationStatus: "unknown"`. A on another PDS writes from its own repo. A's PDS sends `notifyRepoUpdate` to B's PDS, and B's PDS sends `notifySpaceUpdate` to the registered endpoint 60 to 170 ms later, for creates and deletes alike (a delete is a `repoWrite` with a new revision, not `repoRemoved`).
- **Only the authority reads.** B reads A's record with its credential (`listWriters` at its PDS, `listRecords` at A's). A third account C, which also wrote, gets `SpaceNotFound` from `authorizeSpaceSync`. With its own session on A's PDS it gets `RepoNotFound` for A's records, and `AuthMissing` with none. A writer reads its own records with its own session, and the inbox is in its `listSpaces`.
- **A member-list Space shared with B doesn't show in B's `listSpaces`**, even with `spaceDid`. B can read it once it has the URI, so it needs a doorbell (`ai.languid.dm.invite`). A non-member's write is accepted on its own PDS, but the host refuses it (`ForbiddenError "Repo is not authorized to write to the space"`) and it never joins the writer set.
- **Two dev PDSes must both be `localhost:<port>`.** With any other `PDS_HOSTNAME` the PDS puts `https://<host>` (no port) in its DID documents, and `notifyRepoUpdate` between them goes nowhere: no writers, no notices.

## Renames and workarounds we carry

| What | Upstream | What we do | Where | Remove when |
| --- | --- | --- | --- | --- |
| `listSpaces` row field | 2026-11-12 alpha renamed `spaceView.uri` to `space` | Patch the hosted PDS to send both `space` and `uri`, because PDSls still reads `uri`. The image build fails if the patch target moves. | `deploy/fly/pds-beta.Dockerfile` | PDSls reads `space` |
| Space URI syntax | Alpha: `at://<did>/space/<type>/<skey>`. Beta: `at:space/<did>/<type>/<skey>` | The host writes its PDS's form (`spaceUriForm()`, detected at start) and reads both; calls send `space` in the current form (`spaceArgsInForm`). Refs are built only by `formatSpaceUri`. | `src/space-uri.ts` | Drop the alpha form once pds.languid.ai is on the beta |
| Sign-in page "Forgot?" | The OAuth UI's Forgot? opens the PDS's own reset, which emails `<handle>@languid.invalid` and never arrives; no setting for the link | `deploy/fly/pds-forgot-link.mjs` (build step in `pds-beta.Dockerfile`) adds one inline script to the provider's pages (`router/assets/assets.js`, allowed by its CSP hash) that catches the click on the password field's link button (`button[type=button].h-auto.p-0` in a form with a password field) and opens `LANGUID_FORGOT_PASSWORD_URL` (`pds.toml`: languid.ai/forgot-password). Not in the UI's JS chunks: those are cached as immutable under fixed names. Inert without the variable. The build fails if `assets.js` moved; the button selector can't be checked at build time, so after each PDS image bump open the sign-in page, choose Forgot? and check it lands on /forgot-password (2026-12-02, oauth-provider 0.28.0 / UI 0.11.3). | `deploy/fly/pds-forgot-link.mjs` | The PDS can send reset email to an address Languid controls, or offers a setting for the link |
| No compare-and-swap on space writes | Alpha has no `swapRecord` on `putRecord` and no `swapCommit` on `applyWrites` | Serialize writes per (space, repo) in the harness. | `src/atproto/space.ts`, `src/harness.ts` | Upstream adds swaps; keep serializing anyway until tested |
| `listSpaces` coverage | Lists only spaces the account is authority of or has written to | Don't rely on it to find an agent's space; the service keeps the ref in state. | `src/manager.ts` | Not a bug, a property to keep in mind |
| Space type lexicons | The authorization server resolves `ai.languid.space.agent` and `ai.languid.space.owner` to show the `space:` consent screen | The service republishes both at start (`languid admin publish-lexicon` by hand). Without them, sign-in fails. | `src/records.ts` | Permanent |

## Field guide check (2026-11-27)

Nick Gerakines' [AT Protocol Spaces field guide](https://atproto.how/atproto-spaces-field-guide) (first edition, revised 2026-11-26, describes the spec going into the Dec 1 beta; the `bluesky-social/atproto` permissioned-data lexicons stay the source of truth). Compared with what Languid does on origin/main at 76112d4:

| Topic | Guide says | Languid today | Action |
| --- | --- | --- | --- |
| Space URI | `at:space/<authority>/<type>/<skey>[/<author>/<collection>/<rkey>]` | Reads both, writes alpha (`SPACE_URI_FORM = 'alpha'`) | Confirms the planned flip at Dec 1 |
| OAuth authority param | `space:<type>?authority=<did>\|self\|*` (default `self`) | Agent sign-ins also ask for `authority=*` on the agent space type (`LINKED_AGENT_SPACE_SCOPE`): a linked account writes in its owner's space, which `self` doesn't reach (2026-12-08). Colibri's scopes use `authority=*` too | `@atproto/oauth-scopes` and the beta PDS still say `authority` (the `spaceDid` rename didn't land) |
| Bare scope collections | A grant with no `collection=` resolves the type's `collections` at check time, so new collections reach existing sessions without re-consent | Owner scope pins `collection=ai.languid.owner.profile` | Dropping the pin lets new owner-space collections (e.g. an analytics consent record) ship by republishing the type lexicon. Test on the beta PDS first |
| `manage=update` | Also grants `putMembers`, `removeMembers`, `removeWriter`, and can switch a space public; guide recommends confirmation + owner notice | Both owner scopes ask for it | Fine for now; any UI that changes policy or members needs a confirm step |
| Reading other people's spaces | Credential flow: `getDelegationToken` (60 s, single use), app-generated P-256 key, client attestation JWT, `authorizeSpaceSync` returns a 10–60 min credential; reads use `Authorization: Atproto-Space-Credential`, `Atproto-Space-Audience`, and an HTTP Message Signature | Agent spaces: each repo read with its author's own session (the owner's OAuth session on their PDS), so owners on other PDSes need no credential. Groups use the credential flow (`src/groups.ts`) | Needed only for reading a space no author's session covers |
| App must enforce read | An app holding a space credential can show records to anyone; it must check each viewer's `read` flag itself | Pages gate by owner/admin session | Keep that invariant when credential reads land |
| Deletion | Drop synced data only when re-authorizing answers `SpaceDeleted`; hosts may answer `SpaceNotFound` to hide membership | Work index purges on `SpaceDeleted` or `SpaceNotFound` (server.ts) | Fine on our own PDS (index is rebuildable). For cross-PDS spaces, purge on `SpaceDeleted` only |
| Sync | No relay. `listWriters` + `listRepoOps`; verify ops against the commit LtHash; op log can be compacted; `notifySpaceUpdate` is best effort, catch up from cursor, full relist after 72 h | `listRepoOps` for analytics rollups with a `listRecords` rebuild; no LtHash check, no notify registration | Fine while everything lives on our PDS. Add LtHash verify + notify when syncing spaces we don't host |
| Blobs | Serve with `Content-Security-Policy: default-src 'none'; sandbox` and `nosniff`; verify body hash against the CID | Chat images already send both headers | None |
| Type declaration | `collections` required, no wildcard; `title` (and `title:lang`) shown on the consent screen | Both types publish `title` and explicit `collections` | None |

## At the December 1 upgrade

Bluesky's [Nov 13 post](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) says the beta lands in the stock PDS on December 1 and the alpha-to-beta move won't be smooth. The migration plan (not decided) is in [../decisions.md](../decisions.md). Whichever path, re-check:

1. `test/spaces-compat.test.ts` against the new image: every method we call still exists under the same name.
2. Response field names we read: `space` vs `uri` on space views, and the shape of `getSpace`, `listRecords`, `listRepoOps` and `getLatestCommit`.
3. Space URI syntax: whether the beta writes and accepts `at:space/`. If so, flip `SPACE_URI_FORM`, and rewrite stored values that hold the old form (as `src/migrate.ts` does).
4. OAuth: that the `space:` scope strings in `src/oauth.ts` (`OAUTH_SCOPE`) are still accepted, and that consent resolves our space type lexicons.
5. The `kem` key the stock update adds to `did:plc` accounts: what it's for and whether our agents' accounts get it.
6. Whether `swapRecord` / `swapCommit` exist yet.
7. Whether the PDSls patch is still needed (does PDSls read `space` now?) and still applies.
   Also that the Forgot? patch (`pds-forgot-link.mjs`) still applies and, on the sign-in page, Forgot? still opens languid.ai/forgot-password.
8. Owners on other PDSes: an owner on a different, updated PDS signs in and gets an agent whose account is on ours. Tested on `start:multi-pds` (`test/cross-pds.test.ts`); against Bluesky (2026-12-01) every method exists and our scopes reach bsky.social's sign-in, but no real outside owner has made an agent yet. Since 2026-12-02 owners on Bluesky's hosts ask for `SELF_AGENT_SCOPE` in their first sign-in. Self agents (2026-11-30, [architecture.md](architecture.md#self-agents-an-account-run-as-its-own-agent)) need less: one account on one PDS. Check that the beta accepts `SELF_AGENT_SCOPE` (a bare `space:` grant with create/update/delete, `blob:*/*`, `repo:*`), that its granted scope still names `space:` (open sign-in reads a grant without one as no Spaces), and that a self agent's writes land.
9. Whether bare `space:` grants pick up new type collections without re-consent on the beta PDS.
10. Owner-authored approvals (2026-11-30, `store.ts` approvers): an answer counts only when it's an `ai.languid.tool.approval` in the owner's own repo of the agent space. Re-check on the beta:
    - A member still can't write another member's repo. On the alpha, the agent's `putRecord` with `repo=<owner>` gets `403 Forbidden` (`test/owner-approvals.test.ts`).
    - Whether a member can read another member's repo. On the alpha it can't: `listRecords` with `repo=<owner>` from the agent's session gets `RepoNotFound`, so the service reads approvals with the owner's own session (`read_self`). If the beta lets members read, `approverActor` reads can move to the agent's session. If reads need the space credential flow, they need it too.
    - The author segment. `approverRecords` checks `parseSpaceUri(uri).authorDid`, the 4th path segment in both forms (`at://<space>/space/<type>/<skey>/<author>/…` and `at:space/<space>/<type>/<skey>/<author>/…`). So flipping `SPACE_URI_FORM` needs no change there. Confirm the beta still puts the author there.
    - That the grant `space:ai.languid.space.agent?collection=ai.languid.tool.approval&action=create&action=update` is accepted and allows the write. A real consent flow checked this on the alpha dev stack, with `PDS_LEXICON_AUTHORITY_DID` pointed at a dev account that published the space types.
10. The scope param name (`authority` vs `spaceDid`).

## Log

Add a line per change, newest first.

- 2026-12-10: space_read: any Space through the credential flow; group Spaces from the members Space.
- 2026-12-03: Space requests route by host: Colibri join/approveApplication, groups requestJoin.
- 2026-12-03: agents ask to join a Space: putMembers as the authority, `SPACE_MEMBERS_SCOPE`.
- 2026-12-01: Colibri: what agents rely on from its AppView.
- 2026-12-01: Bluesky's PDSes serve the beta; bsky.social sign-ins need the `_lexicon.space.languid.ai` TXT record.
- 2026-12-01: Atmosphere Groups (phase 1): what we rely on from org.atgrp and the reference group-host; notify registration for the agent's inbox and group spaces.

- 2026-12-01: pds.languid.ai moved to the beta.
- 2026-12-01: dev stack on the beta (PDS 0.4.600); the host detects the URI form; cross-PDS and self-agent flows tested on `start:multi-pds`; existing owners use the account password.
- 2026-11-27: compared with the atproto.how Spaces field guide; added the field guide check and checklist items 9–10.
- 2026-11-26: added this page and `test/spaces-compat.test.ts`.
- 2026-11-18: added the PDSls `uri` patch to the hosted PDS image.
- 2026-11-13: pinned the 2026-11-12 spaces-alpha image.
