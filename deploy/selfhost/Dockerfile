# The Languid service for self-hosting: the same app as deploy/fly/Dockerfile, without Tailscale.
# Published to atcr.io/languid.ai/languid by each `just deploy-host` (and `just publish-image`); selfhost/install.sh runs it against a PDS you already run.
# deploy/selfhost/fly.toml builds and runs it on Fly.io (docs/self-hosting.md, "Run it on Fly.io").
# Settings come from the environment (selfhost/languid.env); data lives in /var/lib/languid.
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ripgrep fd-find git \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY packages/pi-languid/package.json packages/pi-languid/package.json
RUN pnpm install --frozen-lockfile --prod
COPY client-release.json ./
COPY src ./src
COPY scripts/install.sh scripts/install.ps1 ./scripts/
COPY lexicons ./lexicons
COPY docs/site ./docs/site
COPY docs/hosting.md ./docs/hosting.md
COPY docs/self-hosting.md ./docs/self-hosting.md
COPY docs/evals.md ./docs/evals.md
COPY deploy/fly/languid.sh /languid.sh
COPY deploy/fly/languid-cli.sh /usr/local/bin/languid
# The service drops to the node user once Tailscale is up (languid.sh); its data directory is node's.
RUN chmod +x /languid.sh /usr/local/bin/languid && mkdir -p /var/lib/languid && chown node:node /var/lib/languid
ARG LANGUID_COMMIT=""
LABEL org.opencontainers.image.source="https://tangled.org/cameron.stream/languid" \
      org.opencontainers.image.description="The Languid service, for self-hosting against your own PDS" \
      org.opencontainers.image.licenses="MIT"
ENV LANGUID_HOME=/var/lib/languid LANGUID_ROLE=host LANGUID_SELFHOST=1 LANGUID_COMMIT=$LANGUID_COMMIT
EXPOSE 2590
CMD ["/languid.sh"]
