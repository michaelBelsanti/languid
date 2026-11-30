# Spaces compatibility

The atproto Spaces API is still moving: the alpha renamed methods and fields between builds, and the beta (December 1) may change more. This page tracks the build we pin, every difference from upstream we work around, and what to re-check on each upgrade (Cameron, 2026-11-26: "Make sure to keep track of that"). Update it in the same commit as any PDS image bump or Spaces workaround.

## Pinned build

- **Image:** `ghcr.io/bluesky-social/atproto@sha256:1b3113b40eac2581b8f928bcec8840c8a0912c3a3d90bf3b965a775f8a97067a`, the spaces-alpha release of 2026-11-12. Dev (`dev/compose.yaml`) and hosted (`deploy/fly/pds.Dockerfile`) pin the same digest. Upgrade steps are in [../hosting.md](../hosting.md#upgrading-the-pds-image).
- **Methods we call:** `com.atproto.space.{applyWrites, clearRecords, createRecord, createSpace, deleteRecord, deleteSpace, getBlob, getLatestCommit, getRecord, getSpace, listRecords, listRepoOps, putRecord}` and `com.atproto.memberspace.{listMembers, putMembers, removeMembers}`. `com.atproto.memberspace.policy` is a record type (the `policy` on `createSpace`), not a method.
- **Check:** `test/spaces-compat.test.ts` scans `src/` for every quoted Spaces method and asks the dev PDS for each one. It fails if the pinned PDS lacks a method the code calls. It runs in `just check`, so a PDS bump that drops or renames a method fails there before it ships.

## Renames and workarounds we carry

| What | Upstream | What we do | Where | Remove when |
| --- | --- | --- | --- | --- |
| `listSpaces` row field | 2026-11-12 alpha renamed `spaceView.uri` to `space` | Patch the hosted PDS to send both `space` and `uri`, because PDSls still reads `uri`. The image build fails if the patch target moves. | `deploy/fly/pds.Dockerfile` | PDSls reads `space` |
| Space URI syntax | Alpha: `at://<did>/space/<type>/<skey>`. Expected for beta: `at:space/<did>/<type>/<skey>` | We write the alpha form (`SPACE_URI_FORM = 'alpha'`) and read both. Refs are built and taken apart only in `src/space-uri.ts`, `agentSpaceRef`, `spaceAuthorityDid` and `SpaceRepo`. | `src/space-uri.ts` | Flip to `'new'` once the pinned PDS speaks `at:space/` |
| No compare-and-swap on space writes | Alpha has no `swapRecord` on `putRecord` and no `swapCommit` on `applyWrites` | Serialize writes per (space, repo) in the harness. | `src/atproto/space.ts`, `src/harness.ts` | Upstream adds swaps; keep serializing anyway until tested |
| `listSpaces` coverage | Lists only spaces the account is authority of or has written to | Don't rely on it to find an agent's space; the service keeps the ref in state. | `src/manager.ts` | Not a bug, a property to keep in mind |
| Space type lexicons | The authorization server resolves `ai.languid.space.agent` and `ai.languid.space.owner` to show the `space:` consent screen | The service republishes both at start (`languid admin publish-lexicon` by hand). Without them, sign-in fails. | `src/records.ts` | Permanent |

## Field guide check (2026-11-27)

Nick Gerakines' [AT Protocol Spaces field guide](https://atproto.how/atproto-spaces-field-guide) (first edition, revised 2026-11-26, describes the spec going into the Dec 1 beta; the `bluesky-social/atproto` permissioned-data lexicons stay the source of truth). Compared with what Languid does on origin/main at 76112d4:

| Topic | Guide says | Languid today | Action |
| --- | --- | --- | --- |
| Space URI | `at:space/<authority>/<type>/<skey>[/<author>/<collection>/<rkey>]` | Reads both, writes alpha (`SPACE_URI_FORM = 'alpha'`) | Confirms the planned flip at Dec 1 |
| OAuth authority param | `space:<type>?authority=<did>\|self\|*` (default `self`) | We never set it, so we rely on the default | atproto PR #5953 renamed it to `spaceDid`; the guide still says `authority`. Unaffected while we omit it; check the name before ever adding it |
| Bare scope collections | A grant with no `collection=` resolves the type's `collections` at check time, so new collections reach existing sessions without re-consent | Owner scope pins `collection=ai.languid.owner.profile` | Dropping the pin lets new owner-space collections (e.g. an analytics consent record) ship by republishing the type lexicon. Test on the beta PDS first |
| `manage=update` | Also grants `putMembers`, `removeMembers`, `removeWriter`, and can switch a space public; guide recommends confirmation + owner notice | Both owner scopes ask for it | Fine for now; any UI that changes policy or members needs a confirm step |
| Reading other people's spaces | Credential flow: `getDelegationToken` (60 s, single use), app-generated P-256 key, client attestation JWT, `authorizeSpaceSync` returns a 10–60 min credential; reads use `Authorization: Atproto-Space-Credential`, `Atproto-Space-Audience`, and an HTTP Message Signature | Not implemented. All reads use the repo owner's own session on our PDS | Required for owners or agents on other PDSes (item 8). Bigger work, not started |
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
8. Owners on other PDSes: an owner on a different, updated PDS signs in and gets an agent whose account is on ours. That has never been tested; add a second PDS to the dev stack to try it. Self agents (2026-11-30, [architecture.md](architecture.md#self-agents-an-account-run-as-its-own-agent)) need less: one account on one PDS. Check that the beta accepts `SELF_AGENT_SCOPE` (a bare `space:` grant with create/update/delete, `blob:*/*`, `repo:*`), that its granted scope still names `space:` (open sign-in reads a grant without one as no Spaces), and that a self agent's writes land.
9. Whether bare `space:` grants pick up new type collections without re-consent on the beta PDS.
10. Owner-authored approvals (2026-11-30, `store.ts` approvers): an answer counts only when it's an `ai.languid.tool.approval` in the owner's own repo of the agent space. Re-check on the beta:
    - A member still can't write another member's repo. On the alpha, the agent's `putRecord` with `repo=<owner>` gets `403 Forbidden` (`test/owner-approvals.test.ts`).
    - Whether a member can read another member's repo. On the alpha it can't: `listRecords` with `repo=<owner>` from the agent's session gets `RepoNotFound`, so the service reads approvals with the owner's own session (`read_self`). If the beta lets members read, `approverActor` reads can move to the agent's session. If reads need the space credential flow, they need it too.
    - The author segment. `approverRecords` checks `parseSpaceUri(uri).authorDid`, the 4th path segment in both forms (`at://<space>/space/<type>/<skey>/<author>/…` and `at:space/<space>/<type>/<skey>/<author>/…`). So flipping `SPACE_URI_FORM` needs no change there. Confirm the beta still puts the author there.
    - That the grant `space:ai.languid.space.agent?collection=ai.languid.tool.approval&action=create&action=update` is accepted and allows the write. A real consent flow checked this on the alpha dev stack, with `PDS_LEXICON_AUTHORITY_DID` pointed at a dev account that published the space types.
10. The scope param name (`authority` vs `spaceDid`).

## Log

Add a line per change, newest first.

- 2026-11-27: compared with the atproto.how Spaces field guide; added the field guide check and checklist items 9–10.
- 2026-11-26: added this page and `test/spaces-compat.test.ts`.
- 2026-11-18: added the PDSls `uri` patch to the hosted PDS image.
- 2026-11-13: pinned the 2026-11-12 spaces-alpha image.
