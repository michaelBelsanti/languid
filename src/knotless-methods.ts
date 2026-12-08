// Git repositories for agents (src/knotless.ts): the ai.languid.git.* methods of the xrpc tool.
// The repositories are knotless's (knotless.dev): records in the agent's own public repo, or a space
// of their own for a private one, so knotless, git and knotless.dev read what an agent commits.
// Reads run unasked; creating a repository and committing ask the owner (policy.ts BUILTIN_RULES).

import { guardedFetch, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { isTreeMode } from './git-objects.ts'
import { type Change, commit, createRepo, defaultBranch, diffTrees, flatten, isText, type Located, listOwn, loadObjects, locate, readCommit, resolveRev, treeAt, validPath, webUrl } from './knotless.ts'
import type { MethodShape } from './policy.ts'
import type { Method, MethodContext } from './methods.ts'

type Schema = Record<string, unknown>
const str = (description: string): Schema => ({ type: 'string', description })
const bool = (description: string): Schema => ({ type: 'boolean', description })
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, required })

/** Listed as one line in the agent's prompt (codemode.ts renderXrpcContext); describeTool shows each. */
export const GIT_GROUP = {
  prefix: 'ai.languid.git',
  description: 'Git repositories in your account, on knotless.dev (public, or private in a space of their own): create one, commit files, read refs, trees, files, log and diffs. git clone https://knotless.dev/<handle>/<name> works too.',
}

const repoParam = str('The repository: its name, for one of yours, or "handle/name" for someone else\'s public one')
const revParam = str('A branch, tag, commit SHA (or 4+ character prefix), with ~N for ancestors; omit for the default branch')
const readShape: MethodShape = { collection: false, repos: ['network'] }
const writeShape: MethodShape = { collection: false, repos: ['network'] }
const read = () => ({ repo: 'network' as const, write: false })
const write = () => ({ repo: 'network' as const, write: true })

const self = (ctx: MethodContext) => ({ did: ctx.store.entry.agent.did, handle: ctx.store.entry.agent.handle })
const open = (ctx: MethodContext, args: { repo?: unknown } | undefined) => {
  const ref = args?.repo
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('repo is required (a string)')
  return locate(ctx.store.session, ref, ctx.store.state.pds, self(ctx))
}
const urlOf = (l: Located) => webUrl(l.handle ?? l.owner, l.repo.record.rkey)
const short = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

const createRepoMethod: Method = {
  nsid: 'ai.languid.git.createRepo',
  kind: 'procedure',
  description: 'Create a git repository in your account. Public ones anyone can read and clone; a private one lives in a space only you can read. Empty until the first commit, which makes its main branch.',
  input: obj({ name: str('1-100 of A-Z a-z 0-9 . _ ~ -'), description: str('What it is, in a line'), private: bool('Keep it in a space only you can read; default false') }, ['name']),
  output: obj({ name: str('Name'), url: str('Its page on knotless.dev'), clone: str('git clone URL'), private: { type: 'boolean' } }, ['name', 'url', 'private']),
  target: write,
  shape: writeShape,
  approval: (args) => ({
    intention: `create the ${args?.private === true ? 'private ' : ''}git repository "${short(String(args?.name ?? ''), 100)}"`,
    args: { name: args?.name, ...(args?.description ? { description: short(String(args.description), 300) } : {}), private: args?.private === true },
  }),
  async run(args, ctx) {
    const name = typeof args?.name === 'string' ? args.name.trim() : ''
    if (args?.description !== undefined && typeof args.description !== 'string') throw new Error('description must be a string')
    if (args?.private !== undefined && typeof args.private !== 'boolean') throw new Error('private must be true or false')
    await createRepo(ctx.store.session, { name, description: args?.description, private: args?.private === true })
    const url = webUrl(ctx.store.entry.agent.handle, name)
    return { name, url, ...(args?.private ? {} : { clone: url }), private: args?.private === true }
  },
}

const changeSchema = obj({
  path: str('Path from the repository root, like "src/run.ts"'),
  content: str('The whole new file: text, or base64 with encoding "base64"'),
  encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'How content is written; default utf8' },
  executable: bool('Mark the file executable'),
  edits: { type: 'array', description: 'Instead of content: replacements in the file as the branch has it, in order; each old must be there exactly once', items: obj({ old: str('Text the file holds once'), new: str('What replaces it') }, ['old', 'new']) },
  delete: bool('Delete the file (or directory) at path'),
}, ['path'])

function changesOf(raw: unknown): Change[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('changes is required: a list of { path, content | edits | delete }')
  if (raw.length > 500) throw new Error('at most 500 changes per commit')
  let bytes = 0
  return raw.map((item: unknown, i: number) => {
    const c = item as { path?: unknown; content?: unknown; encoding?: unknown; executable?: unknown; edits?: unknown; delete?: unknown } | null
    const at = `changes[${i}]`
    if (!c || typeof c !== 'object') throw new Error(`${at} must be an object`)
    const path = typeof c.path === 'string' ? c.path.replace(/^\.?\//, '') : ''
    if (!validPath(path)) throw new Error(`${at}.path ${JSON.stringify(c.path)} isn't a path in a repository`)
    const ways = [c.content !== undefined, c.edits !== undefined, c.delete === true].filter(Boolean).length
    if (ways !== 1) throw new Error(`${at} (${path}) needs exactly one of content, edits or delete: true`)
    if (c.delete === true) return { path, delete: true as const }
    if (c.edits !== undefined) {
      const edits = c.edits as { old?: unknown; new?: unknown }[]
      if (!Array.isArray(edits) || !edits.length || edits.some((e) => typeof e?.old !== 'string' || typeof e?.new !== 'string')) throw new Error(`${at}.edits must be a list of { old, new } strings`)
      return { path, edits: edits.map((e) => ({ old: e.old as string, new: e.new as string })) }
    }
    if (typeof c.content !== 'string') throw new Error(`${at}.content must be a string`)
    if (c.encoding !== undefined && c.encoding !== 'utf8' && c.encoding !== 'base64') throw new Error(`${at}.encoding must be "utf8" or "base64"`)
    const put = c.encoding === 'base64' ? Buffer.from(c.content, 'base64') : Buffer.from(c.content, 'utf8')
    bytes += put.length
    if (bytes > 8 * 1024 * 1024) throw new Error('a commit carries at most 8 MB of files')
    return { path, put, ...(c.executable === true ? { executable: true } : {}) }
  })
}

const commitMethod: Method = {
  nsid: 'ai.languid.git.commit',
  kind: 'procedure',
  description: 'Commit file changes to a branch of one of your repositories, without a checkout. Replays onto the branch if it moved meanwhile; with base, a path changed since base is a conflict instead.',
  input: obj(
    {
      repo: str('The name of one of your repositories'),
      branch: str('Default: the default branch. A new branch starts from base, or the default branch'),
      message: str('The commit message'),
      changes: { type: 'array', description: 'What to change', items: changeSchema },
      base: str('The commit SHA you read the files at'),
    },
    ['repo', 'message', 'changes'],
  ),
  output: obj({ sha: str('The new commit, or the branch tip when nothing changed'), parent: str('The commit it was built on'), branch: str('Branch'), changed: { type: 'boolean' }, url: str('The commit on knotless.dev') }, ['sha', 'branch', 'changed']),
  target: write,
  shape: writeShape,
  approval(args) {
    const changes = Array.isArray(args?.changes) ? args.changes : []
    const what = changes.slice(0, 50).map((c: { path?: unknown; delete?: unknown; edits?: unknown; content?: unknown }) => `${typeof c?.path === 'string' ? short(c.path, 200) : '?'} (${c?.delete === true ? 'delete' : c?.edits ? `${Array.isArray(c.edits) ? c.edits.length : 0} edits` : `${typeof c?.content === 'string' ? c.content.length : 0} chars`})`)
    if (changes.length > 50) what.push(`… and ${changes.length - 50} more`)
    const message = String(args?.message ?? '').split('\n')[0]
    return {
      intention: `commit "${short(message, 120)}" to the git repository ${short(String(args?.repo ?? ''), 100)}${args?.branch ? ` (${short(String(args.branch), 60)})` : ''}: ${changes.length} file${changes.length === 1 ? '' : 's'}`,
      args: { repo: args?.repo, ...(args?.branch ? { branch: args.branch } : {}), message: short(String(args?.message ?? ''), 2000), changes: what, ...(args?.base ? { base: args.base } : {}) },
    }
  },
  async run(args, ctx) {
    const message = typeof args?.message === 'string' ? args.message : ''
    if (!message.trim()) throw new Error('message is required')
    if (message.length > 20_000) throw new Error('message is over 20,000 characters')
    if (args?.base !== undefined && (typeof args.base !== 'string' || !/^[0-9a-f]{40}$/.test(args.base))) throw new Error('base must be a full 40-character commit SHA')
    const changes = changesOf(args?.changes)
    const found = await open(ctx, args)
    if (found.owner !== ctx.store.entry.agent.did) throw new Error("you can commit only to your own repositories")
    const branch = typeof args?.branch === 'string' && args.branch.trim() ? args.branch.trim().replace(/^refs\/heads\//, '') : defaultBranch(found.repo)
    const author = { name: ctx.store.entry.agent.handle, email: `${ctx.store.entry.agent.did}@knotless.invalid` }
    const done = await commit(found.store, found.repo.record.rkey, { branch, message, changes, author, ...(args?.base ? { base: args.base } : {}) })
    return { sha: done.sha, ...(done.parent ? { parent: done.parent } : {}), branch, changed: done.changed, url: `${urlOf(found)}/commit/${done.sha}` }
  },
}

const listReposMethod: Method = {
  nsid: 'ai.languid.git.listRepos',
  kind: 'query',
  description: "List your git repositories, or someone else's public ones.",
  input: obj({ owner: str('Handle or DID; omit for yours') }),
  output: obj({ repos: { type: 'array', items: obj({ name: str('Name'), description: str('Description'), private: { type: 'boolean' }, url: str('Its page') }) } }, ['repos']),
  target: read,
  shape: readShape,
  async run(args, ctx) {
    const owner = typeof args?.owner === 'string' ? args.owner.trim().replace(/^@/, '') : ''
    const me = self(ctx)
    if (!owner || owner === me.did || owner.toLowerCase() === me.handle.toLowerCase()) {
      const repos = await listOwn(ctx.store.session)
      return { repos: repos.map((r) => ({ ...r, url: webUrl(me.handle, r.name) })) }
    }
    const { did, pds } = await resolveRepo(owner, ctx.store.state.pds)
    const page = await guardedFetch(xrpcUrl(pds, 'com.atproto.repo.listRecords', { repo: did, collection: 'dev.knotless.repo', limit: 100 }), [new URL(ctx.store.state.pds).origin])
    return { repos: ((page.records ?? []) as { uri: string; value?: { description?: string } }[]).map((r) => ({ name: String(r.uri).split('/').pop(), ...(r.value?.description ? { description: r.value.description } : {}), private: false, url: webUrl(owner, String(r.uri).split('/').pop()!) })) }
  },
}

const listRefsMethod: Method = {
  nsid: 'ai.languid.git.listRefs',
  kind: 'query',
  description: "A repository's branches and tags, and where each points.",
  input: obj({ repo: repoParam }, ['repo']),
  output: obj({ defaultBranch: str('Default branch'), branches: { type: 'array', items: obj({ name: str('Name'), sha: str('Commit') }) }, tags: { type: 'array', items: obj({ name: str('Name'), sha: str('Object') }) }, private: { type: 'boolean' }, url: str('Its page') }, ['branches', 'tags']),
  target: read,
  shape: readShape,
  async run(args, ctx) {
    const found = await open(ctx, args)
    const refs = found.repo.refs.filter((r) => r.value.target)
    const of = (prefix: string) => refs.filter((r) => r.value.name.startsWith(prefix)).map((r) => ({ name: r.value.name.slice(prefix.length), sha: r.value.target!, updatedAt: r.value.updatedAt })).sort((a, b) => (a.name < b.name ? -1 : 1))
    return { defaultBranch: defaultBranch(found.repo), branches: of('refs/heads/'), tags: of('refs/tags/'), private: found.private, url: urlOf(found), ...(found.repo.record.value.description ? { description: found.repo.record.value.description } : {}) }
  },
}

const kindOf = (mode: string) => (isTreeMode(mode) ? 'dir' : mode === '120000' ? 'link' : mode === '160000' ? 'submodule' : 'file')

const getTreeMethod: Method = {
  nsid: 'ai.languid.git.getTree',
  kind: 'query',
  description: 'The files and directories at a path of a revision; recursive lists every file under it.',
  input: obj({ repo: repoParam, rev: revParam, path: str('Directory; omit for the root'), recursive: bool('Every file under path, as paths') }, ['repo']),
  output: obj({ commit: str('The commit read'), entries: { type: 'array', items: obj({ path: str('Path'), type: str('file, dir, link or submodule'), size: { type: 'integer' }, executable: { type: 'boolean' } }) } }, ['commit', 'entries']),
  target: read,
  shape: readShape,
  async run(args, ctx) {
    const found = await open(ctx, args)
    const objects = await loadObjects(found.repo)
    const sha = resolveRev(found.repo, objects, args?.rev)
    const root = readCommit(objects, sha).tree
    const dir = typeof args?.path === 'string' ? args.path.replace(/^\/+|\/+$/g, '') : ''
    const size = (s: string) => objects.get(s)?.data.length
    if (args?.recursive === true) {
      const files = [...flatten(objects, root)].filter(([p]) => !dir || p.startsWith(`${dir}/`))
      if (dir && !files.length) throw new Error(`no directory ${dir} at ${sha.slice(0, 12)}`)
      const entries = files.slice(0, 5000).map(([path, e]) => ({ path, type: kindOf(e.mode), ...(kindOf(e.mode) === 'file' ? { size: size(e.sha) } : {}), ...(e.mode === '100755' ? { executable: true } : {}) }))
      return { commit: sha, entries, ...(files.length > 5000 ? { truncated: true } : {}) }
    }
    const listed = treeAt(objects, root, dir)
    if (!listed) throw new Error(`no directory ${dir} at ${sha.slice(0, 12)}`)
    const entries = listed.map((e) => ({ path: dir ? `${dir}/${e.name}` : e.name, type: kindOf(e.mode), ...(kindOf(e.mode) === 'file' ? { size: size(e.sha) } : {}), ...(e.mode === '100755' ? { executable: true } : {}) }))
    return { commit: sha, entries }
  },
}

const MAX_FILE_CHARS = 200_000

const getFileMethod: Method = {
  nsid: 'ai.languid.git.getFile',
  kind: 'query',
  description: 'A file at a revision: text as is, anything else as base64.',
  input: obj({ repo: repoParam, path: str('Path from the repository root'), rev: revParam }, ['repo', 'path']),
  output: obj({ commit: str('The commit read'), path: str('Path'), size: { type: 'integer' }, encoding: str('utf8 or base64'), content: str('The file'), executable: { type: 'boolean' }, truncated: { type: 'boolean' } }, ['commit', 'path', 'content', 'encoding']),
  target: read,
  shape: readShape,
  async run(args, ctx) {
    const path = typeof args?.path === 'string' ? args.path.replace(/^\.?\/+/, '') : ''
    if (!validPath(path)) throw new Error('path is required: a file path from the repository root')
    const found = await open(ctx, args)
    const objects = await loadObjects(found.repo)
    const sha = resolveRev(found.repo, objects, args?.rev)
    const entry = flatten(objects, readCommit(objects, sha).tree).get(path)
    if (!entry) throw new Error(`no file ${path} at ${sha.slice(0, 12)}`)
    const blob = objects.get(entry.sha)
    if (!blob) throw new Error(`${path}'s contents aren't in the repository's packs`)
    const text = isText(blob.data)
    const content = text ? blob.data.toString('utf8') : blob.data.toString('base64')
    const truncated = content.length > MAX_FILE_CHARS
    return { commit: sha, path, size: blob.data.length, encoding: text ? 'utf8' : 'base64', content: truncated ? content.slice(0, MAX_FILE_CHARS) : content, ...(entry.mode === '100755' ? { executable: true } : {}), ...(truncated ? { truncated: true } : {}) }
  },
}

const logMethod: Method = {
  nsid: 'ai.languid.git.log',
  kind: 'query',
  description: 'Commits from a revision back, newest first; with path, only those that changed it.',
  input: obj({ repo: repoParam, rev: revParam, path: str('Only commits that changed this file or directory'), limit: { type: 'integer', minimum: 1, maximum: 200, default: 20, description: 'How many; default 20' } }, ['repo']),
  output: obj({ commits: { type: 'array', items: obj({ sha: str('Commit'), message: str('Message'), author: str('Name <email>'), date: str('ISO time'), parents: { type: 'array', items: str('Parent SHA') } }) } }, ['commits']),
  target: read,
  shape: readShape,
  async run(args, ctx) {
    const limit = Math.min(200, Math.max(1, Number.isInteger(args?.limit) ? args.limit : 20))
    const path = typeof args?.path === 'string' ? args.path.replace(/^\.?\/+|\/+$/g, '') : ''
    const found = await open(ctx, args)
    const objects = await loadObjects(found.repo)
    const start = resolveRev(found.repo, objects, args?.rev)
    // Newest first across merges: a queue ordered by committer time.
    const seen = new Set<string>([start])
    const queue = [start]
    const out: unknown[] = []
    const touched = (sha: string, parent?: string) => {
      const files = (c: string) => [...flatten(objects, readCommit(objects, c).tree)].filter(([p]) => p === path || p.startsWith(`${path}/`)).map(([p, e]) => `${p} ${e.mode} ${e.sha}`).join('\n')
      return files(sha) !== (parent && objects.has(parent) ? files(parent) : '')
    }
    for (let steps = 0; queue.length && out.length < limit && steps < 5000; steps++) {
      queue.sort((a, b) => readCommit(objects, b).committer.time - readCommit(objects, a).committer.time)
      const sha = queue.shift()!
      const c = readCommit(objects, sha)
      if (!path || touched(sha, c.parents[0])) out.push({ sha, message: c.message.trimEnd(), author: `${c.author.name} <${c.author.email}>`, date: new Date(c.author.time * 1000).toISOString(), parents: c.parents })
      for (const p of c.parents) if (objects.has(p) && !seen.has(p)) (seen.add(p), queue.push(p))
    }
    return { commits: out }
  },
}

const diffMethod: Method = {
  nsid: 'ai.languid.git.diff',
  kind: 'query',
  description: 'What changed between two revisions, as a unified diff and a list of files. from defaults to to\'s parent.',
  input: obj({ repo: repoParam, from: str('The older revision; omit for the parent of to'), to: revParam, path: str('Only this file or directory') }, ['repo']),
  output: obj({ from: str('Commit'), to: str('Commit'), files: { type: 'array', items: obj({ path: str('Path'), status: str('added, modified or deleted') }) }, patch: str('Unified diff'), truncated: { type: 'boolean' } }, ['to', 'files', 'patch']),
  target: read,
  shape: readShape,
  async run(args, ctx) {
    const found = await open(ctx, args)
    const objects = await loadObjects(found.repo)
    const to = resolveRev(found.repo, objects, args?.to)
    const from = typeof args?.from === 'string' && args.from.trim() ? resolveRev(found.repo, objects, args.from) : readCommit(objects, to).parents[0]
    const path = typeof args?.path === 'string' ? args.path.replace(/^\.?\/+|\/+$/g, '') : undefined
    const d = diffTrees(objects, from, to, { path })
    return { ...(from ? { from } : {}), to, files: d.files, patch: d.patch, ...(d.truncated ? { truncated: true } : {}) }
  },
}

export const GIT_METHODS: Method[] = [createRepoMethod, commitMethod, listReposMethod, listRefsMethod, getTreeMethod, getFileMethod, logMethod, diffMethod].map((m) => ({ ...m, group: GIT_GROUP }))
