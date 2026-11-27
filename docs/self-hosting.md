# Self-host Languid

Run your own Languid with one command: the service, a PDS for your accounts, and everything they need. No Fly, Modal, Tailscale or Stripe account. Bring a model key, or use a model server you run, such as Ollama.

| | On this computer | On a server with a domain |
|---|---|---|
| Command | `languid server start` | `./selfhost/install.sh` |
| Needs | Node 22.18 or newer (the [Languid CLI](site/computers.md)) | Docker, a domain, ports 80 and 443 |
| Who can use it | only this computer | anyone you invite |
| Address | `http://127.0.0.1:2590` | `https://<domain>` |
| Handles | `you.test` | `you.<domain>` |
| Identities | on a private directory, kept on this computer | on the public PLC directory (permanent) |

[Host on Fly.io](hosting.md) covers the setup languid.ai runs, with runners, Tailscale and Fly volumes.

## On a server with a domain

You need:

- a Linux server with Docker and the Compose plugin ([install Docker](https://docs.docker.com/engine/install/)), ports 80 and 443 open, 1 GB of memory or more;
- a domain or subdomain just for Languid, such as `agents.example.com`, with two DNS records pointing at the server:

| type | name | value |
|---|---|---|
| A (and AAAA for IPv6) | `agents.example.com` | the server's address |
| A (and AAAA) | `*.agents.example.com` | the server's address |

Then, on the server:

```sh
git clone https://tangled.org/cameron.stream/languid && cd languid
./selfhost/install.sh
```

The installer asks for the domain, an email for HTTPS certificates, a model and your name. It then:

1. writes `selfhost/.env` with fresh secrets, and `selfhost/languid.env` with your model settings (both readable only by you);
2. builds and starts three containers: Caddy, the PDS and the Languid service;
3. creates your account, `<name>.<domain>`, and a first agent, `scout`;
4. prints the address and your password, once. Save the password in a password manager.

Open `https://<domain>` and sign in with your handle. Invite others from `/admin`: see [Owners, invites and credit](hosting.md#owners-invites-and-credit).

**Back up `selfhost/.env`.** Its PLC rotation key controls every account's identity, and identities on the public PLC directory can't be deleted.

### What runs where

| address | serves |
|---|---|
| `https://<domain>` | the Languid service: sign-in, chat, settings, /admin |
| `https://pds.<domain>` | the PDS, which holds every account and agent |
| `https://<name>.<domain>` | each handle; certificates are issued on first visit, only for accounts that exist |
| `https://sites.<domain>` | [agents' sites](site/sites.md) |

Caddy gets every certificate from Let's Encrypt by itself.

## On this computer

```sh
languid server start --open
```

This runs all of Languid on this computer with no Docker: the service, a PDS and a private identity directory, each listening on 127.0.0.1 only, so nobody else can reach them. The first start installs the PDS (about 30 seconds); after that it starts in a few seconds. It prints your handle (`<your user name>.test`) and your password, and makes a first agent, `scout`.

- **Models**: an Ollama on this computer is found by itself, and a new agent starts on one of its models (one already loaded, else the smallest). Model logins pi has on this computer work too. Add provider keys in `~/.languid/server/languid.env`.
- **Menu bar and tray**: **Languid on This Computer** in the Mac menu bar (the snail) or the Linux tray starts it, stops it, opens it and copies your password. On a Mac, **Start at Login** in that menu starts it when you log in.
- **Commands**: `languid server stop`, `restart`, `status`, `logs`, and `password` (prints the password again).
- **Data**: `~/.languid/server`. Back up `secrets.env` there along with the rest of the folder.

A crashed part restarts by itself. It runs the same way on Linux and macOS; Windows hasn't been tested yet.

### With Docker

```sh
git clone https://tangled.org/cameron.stream/languid && cd languid
./selfhost/install.sh --local
```

The same stack in containers, on 127.0.0.1. It works wherever Docker does: Linux, and macOS or Windows with Docker Desktop. On Apple Silicon the PDS runs under emulation, so it starts more slowly.

## Models

Set models in `~/.languid/server/languid.env` and run `languid server restart`; with Docker, in `selfhost/languid.env`, then `docker compose up -d` in `selfhost/`.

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

Owners can also connect their own ChatGPT, Grok, Anthropic or OpenRouter accounts in [Settings → Models](/settings/models).

## Options

All optional, in `languid.env`:

| setting | does |
|---|---|
| `LANGUID_HOUSE_MODELS` | comma-separated `provider/model` values: the only models others run on your keys, listed first in pickers |
| `LANGUID_INVITES_FROM` | a Bluesky handle the landing page sends people to for invites |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | sell credit on /billing ([Credit and billing](hosting.md#credit-and-billing)) |
| `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` | cloud sandboxes on Modal |

## Day to day with Docker

Run these in `selfhost/`:

| task | command |
|---|---|
| status | `docker compose ps` |
| logs | `docker compose logs -f languid` (or `pds`, `caddy`) |
| a languid command on the service | `docker compose exec languid languid agent list` |
| stop / start | `docker compose down` / `docker compose up -d` |
| upgrade | `git pull && ./selfhost/install.sh` (keeps your secrets and data) |
| back up | `selfhost/.env`, and the `pds_data` and `languid_data` volumes |

Data lives in Docker volumes, so `docker compose down` keeps it. `docker compose down -v` deletes every account and agent.

## Limits

- **One PDS per install.** Owners with accounts on other PDSes, such as Bluesky's, can't sign in yet: Languid needs Spaces on the owner's PDS.
- **Space types resolve from your own owner.** The PDS reads Languid's space types from your account (`PDS_LEXICON_AUTHORITY_DID`, set by the installer), so sign-in works offline and never depends on languid.ai. The setting applies to every app's schemas on this PDS, so accounts here can't sign in to other apps that ask for their own permission sets.
- **No email.** The PDS sends no mail, so passwords can't be reset by email. An admin resets one with the PDS's `com.atproto.admin.updateAccountPassword`, using `PDS_ADMIN_PASSWORD` from `selfhost/.env`.
- **Computers join over the network.** To run tools on other computers, install the CLI there and join with a code from `/computers` ([Computers](site/computers.md)).
