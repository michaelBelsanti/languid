// The Spaces PDS for `languid server` (src/local-server.ts), from npm: the same build as the Docker
// image in dev/compose.yaml, with every @atproto package pinned to it (package.json overrides).
// Settings come from the environment (PDS_*), as in the image. Start it with
// `node --require ../loopback.cjs run.mjs` so it listens on 127.0.0.1 only.
import { PDS } from '@atproto/pds'

PDS.run().catch((err) => {
  console.error('PDS failed to start:', err)
  process.exitCode = 1
  setTimeout(() => process.exit(1), 5000).unref()
})
