# deploy/fly

Fly.io configs for the hosted setup: `pds.toml` (public PDS), `host.toml` (the languid service), `runner.toml` (a tool runner). `Dockerfile` is the languid image for host and runner; `languid.sh` is its entrypoint.

Deploy with `just deploy` (or `just deploy-host`, `just deploy-runner`; see the root `justfile`). Setup, current state and day-to-day commands: [docs/hosting.md](../../docs/hosting.md).
