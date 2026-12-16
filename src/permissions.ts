// What an agent may do on one of its computers without asking: the owner's rules, kept in the
// agent's ai.languid.computer.permissions record for that computer and set on its settings page.
//
// Each computer tool that changes things (bash, edit, write) is asked about first, always allowed,
// or never allowed. bash can also have command rules: commands that run without asking, and
// commands it may never run, each matched by its leading words. Deny beats allow, and anything no
// rule covers asks. Command matching is careful about allowing (a command with substitutions or
// redirections never matches, and every part of a chain must) but it is a guard, not a sandbox:
// a deny rule only catches the command it names, and allowing `find` allows whatever find can do.

import { blankQuoted, dequote, unwrapPart } from './shell-words.ts'

export type ToolMode = 'ask' | 'allow' | 'deny'

/** The tools rules apply to: computer tools that change things. Read-only ones never ask. */
export const RULE_TOOLS = ['bash', 'edit', 'write'] as const

export interface ComputerRules {
  /** Tools that run without asking. */
  allow: string[]
  /** Tools that never run. */
  deny: string[]
  /** bash commands that run without asking, by leading words (`git status`, `npm test`). */
  allowCommands: string[]
  /** bash commands that never run, by leading words. */
  denyCommands: string[]
}

export const NO_RULES: ComputerRules = { allow: [], deny: [], allowCommands: [], denyCommands: [] }

export const COMMAND_LIMITS = { perList: 50, length: 200 }

export interface CallDecision {
  effect: ToolMode
  reason: string
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean)
const normal = (s: string) => words(s).join(' ')

/** Whether a command part starts with a rule's words, whole words only (`git` matches `git log`, not `gitk`). */
function starts(part: string, prefix: string): boolean {
  const p = normal(prefix)
  return !!p && (part === p || part.startsWith(`${p} `))
}

/** Anything that runs another command or writes a file, which an allow rule can't see past. */
const OPAQUE = /`|\$\(|<\(|>\(|[<>(){}\n\r]/

/**
 * The parts of a command chain (`a && b; c | d`), or undefined when it has substitutions,
 * redirections, subshells or more than one line, so that no allow rule can match it. Quoted strings
 * are data and are read as empty (`""`): prose with parentheses or line breaks in a quoted argument
 * (`languid feedback reply x "text (y)"`) is still one plain command (2026-12-16: such a card had no
 * Always allow). A double-quoted `${...}` stays, and makes the command opaque.
 */
export function commandParts(command: string): string[] | undefined {
  const visible = blankQuoted(command, (q) => q.quote === "'" || !q.body.includes('${'))
  if (visible === undefined || OPAQUE.test(visible)) return undefined
  const parts = visible.split(/&&|\|\||[;&|]/).map(normal)
  return parts.every(Boolean) ? parts : undefined
}

/** Words that run the command after them, which a deny rule looks past (`sudo rm` is still `rm`). */
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'time', 'command', 'exec', 'nice', 'xargs', 'builtin', 'doas'])

/** Every command a deny rule should see in `command`, as well as it can tell: each part of each chain, at any depth, without leading assignments and wrappers, as written and as the shell reads it (`r'm'` is rm, `timeout 1 rm` is rm). find's `-delete` and `-exec rm` count as rm. */
function denyParts(command: string): string[] {
  const out = new Set<string>()
  for (const spelling of new Set([command, dequote(command)])) {
    for (const part of spelling.split(/&&|\|\||[;&|\n\r`(){}]|\$\(|<\(|>\(/)) {
      const w = words(unwrapPart(part))
      while (w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]) || WRAPPERS.has(w[0]) || /^-/.test(w[0]))) w.shift()
      // A path to a program counts as the program: /bin/rm is rm.
      if (w.length) w[0] = w[0].replace(/^.*\//, '')
      if (w.length) out.add(w.join(' '))
      if (w[0] === 'find') {
        if (w.includes('-delete')) out.add('rm')
        // `find . -exec rm -rf {} +`, `-execdir`, `-ok`: the command after it.
        for (let i = 1; i < w.length; i++) if (/^-(exec|execdir|ok|okdir)$/.test(w[i]) && w[i + 1]) out.add(words(unwrapPart(w.slice(i + 1).join(' '))).map((x, j) => (j ? x : x.replace(/^.*\//, ''))).join(' '))
      }
    }
  }
  return [...out]
}

/** The command a bash call runs, from its arguments. */
export function bashCommand(argumentsJson: string): string | undefined {
  try {
    const c = JSON.parse(argumentsJson)?.command
    return typeof c === 'string' ? c : undefined
  } catch {
    return undefined
  }
}

/** `.` sourcing a file, where a command starts: `jq .` or `ls .` is an argument (feedback 2026-12-16). */
const SOURCE_DOT = /(?:^|[;&|(){}!\n`]|\b(?:then|else|do)\s)\s*\.\s/

/**
 * The command without heredoc bodies and single-quoted strings, which the shell passes on as data, or the whole command
 * when a shell, eval or source could run that data as code (`bash -c '...'`, `cat <<EOF | sh`).
 */
function shellVisible(command: string): string {
  const bodiless = command.replace(/<<-?\s*(["']?)([A-Za-z_][\w-]*)\1[^\n]*\n[\s\S]*?\n\t*\2(?=\n|$)/g, (m) => m.slice(0, m.indexOf('\n')))
  // A double-quoted string with nothing the shell expands in it ($, `, \) is data too: prose for another CLI
  // (`agy -p "create only sound.js"`) was refused as app-password creation (cameron-stream, 2026-12-13). Only strings
  // with a space go, single- or double-quoted: a one-word one ("app-password") may be the subcommand itself, and a
  // variable's value (A="agent app-") is code the shell expands later. The quotes are paired as the shell pairs them
  // (shell-words.ts quotedStrings), so an apostrophe in double-quoted prose ("you'll") no longer keeps every string as
  // code (2026-12-16: a batch of `languid feedback reply` calls was refused); where pairing is unsure, keep it all.
  const inert = blankQuoted(bodiless, (q, c) => c[q.start - 1] !== '=' && /\s/.test(q.body) && (q.quote === "'" || !/[$`\\]/.test(q.body))) ?? bodiless
  return /(?:^|[\s;|&(`/])(?:ba|z|da|k|fi|c|tc)?sh(?=$|[\s;|&)`])|\beval\b|\bsource\b/.test(inert) || SOURCE_DOT.test(inert) ? command : inert
}

/** A pre-approval guard for a literal sensitive CLI invocation, not a shell sandbox. */
export function agentShellProblem(tool: string, command: unknown): string | undefined {
  if ((tool !== 'bash' && tool !== 'rex_run') || typeof command !== 'string') return undefined
  // Match the subcommand rather than the executable spelling: the checkout CLI and wrappers
  // accept the same arguments. Normalize literal quote/escape spellings and continuations.
  const literal = dequote(command)
  // Any whitespace between the words (a newline too); and a command that names app passwords while it builds a word
  // from a variable, a substitution, eval or ANSI-C quoting, which the words alone can't show isn't `create`.
  const create = /(?:^|[\s;|&(`])agent\s+app-password\s+create(?=$|[\s;|&)(`<>])/.test(literal)
  // eval, printf and source as shell words: `ai.languid.eval.putGrader` names a method, it doesn't run eval.
  const isDynamic = (c: string) => /[$`]|(?:^|[\s;|&(/`])(?:eval|printf|source)(?=$|[\s;|&)`])/.test(c) || SOURCE_DOT.test(c)
  // The looser checks below read only what the shell runs: a heredoc's body and a single-quoted argument are data for
  // the program they go to (a prompt for another CLI, a page written to a file), unless a shell runs them.
  const code = shellVisible(command)
  const codeLiteral = dequote(code)
  // And they match whole shell words (a variable's value counts: `A=agent`), never part of a path or a name: `ls
  // ~/.pi/agent`, `pi-coding-agent`, `@scope/*`, `createAppPassword` or a lexicon id are not the subcommand (feedback
  // 2026-12-16: read-only introspection of pi and rex was refused).
  const words = codeLiteral.split(/[\s;|&()<>`]+|\$\(/).map((w) => w.replace(/^[A-Za-z_]\w*=/, ''))
  const has = (re: RegExp) => words.some((w) => re.test(w))
  const agent = has(/^agent$/)
  const appPass = has(/^app-?pass/i)
  // A glob or brace word in the working directory (`cr*`, `cr{e,}ate`) may expand to `create`; one with a path in it can't.
  const createWord = has(/^create$/) || words.some((w) => !w.includes('/') && /[*?[{]/.test(w))
  // Each needs a word of the subcommand itself (agent, app-password, create) besides the dynamic part: a read-only
  // command that starts with a variable (`"$REL"/bin/x`) and greps for `(tests|pass|fail)` in a languid checkout was
  // refused (feedback 2026-12-11), as was `grep app-password $DIR`.
  const built =
    (appPass && (createWord || (isDynamic(code) && agent))) ||
    (agent && createWord && isDynamic(code)) ||
    // A program named by a variable (`$A $B create`) while the command spells out a word of `agent app-password create`.
    (/(?:^|[;&|(\n`]|\$\()\s*(?:[A-Za-z_]\w*=\S*\s+)*["']?\$/.test(code) && (agent || appPass || has(/^create$|^password/i)))
  if (create || built) {
    return 'Agent shell calls that create app passwords are temporarily blocked for security: the password could appear in tool output. Your principal can run the command in their own terminal. If you need an agent to create a password, use Languid’s feedback tool and tell us what you’re trying to do. Don’t include passwords or invite codes.'
  }
}

/** What the rules say about one call: allow it, deny it, or ask the owner. */
export function decideCall(rules: ComputerRules, tool: string, argumentsJson: string, computer = 'this computer'): CallDecision {
  if (tool === 'rex_run') {
    const shell = decideCall(rules, 'bash', argumentsJson, computer)
    return shell.effect === 'deny' ? shell : { effect: 'ask', reason: `Interactive jobs on ${computer} always ask first` }
  }
  const command = tool === 'bash' ? bashCommand(argumentsJson) : undefined
  if (rules.deny.includes(tool)) return { effect: 'deny', reason: `${tool} is never allowed on ${computer}` }
  if (command !== undefined && rules.denyCommands.length) {
    for (const part of denyParts(command)) {
      const hit = rules.denyCommands.find((p) => starts(part, p))
      if (hit) return { effect: 'deny', reason: `\`${normal(hit)}\` is never allowed on ${computer}` }
    }
  }
  if (rules.allow.includes(tool)) return { effect: 'allow', reason: `${tool} always runs on ${computer}` }
  if (command !== undefined && rules.allowCommands.length) {
    const parts = commandParts(command)
    if (parts && parts.every((part) => rules.allowCommands.some((p) => starts(part, p)))) {
      return { effect: 'allow', reason: `this command always runs on ${computer}` }
    }
  }
  return { effect: 'ask', reason: `${tool} on ${computer} asks first` }
}

/**
 * The command rule an "Always allow" on this bash call would save: its program, and the
 * subcommand if there is one (`git status -s` gives `git status`, `ls -la` gives `ls`). Only for a
 * single plain command; a chain or anything opaque gets no suggestion.
 */
export function suggestCommand(command: string): string | undefined {
  const parts = commandParts(command)
  if (!parts || parts.length !== 1) return undefined
  const [program, sub] = words(parts[0])
  if (!program || /^[A-Za-z_][A-Za-z0-9_]*=/.test(program)) return undefined
  // A program that runs whatever comes after it (a shell, an interpreter, a wrapper) as a rule would
  // allow every command; one named by a path or with quotes isn't the program a rule can match.
  if (RUNS_ANYTHING.has(program.replace(/^.*\//, '').toLowerCase()) || /[\/"'\\$]/.test(program)) return undefined
  if (NEVER_ALWAYS.has(program.toLowerCase()) || /^mkfs\b/i.test(program)) return undefined
  if (sub && /^[A-Za-z][\w:-]*$/.test(sub)) {
    const rule = `${program} ${sub}`
    if (NEVER_ALWAYS_SUB.has(rule.toLowerCase())) return undefined
    // A third word when it reads as a sub-subcommand, not data: `languid feedback reply <agent> ...` gives
    // `languid feedback reply`, so the rule allows replies, not all of `languid feedback`.
    const third = words(parts[0])[2]
    return third && /^[a-z][a-z-]*$/.test(third) ? `${rule} ${third}` : rule
  }
  // `git -c x status` would give `git`, which allows `git push` too.
  if (sub?.startsWith('-') && SUBCOMMAND_TOOLS.has(program.toLowerCase())) return undefined
  return program
}

/** Programs that delete or wipe: a card never offers them as a rule (the owner can still add one in settings). */
const NEVER_ALWAYS = new Set(['rm', 'rmdir', 'shred', 'dd', 'fdisk', 'wipefs', 'truncate', 'reboot', 'shutdown', 'halt', 'poweroff', 'kill', 'killall', 'pkill'])
/** Subcommands that rewrite or throw away work, which a prefix rule would also allow with --force. */
const NEVER_ALWAYS_SUB = new Set(['git push', 'git reset', 'git clean', 'git filter-branch'])

/** Programs whose arguments are another command or a program to run: never suggested as a rule. */
const RUNS_ANYTHING = new Set([
  ...WRAPPERS, 'sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'pwsh', 'powershell', 'cmd', 'eval', 'source', '.',
  'python', 'python3', 'python2', 'node', 'deno', 'bun', 'bunx', 'npx', 'pnpx', 'ruby', 'perl', 'php', 'lua', 'osascript',
  'timeout', 'watch', 'nohup', 'su', 'ssh', 'script', 'parallel', 'uvx', 'pipx',
])
/** Programs with subcommands, where a leading option hides which one runs. */
const SUBCOMMAND_TOOLS = new Set(['git', 'npm', 'pnpm', 'yarn', 'docker', 'kubectl', 'cargo', 'go', 'gh', 'fly', 'flyctl', 'brew', 'apt', 'apt-get', 'pip', 'pip3', 'just', 'systemctl', 'launchctl', 'terraform', 'helm', 'aws', 'gcloud', 'az'])

/** A list of command rules from a form, one per line. Throws, saying which line, on anything that can't be a rule. */
export function parseCommands(text: string, label: string): string[] {
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const rule = normal(line)
    if (!rule || out.includes(rule)) continue
    if (rule.length > COMMAND_LIMITS.length) throw new Error(`${label}: "${rule.slice(0, 40)}…" is longer than ${COMMAND_LIMITS.length} characters`)
    if (OPAQUE.test(rule) || /[;&|]/.test(rule)) throw new Error(`${label}: "${rule}" should be the start of one plain command, without ; & | < > ( ) or $( )`)
    out.push(rule)
  }
  if (out.length > COMMAND_LIMITS.perList) throw new Error(`${label}: at most ${COMMAND_LIMITS.perList} commands`)
  return out
}

/** The mode a tool is in under these rules. */
export function toolMode(rules: ComputerRules, tool: string): ToolMode {
  return rules.deny.includes(tool) ? 'deny' : rules.allow.includes(tool) ? 'allow' : 'ask'
}

export function emptyRules(r: ComputerRules): boolean {
  return !r.allow.length && !r.deny.length && !r.allowCommands.length && !r.denyCommands.length
}
