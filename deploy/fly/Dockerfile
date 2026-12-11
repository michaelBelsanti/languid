# languid on Fly.io: the service host or a runner, chosen by LANGUID_ROLE (see host.toml, runner.toml).
# Build context is the repo root (see /.dockerignore, an allowlist).
FROM node:24-slim

# Tailscale's official binaries.
COPY --from=docker.io/tailscale/tailscale:stable /usr/local/bin/tailscaled /usr/local/bin/tailscale /usr/local/bin/
# ripgrep and fd for pi's grep and find tools (otherwise pi downloads them on first use); git for agents.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates iptables iproute2 \
      ripgrep fd-find git \
    && rm -rf /var/lib/apt/lists/* && mkdir -p /var/run/tailscale /var/lib/tailscale

WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY packages/pi-languid/package.json packages/pi-languid/package.json
RUN pnpm install --frozen-lockfile --prod
# Public client release discovery and version-pinned installers need this at runtime.
COPY client-release.json ./
COPY src ./src
# Served at /install and /install.ps1.
COPY scripts/install.sh scripts/install.ps1 ./scripts/
COPY lexicons ./lexicons
COPY docs/site ./docs/site
COPY docs/hosting.md ./docs/hosting.md
COPY docs/self-hosting.md ./docs/self-hosting.md
COPY docs/evals.md ./docs/evals.md
# The regression suite instruction fixes are tested against (src/server.ts fixAgent), and the community suite
# with its examples (src/community-suite.ts): the gate and data of agents that train on it.
COPY evals/cases ./evals/cases
COPY evals/examples ./evals/examples
COPY deploy/fly/languid.sh /languid.sh
# `fly ssh console -C "languid agent create scout"` on the host
COPY deploy/fly/languid-cli.sh /usr/local/bin/languid
# The service drops to the node user once Tailscale is up (languid.sh); its data directory is node's.
RUN chmod +x /languid.sh /usr/local/bin/languid && mkdir -p /var/lib/languid && chown node:node /var/lib/languid

ENV LANGUID_HOME=/var/lib/languid
CMD ["/languid.sh"]
