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

## At the December 1 upgrade

Bluesky's [Nov 13 post](https://atproto.com/blog/getting-ready-for-the-spaces-public-beta) says the beta lands in the stock PDS on December 1 and the alpha-to-beta move won't be smooth. The migration plan (not decided) is in [../decisions.md](../decisions.md). Whichever path, re-check:

1. `test/spaces-compat.test.ts` against the new image: every method we call still exists under the same name.
2. Response field names we read: `space` vs `uri` on space views, and the shape of `getSpace`, `listRecords`, `listRepoOps` and `getLatestCommit`.
3. Space URI syntax: whether the beta writes and accepts `at:space/`. If so, flip `SPACE_URI_FORM`, and rewrite stored values that hold the old form (as `src/migrate.ts` does).
4. OAuth: that the `space:` scope strings in `src/oauth.ts` (`OAUTH_SCOPE`) are still accepted, and that consent resolves our space type lexicons.
5. The `kem` key the stock update adds to `did:plc` accounts: what it's for and whether our agents' accounts get it.
6. Whether `swapRecord` / `swapCommit` exist yet.
7. Whether the PDSls patch is still needed (does PDSls read `space` now?) and still applies.
8. Owners on other PDSes: an owner on a different, updated PDS signs in and gets an agent whose account is on ours. That has never been tested; add a second PDS to the dev stack to try it.

## Log

Add a line per change, newest first.

- 2026-11-26: added this page and `test/spaces-compat.test.ts`.
- 2026-11-18: added the PDSls `uri` patch to the hosted PDS image.
- 2026-11-13: pinned the 2026-11-12 spaces-alpha image.
