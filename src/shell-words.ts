// Spellings of a shell command the permission guards also judge (auto-approve.ts hard rules, permissions.ts deny
// rules): without quotes and escapes (`r'm'`, `~/.ss'h`), and with each part's leading wrappers taken off (`timeout 1
// rm`, `watch curl`, `git -C dir push`). A guard, not a parser: every spelling only ever adds a match.

/** The command as the shell reads its words: quotes, escapes and line continuations gone. */
export const dequote = (command: string) => command.replace(/\\\r?\n/g, '').replace(/["'\\]/g, '')

/**
 * Programs that run the command after them. The number is how many words besides options they take before it
 * (`timeout 5 cmd`, `flock lockfile cmd`, `chroot dir cmd`); options of their own are skipped too.
 */
export const COMMAND_WRAPPERS: Record<string, number> = {
  sudo: 0, doas: 0, env: 0, nohup: 0, time: 0, command: 0, builtin: 0, exec: 0, nice: 0, ionice: 0, xargs: 0, setsid: 0,
  stdbuf: 0, unbuffer: 0, caffeinate: 0, watch: 0, busybox: 0, strace: 0, ltrace: 0, firejail: 0, proxychains: 0,
  proxychains4: 0, torsocks: 0, unshare: 0, nsenter: 0, chronic: 0, ifne: 0, sem: 0, parallel: 0, 'systemd-run': 0,
  timeout: 1, gtimeout: 1, flock: 1, taskset: 1, chroot: 1, chrt: 1, numactl: 0, prlimit: 0, cpulimit: 0,
}

/** Each wrapper's options that take a separate value: `nice -n 5`, `sudo -u bob`, `watch -n 1`, `xargs -I {}`. */
const VALUE_OPTIONS: Record<string, string[]> = {
  sudo: ['-u', '-g', '-p', '-C', '-h', '-U', '-r', '-t', '-D', '-R'],
  doas: ['-u', '-C'],
  env: ['-u', '-C', '--unset', '--chdir'],
  nice: ['-n', '--adjustment'],
  ionice: ['-c', '-n', '-p', '-t'],
  watch: ['-n', '--interval', '-d'],
  xargs: ['-I', '-L', '-n', '-P', '-d', '-E', '-s', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file'],
  stdbuf: ['-i', '-o', '-e'],
  timeout: ['-s', '-k', '--signal', '--kill-after'],
  gtimeout: ['-s', '-k', '--signal', '--kill-after'],
  flock: ['-w', '-E', '--timeout', '--conflict-exit-code'],
  parallel: ['-j', '--jobs', '-S'],
  sem: ['-j', '--id'],
  chrt: ['-p'],
  prlimit: ['-p'],
  cpulimit: ['-l', '-p', '--limit'],
  numactl: ['-C', '-N', '-m', '-i', '-p'],
  unshare: ['-S', '-G', '--setuid', '--setgid'],
  nsenter: ['-t', '-S', '-G', '--target'],
  'systemd-run': ['-p', '-u', '-E', '--unit', '--property', '--setenv', '--uid', '--gid'],
}

/** The parts of a chain, at any depth: `a && b; c | d`, `$(e)`, `(f)`. */
const PARTS = /&&|\|\||[;&|\n\r`(){}]|\$\(|<\(|>\(/

/** One part with its leading assignments and wrappers taken off, each wrapper's own options and words included. */
export function unwrapPart(part: string): string {
  const w = part.trim().split(/\s+/).filter(Boolean)
  let last: string | undefined
  for (let guard = 0; guard < 16 && w.length; guard++) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) {
      w.shift()
      continue
    }
    const program = w[0].replace(/^.*\//, '')
    if (!Object.hasOwn(COMMAND_WRAPPERS, program)) break
    last = program
    w.shift()
    while (w.length && w[0].startsWith('-')) {
      const opt = w.shift()!
      if (VALUE_OPTIONS[program]?.includes(opt) && w.length > 1) w.shift()
    }
    // env's own assignments (`env -i X=1 cmd`) are taken off at the top of the loop.
    for (let n = COMMAND_WRAPPERS[program]; n > 0 && w.length > 1; n--) w.shift()
  }
  // git's own options before its subcommand: `git -C dir push`, `git -c k=v --no-pager fetch`.
  if (w[0]?.replace(/^.*\//, '') === 'git') {
    let i = 1
    while (i < w.length && w[i].startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--config-env)$/.test(w[i]) ? 2 : 1
    w.splice(1, i - 1)
  }
  // A wrapper with nothing after it is the command itself: a bare `env` prints the environment.
  return w.length ? w.join(' ') : (last ?? '')
}

/** The command with every part unwrapped, joined so a rule anchored at a part's start sees each one. */
export const unwrapCommand = (command: string) => command.split(PARTS).map(unwrapPart).filter(Boolean).join(' ; ')

/** Every spelling a guard should judge: as written, unwrapped, dequoted, and both. */
export function spellings(command: string): string[] {
  const plain = dequote(command)
  return [...new Set([command, unwrapCommand(command), plain, unwrapCommand(plain)])]
}
