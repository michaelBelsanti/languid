// A one-off CPU profile of the service's first minute, to find what blocks the event loop at boot.
// Armed by an empty file `profile-boot` in the service's home (touch it over ssh, then deploy or
// restart); the next boot deletes the flag and writes boot-<time>.cpuprofile next to it. Open the
// profile in Chrome DevTools (Performance) or summarize it with scripts/cpuprofile-top.ts.

import fs from 'node:fs'
import { Session } from 'node:inspector/promises'
import path from 'node:path'

export function maybeProfileBoot(dir: string, log: (line: string) => void, ms = 60_000) {
  const flag = path.join(dir, 'profile-boot')
  try {
    fs.rmSync(flag)
  } catch {
    return
  }
  const session = new Session()
  session.connect()
  void (async () => {
    try {
      await session.post('Profiler.enable')
      await session.post('Profiler.setSamplingInterval', { interval: 1000 })
      await session.post('Profiler.start')
      log(`boot profile: recording ${ms / 1000}s`)
      await new Promise((r) => setTimeout(r, ms).unref?.())
      const { profile } = await session.post('Profiler.stop')
      const out = path.join(dir, `boot-${new Date().toISOString().replace(/[:.]/g, '-')}.cpuprofile`)
      fs.writeFileSync(out, JSON.stringify(profile), { mode: 0o600 })
      log(`boot profile: wrote ${out}`)
    } catch (e: any) {
      log(`boot profile failed: ${e?.message ?? e}`)
    } finally {
      session.disconnect()
    }
  })()
}
