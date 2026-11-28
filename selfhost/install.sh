#!/usr/bin/env bash
# Set up a self-hosted Languid with Docker: the PDS, the languid service and (with a domain) Caddy for
# HTTPS. Run it again any time: it keeps the secrets and data it made, rebuilds and restarts.
#
#   ./selfhost/install.sh                          asks for a domain, an email and a model
#   ./selfhost/install.sh --local                  this computer only, no domain (http://127.0.0.1:2590)
#   ./selfhost/install.sh --domain example.com --email you@example.com --owner you \
#       --model-key OPENROUTER_API_KEY=sk-... --yes
#   ./selfhost/install.sh --openai-url http://host.docker.internal:11434/v1 --openai-models qwen3:8b
#
# It writes selfhost/.env (infrastructure secrets) and selfhost/languid.env (models and options), both
# mode 0600 and git-ignored. See docs/self-hosting.md.
set -euo pipefail
cd "$(dirname "$0")"

local_mode=0 domain="" email="" owner="" yes=0 model_key="" openai_url="" openai_models="" default_model="" agent="scout"
usage() { sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --local) local_mode=1 ;;
    --domain) domain=${2:?}; shift ;;
    --email) email=${2:?}; shift ;;
    --owner) owner=${2:?}; shift ;;
    --model-key) model_key=${2:?}; shift ;;
    --openai-url) openai_url=${2:?}; shift ;;
    --openai-models) openai_models=${2:?}; shift ;;
    --model) default_model=${2:?}; shift ;;
    --agent) agent=${2:?}; shift ;;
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
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required (the 'docker compose' plugin)"

# ---- settings -------------------------------------------------------------------------------------
if [ -f .env ]; then
  say "Using the existing selfhost/.env"
  # shellcheck disable=SC1091
  . ./.env
  case "${COMPOSE_FILE:-}" in compose.local.yaml) local_mode=1 ;; esac
  domain=${LANGUID_DOMAIN:-$domain}
  # Installs from before the key existed: add it. Secrets already in state.json stay readable.
  if ! grep -q '^LANGUID_SECRET_KEY=' .env; then
    (umask 077; echo "LANGUID_SECRET_KEY=$(b64)" >> .env)
    say "Added LANGUID_SECRET_KEY to selfhost/.env (back it up with the rest of the file)"
  fi
else
  if [ "$local_mode" = 0 ] && [ -z "$domain" ]; then
    echo "Languid needs a domain of its own, with DNS records @ and * pointing at this server."
    echo "(For a quick try on this computer with no domain, run: $0 --local)"
    ask domain "Domain (e.g. agents.example.com)"
    [ -n "$domain" ] || die "a domain is required (or use --local)"
  fi
  if [ "$local_mode" = 0 ]; then
    domain=${domain#https://}; domain=${domain%%/*}
    [ -n "$email" ] || ask email "Email for Let's Encrypt certificates"
    [ -n "$email" ] || die "an email is required for HTTPS certificates"
  fi
  umask 077
  {
    echo "# Written by selfhost/install.sh. Keep it safe: these keys control every account on the PDS."
    if [ "$local_mode" = 1 ]; then
      echo "COMPOSE_FILE=compose.local.yaml"
    else
      echo "COMPOSE_FILE=compose.yaml"
      echo "LANGUID_DOMAIN=$domain"
      echo "ACME_EMAIL=$email"
    fi
    echo "PDS_JWT_SECRET=$(hex)"
    echo "PDS_ADMIN_PASSWORD=$(hex)"
    # The PLC rotation key can rewrite every account's identity: back this file up.
    echo "PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$(hex)"
    echo "LANGUID_SERVER_TOKEN=$(hex)"
    # Seals passwords and owners' API keys at rest; without it, Settings won't store API keys.
    echo "LANGUID_SECRET_KEY=$(b64)"
  } > .env
  umask 022
  say "Wrote selfhost/.env (secrets; back it up)"
fi

if [ ! -f languid.env ]; then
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
    echo "# The languid service's settings: model keys and options. Restart after editing:"
    echo "#   docker compose -f selfhost/compose... up -d   (or rerun ./selfhost/install.sh)"
    echo "# Any provider pi supports works by its usual key name (OPENROUTER_API_KEY, ANTHROPIC_API_KEY,"
    echo "# OPENAI_API_KEY, XAI_API_KEY, GEMINI_API_KEY, ...). docs/self-hosting.md lists the options."
    [ -n "$model_key" ] && echo "$model_key"
    if [ -n "$openai_url" ]; then
      echo "LANGUID_OPENAI_BASE_URL=$openai_url"
      echo "LANGUID_OPENAI_MODELS=$openai_models"
      echo "# LANGUID_OPENAI_API_KEY="
    fi
    [ -n "$default_model" ] && echo "LANGUID_DEFAULT_MODEL=$default_model"
    echo "# Make yourself the only one who can sign up, or hand out invites on /admin."
  } > languid.env
  umask 022
  say "Wrote selfhost/languid.env"
fi

# ---- start ----------------------------------------------------------------------------------------
say "Building and starting (the first build takes a few minutes)"
docker compose up -d --build

if [ "$local_mode" = 1 ]; then
  url=http://127.0.0.1:2590 handle_domain=.test
else
  url="https://$domain" handle_domain=".$domain"
fi

healthy() { docker compose exec -T languid node -e "fetch('http://127.0.0.1:2590/xrpc/_health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; }
wait_healthy() {
  for _ in $(seq 1 90); do healthy && return 0; sleep 2; done
  die "the service didn't come up; see: docker compose logs languid pds"
}
say "Waiting for the service"
wait_healthy

# ---- the owner and a first agent ------------------------------------------------------------------
lang() { docker compose exec -T languid languid "$@"; }
owner_json=$(docker compose exec -T languid node -e "
  const s = JSON.parse(require('fs').readFileSync(process.env.LANGUID_HOME + '/state.json', 'utf8'))
  if (s.owner) console.log(JSON.stringify({ handle: s.owner.handle }))" 2>/dev/null || true)
if [ -z "$owner_json" ]; then
  [ -n "$owner" ] || ask owner "Your name, for your handle (<name>$handle_domain)" "${USER:-owner}"
  owner=$(printf '%s' "$owner" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9-')
  [ -n "$owner" ] || die "pick a name of letters, digits and dashes"
  [ "$local_mode" = 1 ] || echo "Creating $owner$handle_domain on the public PLC directory (DIDs there are permanent)."
  init_out=$(lang init "$owner$handle_domain") || die "couldn't create $owner$handle_domain; see: docker compose logs languid pds"
  password=$(printf '%s\n' "$init_out" | sed -n 's/^password //p')
  if [ -n "$agent" ]; then
    lang agent create "$agent" ${default_model:+--model "$default_model"} \
      || echo "Couldn't create the agent $agent yet (no model key?). Make one later at $url."
  fi
  # The PDS resolves Languid's space types from the owner's repo (compose.yaml), so sign-in never
  # depends on languid.ai. This must be set before anyone tries to sign in: the PDS caches a failed
  # lookup for a while. Then restart the service, which reads state.json at start, so it knows its owner.
  did=$(docker compose exec -T languid node -e "
    console.log(JSON.parse(require('fs').readFileSync(process.env.LANGUID_HOME + '/state.json', 'utf8')).owner.did)")
  grep -q '^PDS_LEXICON_AUTHORITY_DID=' .env || echo "PDS_LEXICON_AUTHORITY_DID=$did" >> .env
  docker compose up -d --force-recreate pds languid >/dev/null 2>&1
  wait_healthy
  lang admin publish-lexicon >/dev/null 2>&1 || echo "Couldn't publish the space type yet; the service retries at start (docker compose restart languid)."
  echo
  say "Languid is running at $url"
  echo "Sign in as $owner$handle_domain with this password (shown once; save it in a password manager):"
  echo
  echo "  $password"
  echo
else
  echo
  say "Languid is running at $url (owner: $(printf '%s' "$owner_json" | sed 's/.*"handle":"\([^"]*\)".*/\1/'))"
fi
[ "$local_mode" = 1 ] || echo "If certificates don't appear, check that DNS for $domain and *.$domain points here, and ports 80 and 443 are open."
echo "Manage it from selfhost/: docker compose ps | logs -f | down. Upgrade: git pull && ./selfhost/install.sh"
