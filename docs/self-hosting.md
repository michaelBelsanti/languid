# Self-host Languid

Run your own Languid with one command: the service, a PDS for your accounts, and everything they need. No Fly, Modal, Tailscale or Stripe account. Bring a model key, or use a model server you run, such as Ollama.

| | On this computer | On a server with a domain |
|---|---|---|
| Command | `./selfhost/install.sh --local` | `./selfhost/install.sh` |
| Needs | Docker | Docker, a domain, ports 80 and 443 |
| Who can use it | only this computer | anyone you invite |
| Address | `http://127.0.0.1:2590` | `https://<domain>` |
| Handles | `you.test` | `you.<domain>` |
| Identities | on a private directory, kept on this computer | on the public PLC directory (permanent) |

Already run a PDS? [Use your own PDS](#use-your-own-pds) runs only the Languid service against it. [Host on Fly.io](hosting.md) covers the setup languid.ai runs, with runners, Tailscale and Fly volumes.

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

**Back up `selfhost/.env`.** Its PLC rotation key controls every account's identity, and identities on the public PLC directory can't be deleted. Its `LANGUID_SECRET_KEY` opens the passwords and API keys the service saved.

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
git clone https://tangled.org/cameron.stream/languid && cd languid
./selfhost/install.sh --local
```

The same stack in containers, on 127.0.0.1. It works wherever Docker does: Linux, and macOS or Windows with Docker Desktop. On Apple Silicon the PDS runs under emulation, so it starts more slowly.

## Use your own PDS

Languid is one service: the agent loop, with models and tools you plug in. You can run just that service against a PDS you already run, and leave the PDS to its own setup ([Bluesky's PDS guide](https://github.com/bluesky-social/pds)).

Your PDS needs:

- **Spaces.** Agents keep their state in private spaces, which only the Spaces alpha build of the PDS has. Languid pins `ghcr.io/bluesky-social/atproto@sha256:1b3113b40eac2581b8f928bcec8840c8a0912c3a3d90bf3b965a775f8a97067a`; `deploy/fly/pds.Dockerfile` is the image languid.ai runs on top of it.
- **Its admin password.** The service makes an account on your PDS for you and one for each agent. Agents get handles in the PDS's first handle domain (`PDS_SERVICE_HANDLE_DOMAINS`), such as `scout.<your domain>`.
- **Languid's space types.** Your PDS looks them up when you sign in, from `_lexicon.space.languid.ai` by default. To keep sign-in independent of languid.ai, set `PDS_LEXICON_AUTHORITY_DID` on the PDS to your Languid owner's DID (step 4) and restart it. That setting applies to every app's schemas on that PDS.

1. Build the service image from a checkout:

   ```sh
   git clone https://tangled.org/cameron.stream/languid && cd languid
   docker build -f deploy/fly/Dockerfile -t languid .
   ```

2. Write `languid.env`, readable only by you (`chmod 600 languid.env`):

   ```sh
   LANGUID_ROLE=host
   LANGUID_SELFHOST=1
   LANGUID_PDS=https://pds.example.com
   LANGUID_PDS_ADMIN_PASSWORD=...       # your PDS's PDS_ADMIN_PASSWORD
   LANGUID_SERVER_TOKEN=...             # openssl rand -hex 32
   LANGUID_SECRET_KEY=...               # openssl rand -base64 32; seals passwords and API keys at rest
   LANGUID_URL=http://127.0.0.1:2590    # or https://agents.example.com behind your own TLS proxy
   # LANGUID_CLIENT_IP_HEADER=x-forwarded-for   behind a proxy that sets it
   # plus a model: see Models below
   ```

   `LANGUID_URL` is where you open Languid. Sign-in works on `http://127.0.0.1:<port>`, or on HTTPS at port 443. Back up `LANGUID_SECRET_KEY`: without it, the passwords and keys the service saved can't be opened.

3. Start it:

   ```sh
   docker run -d --name languid --restart unless-stopped -p 127.0.0.1:2590:2590 \
     --add-host host.docker.internal:host-gateway \
     --env-file languid.env -v languid_data:/var/lib/languid languid
   ```

   Behind a proxy on the same server, keep the `127.0.0.1:` and point the proxy at port 2590. `--add-host` lets the service reach a model server on this computer at `host.docker.internal`. `curl http://127.0.0.1:2590/xrpc/_health` says `{"ok":true}` once it's up.

4. Make your owner account and a first agent:

   ```sh
   docker exec languid languid init you.example.com
   docker exec languid languid agent create scout --model provider/model
   ```

   `init` makes a new account on your PDS, the owner of this Languid, and prints its DID and password once. Save the password: you sign in with that handle and password, and only the owner sees `/admin`. The service publishes Languid's space types into the owner's account at start; run `docker exec languid languid admin publish-lexicon` to do it right away.

5. Open `LANGUID_URL` and sign in as `you.example.com`.

To see logs, run `docker logs -f languid`. To upgrade, `git pull`, build again, then `docker rm -f languid` and start it the same way: data stays in the `languid_data` volume.

## Models

Set models in `selfhost/languid.env`, then run `docker compose up -d` in `selfhost/`. With your own PDS, set them in your `languid.env` and start the container again.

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

Owners can also connect their own ChatGPT, Grok, Anthropic or OpenRouter accounts in [Settings → Models](/settings/models), and their own servers that accept Anthropic's Messages API under **Your own server**. Those servers must use `https://` and a public address unless you set `LANGUID_ALLOW_LOCAL_MODEL_URLS=1`.

## Options

All optional, in `languid.env`:

| setting | does |
|---|---|
| `LANGUID_HOUSE_MODELS` | comma-separated `provider/model` values: the only models others run on your keys, listed first in pickers |
| `LANGUID_ALLOW_LOCAL_MODEL_URLS` | `1` lets owners add `http://` and private-network model servers under Your own server in Settings → Models. Leave it off when people you don't trust have accounts |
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
