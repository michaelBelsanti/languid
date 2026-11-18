# The Spaces-alpha PDS (same image digest as dev/compose.yaml; see docs/hosting.md before changing it), with its data on a Fly volume.
# Fly mounts volumes owned by root; the image runs as `node`. Fix ownership, then drop privileges.
FROM ghcr.io/bluesky-social/atproto@sha256:1b3113b40eac2581b8f928bcec8840c8a0912c3a3d90bf3b965a775f8a97067a
USER root
RUN apk add --no-cache su-exec
# PDSls compatibility: spaces-alpha 20261112 renamed listSpaces#spaceView's `uri` to `space`, and PDSls
# still reads `uri`, so it drops every row and "All spaces" shows nothing. Send both. Extra fields are
# fine (responses are only validated in devMode). Fails the build if the target moved, so a PDS bump
# can't silently drop it. Remove once PDSls reads `space`.
RUN set -e; files=$(find / -xdev -path '*@atproto/pds/dist/api/com/atproto/space/listSpaces.js' 2>/dev/null); \
    test -n "$files"; \
    for f in $files; do \
      sed -i 's/space: space\.uri,/space: space.uri, uri: space.uri,/' "$f"; \
      grep -q 'uri: space.uri' "$f" || { echo "listSpaces patch failed: $f" >&2; exit 1; }; \
    done
ENTRYPOINT ["/bin/sh", "-c", "mkdir -p /pds/blocks && chown -R node:node /pds && exec su-exec node dumb-init -- \"$@\"", "--"]
CMD ["node", "--enable-source-maps", "--import=@atproto/pds/telemetry", "index.ts"]
