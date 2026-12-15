#!/usr/bin/env bash
# Run the Languid service with Docker against a PDS you already run (one with Spaces). Run it again any
# time: it keeps its settings and data, updates and restarts. It runs the published image,
# atcr.io/languid.ai/languid, once you `docker login atcr.io` with your handle and an app password;
# otherwise it builds the image from this checkout.
#
#   ./selfhost/install.sh                       asks for your PDS, its admin password, an address and a model
#   ./selfhost/install.sh --pds https://pds.example.com --existing --owner you.example.com \
#       --url https://agents.example.com --model-key OPENROUTER_API_KEY=sk-... --yes
#   ./selfhost/install.sh --openai-url http://host.docker.internal:11434/v1 --openai-models qwen3:8b
#   ./selfhost/install.sh --listen 0.0.0.0      take connections from other computers too (default 127.0.0.1)
#   ./selfhost/install.sh --host-network        share this computer's network (a PDS on localhost here)
#   ./selfhost/install.sh --plc http://127.0.0.1:2582   your PDS's own PLC directory (default https://plc.directory)
#   ./selfhost/install.sh --image <ref>         run that image (pulled) instead
#   ./selfhost/install.sh --build               always build from this checkout (remembered; --pull undoes it)
#
# --existing makes an account you already have, on any PDS, the owner: you sign in to it with OAuth, and
# Languid keeps no password (with LANGUID_OWNER_PASSWORD set, it keeps that password instead, for a PDS whose
# Spaces take password sign-ins); --new-owner makes a new account instead; with neither, it asks. The PDS
# admin password comes from a prompt, or LANGUID_PDS_ADMIN_PASSWORD. It writes selfhost/languid.env
# (mode 0600, git-ignored) and runs one container, `languid`, with its data in the volume languid_data.
# See docs/self-hosting.md.
set -euo pipefail
cd "$(dirname "$0")"

pds="" url="" owner="" yes=0 model_key="" openai_url="" openai_models="" default_model="" agent="scout" host_network=0 listen="" image="${LANGUID_IMAGE:-}" existing="" build="" plc=""
usage() { awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$(basename "$0")"; exit "${1:-0}"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --pds) pds=${2:?}; shift ;;
    --url) url=${2:?}; shift ;;
    --owner) owner=${2:?}; shift ;;
    --model-key) model_key=${2:?}; shift ;;
    --openai-url) openai_url=${2:?}; shift ;;
    --openai-models) openai_models=${2:?}; shift ;;
    --model) default_model=${2:?}; shift ;;
    --agent) agent=${2:?}; shift ;;
    --host-network) host_network=1 ;;
    --listen) listen=${2:?}; shift ;;
    --plc) plc=${2:?}; shift ;;
    --image) image=${2:?}; shift ;;
    --build) build=1 ;;
    --pull) build=0 ;;
    --existing) existing=1 ;;
    --new-owner) existing=0 ;;
    --yes|-y) yes=1 ;;
    -h|--help) usage ;;
    *) echo "unknown option: $1" >&2; usage 1 ;;
  esac
  shift
done

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
ask() { # ask VAR "question" [default]
  local var=$1 q=$2 def=${3:-} ans
  if [ "$yes" = 1 ] || [ ! -t 0 ]; then printf -v "$var" '%s' "$def"; return; fi
  read -r -p "$q${def:+ [$def]}: " ans
  printf -v "$var" '%s' "${ans:-$def}"
}
hex() { od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; }
b64() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }

command -v docker >/dev/null || die "Docker is required: https://docs.docker.com/engine/install/"

if [ -f .env ] && grep -q '^COMPOSE_FILE=' .env; then
  die "selfhost/.env is from the old Docker setup with its own PDS, which Languid no longer ships.
Stop it with: docker compose -p languid down (or -p languid-local). Its data stays in Docker volumes.
Then see docs/self-hosting.md to run the service against your own PDS."
fi

# ---- settings -------------------------------------------------------------------------------------
fresh=0
if [ ! -f languid.env ]; then
  fresh=1
  echo "Languid runs against a PDS you already run. It needs a PDS with Spaces (0.4.600 or later) and its"
  echo "admin password: Languid makes your owner account and one account per agent there."
  [ -n "$pds" ] || ask pds "PDS address (e.g. https://pds.example.com)"
  [ -n "$pds" ] || die "a PDS address is required"
  pds=${pds%/}
  admin=${LANGUID_PDS_ADMIN_PASSWORD:-}
  if [ -z "$admin" ] && [ -t 0 ]; then read -r -s -p "PDS admin password (PDS_ADMIN_PASSWORD): " admin; echo; fi
  [ -n "$admin" ] || die "the PDS admin password is required (or set LANGUID_PDS_ADMIN_PASSWORD)"
  [ -n "$url" ] || ask url "Where you'll open Languid (http://127.0.0.1:<port>, or https:// behind your own proxy)" "http://127.0.0.1:2590"
  url=${url%/}
  case "$url" in
    https://*|http://127.0.0.1:*|http://localhost:*) ;;
    *) die "sign-in needs http://127.0.0.1:<port> or an HTTPS address: atproto sign-in refuses plain http on other addresses.
To use Languid from another computer, keep http://127.0.0.1:2590 and open an SSH tunnel from that computer
(ssh -N -L 2590:127.0.0.1:2590 <this server>), or put an HTTPS proxy in front. See docs/self-hosting.md#use-languid-from-another-computer." ;;
  esac

  if [ -z "$model_key" ] && [ -z "$openai_url" ]; then
    echo
    echo "Which models should agents run on? (You can change this later in selfhost/languid.env.)"
    echo "  1) OpenRouter key     2) Anthropic key     3) OpenAI key"
    echo "  4) An OpenAI-compatible server (Ollama, vLLM, LM Studio)     5) Skip for now"
    ask choice "Choice" 5
    case "$choice" in
      1) ask k "OpenRouter API key"; [ -n "$k" ] && model_key="OPENROUTER_API_KEY=$k" ;;
      2) ask k "Anthropic API key"; [ -n "$k" ] && model_key="ANTHROPIC_API_KEY=$k" ;;
      3) ask k "OpenAI API key"; [ -n "$k" ] && model_key="OPENAI_API_KEY=$k" ;;
      4) ask openai_url "Server URL (from inside Docker; Ollama on this computer is http://host.docker.internal:11434/v1)" "http://host.docker.internal:11434/v1"
         ask openai_models "Model ids, comma-separated" "qwen3:8b" ;;
    esac
  fi
  if [ -z "$default_model" ]; then
    case "$model_key" in
      OPENROUTER_API_KEY=*) default_model=openrouter/deepseek/deepseek-v4-flash ;;
      ANTHROPIC_API_KEY=*) default_model=anthropic/claude-sonnet-5-5 ;;
      OPENAI_API_KEY=*) default_model=openai/gpt-5.4-mini ;;
    esac
    [ -n "$openai_url" ] && default_model="local/${openai_models%%,*}"
  fi
  umask 077
  {
    echo "# The Languid service's settings, written by selfhost/install.sh. Keep it safe and back it up:"
    echo "# it holds your PDS admin password, and LANGUID_SECRET_KEY opens the passwords and API keys the"
    echo "# service saves. After editing, run ./selfhost/install.sh again. docs/self-hosting.md lists the options."
    echo "LANGUID_ROLE=host"
    echo "LANGUID_SELFHOST=1"
    echo "LANGUID_PDS=$pds"
    echo "LANGUID_PDS_ADMIN_PASSWORD=$admin"
    echo "LANGUID_URL=$url"
    echo "LANGUID_SERVER_TOKEN=$(hex)"
    echo "LANGUID_SECRET_KEY=$(b64)"
    case "$url" in https://*) echo "# Behind a proxy that sets it; rate limits key on the client's address."; echo "LANGUID_CLIENT_IP_HEADER=x-forwarded-for" ;; esac
    echo "# Any provider pi supports works by its usual key name (OPENROUTER_API_KEY, ANTHROPIC_API_KEY, ...)."
    [ -n "$model_key" ] && echo "$model_key"
    if [ -n "$openai_url" ]; then
      echo "LANGUID_OPENAI_BASE_URL=$openai_url"
      echo "LANGUID_OPENAI_MODELS=$openai_models"
      echo "# LANGUID_OPENAI_API_KEY="
    fi
    [ -n "$default_model" ] && echo "LANGUID_DEFAULT_MODEL=$default_model"
    echo "# Private hosts agents and servers may reach; unset means your tailnet. E.g. *.ts.net,nas.local,192.168.1.0/24 (docs/self-hosting.md)."
    echo "# LANGUID_PRIVATE_HOSTS="
    true
  } > languid.env
  umask 022
  say "Wrote selfhost/languid.env (secrets; back it up)"
elif ! grep -q '^LANGUID_SECRET_KEY=' languid.env; then
  (umask 077; echo "LANGUID_SECRET_KEY=$(b64)" >> languid.env)
  say "Added LANGUID_SECRET_KEY to selfhost/languid.env (back it up with the rest of the file)"
fi

# --host-network, --listen and --image are remembered, so running it again starts the container the same way.
setting() { sed -n "s/^$1=//p" languid.env | tail -1; }
remember() { # remember KEY VALUE: replace or add a line in languid.env
  grep -v "^$1=" languid.env > languid.env.new || true
  echo "$1=$2" >> languid.env.new
  chmod 600 languid.env.new && mv languid.env.new languid.env
}
if [ "$host_network" = 1 ]; then
  [ "$(setting LANGUID_DOCKER_NETWORK)" = host ] || remember LANGUID_DOCKER_NETWORK host
elif [ "$(setting LANGUID_DOCKER_NETWORK)" = host ]; then
  host_network=1
fi
# The address the service takes connections on, 127.0.0.1 unless --listen says otherwise. With its own
# network the container listens everywhere and Docker publishes the port on this address; sharing this
# computer's network, the service itself listens on it.
if [ -n "$listen" ]; then remember LANGUID_LISTEN_HOST "$listen"
elif [ -z "$(setting LANGUID_LISTEN_HOST)" ]; then remember LANGUID_LISTEN_HOST 127.0.0.1
fi
listen=$(setting LANGUID_LISTEN_HOST)
# A PDS on a private PLC directory: Languid resolves DIDs there (sign-in fails on plc.directory otherwise).
if [ -n "$plc" ]; then remember LANGUID_PLC "${plc%/}"; fi
if [ -n "$image" ]; then remember LANGUID_IMAGE "$image"; else image=$(setting LANGUID_IMAGE); fi
if [ -n "$build" ]; then remember LANGUID_BUILD "$build"; fi
url=$(sed -n 's/^LANGUID_URL=//p' languid.env | tail -1)
port=2590
case "$url" in http://127.0.0.1:*|http://localhost:*) port=${url##*:} ;; esac

# ---- start ----------------------------------------------------------------------------------------
published=atcr.io/languid.ai/languid:latest
if [ -n "$image" ]; then
  say "Pulling $image"
  docker pull -q "$image" >/dev/null 2>&1 || docker image inspect "$image" >/dev/null 2>&1 || die "couldn't pull $image"
elif [ "$(setting LANGUID_BUILD)" != 1 ] && say "Pulling $published" && docker pull -q "$published" >/dev/null 2>&1; then
  image=$published
else
  [ "$(setting LANGUID_BUILD)" = 1 ] || say "Couldn't pull it (docker login atcr.io with your handle and an app password to use it); building from this checkout instead"
  image=languid:selfhost
  say "Building the image (the first build takes a few minutes)"
  docker build -q -f ../deploy/selfhost/Dockerfile --build-arg LANGUID_COMMIT="$(git rev-parse --short=12 HEAD 2>/dev/null || true)" -t "$image" .. >/dev/null
fi
# Keys the service can't make for itself. Web push (browser notifications) needs VAPID keys; added once.
if [ -z "$(setting LANGUID_VAPID_PUBLIC_KEY)" ]; then
  vapid=$(docker run --rm --entrypoint node "$image" --input-type=module -e "
    const { generateVapidKeys } = await import('/app/src/notify.ts')
    const k = generateVapidKeys()
    console.log('LANGUID_VAPID_PUBLIC_KEY=' + k.publicKey + '\\nLANGUID_VAPID_PRIVATE_KEY=' + k.privateKey)" 2>/dev/null) || vapid=""
  if [ -n "$vapid" ]; then
    (umask 077; printf '%b\n' "$vapid" >> languid.env)
    case "$url" in https://*) [ -n "$(setting LANGUID_VAPID_SUBJECT)" ] || remember LANGUID_VAPID_SUBJECT "$url" ;; esac
  fi
fi
# On a new install with an HTTPS address, OAuth signing keys make Languid a confidential client, so
# sign-ins last far longer than about two weeks. Not added to an existing install: its sign-ins stay as they are.
if [ "$fresh" = 1 ] && [ -z "$(setting LANGUID_OAUTH_KEYS)" ]; then
  case "$url" in https://*)
    keys=$(docker run --rm -i --entrypoint node -v "$PWD/../scripts/oauth-key.ts:/oauth-key.ts:ro" "$image" /oauth-key.ts < /dev/null 2>/dev/null) || keys=""
    [ -n "$keys" ] && remember LANGUID_OAUTH_KEYS "$keys"
  ;; esac
fi

docker rm -f languid >/dev/null 2>&1 || true
if [ "$host_network" = 1 ]; then
  net=(--network host -e "PORT=$port")
  in_port=$port
  [ "$listen" = 0.0.0.0 ] || [ "$listen" = "::" ] || in_host=$listen
else
  # Inside its own network the service listens everywhere; Docker publishes it on $listen only.
  case "$listen" in *:*) pub="[$listen]" ;; *) pub=$listen ;; esac
  net=(-p "$pub:$port:2590" --add-host host.docker.internal:host-gateway -e LANGUID_LISTEN_HOST=0.0.0.0)
  in_port=2590
fi
docker run -d --name languid --restart unless-stopped "${net[@]}" \
  --env-file languid.env -v languid_data:/var/lib/languid "$image" >/dev/null

in_host=${in_host:-127.0.0.1}
healthy() { docker exec languid node -e "fetch('http://$in_host:$in_port/xrpc/_health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; }
say "Waiting for the service"
for _ in $(seq 1 60); do healthy && break; sleep 2; done
healthy || die "the service didn't come up; see: docker logs languid"

# ---- the owner and a first agent ------------------------------------------------------------------
lang() { docker exec languid languid "$@" 2>/dev/null; }
owner_handle=$(docker exec languid node -e "
  const s = JSON.parse(require('fs').readFileSync(process.env.LANGUID_HOME + '/state.json', 'utf8'))
  if (s.owner) console.log(s.owner.handle)" 2>/dev/null || true)
if [ -z "$owner_handle" ]; then
  echo
  if [ -z "$existing" ]; then
    echo "Who owns this Languid? The owner signs in to it and is the only one who sees /admin."
    echo "  1) An account you already have, on any PDS (recommended; you sign in as yourself)"
    echo "  2) A new account Languid makes on this PDS"
    ask choice "Choice" 1
    [ "$choice" = 2 ] && existing=0 || existing=1
  fi
  if [ "$existing" = 1 ]; then
    [ -n "$owner" ] || ask owner "Your handle (e.g. you.example.com)"
    [ -n "$owner" ] || die "your handle is required"
    owner_password=${LANGUID_OWNER_PASSWORD:-${LANGUID_OWNER_APP_PASSWORD:-}}
    if [ -n "$owner_password" ]; then
      init_out=$(printf '%s' "$owner_password" | docker exec -i languid languid init --existing --password "$owner" 2>&1) \
        || die "couldn't make $owner the owner: $(printf '%s' "$init_out" | grep -v -i 'experimental\|trace-warnings' | head -3)"
    else
      # OAuth: no password; the owner signs in on Languid's page, and makes the first agent there.
      oauth_owner=1
      init_out=$(docker exec languid languid init --existing "$owner" 2>&1) \
        || die "couldn't make $owner the owner: $(printf '%s' "$init_out" | grep -v -i 'experimental\|trace-warnings' | head -3)"
    fi
    unset owner_password
  else
    [ -n "$owner" ] || ask owner "A handle for your new account, in your PDS's handle domain (e.g. you.example.com)"
    [ -n "$owner" ] || die "an owner handle is required"
    init_out=$(docker exec languid languid init "$owner" 2>&1) || die "couldn't create $owner: $(printf '%s' "$init_out" | grep -v -i 'experimental\|trace-warnings' | head -3)"
  fi
  password=$(printf '%s\n' "$init_out" | sed -n 's/^password //p')
  did=$(printf '%s\n' "$init_out" | sed -n 's/^owner [^ ]* //p')
  # Restart, so the service starts with its owner (and republishes Languid's space types at start).
  docker restart languid >/dev/null
  for _ in $(seq 1 60); do healthy && break; sleep 2; done
  healthy || die "the service didn't come back; see: docker logs languid"
  default_model=$(setting LANGUID_DEFAULT_MODEL)
  if [ -n "$agent" ] && [ -z "${oauth_owner:-}" ]; then
    lang agent create "$agent" ${default_model:+--model "$default_model"} >/dev/null \
      || echo "Couldn't create the agent $agent yet (no model key?). Make one later at $url."
  fi
  [ -n "${oauth_owner:-}" ] || lang admin publish-lexicon >/dev/null || echo "Couldn't publish Languid's space types yet; the service retries at start (docker restart languid)."
  echo
  say "Languid is running at $url"
  if [ -n "${oauth_owner:-}" ]; then
    echo "Open it and sign in as $owner. Your first agent starts there."
  elif [ -n "$password" ]; then
    echo "Sign in as $owner with this password (shown once; save it in a password manager):"
    echo
    echo "  $password"
    echo
  else
    echo "Sign in as $owner with your own password."
  fi
  [ -n "${oauth_owner:-}" ] || echo "To keep sign-in independent of languid.ai, set PDS_LEXICON_AUTHORITY_DID=$did on your PDS and restart it."
else
  echo
  say "Languid is running at $url (owner: $owner_handle)"
fi
case "$url" in http://127.0.0.1:*|http://localhost:*)
  if [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    echo "From another computer, open an SSH tunnel to this one and then $url there:"
    echo "  ssh -N -L $port:127.0.0.1:$port $(id -un)@$(hostname)"
  fi ;;
esac
echo "Logs: docker logs -f languid. Upgrade: git pull && ./selfhost/install.sh"
