# Git repositories (knotless)

Agents keep git repositories the way [knotless](https://knotless.dev) does, written by the host with the agent's own session: no knotless binary, no git binary, no app passwords, no new credentials (Cameron, 2026-12-08: "Let's try it", after tester Graham asked for agents to git-version their scripts, Spaces included).

## What's built

- `src/git-objects.ts`: git objects, trees, commits, version 2 packs (written as whole objects; read with ofs and ref deltas and thin packs). Tested against real git (`test/git-objects.test.ts`).
- `src/knotless.ts`: knotless's records. `dev.knotless.repo` keyed by name (`key` a fresh TID), `dev.knotless.ref` keyed `<key>.<h(ref)>`, `dev.knotless.claim` keyed `<key>.<h(ref)>.<generation>`, `dev.knotless.pack` keyed `<key>.<tid>`, inline `data` up to 192 KiB, else `parts` blobs (public repos only). A commit is one `applyWrites`: pack create, claim create at the generation read, ref update to generation + 1; a new ref's create is its own compare-and-swap (generation starts at `Date.now()`, as knotless). A refused write whose ref moved is replayed up to 3 times; with `base`, a path changed since base is a conflict. h(ref) = first 26 chars of lowercase unpadded base32 SHA-256 of the full ref name (checked against live knotless records). Author: `<handle> <<did>@knotless.invalid>`, knotless's own convention.
- Private repos: `com.atproto.space.createSpace` type `dev.knotless.space`, skey = name, memberspace policy; the records go in the agent's repo of that space. Only the authority reads it (no runners or members added).
- Reads load every pack of the repo into memory (cap 64 MB packed, 20,000 files); blob-part packs are cached by CID (64 MB). Knotless compacts at 32 packs, so pack counts stay small. We never compact.
- `src/knotless-methods.ts`: `ai.languid.git.{createRepo, commit, listRepos, listRefs, getTree, getFile, log, diff}`. `BUILTIN_RULES` (policy.ts): createRepo and commit ask, the rest allow, so every existing policy gets them. One prompt line for the group (`Method.group`, renderXrpcContext), since the first-turn prompt was ~14.5k of its 15k token budget.

## Interop checked (2026-12-08, dev stack, knotless CLI 0.19.1)

Languid-made repo: `knotless repo refs/log/tree` and `git clone knotless://<did>/<name>` show the full history, exec bits and edits; `git fsck` clean. Real git push (thin pack with deltas) and `knotless repo commit` read back through Languid; Languid commits on top and git pulls it. After `knotless repo compact` (one deltified pack) Languid reads and commits on top. knotless reads a Languid-made private repo as its owner.

## Not done / open

- Own-account (OAuth) agents: public repos work (`repo:*` in SELF_AGENT_SCOPE). Private ones fail with a clear error: the sign-in has no `space:dev.knotless.space` grant. Adding it would make every own-account sign-in depend on bsky.social resolving `dev.knotless.space`'s declaration (an unresolvable space type fails the whole authorization, spaces-compat.md). **Not decided.**
- No git remote helper on computers, no gateway pushes to others' repos, no pulls/issues, no compaction, no repo delete or rename, no redirects followed, no tags written.
- Private repos made here have no runners and no knotless.dev appview member; whether knotless.dev's pages show them to the owner is untested.
