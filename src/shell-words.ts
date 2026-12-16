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

/** One quoted string of a command: where it is (quotes included), its quote and what's between them. */
export interface Quoted {
  start: number
  end: number
  quote: '"' | "'"
  body: string
}

/**
 * The command's quoted strings, paired as the shell pairs them: a backslash outside single quotes escapes the next
 * character, and a single quote inside double quotes is just a character. Undefined where pairing them up could go
 * wrong: a quote left open, ANSI-C quoting (`$'...'`), a comment (`# it's`), or a double-quoted string with a command
 * substitution in it (`"$(echo "a")"` nests quotes). A guard that gets undefined reads the command as written.
 */
export function quotedStrings(command: string): Quoted[] | undefined {
  const out: Quoted[] = []
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(command[i - 1]))) return undefined
    if (c === "'") {
      if (command[i - 1] === '$') return undefined
      const j = command.indexOf("'", i + 1)
      if (j < 0) return undefined
      out.push({ start: i, end: j + 1, quote: "'", body: command.slice(i + 1, j) })
      i = j
      continue
    }
    if (c === '"') {
      let j = i + 1
      while (j < command.length && command[j] !== '"') j += command[j] === '\\' ? 2 : 1
      if (j >= command.length) return undefined
      const body = command.slice(i + 1, j)
      if (/`|\$\(/.test(body)) return undefined
      out.push({ start: i, end: j + 1, quote: '"', body })
      i = j
    }
  }
  return out
}

/** The command with each quoted string `blank` picks emptied (`''` or `""`), or undefined when quotedStrings is. */
export function blankQuoted(command: string, blank: (q: Quoted, command: string) => boolean): string | undefined {
  const qs = quotedStrings(command)
  if (!qs) return undefined
  let out = ''
  let at = 0
  for (const q of qs) {
    if (!blank(q, command)) continue
    out += command.slice(at, q.start) + q.quote + q.quote
    at = q.end
  }
  return out + command.slice(at)
}
