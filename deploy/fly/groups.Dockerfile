# The group host for Atmosphere groups (github.com/bluesky-social/group-host 0.8.0), as released.
# The Fly volume mounts owned by root, and the image runs as uid 1000: hand /data to that user, then
# start the host as them. Nothing else changes from the released image.
FROM ghcr.io/bluesky-social/group-host@sha256:1f767f65c97a3ed06fb56df6ea4e6a658f374d825c4057bd9e453ed85a5e5b72
USER root
ENTRYPOINT ["tini", "--"]
CMD ["sh", "-c", "chown -R node:node /data && exec setpriv --reuid=1000 --regid=1000 --init-groups group-host"]
