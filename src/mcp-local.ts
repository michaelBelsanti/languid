// Local MCP servers on a computer: started by its runner, from ~/.languid/mcp.json only.
//
// The file has the same shape as Claude Desktop's: {"mcpServers": {"<name>": {"command", "args",
// "env", "cwd"} or {"url", "headers"}}}. The host and the agent's space can never send a command
// line: the runner reports server names and tool lists (in its poll, like skills), and a call names
// a server from this file and one of its tools. Commands, environment variables and keys never leave
// the computer. A url entry is for a server on this computer or its tailnet, which the runner calls
// itself.
//
// Servers start lazily: the runner lists each one's tools when the file changes (and every 10
// minutes), starting a stdio server to ask and stopping it again if nothing calls it. A server
// called is kept running until it's been idle for 10 minutes.
//
// `languid mcp add|list|remove|import` edits the file (src/main.ts).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HttpMcpClient, StdioMcpClient, type McpResult, type McpTool } from './mcp-client.ts'
import { home } from './state.ts'
import type { RunResponse, ToolContent } from './runner.ts'
import { writeFileAtomic } from './durable.ts'
import { dropped } from './dropped.ts'
import { noop } from './noop.ts'
import { processEnv } from './config.ts'

export interface LocalServerEntry {
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
}

/** One server's tools as a runner reports them: no command, no environment. */
export interface LocalReport {
  name: string
  tools: McpTool[]
  error?: string
}

export const SERVER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/
const MAX_SERVERS = 20
const MAX_TOOLS = 200
const LIST_EVERY_MS = 10 * 60_000
const IDLE_MS = 10 * 60_000

export const mcpConfigPath = () => path.join(home(), 'mcp.json')

/** The servers a config file names, checked; throws on a file that isn't one. */
export function parseMcpConfig(text: string): Record<string, LocalServerEntry> {
  const raw = JSON.parse(text)
  const map = raw && typeof raw === 'object' ? (raw.mcpServers ?? raw.servers ?? {}) : {}
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('mcpServers should be an object of servers by name')
  const out: Record<string, LocalServerEntry> = {}
  for (const [name, v] of Object.entries(map as Record<string, any>)) {
    const e = entryOf(v)
    if (SERVER_NAME.test(name) && e) out[name] = e
  }
  return out
}

/** One server entry in Claude Desktop / Claude Code / Cursor / VS Code shape, or undefined if unusable. */
export function entryOf(v: any): LocalServerEntry | undefined {
  if (!v || typeof v !== 'object' || v.disabled === true) return undefined
  const strs = (x: unknown) => (Array.isArray(x) && x.every((a) => typeof a === 'string') ? (x as string[]) : undefined)
  const map = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) && Object.values(x).every((a) => typeof a === 'string') ? (x as Record<string, string>) : undefined)
  if (typeof v.command === 'string' && v.command.trim()) {
    return { command: v.command, ...(strs(v.args) ? { args: strs(v.args) } : {}), ...(map(v.env) ? { env: map(v.env) } : {}), ...(typeof v.cwd === 'string' ? { cwd: v.cwd } : {}) }
  }
  if (typeof v.url === 'string' && /^https?:\/\//.test(v.url)) return { url: v.url, ...(map(v.headers) ? { headers: map(v.headers) } : {}) }
  return undefined
}

export function readMcpConfig(file = mcpConfigPath()): Record<string, LocalServerEntry> {
  try {
    return parseMcpConfig(fs.readFileSync(file, 'utf8'))
  } catch (e: any) {
    if (e?.code === 'ENOENT') return {}
    throw new Error(`${file}: ${e?.message ?? e}`)
  }
}

/** Save servers, keeping anything else the file has. Private to the user: it can hold keys. */
export function writeMcpConfig(servers: Record<string, LocalServerEntry>, file = mcpConfigPath()) {
  let rest: Record<string, unknown> = {}
  try {
    rest = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    dropped("a local MCP config file that won't read: start empty", e)
  }
  writeFileAtomic(file, JSON.stringify({ ...rest, mcpServers: servers }, null, 2) + '\n', { mkdir: true })
}

/** A report from a runner, trimmed to names and tool lists the host can show and offer. */
export function sanitizeMcpReport(input: unknown): LocalReport[] {
  if (!Array.isArray(input)) return []
  const out: LocalReport[] = []
  for (const r of input.slice(0, MAX_SERVERS)) {
    if (!r || typeof r.name !== 'string' || !SERVER_NAME.test(r.name) || out.some((x) => x.name === r.name)) continue
    const tools: McpTool[] = []
    for (const t of Array.isArray(r.tools) ? r.tools.slice(0, MAX_TOOLS) : []) {
      if (!t || typeof t.name !== 'string' || !t.name || t.name.length > 128) continue
      const schema = t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema) && JSON.stringify(t.inputSchema).length <= 20_000 ? t.inputSchema : undefined
      tools.push({
        name: t.name,
        ...(typeof t.title === 'string' ? { title: t.title.slice(0, 200) } : {}),
        ...(typeof t.description === 'string' ? { description: t.description.slice(0, 2_000) } : {}),
        ...(schema ? { inputSchema: schema } : {}),
        ...(t.annotations?.readOnlyHint === true ? { annotations: { readOnlyHint: true } } : {}),
      })
    }
    out.push({ name: r.name, tools, ...(typeof r.error === 'string' ? { error: r.error.slice(0, 200) } : {}) })
  }
  return out
}

type Client = StdioMcpClient | HttpMcpClient

/** This computer's local servers: their tools for the runner's poll, and calls. */
export class LocalMcp {
  private file: string
  private clients = new Map<string, { client: Client; entry: string; usedAt: number }>()
  private reports: LocalReport[] = []
  private listedAt = 0
  private mtime = -1
  private listing?: Promise<void>

  constructor(file = mcpConfigPath()) {
    this.file = file
  }

  private entries(): Record<string, LocalServerEntry> {
    try {
      return readMcpConfig(this.file)
    } catch {
      return {}
    }
  }

  private clientFor(name: string, e: LocalServerEntry): Client {
    const key = JSON.stringify(e)
    const have = this.clients.get(name)
    if (have && have.entry === key) return have.client
    if (have && have.client instanceof StdioMcpClient) have.client.close()
    const client = e.command
      ? new StdioMcpClient(e.command, e.args ?? [], { env: e.env, cwd: e.cwd ? e.cwd.replace(/^~(?=$|\/)/, os.homedir()) : undefined, timeoutMs: 60_000 })
      : new HttpMcpClient(e.url!, { headers: () => e.headers ?? {} })
    this.clients.set(name, { client, entry: key, usedAt: 0 })
    return client
  }

  /** What the poll reports: names and tools. Lists again when the file changed or every 10 minutes, in the background. */
  report(): LocalReport[] {
    let mtime = 0
    try {
      mtime = fs.statSync(this.file).mtimeMs
    } catch (e) {
      dropped("a local MCP config file that isn't there", e)
    }
    if (!this.listing && (mtime !== this.mtime || Date.now() - this.listedAt > LIST_EVERY_MS)) {
      this.mtime = mtime
      this.listing = this.list().then(noop).finally(() => (this.listing = undefined))
    }
    this.stopIdle()
    return this.reports
  }

  /** List every server's tools now. */
  async list(): Promise<LocalReport[]> {
    const entries = this.entries()
    for (const [name, c] of this.clients) {
      if (!(name in entries)) {
        if (c.client instanceof StdioMcpClient) c.client.close()
        this.clients.delete(name)
      }
    }
    this.reports = await Promise.all(
      Object.entries(entries)
        .slice(0, MAX_SERVERS)
        .map(async ([name, e]) => {
          const c = this.clientFor(name, e)
          try {
            return { name, tools: (await c.listTools(AbortSignal.timeout(60_000))).slice(0, MAX_TOOLS) }
          } catch (err: any) {
            return { name, tools: [], error: String(err?.message ?? err).slice(0, 200) }
          } finally {
            // Listed, not used: a stdio server nothing has called stops again.
            const held = this.clients.get(name)
            if (held && !held.usedAt && held.client instanceof StdioMcpClient) held.client.close()
          }
        }),
    )
    this.listedAt = Date.now()
    return this.reports
  }

  private stopIdle() {
    for (const c of this.clients.values()) {
      if (c.usedAt && Date.now() - c.usedAt > IDLE_MS && c.client instanceof StdioMcpClient && c.client.running) {
        c.client.close()
        c.usedAt = 0
      }
    }
  }

  /** Call a tool on a server this file names. */
  async call(server: unknown, tool: unknown, args: unknown, signal?: AbortSignal): Promise<RunResponse> {
    const entries = this.entries()
    if (typeof server !== 'string' || !Object.hasOwn(entries, server)) return { output: `no MCP server named ${String(server).slice(0, 60)} in ${this.file} on this computer`, isError: true }
    if (typeof tool !== 'string' || !tool) return { output: 'which tool?', isError: true }
    const a = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
    const c = this.clientFor(server, entries[server])
    this.clients.get(server)!.usedAt = Date.now()
    try {
      return toRunResponse(await c.callTool(tool, a, signal))
    } catch (e: any) {
      return { output: `${tool} on ${server} failed: ${e?.message ?? e}`, isError: true }
    } finally {
      const held = this.clients.get(server)
      if (held) held.usedAt = Date.now()
    }
  }

  close() {
    for (const c of this.clients.values()) if (c.client instanceof StdioMcpClient) c.client.close()
    this.clients.clear()
  }
}

/** An MCP result as the runner sends it back: text and images; the host wraps it as untrusted. */
export function toRunResponse(r: McpResult): RunResponse {
  const content: ToolContent[] = []
  for (const c of Array.isArray(r?.content) ? r.content : []) {
    if (c?.type === 'text' && typeof c.text === 'string') content.push({ type: 'text', text: c.text })
    else if (c?.type === 'image' && typeof c.data === 'string' && typeof c.mimeType === 'string') content.push({ type: 'image', data: c.data, mimeType: c.mimeType })
    else if (c?.type === 'resource' && typeof c.resource?.text === 'string') content.push({ type: 'text', text: c.resource.text })
    else if (c?.type) content.push({ type: 'text', text: `[${String(c.type).slice(0, 30)} content not shown]` })
  }
  if (!content.length && r?.structuredContent !== undefined) content.push({ type: 'text', text: JSON.stringify(r.structuredContent) })
  if (!content.length) content.push({ type: 'text', text: '(no output)' })
  return { output: content.map((c) => (c.type === 'text' ? c.text : '[image]')).join('\n'), isError: !!r?.isError, content }
}

// ---- importing from other apps -------------------------------------------------------------------

export interface ImportSource {
  app: string
  file: string
  servers: Record<string, LocalServerEntry>
}

/** Where other apps keep their MCP servers on this computer. */
export function importFiles(homeDir = os.homedir(), platform = process.platform, env = processEnv()): { app: string; file: string; key: string }[] {
  const appData = platform === 'win32' ? (env.APPDATA ?? path.join(homeDir, 'AppData', 'Roaming')) : platform === 'darwin' ? path.join(homeDir, 'Library', 'Application Support') : path.join(homeDir, '.config')
  return [
    { app: 'Claude Desktop', file: path.join(appData, 'Claude', 'claude_desktop_config.json'), key: 'mcpServers' },
    { app: 'Claude Code', file: path.join(homeDir, '.claude.json'), key: 'mcpServers' },
    { app: 'Cursor', file: path.join(homeDir, '.cursor', 'mcp.json'), key: 'mcpServers' },
    { app: 'VS Code', file: path.join(appData, 'Code', 'User', 'mcp.json'), key: 'servers' },
  ]
}

/** Servers other apps have that this computer's mcp.json could take, by app. */
export function findImports(files = importFiles()): ImportSource[] {
  const out: ImportSource[] = []
  for (const f of files) {
    let raw: any
    try {
      raw = JSON.parse(fs.readFileSync(f.file, 'utf8'))
    } catch {
      continue
    }
    const servers: Record<string, LocalServerEntry> = {}
    for (const [name, v] of Object.entries((raw?.[f.key] ?? {}) as Record<string, unknown>)) {
      const e = entryOf(v)
      const n = name.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+/, '').slice(0, 40)
      if (e && SERVER_NAME.test(n)) servers[n] = e
    }
    if (Object.keys(servers).length) out.push({ app: f.app, file: f.file, servers })
  }
  return out
}

/** What a server runs, for a checklist: its command line or URL, never its environment or headers. */
export const describeEntry = (e: LocalServerEntry) => (e.command ? [e.command, ...(e.args ?? [])].join(' ') : e.url ?? '')

// ---- languid mcp ---------------------------------------------------------------------------------

export interface CliIO {
  log: (s: string) => void
  error: (s: string) => void
  /** Ask a yes/no question; undefined when there's no terminal to ask on. */
  ask?: (q: string) => Promise<string>
  file?: string
  imports?: ImportSource[]
}

/** `languid mcp add|list|remove|import`. Returns the exit code. */
export async function mcpCli(args: string[], o: { yes?: boolean; json?: boolean }, io: CliIO): Promise<number> {
  const file = io.file ?? mcpConfigPath()
  const [sub, name, ...rest] = args
  const servers = readMcpConfig(file)
  if (sub === 'list') {
    if (o.json) {
      io.log(JSON.stringify(Object.keys(servers).map((n) => ({ name: n, runs: describeEntry(servers[n]) })), null, 2))
      return 0
    }
    if (!Object.keys(servers).length) io.log(`No MCP servers in ${file}. Add one with: languid mcp add <name> -- <command…>`)
    for (const [n, e] of Object.entries(servers)) io.log(`${n}  ${describeEntry(e)}`)
    return 0
  }
  if (sub === 'add') {
    if (!name || !SERVER_NAME.test(name)) {
      io.error('usage: languid mcp add <name> -- <command…> | <url>   (name: letters, digits, - and _)')
      return 2
    }
    if (!rest.length) {
      io.error('give the command that starts the server after --, or its URL')
      return 2
    }
    const entry: LocalServerEntry = rest.length === 1 && /^https?:\/\//.test(rest[0]) ? { url: rest[0] } : { command: rest[0], ...(rest.length > 1 ? { args: rest.slice(1) } : {}) }
    const had = name in servers
    writeMcpConfig({ ...servers, [name]: entry }, file)
    io.log(`${had ? 'Replaced' : 'Added'} ${name}: ${describeEntry(entry)}`)
    io.log('Your runner picks it up within a minute. Turn its tools on in the agent\'s settings, under Tools.')
    return 0
  }
  if (sub === 'remove') {
    if (!name || !(name in servers)) {
      io.error(name ? `no server named ${name} in ${file}` : 'usage: languid mcp remove <name>')
      return 1
    }
    const { [name]: _gone, ...left } = servers
    writeMcpConfig(left, file)
    io.log(`Removed ${name}.`)
    return 0
  }
  if (sub === 'import') {
    const found = (io.imports ?? findImports()).map((src) => ({ ...src, servers: Object.fromEntries(Object.entries(src.servers).filter(([n]) => !(n in servers))) })).filter((src) => Object.keys(src.servers).length)
    const picked: Record<string, LocalServerEntry> = {}
    for (const src of found) for (const [n, e] of Object.entries(src.servers)) if (!(n in picked)) picked[n] = e
    if (!Object.keys(picked).length) {
      io.log('No new MCP servers found in Claude Desktop, Claude Code, Cursor or VS Code.')
      return 0
    }
    io.log(`These servers would be added to ${file}, and your computer's runner would start them for your agents:`)
    for (const src of found) {
      io.log(`  ${src.app} (${src.file})`)
      for (const [n, e] of Object.entries(src.servers)) if (picked[n] === e) io.log(`    [x] ${n}  ${describeEntry(e)}`)
    }
    io.log('Their environment variables and headers are copied too and stay on this computer.')
    if (!o.yes) {
      if (!io.ask) {
        io.error('nothing imported: run again with --yes to add them')
        return 1
      }
      const a = (await io.ask('Add them? [y/N] ')).trim().toLowerCase()
      if (a !== 'y' && a !== 'yes') {
        io.log('Nothing imported.')
        return 0
      }
    }
    writeMcpConfig({ ...servers, ...picked }, file)
    io.log(`Added ${Object.keys(picked).length} server${Object.keys(picked).length === 1 ? '' : 's'}. Turn their tools on in each agent's settings, under Tools.`)
    return 0
  }
  io.error(sub ? `unknown subcommand "mcp ${sub}"` : 'usage: languid mcp add|list|remove|import')
  return 2
}
