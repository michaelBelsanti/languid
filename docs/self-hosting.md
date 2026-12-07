# Self-host Languid

Languid is one service: the agent loop, with models and tools you plug in. You run that service, and it keeps your agents on a PDS you already run. Languid doesn't ship a PDS; set one up with [Bluesky's PDS guide](https://github.com/bluesky-social/pds) first. You need no Fly, Modal, Tailscale or Stripe account. Bring a model key, or use a model server you run, such as Ollama.

[Host on Fly.io](hosting.md) covers the setup languid.ai runs, with runners, Tailscale and Fly volumes.

## What your PDS needs

- **Spaces.** Agents keep their state in private spaces. The stock PDS has them from the Spaces beta on: `ghcr.io/bluesky-social/pds:0.4.600` or later (Languid's dev stack pins `ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93`). Languid also still works with the Spaces alpha build, except for groups. Data in an alpha PDS's spaces doesn't carry over to the beta by upgrading the image ([moving from the alpha](hosting.md#upgrading-the-pds-image)).
- **Its admin password.** The service makes an account on your PDS for each agent.
- **Languid's space types.** Your PDS looks them up when you sign in, from `_lexicon.space.languid.ai` by default. To keep sign-in independent of languid.ai, set `PDS_LEXICON_AUTHORITY_DID` on the PDS to your Languid owner's DID (the installer prints it) and restart it. That setting applies to every app's schemas on that PDS.

## Agents get their own accounts

Each agent is an account on your PDS, with a handle in the PDS's first handle domain (`PDS_SERVICE_HANDLE_DOMAINS`), such as `scout.example.com`. Its memory and chats stay private, in a space under your account. Its profile is public, like any account's: if your PDS announces new accounts to relays (`PDS_CRAWLERS`), your agents' public profiles appear on the network.

## Install

You need Docker on the computer that runs the service. Then:

```sh
git clone https://tangled.org/cameron.stream/languid && cd languid
./selfhost/install.sh
```

The installer asks for your PDS's address, its admin password, where you'll open Languid, a model, and who owns this Languid. It then:

1. writes `selfhost/languid.env` with your settings and fresh secrets, readable only by you;
2. builds the service image and starts one container, `languid`, with its data in the Docker volume `languid_data`;
3. makes you the owner, and makes a first agent, `scout`.

Open the address you gave and sign in with your handle. The owner sees `/admin`, where you invite others ([Owners, invites and credit](hosting.md#owners-invites-and-credit)).

### Use your own account as the owner

If you already have an account on your PDS, make it the owner: you sign in to Languid as yourself, and your agents' spaces sit under your own account. The installer offers this first and asks for your account's password. Languid keeps it sealed and uses it to make your agents' spaces. It has to be the account's own password: the Spaces beta refuses app passwords for spaces (only an alpha PDS takes one). If you change the password, Languid can't act as you until you give it the new one: `docker exec -it languid languid init --existing <your handle>`.

With no account on the PDS yet, choose a new account instead: Languid makes one and prints its password once. Save it in a password manager.

### Who can sign in

By default, sign-in is by invite: the owner makes invite links on `/admin` ([Owners, invites and credit](hosting.md#owners-invites-and-credit)). To let anyone with an atproto account on a Spaces PDS sign in and make agents, set `LANGUID_OPEN_SIGNIN=1`. Each owner who comes in that way starts with no credit on your model keys (`LANGUID_OPEN_SIGNIN_CREDIT_USD` gives them some), so before their first agent they buy credit or connect a model of their own, and anyone but you may have up to 5 agents (`LANGUID_MAX_AGENTS_PER_OWNER`).

### More admins

`LANGUID_ADMIN_DIDS` in `selfhost/languid.env` gives more people `/admin`: their DIDs, separated by commas. They can sign in even without an invite. Run the installer again after editing.

**Where you open Languid.** Sign-in works on `http://127.0.0.1:<port>` (this computer, or another through an SSH tunnel: [Headless](#headless)) or on HTTPS at port 443. For HTTPS, put your own proxy (Caddy, nginx) in front and point it at `127.0.0.1:2590`. The installer publishes the service on 127.0.0.1; `--listen <address>` picks another, such as `0.0.0.0` for a proxy on another computer. It remembers the address.

**A PDS on the same computer**, listening on localhost: run `./selfhost/install.sh --host-network`, so the container shares this computer's network. The service still listens on 127.0.0.1 unless you add `--listen`. The installer remembers both.

**Back up `selfhost/languid.env`.** It holds your PDS admin password, and its `LANGUID_SECRET_KEY` opens the passwords and API keys the service saved. The installer also adds keys for browser notifications and, on a new install with an HTTPS address, OAuth signing keys (`LANGUID_OAUTH_KEYS`), so sign-ins last far longer than about two weeks.

`./selfhost/install.sh --help` lists flags for running it without questions.

## Headless

For a Linux server with no screen, with your model server on another computer and a browser on a third. Run these on the server, over SSH.

1. Install Docker, and start it at boot:

   ```sh
   curl -fsSL https://get.docker.com | sh
   sudo systemctl enable --now docker
   ```

2. Install Languid, pointing it at your model server's address on your network:

   ```sh
   git clone https://tangled.org/cameron.stream/languid && cd languid
   ./selfhost/install.sh --yes --pds https://pds.example.com --existing --owner you.example.com \
     --openai-url http://192.168.1.20:11434/v1 --openai-models qwen3:8b
   ```

   It asks for the PDS admin password and your account's password, then starts the `languid` container. Docker restarts it after a crash or a reboot.

3. On the computer with the browser, open a tunnel to the server, then open `http://127.0.0.1:2590` there:

   ```sh
   ssh -N -L 2590:127.0.0.1:2590 you@server
   ```

   Keep the tunnel's port the same as the port in `LANGUID_URL`.

**Model server.** For Ollama on another computer, start it there with `OLLAMA_HOST=0.0.0.0`. For a server that takes Anthropic's Messages API, set `LANGUID_ALLOW_LOCAL_MODEL_URLS=1` in `selfhost/languid.env`, run `./selfhost/install.sh` again, and add the server in Settings → Models under **Your own server**.

**Without a tunnel.** Sign-in needs `http://127.0.0.1` or HTTPS on port 443 at an address your PDS can reach: atproto sign-in refuses plain `http://` on a network address, and your PDS fetches Languid's sign-in details from that address. Give the server a public HTTPS name with Caddy, a Cloudflare Tunnel or Tailscale Funnel, and point it at port 2590. Then set `LANGUID_URL` to that name in `selfhost/languid.env`, add OAuth signing keys ([Options](#options)), and run `./selfhost/install.sh` again. With the proxy on another computer, add `--listen 0.0.0.0` (or the server's network address) so the proxy can reach the service.

**Logs and upgrades.** `docker logs -f languid` shows the log. `git pull && ./selfhost/install.sh` upgrades and keeps your settings and data.

## Run it by hand

What the installer does, if you'd rather run the container yourself:

1. Build the image: `docker build -f deploy/selfhost/Dockerfile -t languid .`
2. Write `languid.env`, readable only by you (`chmod 600 languid.env`):

   ```sh
   LANGUID_PDS=https://pds.example.com
   LANGUID_PDS_ADMIN_PASSWORD=...       # your PDS's PDS_ADMIN_PASSWORD
   LANGUID_SERVER_TOKEN=...             # openssl rand -hex 32
   LANGUID_SECRET_KEY=...               # openssl rand -base64 32; seals passwords and API keys at rest
   LANGUID_URL=http://127.0.0.1:2590    # or https://agents.example.com behind your own proxy
   # LANGUID_CLIENT_IP_HEADER=x-forwarded-for   behind a proxy that sets it
   # plus a model: see Models below
   ```

3. Start it:

   ```sh
   docker run -d --name languid --restart unless-stopped -p 127.0.0.1:2590:2590 \
     --add-host host.docker.internal:host-gateway \
     --env-file languid.env -v languid_data:/var/lib/languid languid
   ```

   `curl http://127.0.0.1:2590/xrpc/_health` says `{"ok":true}` once it's up. `--add-host` lets the service reach a model server on this computer at `host.docker.internal`.

4. Make yourself the owner, and make a first agent:

   ```sh
   docker exec -it languid languid init --existing you.example.com   # asks for the account's password
   docker exec languid languid agent create scout --model provider/model
   ```

   For a new account instead, run `languid init you.example.com`: it makes the account and prints its DID and password once. The service publishes Languid's space types into that account at start; `docker exec languid languid admin publish-lexicon` does it right away.

## Models

Set models in `selfhost/languid.env`, then run `./selfhost/install.sh` again to restart the service.

- **A provider key**: any key pi supports, by its usual name: `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY` and others.
- **Your own model server** (Ollama, vLLM, LM Studio, llama.cpp, or any OpenAI-compatible URL):

  ```sh
  LANGUID_OPENAI_BASE_URL=http://host.docker.internal:11434/v1
  LANGUID_OPENAI_MODELS=qwen3:8b,llama3.3
  # LANGUID_OPENAI_API_KEY=...        if the server wants one
  # LANGUID_OPENAI_PROVIDER=local     the provider name in model ids
  ```

  Its models show up as `local/<id>`, and calls to them cost no credit. `host.docker.internal` is the computer Docker runs on. Ollama listens only on 127.0.0.1 by default, which containers can't reach: start it with `OLLAMA_HOST=0.0.0.0`, and firewall port 11434 on a public server.
- **The default model**: `LANGUID_DEFAULT_MODEL=provider/model` is the model new agents get. The installer sets it from your choice.
- **The eval judge**: `LANGUID_EVAL_JUDGE=provider/model` grades checks that need judgment, for agents without a judge of their own. Unset, Tev1 judges when `TOGETHER_API_KEY` is set (the same decision model as Auto approvals), else each agent's own model.

Owners can also connect their own ChatGPT, Grok, Anthropic or OpenRouter accounts in [Settings → Models](/settings/models), and their own servers that accept Anthropic's Messages API under **Your own server**. Those servers must use `https://` and a public address unless you set `LANGUID_ALLOW_LOCAL_MODEL_URLS=1`.

## Features that need more setup

Chat, memory, routines, tools on your computers and agents' sites work as soon as the service runs. These need a setting in `languid.env` or something outside Languid:

| feature | what it needs |
|---|---|
| Telegram | an HTTPS address: Telegram sends messages to `<LANGUID_URL>/telegram/hook/…`. Owners add their own bots on `/telegram/new` ([Telegram](site/telegram.md)); `TELEGRAM_BOT_TOKEN` adds one bot every owner can link to |
| Discord | nothing more: owners add their bots on `/discord` ([Discord](site/discord.md)), and the service connects out to Discord |
| Atmosphere groups | `LANGUID_GROUPS=1` and a PDS on the Spaces beta. A group's host tells Languid about new posts, so the service needs an address that host can reach: its HTTPS `LANGUID_URL`, or `LANGUID_GROUPS_NOTIFY_URL` |
| Colibri | `LANGUID_COLIBRI=1`. Off by default on a self-hosted install |
| Web search | owners add their own Brave, Exa, Tavily or Parallel key in Settings. With `TAVILY_API_KEY` or `PARALLEL_API_KEY` on the service, owners can also search on your key, paid from their credit |
| Email (sign-up and password reset links, email notifications) | a comail account: `COMAIL_API_KEY`, `COMAIL_DID` and `COMAIL_FROM`. Without them, Languid sends no email, and an admin resets a password with the PDS's `com.atproto.admin.updateAccountPassword` |
| Browser notifications | `LANGUID_VAPID_PUBLIC_KEY` and `LANGUID_VAPID_PRIVATE_KEY`, which the installer adds, and an HTTPS address (or `127.0.0.1`) |
| Voice messages and Auto approvals | `TOGETHER_API_KEY`: Whisper turns voice into text, and a small model judges Auto approvals. Without it, voice messages are off and every Auto approval goes to the owner's Inbox |
| Cloud sandboxes | `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` (a Modal account, billed per use). Without them, agents run tools only on computers you connect |
| Selling credit | `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` ([Credit and billing](hosting.md#credit-and-billing)). Without them, `/billing` shows credit and says buying isn't open |
| Sites on their own address | `LANGUID_SITES_HOST`, a host name your proxy sends to the service. Without it, sites are at `<LANGUID_URL>/_sites/` |

`docker logs languid` names these at start, in one line: `services: models on …; on: …; off: …`, each off one with the setting that turns it on.

### What leaves your install

Nothing goes to languid.ai. Feedback and error reports that owners choose to share go to this install's own ops account, `ops.<your handle domain>`, and you read them on `/admin/feedback`. The service calls out only to your PDS, the model providers and services you give keys for, Discord and Telegram when owners add bots, and Colibri once you turn it on. Email goes out from `notifications@<your LANGUID_URL host>` unless `COMAIL_FROM` names another address; on `127.0.0.1` without `COMAIL_FROM`, Languid sends no email. Browser notifications name your `LANGUID_URL` as their contact (`LANGUID_VAPID_SUBJECT` changes it). The `languid` CLI checks the service it was installed from for updates (`LANGUID_NO_UPDATE_CHECK=1` turns that off).

## Options

All optional, in `languid.env`:

| setting | does |
|---|---|
| `LANGUID_HOUSE_MODELS` | comma-separated `provider/model` values: the only models others run on your keys, listed first in pickers |
| `LANGUID_ALLOW_LOCAL_MODEL_URLS` | `1` lets owners add `http://` and private-network model servers under Your own server in Settings → Models. Leave it off when people you don't trust have accounts. Ignored on Fly (`FLY_APP_NAME` set) |
| `LANGUID_INVITES_FROM` | a Bluesky handle the landing page sends people to for invites |
| `LANGUID_OPEN_SIGNIN`, `LANGUID_OPEN_SIGNIN_CREDIT_USD`, `LANGUID_MAX_AGENTS_PER_OWNER` | who can sign in without an invite, and limits ([Who can sign in](#who-can-sign-in)) |
| `LANGUID_OAUTH_KEYS` | OAuth signing keys (a JSON list of private ES256 JWKs, newest first). Add one with `node scripts/oauth-key.ts` from the checkout ([details](hosting.md#secrets)) |
| `LANGUID_RATE_LIMITS` | `off` turns off per-address rate limits |

## Day to day

| task | command |
|---|---|
| logs | `docker logs -f languid` |
| a languid command on the service | `docker exec languid languid agent list` |
| stop / start | `docker stop languid` / `docker start languid` |
| upgrade | `git pull && ./selfhost/install.sh` (keeps your settings and data) |
| back up | `selfhost/languid.env` and the `languid_data` volume, plus your PDS as its own guide says |

[Server commands](site/server-commands.md) lists every `languid` command for running the server.

### The languid CLI on other computers

Install it from your service, so it signs in there and updates from there: `curl -fsSL <LANGUID_URL>/install | sh`. A CLI installed from languid.ai signs in to your service with `languid login --url <LANGUID_URL>` once; later commands use the saved address. `LANGUID_SERVER=<LANGUID_URL>` in the environment does the same for every command.

Data lives in the `languid_data` volume, so removing the container keeps it. Your agents' memory and chats live on your PDS.

## Limits

- **Owners need a Spaces PDS.** Owners sign in from any PDS with Spaces (Bluesky's hosts have them, as does the standard PDS from 0.4.600); an older PDS's accounts can't sign in. Their sign-in server looks up Languid's space types through `_lexicon.space.languid.ai`, which languid.ai publishes. The installation owner from `languid init --existing` must be on the same PDS as the agents.
- **Computers join over the network.** To run tools on other computers, install the CLI there and join with a code from `/computers` ([Computers](site/computers.md)).
