// Running a command confined to one directory: sandbox-exec (macOS) or bwrap (Linux), no writes outside the
// directory, no network, no reads of the home directory, and a scrubbed environment. The product factory's
// workspace (src/factory.ts) and code checks (src/exec-check.ts) both run untrusted code this way.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type Isolation = 'sandbox-exec' | 'bwrap'

let cachedIsolation: Isolation | null | undefined

/** The isolation this computer has (verified to actually confine a process), or undefined. */
export function isolation(): Isolation | undefined {
  if (cachedIsolation !== undefined) return cachedIsolation ?? undefined
  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
    const ok = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0
    cachedIsolation = ok ? 'sandbox-exec' : null
    return cachedIsolation ?? undefined
  }
  if (process.platform === 'linux') {
    const ok = spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-all', '--', '/bin/true']).status === 0
    cachedIsolation = ok ? 'bwrap' : null
    return cachedIsolation ?? undefined
  }
  cachedIsolation = null
  return undefined
}

const PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', path.dirname(process.execPath)].join(':')

/**
 * The argv that runs `command` in `dir` with nothing else writable, no network, and a clean environment. `writable`
 * directories may be written too; `readable` ones (an install under the home directory) are only read.
 */
export function confined(dir: string, command: string, how: Isolation, writable: string[] = [], o: { readable?: string[]; env?: Record<string, string> } = {}): string[] {
  const readable = o.readable ?? []
  const extra = Object.entries(o.env ?? {}).map(([k, v]) => `${k}=${v}`)
  const env = ['/usr/bin/env', '-i', `PATH=${PATH}`, `HOME=${dir}`, `TMPDIR=${path.join(dir, '.tmp')}`, 'LANG=en_US.UTF-8', ...extra]
  if (how === 'sandbox-exec') {
    const q = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`
    const profile = [
      '(version 1)',
      '(allow default)',
      '(deny network*)',
      '(allow network* (local unix))',
      '(deny file-write* (subpath "/"))',
      `(allow file-write* ${[dir, ...writable].map((d) => `(subpath ${q(d)})`).join(' ')} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
      `(allow file-read* ${writable.map((d) => `(subpath ${q(d)})`).join(' ')})`,
      `(deny file-read* (subpath ${q(os.homedir())}))`,
      `(allow file-read* (subpath ${q(dir)})${readable.map((d) => ` (subpath ${q(d)})`).join('')})`,
    ].join('')
    return [...env, '/usr/bin/sandbox-exec', '-p', profile, '/bin/bash', '-c', command]
  }
  // The home tmpfs would hide a Node installed under it (nvm, fnm), so bind its install back read-only.
  const nodeHome = path.dirname(path.dirname(process.execPath))
  const keep = [...(nodeHome.startsWith(os.homedir() + path.sep) ? [nodeHome] : []), ...readable.filter((d) => d.startsWith(os.homedir() + path.sep))]
  return [
    ...env,
    'bwrap', '--ro-bind', '/', '/', '--tmpfs', os.homedir(), ...keep.flatMap((d) => ['--ro-bind', d, d]), '--bind', dir, dir, ...writable.flatMap((d) => ['--bind', d, d]), '--dev', '/dev', '--proc', '/proc',
    '--unshare-all', '--die-with-parent', '--chdir', dir, '/bin/bash', '-c', command,
  ]
}
