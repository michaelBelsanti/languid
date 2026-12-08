# Git repositories (knotless)

## Decision (Cameron, 2026-12-08)

Agents use knotless through knotless's own service: the agent (or its owner) signs in at knotless.dev, and knotless writes its own `dev.knotless.*` records. Languid doesn't add its own NSIDs for git and doesn't write knotless's record types itself ("if we use our own NSIDs, that defeats the entire purpose of the interoperability"; knotless has its own way of showing repositories).

History: v623 (commit 60bfc31) shipped `ai.languid.git.*` methods that wrote knotless's records directly from the host, with an in-house git pack reader/writer. They were removed the same day (revert of 60bfc31). That code is in git history if pack handling is ever needed again; its interop with the knotless 0.19.1 CLI and git was checked both ways.

## How an agent can sign in (investigated 2026-12-08, not built)

- **knotless.dev/mcp** is a remote MCP server with its own OAuth: `/.well-known/oauth-protected-resource/mcp` → authorization server `https://knotless.dev`, dynamic registration at `/mcp/register`, PKCE S256, authorize at `/mcp/authorize`. That page asks for a handle and sends the person to the account's PDS to sign in with knotless's scope (`include:dev.knotless.authFull` and the rest of `oauth::SCOPE` in knotless's source). Every knotless command is a tool (`<group>_<action>`, about 100), acting as the signed-in account; writes go through the same code as the CLI. Languid's MCP client (src/mcp-oauth.ts) handles this kind of server. **Untested end to end.**
- knotless.dev's own XRPC writes (`dev.knotless.createRepo`, `createCommit`) need a knotless.dev page login or a gateway the account delegated writes to (`delegateWrites`, itself from the page login); reads (`getTree`, `getFile`, `listCommits`) need no auth for public repos.
- **Per-agent sign-in is the gap:** Languid's MCP sign-ins are per owner ("one sign-in covers all your agents"), so an agent's repos would land in whichever account signed in. Each agent needs its own knotless sign-in.
- **Hosted agents (pds.languid.ai):** the PDS sign-in page wants the agent account's password, which the owner doesn't have (Languid holds it). **Not decided** how the owner completes it.
- **Own-account agents:** the owner signs in as themselves.
- **Context:** more than 20 MCP tools fold into one `mcp_tools` tool in the agent's context.
- How agents learn which XRPC calls and services exist in general is a separate study (coordinator).
