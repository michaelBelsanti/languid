# Host Languid on Fly.io

To run only the service with Docker against a PDS you already run, see [Self-host](self-hosting.md). A hosted setup keeps agents running while your own computers are off. This guide sets one up on [Fly.io](https://fly.io) with three apps, all built from the repo root with configs in `deploy/fly/`. The configs are the ones [languid.ai](https://languid.ai) runs; change the app names, domains and region to your own. (The build context is filtered by `/.dockerignore`, an allowlist.)

| config | role | public? |
|---|---|---|
| `pds.toml` + `pds-beta.Dockerfile` | the Spaces beta PDS: owner and agent accounts and their spaces | yes, HTTPS |
| `host.toml` | the languid service: runs agents, owns their records | optional: tailnet only, or public with sign-in |
| `runner.toml` | a computer that runs tools (pi's `bash`, `read`, `edit`, …) for the service | no: it dials out to the service |

`host.toml` and `runner.toml` share one image (`deploy/fly/Dockerfile`). `deploy/fly/languid.sh` joins the tailnet (`TS_AUTHKEY`), then runs the role set by `LANGUID_ROLE`. It keeps `tailscaled` running (a loop starts it again if it exits) and joins with `--accept-dns=false`, so DNS stays Fly's own: when Tailscale's resolver handled it, a `tailscaled` that died took every outbound call with it (2026-12-15). The host role then drops root: the service runs as the image's `node` user, which is given `LANGUID_HOME` on the volume the first time (Fly mounts it owned by root), and `languid` in `fly ssh console` runs as `node` too. `fly secrets set LANGUID_RUN_AS_ROOT=1` goes back to root without a rebuild.

```
 owners (pi, languid, browser) ──HTTPS or tailnet──▶ service ◀──long poll── runners (Fly, owners' computers)
                                                        │  HTTPS
                                                        ▼
                                                       PDS ──▶ plc.directory
                                                        │
                                                 model provider
```

## Secrets

Never in the repo, never in records. One source holds every value: a Bitwarden Secrets Manager project, which every machine you deploy from reads with its own access token, so nothing is copied between machines. Without it, the file `~/.config/languid/hosted.env` (mode 0600, `KEY=value` lines) on one machine is the source. `just secrets <pds|host|runner> <app>` stages the keys each app needs on Fly, so every value is entered once. Fly secrets are per-app and can't be read back, so apps can't share them directly.

| secret | app | what |
|---|---|---|
| `PDS_JWT_SECRET`, `PDS_ADMIN_PASSWORD`, `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX` | PDS | generate them yourself (see Bluesky's PDS docs) |
| `LANGUID_SECRET_KEY` | service | seals passwords, tokens and owners' API keys at rest (32 bytes, base64: `openssl rand -base64 32`); without it, Settings won't store API keys. Losing it makes the sealed values unreadable |
| `LANGUID_PDS_ADMIN_PASSWORD` (= `PDS_ADMIN_PASSWORD`), `LANGUID_SERVER_TOKEN` | service | the service creates accounts with the PDS admin password; the server token is the installation's own token (random, 32 bytes or more) |
| `PDS_RATE_LIMIT_BYPASS_KEY`, and the service's copy `LANGUID_PDS_RATE_LIMIT_BYPASS_KEY` | PDS, service | with `PDS_RATE_LIMITS_ENABLED=true` on the PDS, the service sends this key on its own calls there so the per-IP limits don't stop it (random, 32 bytes) |
| `TS_AUTHKEY` | service, runners | a Tailscale OAuth client secret (below) |
| `*_API_KEY` (`OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `RADIUS_API_KEY`, …) | service | model provider keys |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | service | optional: selling credit and plans on `/billing` (see [Credit and billing](#credit-and-billing)) |
| `STRIPE_WEBHOOK_SECRET_TEST` | service | optional: signing secret of a Stripe sandbox endpoint at the same URL; its events are acknowledged and ignored |
| `MODAL_TOKEN_ID`, `MODAL_TOKEN_SECRET` | service | optional: cloud sandboxes on Modal |
| `LANGUID_OAUTH_KEYS` | service | optional: Languid's OAuth signing keys (JSON list of private ES256 JWKs, newest first). With them the service is a confidential OAuth client, and sign-ins last far longer than about two weeks. Add one with `node scripts/oauth-key.ts` ([context/architecture.md](context/architecture.md#self-agents-an-account-run-as-its-own-agent)) |
| `LANGUID_STEP_SECRET`, `LANGUID_REMOTE_STEPS` | service | optional: routine and schedule steps on Modal workers ([work.md](work.md#remote-steps)); `just secrets modal` copies the secret to the Modal secret `languid-steps`, and `LANGUID_REMOTE_STEPS=modal` turns it on |
| `LANGUID_SERVICE_URL`, `LANGUID_JOIN_CODE` | runners | set by hand per runner (see [Runners on Fly](#6-runners-on-fly)); a plain code works once, a reusable one (`--uses`) for many runners |

To add or change a key without it passing through anyone else: `just secrets set OPENROUTER_API_KEY` (it asks for the value without echoing it, or reads it from a pipe).

### Bitwarden

Bitwarden Secrets Manager's free plan is enough: one project, and one machine account per computer, so a lost computer's token can be revoked alone.

1. In the Bitwarden web app, switch to **Secrets Manager** (an organization, the free one is fine). Make a project, say `languid`, and copy its id.
2. Make a machine account for each computer (say `clipper`, `cumulus`), give it **Can read, write** on the project, and make an access token for it.
3. On each computer, from the repo:

   ```sh
   just secrets setup     # installs bws (pinned version, checksum checked), asks for the project id and this computer's token
   ```

   macOS keeps the token in the Keychain (`languid-bws`); Linux uses the keyring through `secret-tool` when there is one, else `~/.config/languid/bws.env` (0600). The project id goes in `bws.env`.
4. Once, on the computer that has the old copies:

   ```sh
   just secrets import                            # hosted.env and inkling-modal.key into the project; rerun any time, it only changes what differs
   just secrets import --from-fly languid-nimbus  # keys that only Fly had, read from the running machine
   just secrets import --from-fly languid-pds
   just secrets check                             # key names in Bitwarden, hosted.env and Fly side by side
   ```

   Then delete `hosted.env` and `inkling-modal.key`, so no stale copy is left behind.

| command | does |
|---|---|
| `just secrets host languid-nimbus [--dry-run]` | stage the host's keys on Fly (also `pds`, `runner`); they take effect on the next deploy |
| `just secrets modal [--dry-run]` | set the Modal secret `inkling-api-key` from `INKLING_API_KEY` |
| `just secrets set KEY`, `unset KEY …` | change the source |
| `just secrets run -- <cmd>` | run a command with every secret in its environment |
| `just secrets get KEY` | one value on stdout, for scripts |
| `just secrets names` | which source is in use, and its key names |

Every command says when it fell back to `hosted.env`. If Bitwarden is configured but unreachable, it stops rather than using a file that may be stale. `LANGUID_SECRETS_SOURCE=hosted.env` forces the file. `NIMBUS_*` on `languid-nimbus` are unused leftovers and aren't imported.

The PLC rotation key can rewrite every account's DID document. Keep a copy somewhere safe, such as a password manager: Fly secrets can't be read back.

## Setting it up

### 1. Tailscale

The configs put the service and runners on a tailnet: the installation token is accepted there, and runners can reach a service that has no public address. They join as tagged nodes using one OAuth client secret as `TS_AUTHKEY`, which doesn't expire, and keep their Tailscale state on a volume, so they log in once.

1. Tailnet policy file: add a tag (the configs use `tag:nimbus`) with `"tagOwners": { "tag:nimbus": ["autogroup:admin"] }`. If the policy restricts traffic beyond the default allow-all, allow your devices and the tag to reach the tag on tcp 2590 (the service). Runners need no inbound port.
2. Admin console → Settings → OAuth clients → Generate: scope **Auth Keys** (write), with that tag.
3. Add the `tskey-client-…` secret to `hosted.env` as `TS_AUTHKEY`.

Without `TS_AUTHKEY`, the service listens on all interfaces at `LANGUID_URL`, for setups that put it behind TLS themselves. A plain auth key (`tskey-auth-…`) also works if you clear `TS_TAGS` in the toml.

### 2. PDS

The PDS uses the real PLC directory (`plc.directory`), so DIDs are public and permanent. Handles are `<name>.<your domain>`. It's invite-only with crawlers off, so nothing is announced to relays. Fly takes daily volume snapshots and keeps five. `pds-beta.Dockerfile` runs the pinned Spaces beta PDS image.

```sh
fly apps create <pds-app>
fly volumes create pds_data -a <pds-app> -r <region> -s 1
deploy/secrets.sh pds <pds-app>
fly deploy . -a <pds-app> --config deploy/fly/pds.toml --ha=false
fly certs add pds.<domain> -a <pds-app>
fly certs add '*.<domain>' -a <pds-app>     # handles
```

Set `PDS_HOSTNAME` and `PDS_SERVICE_HANDLE_DOMAINS` in `pds.toml` to your domain first. Then add the DNS records below and wait for both certificates before creating accounts: DIDs on plc.directory can't be deleted.

If a deploy fails with "insufficient resources … existing volume", the volume's host is full: create a new empty volume with the same name and destroy the old one (only while it's empty).

### 3. Service

```sh
fly apps create <service-app>
fly volumes create nimbus_data -a <service-app> -r <region> -s 5
deploy/secrets.sh host <service-app>
fly deploy . -a <service-app> --config deploy/fly/host.toml

# the installation owner, and a first agent
fly ssh console -a <service-app> -C "languid init you.<domain>"
fly ssh console -a <service-app> -C "languid admin publish-lexicon"
fly ssh console -a <service-app> -C "languid agent create scout --model openrouter/deepseek/deepseek-v4-flash"
```

`publish-lexicon` publishes the agent space type from the owner's repo and prints the TXT record to add (`_lexicon.space.languid.ai` for languid's NSIDs). Without it, every OAuth sign-in is refused. After that, the service republishes it itself whenever it starts with a changed collection list, so a deploy that adds or renames a collection needs no step of its own. `publish-lexicon` needs the owner's password, so it runs on the service's host, not from a client signed in with `languid login`. `publish-lexicon eval`, `publish-lexicon conversation` and `publish-lexicon tool` publish those lexicon groups the same way (`_lexicon.eval.languid.ai`, `_lexicon.conversation.languid.ai`, `_lexicon.tool.languid.ai`); the service doesn't publish those itself.

**Models.** The service calls models with its own keys: any provider pi-ai supports, from the `*_API_KEY` secrets. `languid models` lists what's available. Subscription logins work only where pi's `auth.json` is, so not on the host.

### 4. A public address and sign-in

Optional: without it, the service is reachable only over the tailnet with the installation token. With it, owners sign in with their atproto accounts and you can invite people.

1. In `host.toml`, set `LANGUID_URL=https://<host>` and keep the `[http_service]` section. atproto authorization servers fetch `https://<host>/oauth/client-metadata.json`, so it must be HTTPS on port 443. With an `https://` URL, `languid.sh` starts the service on every interface (tailnet included) so Fly's proxy can reach it.
2. Set `LANGUID_CLIENT_IP_HEADER=fly-client-ip`, so rate limits see each client's address rather than the proxy's, and requests through the proxy are never taken as local.

To choose which models run on your keys, set `LANGUID_HOUSE_MODELS` to comma-separated `provider/model` values, in order. The pickers show them first, under **Picked by Languid**, and they become the only models anyone runs on your keys and credit, you included. Every other model needs the owner's own connection (ChatGPT, Grok, Anthropic or OpenRouter). `LANGUID_GUEST_MODEL` sets the model new agents get (`languid/inkling-2-small` on languid.ai; its old id `together/thinkingmachines/Inkling-2-Small` still works), and stands in for `LANGUID_HOUSE_MODELS` when that's unset. With neither set, your keys run any model.
3. `fly certs add <host> -a <service-app>` and point DNS at the service's addresses (`fly ips list`).
4. Invite owners: see [Owners, invites and credit](#owners-invites-and-credit).
5. Optional, for [agents' sites](site/sites.md): set `LANGUID_SITES_HOST=sites.<domain>`, run `fly certs add sites.<domain> -a <service-app>`, and add the `sites` record below. Use a name of its own, never the service's host: sites run other people's HTML and scripts. Without it, sites are served only by a service on loopback, at `/_sites/`.

The installation token then works only from the service's host and the tailnet, so `fly ssh console … languid …` and tailnet clients keep working. `https://<host>/` is the landing page, so the host can be the site's own name; reserved names (`www`, `pds`, `api`, …) can't be taken as handles.

### 5. Clients

```sh
curl -fsSL https://<host>/install | sh   # installs the CLI and signs in to this service
languid login --url https://<host>   # with a public address; the browser asks which account
languid chat scout.<host>                          # an agent, by its handle
languid computer setup                             # let agents run tools on this computer
```

Without a public address, a client on the tailnet uses the installation token instead: `~/.languid/state.json` with `{"pds": "https://pds.<domain>", "agents": {}, "runners": {}, "server": {"url": "http://<service node>.<tailnet>.ts.net:2590", "token": "<LANGUID_SERVER_TOKEN>"}}`.

### 6. Runners on Fly

```sh
languid computer invite --agent scout --ttl 60   # prints a join code
fly apps create <runner-app>
fly volumes create runner_data -a <runner-app> -r <region> -s 1
deploy/secrets.sh runner <runner-app>
fly secrets set -a <runner-app> --stage LANGUID_SERVICE_URL=<service URL> LANGUID_JOIN_CODE=<code>
fly deploy . -a <runner-app> --config deploy/fly/runner.toml
```

The runner joins once: its registration and tailnet node live on its volume, so restarts and redeploys need no new invite. To re-join (after `computer remove`, say), delete `/data/nimbus/state.json` on it and set a new code. In a container the runner stays in the foreground (`--foreground`).

### 7. A fleet of runners

One reusable code joins many computers: `languid computer invite --uses <n|unlimited> --ttl 30d --label env=prod` (or **A reusable code for many computers** on `/computers`). Each server then runs:

```sh
curl -fsSL https://<host>/install | sh -s -- --join <code>   # or LANGUID_JOIN_CODE=<code>
```

- The service keeps only the code's hash, counts its uses down, and drops it when they run out or it expires. `languid computer tokens` lists open codes; `languid computer tokens revoke <id>` (or **Revoke** on `/computers`) stops one at once.
- A runner joining with a reusable code never replaces another: a taken name gets `-2`, `-3`… A single-use code still rejoins under a taken name and cuts the old runner off.
- The code's labels go on every runner that joins with it, on `/computers` and in each agent's `<computers>` context.
- Registration is rate-limited per address, and a wrong code counts as a failed sign-in. Codes never appear in logs.
- As root on systemd, the install goes to `/opt/languid/app` and `/usr/local/bin`, and the join installs a system unit (`languid-runner.service`) running as a `languid` system user with its token in `/var/lib/languid/.languid`. As another user without a login session, it turns on lingering for a user unit; `languid computer service` installs the unit later for a computer that joined in a terminal.

## Owners, invites and credit

languid.ai has open sign-up (`LANGUID_OPEN_SIGNIN = "1"` in `deploy/fly/host.toml`): anyone can sign in with an atproto account or create one, and starts with no credit until they buy some or connect a model. An invite is a link to the service's `/signup` page, where the invitee picks a handle and a password. The service makes their account on its own PDS and lets them sign in.

Make invites on `/admin`, signed in as the installation owner, or from the service's host:

```sh
languid admin invite-owner --budget 10 --uses 1 --days 7   # prints the link
languid admin owners                                        # who signed up, their agents, and what they've spent
languid admin signups [hours]                               # who signed up lately (default 48 h), each sign-up step they reached, problems logged (--json)
languid admin budget alice.<domain> 20                      # set someone's credit; unlimited removes the cap
```

- `--budget` is the credit, in US dollars, that the invite gives each person. Leave it out for unlimited use of your keys.
- `--uses` is how many people one link signs up. For a room, make one link with `--uses 30`; `/admin` also shows its QR code, sized to project.
- `--days` is how long the link works, 7 by default. `--model provider/id` picks the model their new agents start on.
- The service keeps only a hash of each code. If making the account fails (a taken handle, a PDS outage), the link still works.
- Password reset by email (`/forgot-password`) needs comail (`COMAIL_API_KEY`, `COMAIL_DID`, `COMAIL_FROM`). Without it, `com.atproto.admin.updateAccountPassword` on the PDS is the way back in.

`/admin` lists every owner with what they've spent and their credit, and can add credit, set it, make it unlimited, and give or take back a cloud sandbox (its volume included). It also shows the sign-up funnel.

### Credit and billing

Each model call on your keys costs the provider's price plus 5%, and the service adds that to the owner's spend when the call ends. An owner whose credit is used up gets `402` on calls to your keys until they have more. Calls on their own connections never count.

To let owners buy credit on `/billing`, set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, and point a Stripe webhook at `https://<host>/stripe/webhook` with these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`, and `customer.subscription.created`, `.updated` and `.deleted`. Credit comes in packs of $10, $25 and $50, or any amount from $10 to $500. `STRIPE_TAX=on` adds Stripe Tax, once you've set it up in Stripe. Without the Stripe keys, `/billing` shows credit and says buying isn't open yet. [payments.md](payments.md) has the full setup.

With `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` set too, `/billing` sells a cloud sandbox ($10 a month, 100 hours, with a 10 GB volume).

## What has to stay running

- **The service has to stay on.** Running turns, runner connections, the wakeup clock and the Discord bots all live in its one process. If it stops, runs end, and every computer and bot looks offline. It runs on one machine, because its queues and write locks are in memory and `state.json` is on one disk.
- **The PDS is on, and could idle.** All of its state is on disk, so stopping it would lose nothing. In practice it would rarely sleep: the service writes to it on every step, and other atproto services look the agents' accounts up through it.
- **Runners are up to their owners.** A runner works only while it's running. It connects out, so nothing can wake it: a stopped runner shows as offline, and calls for it fail. Cloud sandboxes are the exception: the service starts one on Modal when a call needs it.
- **Model providers bill per call**, with nothing to keep running.

## DNS

For a domain whose apex is the service and whose subdomains are handles, as languid.ai's is:

| type | host | value |
|---|---|---|
| A / AAAA | `pds` | the PDS app's addresses |
| A / AAAA | `*` | the PDS app's addresses (for `name.<domain>` handles) |
| CNAME | `_acme-challenge` | from `fly certs setup '*.<domain>' -a <pds-app>` (wildcard certificate) |
| A / AAAA | `@` | the service app's addresses |
| CNAME | `www` | `<service-app>.fly.dev.` (the service redirects it to the apex) |
| CNAME | `sites` | `<service-app>.fly.dev.` (agents' sites, with `LANGUID_SITES_HOST`) |
| TXT | `_lexicon.space` | `did=<owner DID>`, from `publish-lexicon` |
| TXT | `_lexicon.eval`, `_lexicon.conversation`, `_lexicon.tool` | `did=<owner DID>`, optional: for other apps to resolve those lexicons |

Explicit records win over the `*` wildcard, so every other name under the domain goes to the PDS. Check certificates with `fly certs check <name> -a <app>`.

## Upgrading the PDS image

**Not from the Spaces alpha to the beta.** The beta can't run on alpha data: it starts, but never creates its own spaces tables, and space data has to be exported and re-imported ([context/spaces-compat.md](context/spaces-compat.md#alpha-to-beta-verified-2026-12-01-from-source-alpha-b27a037c-against-beta-fd0f815a)). The steps below are for upgrades within the beta.

Dev (`dev/compose.yaml`) and hosted (`deploy/fly/pds-beta.Dockerfile`) pin the same image digest. A new Spaces release usually needs code changes too, so the image and the code move in one commit, and a hosted service gets both close together. The PDS's database migrations are one-way: there's no going back to the old image on migrated data, only to a snapshot.

1. Snapshot the PDS volume: `fly volumes snapshots create <volume-id>`, and note its id.
2. Deploy the PDS. The account database migrates at start; each account's store migrates when it's first opened. Check that `https://pds.<domain>/xrpc/_health` reports the new version.
3. Deploy the service right after, so it runs matching code.
4. Check an agent's records (`languid records <agent>`) and run a turn.

To go back: restore the snapshot into a new volume, pin the old digest again, and redeploy the PDS and the old code. Anything written after the snapshot is lost. Rehearse each upgrade on the dev stack with existing data first.

Record every Spaces rename or workaround the new image needs in [context/spaces-compat.md](context/spaces-compat.md), and run its checklist.

## Day to day

The `justfile` at the repo root has recipes for languid.ai's apps (`just` lists them); set `host_app` and `pds_app` at its top to yours. Deploys refuse to run from anything but a clean, committed `main`.

| task | command |
|---|---|
| test, then deploy the service and restart this computer's runner | `just deploy` |
| only the service / the PDS | `just deploy-host` / `just deploy-pds` |
| the service, runners and computers at a glance | `just status` |
| logs | `just logs host` (or `pds`, `local`) |
| a languid command on the service host | `just remote agent list` |
| stage an app's secrets | `just secrets host <service-app>` |
| invite someone | `languid admin invite-owner --budget 10`, or `/admin` |
| tear down a runner | `languid computer remove <name>`, then `fly apps destroy <app>` |

Costs on Fly: a shared-cpu-1x 512 MB machine and a 1 GB volume per app, a few dollars a month each.
