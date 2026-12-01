# The Spaces beta PDS (stock image 0.4.600, the digest dev/compose.yaml pins), with its data on a Fly volume.
# NOT deployed yet: pds.languid.ai still runs pds.Dockerfile (the alpha). The move is planned in
# docs/context/spaces-compat.md; pds.toml switches to this file in that window.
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
# Languid's look on the sign-in pages: append pds-theme.css to the UI's stylesheet and update its hash in
# the bundle manifest (the page's CSP allows the stylesheet by that hash). Fails the build if the layout moved.
COPY deploy/fly/pds-theme.css /app/pds-theme.css
RUN set -e; dir=$(dirname "$(find / -xdev -path '*oauth-provider-ui/dist/bundle-manifest.json' | head -1)"); \
    test -d "$dir"; \
    node -e 'const fs=require("fs"),c=require("crypto"),d=process.argv[1],m=JSON.parse(fs.readFileSync(d+"/bundle-manifest.json"));let n=0;for(const[f,a]of Object.entries(m)){if(a.mime!=="text/css")continue;fs.appendFileSync(d+"/"+f,"\n"+fs.readFileSync("/app/pds-theme.css","utf8"));a.sha256=c.createHash("sha256").update(fs.readFileSync(d+"/"+f)).digest("base64");n++}if(!n)throw new Error("no stylesheet in the manifest");fs.writeFileSync(d+"/bundle-manifest.json",JSON.stringify(m,null,2));console.log("themed",n,"stylesheet(s)")' "$dir"
# Refuse to start the beta on alpha data unless the move says so (it would half-migrate silently);
# with PDS_DROP_ALPHA_SPACES=1, drop the alpha's spaces tables first (once).
ENTRYPOINT ["/bin/sh", "-c", "mkdir -p /pds/blocks && node /app/pds-drop-alpha-spaces.mjs /pds && exec dumb-init -- \"$@\"", "--"]
CMD ["node", "--enable-source-maps", "index.ts"]
