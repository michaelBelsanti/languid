// Credentials on a connected computer that read-only tools never open.
//
// read, grep, find and ls run without asking the owner, so an agent steered by text it read (a web
// page, a file, a tool's output) could otherwise open the owner's keys and sign-ins without anyone
// seeing: SSH keys, cloud and CLI tokens, Languid's own sign-in, model keys. read refuses these
// paths and grep refuses to search them or any folder that holds them (a home folder). bash can
// still reach them, and bash asks the owner first unless they chose otherwise.
//
// A guard for silent reads, not a sandbox: it can't know every place a secret can live.

import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { getEnv } from './config.ts'

/** Folders under home that hold credentials, relative to home. */
const SECRET_DIRS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.fly',
  '.stripe',
  '.codex',
  '.gemini',
  '.claude',
  '.pi',
  '.letta',
  '.password-store',
  '.config/gh',
  '.config/gcloud',
  '.config/languid',
  '.config/op',
  '.config/hub',
  '.config/doctl',
  '.local/share/keyrings',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Application Support/Languid',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox',
  'Library/Application Support/BraveSoftware',
  'Library/Application Support/Arc',
  'Library/Application Support/Microsoft Edge',
  'Library/Safari',
  '.mozilla',
  '.config/google-chrome',
  '.config/chromium',
  '.config/BraveSoftware',
  'AppData/Roaming/Mozilla',
  'AppData/Local/Google/Chrome',
  'AppData/Local/Microsoft/Credentials',
  'AppData/Roaming/Microsoft/Credentials',
]

/**
 * The same credential places as words of a shell command or an edited path, for Auto's hard rules (auto-approve.ts),
 * which can't resolve paths: each folder as a path segment anywhere (`~/.fly/config.yml`, `.ssh/id_rsa` from home),
 * `.claude` only under a home folder (projects keep a `.claude` of their own), and browser cookie and password stores.
 */
export const SECRET_PATH_WORD = new RegExp(
  [
    `(?:^|[\\s'"=<>:/\\\\])(?:${SECRET_DIRS.filter((d) => d !== '.claude').map((d) => d.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[\\/\\\\]').replace(/ /g, '\\\\? ')).join('|')})(?=$|[\\/\\\\\\s'";&|)<>])`,
    `(?:~|\\$\\{?HOME\\}?|/home/[^/\\s]+|/Users/[^/\\s]+|/root)[\\/\\\\]\\.claude(?=$|[\\/\\s'";&|)<>])`,
    `(?:^|[\\s'"=<>/\\\\])(?:\\.pgpass|\\.my\\.cnf|\\.git-credentials|credentials\\.json|[^\\s/]*\\.(?:kdbx|jks))(?=$|[\\s'";&|)<>])`,
    `\\b(?:Cookies|Login Data|Login\\\\? Data|logins\\.json|key[34]\\.db|cookies\\.sqlite|Local State)\\b`,
  ].join('|'),
  'i',
)

/** Files anywhere whose names say they hold secrets. */
const SECRET_FILE = /^(\.env(\..+)?|\.netrc|_netrc|\.npmrc|\.pypirc|\.git-credentials|\.pgpass|\.my\.cnf|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|keystore|jks|kdbx))$/i

/** Another process's environment (a sandbox runner's token) or memory. */
const PROC_SECRET = /^\/proc\/(\d+|self|thread-self)(\/task\/\d+)?\/(environ|mem|cmdline|auxv)$/

/** A languid home (~/.languid, or another one a Mac app runner uses, like ~/.languid-work): its sign-in, not its job logs. */
const LANGUID_HOME = /^\.languid[\w.-]*$/

function real(p: string): string {
  try {
    return fs.realpathSync.native(p)
  } catch {
    // A path that doesn't exist yet: resolve what does exist above it.
    const parent = path.dirname(p)
    return parent === p ? p : path.join(real(parent), path.basename(p))
  }
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child)
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel))
}

/** Credential folders on this computer, resolved. */
function secretDirs(home: string): string[] {
  const dirs = SECRET_DIRS.map((d) => path.join(home, d))
  const languidHome = getEnv('LANGUID_HOME')
  if (languidHome) dirs.push(path.join(languidHome, 'state.json'))
  return dirs.map(real)
}

/** Why `target` (absolute) is a credential read tools don't open, or undefined. */
export function secretPath(target: string, home = os.homedir(), jobsDir?: string): string | undefined {
  const t = real(path.resolve(target))
  const h = real(home)
  // This runner's own job logs, which agents are told to read: never another account's.
  if (jobsDir && inside(t, real(jobsDir)) && !SECRET_FILE.test(path.basename(t))) return undefined
  if (PROC_SECRET.test(t)) return "it holds a process's environment or memory"
  if (SECRET_FILE.test(path.basename(t))) return 'its name says it holds credentials'
  for (const d of secretDirs(home)) if (inside(t, d)) return 'it holds credentials or sign-ins'
  // A languid home's own files (its sign-in), but not the job logs agents are told to read.
  const rel = path.relative(h, t)
  const [first, second] = rel.split(path.sep)
  if (!rel.startsWith('..') && first && LANGUID_HOME.test(first) && (jobsDir || second !== 'jobs')) return "it holds Languid's sign-in and other accounts' files on this computer"
  return undefined
}

/** Why searching `root` (absolute) would read credentials: it is one, or a folder that holds one. */
export function secretSearch(root: string, home = os.homedir(), jobsDir?: string): string | undefined {
  const r = real(path.resolve(root))
  const own = secretPath(r, home, jobsDir)
  if (own) return own
  if (inside(r, '/proc') || r === '/') return 'it includes other processes\' environments'
  const h = real(home)
  if (inside(h, r)) return 'it includes the whole home folder, where keys and sign-ins live'
  for (const d of secretDirs(home)) if (inside(d, r)) return 'it includes folders that hold credentials or sign-ins'
  return undefined
}

/**
 * grep's output without lines from files whose names say they hold credentials (`.env`, keys): rg searches hidden
 * and globbed files too, so the search root alone can't keep them out. Each line starts with its file's path.
 */
export function hideSecretLines(text: string): { text: string; hidden: number } {
  const files = new Set<string>()
  const kept = text.split('\n').filter((line) => {
    const m = /^(.+?)(?::\d+:|-\d+-)/.exec(line)
    const file = m?.[1]
    if (file && (SECRET_FILE.test(path.basename(file)) || /(^|\/)\.git\/config$/.test(file))) {
      files.add(file)
      return false
    }
    return true
  })
  if (!files.size) return { text, hidden: 0 }
  return { text: `${kept.join('\n')}\n[lines from ${files.size} credential file(s) hidden: use bash, which asks your principal, to read them]`, hidden: files.size }
}

/**
 * Why a read-only tool call would open credentials, or undefined. `dir` is the call's working
 * directory. Only read and grep look inside files; find and ls list names.
 */
export function readProblem(tool: string, params: Record<string, any>, dir: string, home = os.homedir(), jobsDir?: string): string | undefined {
  const rel = (p: unknown) => {
    const s = typeof p === 'string' && p ? p : '.'
    const expanded = s === '~' ? home : s.startsWith('~/') ? path.join(home, s.slice(2)) : s
    return path.resolve(dir, expanded)
  }
  let why: string | undefined
  let target = ''
  if (tool === 'read') why = secretPath((target = rel(params.path ?? params.file_path)), home, jobsDir)
  else if (tool === 'grep') {
    why = secretSearch((target = rel(params.path)), home, jobsDir)
    // A glob that names a credential file asks for exactly what the output filter hides.
    if (!why && typeof params.glob === 'string' && /\.env|netrc|npmrc|pypirc|credential|id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p12|pfx|keystore|jks|kdbx)\b|git-credentials|pgpass/i.test(params.glob)) why = 'its glob names files that hold credentials'
  }
  if (!why) return undefined
  return `${tool} won't open ${target}: ${why}. Search or read inside a project folder instead. If you really need this, use bash, which asks your principal first.`
}
