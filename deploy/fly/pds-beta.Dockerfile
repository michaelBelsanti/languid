# The Spaces beta PDS (stock image 0.4.600, the digest dev/compose.yaml pins), with its data on a Fly volume.
# Deployed for pds.languid.ai via deploy/fly/pds.toml.
FROM ghcr.io/bluesky-social/pds@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93
# PDSls compatibility: listSpaces rows name their space `space`; PDSls still reads `uri`, so send both.
# Fails the build if the target moved. Remove once PDSls reads `space`.
RUN set -e; files=$(find / -xdev -path '*@atproto/pds/dist/api/com/atproto/space/listSpaces.js' 2>/dev/null); \
    test -n "$files"; \
    for f in $files; do \
      sed -i 's/space: space\.uri,/space: space.uri, uri: space.uri,/' "$f"; \
      grep -q 'uri: space.uri' "$f" || { echo "listSpaces patch failed: $f" >&2; exit 1; }; \
    done
COPY deploy/fly/pds-drop-alpha-spaces.mjs /app/pds-drop-alpha-spaces.mjs
# Languid's look on the sign-in pages: pds-theme.css in each page's inline style (pds-theme.mjs). Fails
# the build if the provider's code moved.
COPY deploy/fly/pds-theme.css /app/pds-theme.css
COPY deploy/fly/pds-theme.mjs /app/pds-theme.mjs
RUN node /app/pds-theme.mjs
# The sign-in pages' "Forgot?" opens Languid's password reset (LANGUID_FORGOT_PASSWORD_URL, pds.toml), since the
# PDS's own reset email goes to <handle>@languid.invalid. Fails the build if the provider's code moved.
COPY deploy/fly/pds-forgot-link.mjs /app/pds-forgot-link.mjs
RUN node /app/pds-forgot-link.mjs
# A warning on the consent page when an app asks to write an agent's approval answers (pds-approval-warning.mjs).
COPY deploy/fly/pds-approval-warning.mjs /app/pds-approval-warning.mjs
RUN node /app/pds-approval-warning.mjs
# Refuse to start the beta on alpha data unless the move says so (it would half-migrate silently);
# with PDS_DROP_ALPHA_SPACES=1, drop the alpha's spaces tables first (once).
ENTRYPOINT ["/bin/sh", "-c", "mkdir -p /pds/blocks && node /app/pds-drop-alpha-spaces.mjs /pds && exec dumb-init -- \"$@\"", "--"]
CMD ["node", "--enable-source-maps", "index.ts"]
