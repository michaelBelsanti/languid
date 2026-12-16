# Developing Languid

Running Languid from a checkout against a local dev stack, and the reference for its CLI, service and runner. How the pieces work inside is in [design.md](design.md). To use Languid, read the [docs](https://languid.ai/docs). To run your own service, read [Self-host](self-hosting.md) or [Host on Fly.io](hosting.md).

## Quick start

Requires Node 22.18+, pnpm, and Docker. The package scripts work with `bun run`, `pnpm` or `npm run` (with npm, put `--` before flags), and all of them run `node src/cli.ts <command>`.

```sh
git clone https://tangled.org/cameron.stream/languid languid && cd languid
pnpm install
./dev/stack up                       # Spaces-beta PDS on :2583, private PLC on :2582 (a worktree gets its own ports)

bun run init                         # owner account ($USER.<PDS handle domain>; or: bun run init alice.test)
bun run agent create scout.test      # agent account (the full handle), and its space under the owner's own DID
# or pick a model: --model openrouter/anthropic/claude-sonnet-5.5

bun run languid serve                 # terminal 1: the languid service (owns the agent's records)
bun run languid computer invite       # prints a one-time join command; run it in terminal 2:
bun run languid computer join http://127.0.0.1:2590 <code>  # this computer runs scout's tools
languid chat scout.<handle domain>   # terminal 3: talk to it in pi (pi-languid extension); later just `languid`

bun run records scout                # see its records in the PDS
bun run records scout ai.languid.tool.call --json
bun run records scout --public
bun run blocks scout

bun run languid run scout "summarize your notes"   # one headless run, no pi (new thread; -c continues the latest)
bun run languid run scout -c <<< "and then?"        # prompt on stdin avoids shell quoting
bun run languid models sonnet                         # list models (provider/id)
bun run agent model scout openrouter/anthropic/claude-sonnet-5.5   # switch (or /model in pi)
```

Inference is bring-your-own-key through [pi-ai](https://github.com/earendil-works/pi). Keys come from the environment (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `XAI_API_KEY`, …) or from pi's `/login`, including subscription logins such as xAI's (stored in `~/.pi/agent/auth.json`, which `bun run pi` uses). The default model for new agents is `anthropic/claude-haiku-5-5`.

Models checked against the full loop with `node scripts/model-check.ts <provider/model> ...` (tool call through a runner, a block edit, recall from records), Nov 2026, prices in $ per million input/output tokens:

| model | price | notes |
| --- | --- | --- |
| `anthropic/claude-haiku-5-5` (or `openrouter/anthropic/claude-haiku-5.5`) | 0.10 / 0.50 | fewest steps, fastest |
| `openrouter/qwen/qwen3.7-flash` | 0.03 / 0.13 | cheapest that passed |
| `openrouter/deepseek/deepseek-v4-flash` | 0.09 / 0.18 | |
| `xai/grok-4.7` | subscription | via xAI `/login` in pi; newest Grok, as few steps as Haiku |

Headless runs use the same credentials as pi. `src/models.ts` builds pi's `ModelRuntime`, which reads pi's `auth.json` (`~/.pi/agent`, or `$PI_CODING_AGENT_DIR`) and falls back to environment keys. Refreshing an OAuth token takes pi's file lock, so a running pi and languid never both rotate the same token. Log in once with pi (`/login`, or `pi auth login xai`) and both can use it.

**Bring your own ChatGPT plan:** sign in on the website, then choose **Connect or manage ChatGPT** on your account page (`/settings/models`). Languid shows a device code to approve at OpenAI; device-code authorization may need enabling in your ChatGPT security settings. After approval, choose an `openai-codex` model in your agent's model menu. These calls use your eligible subscription and its limits, not your Languid dollar budget. Other owners cannot use your connection. The service stores credentials under `model-auth/<SHA-256 of owner DID>/auth.json` in its home directory (private directories, 0600 files), with pi's locked token refresh; treat that directory as a secret when backing up. Disconnect removes the local credentials, but does not revoke access at OpenAI or stop in-flight requests. The installation owner can still use their existing pi Codex login; invited owners never inherit it.

### Talking to an agent: pi-languid

Agents are used through [pi](https://pi.dev) with the extension in `packages/pi-languid`. `languid chat scout.<handle domain>` (or `bun run languid chat …`) takes the agent's full handle and runs `pi -e <checkout>/packages/pi-languid --languid scout` (pi gets the agent's name) in the directory you're in, using the pi version pinned in this repo. With `languid` on your PATH (a script that runs `node <checkout>/src/cli.ts "$@"`), it works from any directory; a bare `languid` opens the agent you used last. With none used yet, it opens your only agent, or asks which one, or, if you have none, offers to make one (a script gets the same as a hint instead). At a terminal, bare `languid` also does whatever the first time still needs: if you aren't signed in, or your sign-in has expired, it runs `languid login` first, which offers to set up this computer. Tools run on the computer you start it on, once that computer is set up (`languid computer setup`); `--computer <name>` picks another. If it's set up but the agent can't use it yet (an agent made after the setup), `chat` asks whether to let it, and on yes does what `languid computer attach` does; a script gets that command as a hint. Options after the handle go to pi (`languid chat scout.<handle domain> -c` continues this directory's last session). For a one-off chat, `languid chat --as alice.bsky.social scout.languid.ai` scopes the lookup, computer and pi’s `/agent` picker to that sign-in. Neither account’s default agent changes (Cameron, 2026-12-15). While pi is attached:

- before every request, pi fetches the context from the service (`ai.languid.agent.getContext`), which compiles it from the agent's records. pi's own session file is just a local cache.
- every user turn, assistant turn and tool result is written back as records.
- tools are the agent's block tools, `xrpc` (scripts that look up records; see [Scripts: the xrpc tool](design.md#scripts-the-xrpc-tool)), and pi's own built-ins (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`), with one extra optional argument, `computer`. Every tool also takes a required `call_intention`, listed first: a few words saying what the call is for, which the web chat, `languid run` and pi's approval question show as the call's label (the same field Identity uses). A call without one is refused before anything runs or anyone is asked; the field is removed before the tool's implementation sees its arguments. The service records each call, and the runner on that computer executes it with pi's implementation, so pi shows its usual diffs and output. Without `computer`, a call runs on the session's computer; relative paths resolve in pi's directory when that computer is the one pi runs on, and in home on other computers. Calls to different computers run at the same time. Without `--languid`, the extension's built-ins run locally like pi's.
- pi asks before each `bash`, `edit` or `write` call; `read`, `grep`, `find` and `ls` run without asking. The question offers: yes once, yes for that tool on that computer for this session, always yes for that tool on that computer, or no. "Always" is saved in the agent's space (an `ai.languid.computer.permissions` record), shared with the web chat's "Always allow", so it holds wherever you use the agent. `/approvals` lists the rules and removes them. Rules older versions of pi saved in `~/.languid/state.json` move into the agent's space the next time pi attaches. `--languid-yes` skips every question. Print mode (`-p`) has no way to ask, so it denies those calls unless `--languid-yes` is given.
- model calls go through the service (pi provider `languid`): the service calls the model named in the agent's `ai.languid.agent.config` record with its own credentials, so pi needs no model keys. `/model` lists the service's models as `languid/<provider>/<id>`; choosing one saves it to the record. Choosing a non-languid model is refused.
- each pi session gets its own languid thread; resuming the session (`--continue`, `/resume`) continues that thread.
- `/threads` lists the agent's threads from the service, most recently active first, and switches to the one you pick, including threads started on another computer. It opens a new pi session seeded with that thread's compiled transcript. `/threads new` starts a new thread. (pi's `/resume` only knows this computer's session files.)
- `/languid` shows the agent, space, thread and computers; `/languid blocks` shows its blocks.

Steering, Esc to stop, model selection and the terminal UI are pi's own.

`languid run` has no one to ask, so it denies `bash`, `edit` and `write` unless you pass `--yes`. When `languid serve` is running, the run happens inside the service (`ai.languid.agent.run`), and the CLI streams its events. Otherwise it runs in-process, without computer tools (runners connect to the service).

Local credentials (account passwords, runner tokens) are kept in `~/.languid/state.json` (mode 0600; override the location with `LANGUID_HOME`). Secrets never go in records.

## Checks and the dev stack

`just check` typechecks, lints and runs the tests, and `just lint` runs the lint ratchet alone ([AGENTS.md](../AGENTS.md#checks)). Work in a git worktree of your own, never the main checkout ([context/rules.md](context/rules.md#git-and-worktrees)).

```sh
pnpm typecheck
pnpm test        # e2e against ./dev/stack (faux model, real PDS, real runner)
just test test/chat.test.ts   # some tests; starts this checkout's stack if needed
./dev/stack logs pds
./dev/stack status  # every checkout's stack
bun run languid admin prune   # delete dev PDS accounts your state doesn't know about
./dev/stack reset   # delete all dev identities
just check-modal    # `just check` in a Modal sandbox: no Docker or CPU here (about 4 minutes)
```

Each git worktree runs its own dev stack (PDS and PLC), with its own ports, data in its own `.dev/` and its own PDS admin password, so worktrees never share one. The main checkout uses :2583 and :2582; a worktree's ports come from a hash of its path (PLC 20000+10n+2, PDS 20000+10n+3; set `LANGUID_DEV_SLOT` to pick n) and are written to `.dev/stack.env`, which `just` and `pnpm test` load. Worktree stacks stop after 20 idle minutes (`LANGUID_DEV_IDLE_MIN`), at most 8 run at once (`LANGUID_DEV_MAX_STACKS`), and `just check` starts one again. `just dev-gc` removes stacks whose worktree is gone; `just wt-remove <path>` stops a worktree's stack and removes the worktree; `just wt-gc` removes every worktree that is clean, idle a day and on origin (daily on a computer where `just wt-gc-install` ran).

### Page routes

A page or browser endpoint lives in `src/routes/<area>.ts`: a function that takes the shared `PageCtx` (`src/routes/ctx.ts`) and an explicit deps object for anything else it needs from `createService`, and returns `Route`s. `server.ts` lists them in its route table, which the dispatcher tries in order before its if-chain. A route's `match(url, req)` can look at the method: a route that serves only GET and HEAD should say so there, so other methods go on to the if-chain instead of getting an answer of the route's own. Files held in memory (the icon, page scripts) are one table in `src/routes/static-files.ts`. `test/routes-dispatch.test.ts` pins what each path answers for a signed-out visitor, the installation owner and another owner, and fails when a `match: (url) =>` path in `src/routes/` has no rows; add rows when you add or move a route, and keep the existing ones passing unchanged. Agent pages (`/agents/<handle>/…`) stay in the if-chain for now, after the step that swaps a handle for the agent's name.

## Installing the CLI

```sh
curl -fsSL https://languid.ai/install | sh
```

The service serves its own install script at `/install` ([scripts/install.sh](../scripts/install.sh), with the service's URL and where the code is filled in). It needs Node 22.18 or newer, `curl` and `tar`, and nothing else: it downloads the commit archive pinned by `client-release.json` and checks its SHA-256 before unpacking (another source repository sets `LANGUID_SOURCE_URL`; an archive override must match the published checksum), unpacks it into `~/.languid/app`, installs its dependencies with the pnpm pinned in `package.json` (through `npx`, so pnpm needn't be installed; Node 25 dropped corepack), and writes a `languid` command into `~/.local/bin`, adding that directory to `PATH` in your shell's rc file if it isn't on it. A failed install leaves the previous one in place. On a first install from a terminal it then runs `languid login` against that service (`LANGUID_NO_LOGIN=1` skips it). Running it again updates the code, and restarts this computer's runner when it runs from that install. `LANGUID_APP_DIR`, `LANGUID_BIN_DIR` and `LANGUID_TARBALL` change where it puts things and what it fetches. A custom `LANGUID_BIN_DIR` is never added to your rc file: the script prints the `export PATH=…` line instead, so a test install can't take over `languid`.

## Client releases and updates

The CLI, its bundled Pi extension, and runner code share one **stable client release**. `client-release.json` pins a semantic version, full Git revision, and archive SHA-256. The public `GET /client-release.json` response adds the archive URL. Installing does not track `main`: a later server deployment only changes the announced client version when this manifest changes. A checksum detects archive corruption; the service's HTTPS connection is the trust boundary, not an independent signing key.

```sh
languid --version
languid update --check        # report installed/latest versions; no changes
languid update                # explicitly install the newer stable client
```

A managed installation records its version, source service and install paths in `client-install.json`. Existing installations need to rerun the installer **once** after the updated service is deployed to adopt this format. Git checkouts and unmarked installations are never overwritten by `languid update`; update developer checkouts with Git instead. Updates preserve saved sign-ins and refuse downgrades or rewritten versions. The installer verifies the archive before changing files, locks out concurrent installers, and restores the old app if installing dependencies fails. It restarts only runners/trays belonging to that installation; reopen existing terminal chats afterward. Native macOS app-wrapper changes still require `languid computer setup` to rebuild the wrapper.

Before an interactive terminal chat, a managed client checks at most once daily, with an 800 ms timeout, and prints an update-available notice. It **never installs automatically**. Failures do not prevent chatting. `LANGUID_NO_UPDATE_CHECK=1` disables the check. Background runners and noninteractive commands do not check. The web client remains server-delivered: deploy the service and reload the page; this updater does not replace browsers or independently installed Pi versions.

To publish a client release:

1. Validate and push the client code to `origin/main` first.
2. Fetch `origin` and run `node scripts/release-client.ts 1.1.0 <pushed-commit>` with a strictly newer version. This verifies the commit is on `origin/main`, fetches its immutable archive and writes the manifest with its checksum. It does not push, tag, deploy or update a client.
3. Review, commit and push `client-release.json`. Never change an existing version's revision/checksum: publish a newer version, including for rollbacks.
4. Deploy the service through the normal clean-main `just` gate. This announces the release and serves its filled-in installers. A source change alone does not update anyone's installed code. Older services without the discovery endpoint cannot announce updates.

The archive commit precedes the manifest commit intentionally, so it can be checksummed without a self-referential commit hash. Self-hosted services can cut their own manifest with `LANGUID_SOURCE_URL`. Overrides of `LANGUID_TARBALL` need matching `LANGUID_RELEASE_VERSION`, `LANGUID_RELEASE_REVISION` and `LANGUID_RELEASE_SHA256`; they are explicit developer escape hatches, not release channels. Windows installer tests cover rendering and checksum/rollback structure; runtime validation requires Windows.

## Signing in

A service that others can reach identifies its owners by their atproto account:

```sh
languid login                                  # languid.ai; prints a link and a code, and opens the link
languid login you.example.com --url https://<service>   # another service, or a named account
languid whoami
languid account list                           # every account signed in here; * marks the current one
languid account use bob.example.com            # switch (alone: the other one, or asks which)
languid --as bob.example.com chat              # one command as another account, without switching
languid logout [handle]
```

`login` signs in to languid.ai unless `--url` (or `LANGUID_SERVER`, or the service already in `state.json`) names another. It needs no handle: the browser says who. A browser already signed in to the service confirms the code as that account, with no trip to your PDS (it also offers another account); otherwise the page asks for your handle. Naming a handle (`languid login you.example.com`) skips the question, and a browser signed in as someone else goes to your PDS. Otherwise `login` opens the service's sign-in page, which sends you to your PDS (OAuth). The grant proves who you are and lets the service create and manage your agent spaces, which belong to your own account; it gives no access to your public repo or to any other space. Back on the service, a page shows a code; approve only if your terminal shows the same one. That step is what stops a sign-in link someone sends you from signing *their* terminal in as you. The terminal then gets a session token (30 days), kept in `state.json`; the service keeps only its hash. Unless this computer already runs tools for that service, `login` then asks whether to set it up for your agents, and on yes does what `languid computer setup` does (see [Computers](#computers)); without a terminal to ask in, it prints that command instead.

Signing in to another account keeps the one before, so `languid account use` switches back without a browser. Each account remembers the agent it opens. A lapsed account is marked in `account list`, and `account use` offers to sign in to it again. `logout` alone ends the current account's sign-in; `logout <handle>` ends another's. An account can be named by its full handle, its DID, or the handle's first label (`bob` for `bob.example.com`). The computer's runner still belongs to the account that set it up (one runner per languid home; see [Computers](#computers)), so an agent of another account runs tools here only from a home of its own.

- Every call is scoped to the signed-in owner: agents, threads, runs and computers of other owners are reported as not found.
- Without open sign-in (`LANGUID_OPEN_SIGNIN=1`, on for languid.ai), sign-in is invite-only: the installation owner, owners who signed up with an invite (see [Inviting owners](#inviting-owners)), owners of existing agents, and DIDs in `allowedDids` in the service's `state.json`.
- Authorization servers must be able to fetch the service's client metadata, so the service's URL (`--url` / `LANGUID_URL`) has to be HTTPS on port 443. A loopback URL (`http://127.0.0.1:2590`) also works, for development. Anything else (a tailnet `http://` address) gets no sign-in, and the service says so at startup.
- The installation's own token (`LANGUID_SERVER_TOKEN`, or generated by `languid serve`) still works and acts as the installation owner. Clients on the service host use it without signing in.
- When the service's URL is public (HTTPS, so sign-in is on, and not loopback), that token is accepted only from the service's host and its tailnet (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`); everyone else signs in. It's decided by the connection's own address, not a header. A request that carries the proxy's client-address header (`LANGUID_CLIENT_IP_HEADER`) came through the proxy, so it never counts as local. If you put a proxy on the service's own host, set that header, or the proxy's traffic all looks local.
- On the dev stack, start the service with `LANGUID_PLC=http://127.0.0.1:2582` so it resolves DIDs in the private PLC.

### In a browser

The service's own URL serves a landing page at `/`, with a sign-in form. Signing in there goes through your PDS the same way, with no code to confirm, because the browser that starts the sign-in is the one that finishes it. Back on `/`, you see who you're signed in as, your agents, and the commands for a terminal: `languid login`, `languid computer setup` and `languid chat`. Sign out from the same page.

Each agent on that page links to its chat, `/agents/<name>`: its threads (most recently active first, the latest one open), and a box to talk in. A message starts a service-side run, the same as `languid run`, sent `via: web`; the page polls it and shows the reply as it streams, with each tool call and its result. Each call is labeled by its `call_intention`; the approval question shows it too, above the command itself, since it's the agent's own description. Before a `bash`, `edit` or `write` call, the run stops and asks in the page, and the call waits in the page and the Inbox until you allow or deny it, however long that takes. "Permissions" (shown once you have a computer) switches that to "Allow all", the same as `languid run --yes`: those calls run without asking, and the pill turns amber while it's set. It applies from the next message, never to a run already going, and is remembered in the browser, per agent. A question about a call on a named computer also offers "Always allow": it allows the call, and from then on that tool runs on that computer for that agent without asking, in later runs, in `languid run` without `--yes`, and for any other call in the same run already waiting on it. The rules are listed under "Permissions", where "Ask again" removes one. They're kept in the agent's space, one `ai.languid.computer.permissions` record per computer, and pi goes by the same rules. Removing a computer (`languid computer remove`) removes its rules too. While a run goes, a line above the message box says what it's doing (the running call's intention, or that it's writing) or that it's waiting for you. `stop` ends the run and denies anything waiting. "Model" lists the models this service can call, by provider, with their prices; picking one saves it to the agent's config record, the same as pi's `/model`, so pi and `languid run` use it too. "Works on" picks the computer the agent works on, the same as `--computer`: its computer tools run there unless it names another, starting in that computer's home directory. "Any computer" lets the service place each call; the choice is remembered in the browser, per agent. Reloading picks a run back up, including a pending question. Calls with no computer named run on any connected computer of yours.

- The browser's session is a cookie (`languid_session`: `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, 30 days). It opens the service's pages and the chat's own calls, never XRPC methods: those still need a bearer token.
- The chat's calls that change anything (send, approve, stop) must carry this service's `Origin` and a JSON body, which a form on another site can't send. The chat page is the only page that runs a script (`/chat.js`, no inline scripts, `script-src 'self'`), and the script puts everything from the service into the page as text, never HTML.
- The same invite list applies. Someone not on it sees a page with their DID to send to whoever runs the service.
- Without a sign-in-capable URL (see above), `/` still shows the landing page, saying why sign-in is off.
- Sign-in works only on the service's own origin. `www.<host>` redirects there; under any other name (the tailnet address, say) `/` links to the origin instead of showing the form.
- With a public URL, `languid serve` gives clients on its own computer a direct address (`http://127.0.0.1:<port>` when it listens everywhere) in `state.json`, since the installation token isn't accepted through the proxy. Invites print the service's public address for the join command.

Once signed in, `languid agent create <handle>` (the full handle, like `scout.languid.ai`) asks the service for an agent: an account for it on the service's PDS, and its space, which the service creates as you, on your PDS, under your DID (`at://<your DID>/space/ai.languid.space.agent/<name>`). Your PDS has to run atproto Spaces. A signed-in owner can have 5 agents (`LANGUID_MAX_AGENTS_PER_OWNER`); `LANGUID_FREE_HOSTED_AGENTS` (default 5) is how many of the ones whose accounts are on the service's PDS are free. The service keeps your OAuth session (in `oauth/sessions.json` beside its state) for this and gives it up when your last session signs out; if it has lapsed, creating an agent asks you to sign in again.

For any of this to work, authorization servers must be able to resolve the space type `ai.languid.space.agent`: `languid admin publish-lexicon` (on the service host) publishes its declaration from the installation owner's repo and prints the DNS record that points at it (`_lexicon.space.languid.ai`), or for the dev PDS, the `PDS_LEXICON_AUTHORITY_DID` line for `.dev/pds.env`. Without it a PDS refuses the sign-in ("Unable to retrieve space declarations"), and caches that refusal for five minutes.

Agent names are unique per service, not per owner (computer names are per owner: two owners can each have a `laptop`). A signed-in owner's public repo gets no `agent.link` record, since the grant doesn't cover it. Owners on other PDSes, Bluesky's included, sign in since the Spaces beta (2026-12-01; see [context/spaces-compat.md](context/spaces-compat.md)).

### Inviting owners

The installation owner invites people. Each invite is a one-time link to the service's `/signup` page, where the invitee picks a handle and a password. The service makes them an account on its own PDS (`<handle>.languid.ai` on the hosted one) and adds them to the owners who may sign in. Then they sign in like anyone else.

```sh
languid admin invite-owner --budget 10 --model openrouter/deepseek/deepseek-v4-flash   # prints the link; --days 7 by default, --uses 20 for a room
languid admin owners                      # who signed up, their agents, and what their model calls have cost
languid admin signups [hours]             # who signed up lately (default 48 h), each sign-up step they reached, problems logged (--json)
languid admin budget alice.languid.ai 20  # set an owner's credit in dollars; `unlimited` removes the limit
```

- The service keeps only a hash of each invite code. A link works once; if making the account fails (the handle is taken, the PDS is down), the link still works.
- The password goes from the sign-up form to the PDS and isn't kept by the service. The PDS has no email set up, so there's no reset by email; `com.atproto.admin.updateAccountPassword` on the PDS is the way back in.
- `--model` is the model the owner's new agents get when they don't name one.
- `admin prune` never deletes an invited owner's account.

#### Credit

Model calls on the service's own keys spend the owner's Languid credit, in US dollars (`budgetUsd` and `spentUsd` on the owner in the service's `state.json`; `budgetRefusal` and `meteredModels` in `src/owners.ts`). Every such call their agents make (chat turns, pi turns, `languid run`, routines, compaction summaries) is refused with `402 BudgetExhausted` once the credit is spent, and each call's charge is added when it ends: pi-ai's cost (the provider's billed cost when it reports one, as OpenRouter does, otherwise the catalog price) plus 5% (`MANAGED_MARKUP`).

- Credit pays only for the service's house models (`houseModels()`: `LANGUID_HOUSE_MODELS`, else `LANGUID_GUEST_MODEL`). A service that names neither, such as a dev stack or a self-hosted one, lets credit pay for any model on its keys. Otherwise any other model needs the owner's own key, plan or model server, connected at `/settings/models`; calls on those aren't charged.
- A model with no price can't be metered, so owners with a credit limit can't use one on the service's keys.
- The installation owner, and owners invited without `--budget`, have no limit. The CLI flags and the `state.json` fields still say "budget"; everything a person reads says credit.
- Owners buy credit on `/billing` (Stripe) and see what they spent on `/usage`. Product rules for credit are in [context/product.md](context/product.md#models-and-credit).

### Rate limits

The service limits requests with token buckets kept in memory (`src/limits.ts`). Over a limit, it answers 429 with `Retry-After`. The defaults are well above what languid's own clients do:

| what | keyed by | burst | per minute |
| --- | --- | --- | --- |
| starting a sign-in (CLI or browser) | client address | 10 | 2 |
| other sign-in steps (CLI poll, browser redirects, approval) | client address | 60 | 60 |
| computer registration (invite code) | client address | 10 | 2 |
| pages (landing, docs, chat), and chat calls without a session | client address | 60 | 120 |
| wrong tokens (bearer or runner); when used up, the address gets 429s for everything until it refills | client address | 30 | 6 |
| every XRPC call, and the chat's calls from a signed-in browser | owner DID | 300 | 600 |
| model calls and runs (they spend the service's model credentials) | owner DID | 60 | 60 |
| creating agents (each is a permanent account and DID) | owner DID | 10 | 2 |
| runner polls and results | runner | 300 | 600 |

Owners also get at most 8 model streams at once. Requests without a token don't count as wrong tokens, health checks and `/oauth/client-metadata.json` aren't limited, and IPv6 addresses are grouped by /64.

- Behind a proxy, every request comes from the proxy's address. Set `LANGUID_CLIENT_IP_HEADER` to the header the proxy puts the client's address in (`fly-client-ip` on Fly). Only set it behind such a proxy: otherwise clients choose their own address. It also marks requests as proxied for the installation token (see "Signing in").
- `LANGUID_RATE_LIMITS=off` turns the limits off.

## Computers

The service runs agents' computer tools (pi's `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) on runners on your own computers. `grep` and `find` need `rg` and `fd`; pi downloads them on first use if they aren't installed. A runner only dials out: it long-polls the service over HTTPS for tool calls and posts the results back. So a computer needs no open port, no public address and no VPN, only a route to the service.

```sh
# your own computer, where the service is configured (state.json has its URL and the owner token):
languid computer setup                            # registers this computer and starts its runner now and at login

# a computer that shouldn't hold the owner token: invite it from one that does
bun run languid computer invite --agent scout     # prints a one-time join command (15 min)

# on the new computer (with languid checked out and installed)
bun run languid computer join https://<service> <code> [--name laptop]
bun run languid computer run                      # later: start its runner again

bun run languid computer list                     # which runners are connected
languid computer attach laptop --agent scout,blip  # let existing agents use this computer
bun run languid computer remove laptop            # revoke it

# pick the computer an agent works on, per session or run
bun run pi scout --computer fly
bun run languid run scout --computer fly "check disk space"
```

`computer setup` starts the runner now and at login: a LaunchAgent (`ai.languid.runner`) on macOS, or a systemd user unit (`languid-runner.service`) on Linux. Both restart it after failures, except when its token was revoked. On macOS, run setup from a logged-in desktop session; logs are in `~/Library/Logs/languid/runner.log`. Stop it with `launchctl bootout gui/$(id -u)/ai.languid.runner`; run setup again to restart it. On systems without either service manager, keep `languid computer run` going yourself. Each languid home (`LANGUID_HOME`) holds one sign-in and one computer registration, and gets its own runner: the default home uses the names above, and any other home adds a suffix from its path (`ai.languid.runner.<id>`, `languid-runner-<id>.service`, `runner-<id>.log`), so two accounts can run tools on the same computer from two homes. The old `languid computer` commands remain supported as aliases; stored data and API field names are unchanged.

To grant an agent created later access to an already-registered computer, use `languid computer attach <name> --agent <agent[,agent…]>`. Both the computer and every named agent must belong to you. This is safe to repeat, preserves existing assignments, and doesn't change the runner token or require a restart. It grants access to run tools on that computer; it does not automatically attach future agents.

For other computers to reach a service, either run `languid serve --tailnet`, which listens only on this node's [Tailscale](https://tailscale.com) address so runners on your tailnet dial out to it, or give it a public HTTPS address (`--host 0.0.0.0 --url https://…` behind TLS). With a public address, owners sign in and the installation token works only from the host and its tailnet (see [Signing in](#signing-in)).

With `--computer <name>`, the agent's computer tools run on that computer unless the model names another, and its context says which computer it's on. An unknown name is rejected and the known ones are listed. Offline computers are marked `[offline]` in the agent's context, and calls to them fail at once.

The runner also indexes user-installed [Agent Skills](skills.md) from `~/.agents/skills/*/SKILL.md`. Agents see a bounded name, description, source computer and path index, then read guidance on demand with normal tool permissions. Discovery does not install software, change PATH or grant tools.

How runners are kept safe (joining, calls, background jobs, at most once) is in [design.md](design.md#how-runners-are-secured).


## Permissions

What an agent may do without asking is set on its settings page (`/agents/<name>/settings`) or from the terminal, and both change the same records:

```sh
languid permissions scout                                 # every rule, per computer, plus record writes and script rules
languid permissions tool scout laptop edit allow          # bash, edit, write: ask (default), allow or deny
languid permissions command scout laptop allow git status # a bash command, by its first words, that runs without asking
languid permissions command scout laptop deny rm -rf      # one it may never run, even under "Allow all"
languid permissions write scout app.bsky.feed.post --ask  # let scripts write a collection, asking you first
languid permissions policy scout rules.json               # replace the script rules (print them without a file; --default resets)
```

Anything no rule covers asks you first, in the web chat or on Discord. See `src/permissions.ts` for how commands are matched.

## Automated reviews

`languid routines add <agent> --at <ISO-time> [--every <seconds>] <prompt…>` creates a record-backed schedule. `languid routines jobs <agent> on` opts into reviews of completed background jobs. Each wakeup gets one bounded, tool-free model response in its own thread; pending work is recovered from records after restart. See [wakeups](routines.md) for commands, ATProto records, and limits.
