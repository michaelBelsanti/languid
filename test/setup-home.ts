// Preloaded into every test process (scripts/run-tests.ts and `just test` pass --import). A test file that doesn't
// set LANGUID_HOME gets a directory of its own, removed when it exits. Files run side by side in separate processes;
// two that both fell back to the default home shared its SQLite files (the work index starts over when its file
// won't open, deleting it under the other), and CI failed with "disk I/O error" (2026-12-15).
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (!process.env.LANGUID_HOME) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  process.env.LANGUID_HOME = dir
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
}

// The service's per-IP rate limits are for the internet, not for a test polling its own run every 50 ms from
// 127.0.0.1: on a slow CI runner those polls tripped them and pages came back RateLimitExceeded (2026-12-15).
// A test about the limits passes its own `limits` to createService, which this doesn't touch.
process.env.LANGUID_RATE_LIMITS ??= 'off'

// The service's own accounts (ops.<domain>, training.<domain>) get a suffix per test process: test services share
// one dev PDS, and a second making ops.test was refused "Handle already taken" (CI, 2026-12-15).
process.env.LANGUID_SERVICE_ACCOUNT_SUFFIX ??= `-${crypto.randomBytes(3).toString('hex')}`
