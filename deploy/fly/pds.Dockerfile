# The Spaces-alpha PDS (same image digest as dev/compose.yaml; see docs/hosting.md before changing it), with its data on a Fly volume.
# Fly mounts volumes owned by root; the image runs as `node`. Fix ownership, then drop privileges.
FROM ghcr.io/bluesky-social/atproto@sha256:1b3113b40eac2581b8f928bcec8840c8a0912c3a3d90bf3b965a775f8a97067a
USER root
RUN apk add --no-cache su-exec
ENTRYPOINT ["/bin/sh", "-c", "mkdir -p /pds/blocks && chown -R node:node /pds && exec su-exec node dumb-init -- \"$@\"", "--"]
CMD ["node", "--enable-source-maps", "--import=@atproto/pds/telemetry", "index.ts"]
