// The Linux tray: Languid's snail in the panel, with the same menu as Languid.app on a Mac.
//
// `languid computer tray` shows a StatusNotifierItem (KDE, XFCE, Cinnamon, Budgie, and GNOME with
// the AppIndicator extension, which Ubuntu ships) and its menu over com.canonical.dbusmenu, through
// src/dbus.ts. systemd keeps running the runners (one user unit per languid home, from
// `languid computer setup`); the tray only starts and stops those units and reads their logs, so a
// computer without a desktop runs them the same way. Setup starts the tray and adds it to the
// desktop's autostart. One tray runs per login: a second one exits.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Bus, Variant, variant } from './dbus.ts'
import { view as serverView } from './local-server.ts'

export const TRAY_NAME = 'ai.languid.Tray'
const ITEM_PATH = '/StatusNotifierItem'
const MENU_PATH = '/MenuBar'
const SNI = 'org.kde.StatusNotifierItem'
const WATCHER = 'org.kde.StatusNotifierWatcher'
const DBUSMENU = 'com.canonical.dbusmenu'
/** The runner's exit status when its token was revoked (EXIT_REVOKED in main.ts). */
const EXIT_REVOKED = 3

export const systemdUserDir = () => path.join(os.homedir(), '.config/systemd/user')
export const autostartFile = () => path.join(os.homedir(), '.config/autostart/languid.desktop')
export const linuxLogDir = () => path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'languid')

// MARK: The icon

type Seg = [number, number, number, number]

/** SNAIL's path data (M, L, H, Q and C) as line segments, curves cut into 12 pieces. */
export function snailSegments(paths: string[]): Seg[] {
  const segs: Seg[] = []
  for (const d of paths) {
    const tokens = d.replaceAll(',', ' ').replace(/([MLHQC])/g, ' $1 ').trim().split(/\s+/)
    let i = 0
    let cmd = ''
    let x = 0
    let y = 0
    const num = () => Number(tokens[i++])
    const to = (nx: number, ny: number) => {
      segs.push([x, y, nx, ny])
      x = nx
      y = ny
    }
    while (i < tokens.length) {
      if (/^[A-Z]$/.test(tokens[i])) {
        cmd = tokens[i++]
        continue
      }
      if (cmd === 'M') {
        x = num()
        y = num()
        cmd = 'L'
      } else if (cmd === 'L') to(num(), num())
      else if (cmd === 'H') to(num(), y)
      else if (cmd === 'Q' || cmd === 'C') {
        const pts = Array.from({ length: cmd === 'Q' ? 2 : 3 }, () => [num(), num()])
        const [sx, sy] = [x, y]
        const p = [[sx, sy], ...pts]
        for (let k = 1; k <= 12; k++) {
          const t = k / 12
          // de Casteljau
          let q = p.map((v) => [...v])
          while (q.length > 1) q = q.slice(1).map((v, j) => [q[j][0] + (v[0] - q[j][0]) * t, q[j][1] + (v[1] - q[j][1]) * t])
          to(q[0][0], q[0][1])
        }
      } else i++
    }
  }
  return segs
}

function distance(px: number, py: number, [ax, ay, bx, by]: Seg): number {
  const dx = bx - ax
  const dy = by - ay
  const len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** The ink's box in SNAIL's units, strokes included (SNAIL_INK_VIEWBOX in src/web.ts). */
const INK = { x: 6.5, y: 18.5, w: 53.5, h: 38.5 }

/**
 * The snail as a square ARGB32 pixmap (network byte order, as StatusNotifierItem wants): a light
 * stroke with a dark edge, so it reads on light and dark panels. Dimmed when no runner is running.
 */
export function snailPixmap(segs: Seg[], size: number, dim = false): [number, number, Buffer] {
  const pad = size / 16
  const scale = (size - 2 * pad) / INK.w
  const ox = pad - INK.x * scale
  const oy = (size - INK.h * scale) / 2 - INK.y * scale
  const half = (5.5 * scale) / 2
  const edge = Math.max(1, size / 22)
  const px = Buffer.alloc(size * size * 4)
  const scaled = segs.map(([a, b, c, d]) => [a * scale + ox, b * scale + oy, c * scale + ox, d * scale + oy] as Seg)
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      let d = Infinity
      for (const s of scaled) d = Math.min(d, distance(col + 0.5, row + 0.5, s))
      const ink = Math.max(0, Math.min(1, half - d + 0.5))
      const shadow = Math.max(0, Math.min(1, half + edge - d + 0.5)) * 0.6
      // The light stroke over its dark edge.
      const a = ink + shadow * (1 - ink)
      if (!a) continue
      const level = Math.round((255 * ink) / a)
      const o = (row * size + col) * 4
      px[o] = Math.round(a * (dim ? 0.45 : 1) * 255)
      px[o + 1] = px[o + 2] = px[o + 3] = level
    }
  }
  return [size, size, px]
}

// MARK: Runners

export interface TrayRunner {
  unit: string
  home: string
  log?: string
  /** The accounts it runs tools for, joined, or the home's folder name. */
  handle: string
  service?: string
}

/** A runner unit's languid home and log file. */
export function parseUnit(text: string): { home?: string; log?: string } {
  const home = /^Environment=LANGUID_HOME=(.+)$/m.exec(text)?.[1]?.trim()
  const log = /^StandardOutput=append:(.+)$/m.exec(text)?.[1]?.trim()
  // Show Log opens it with xdg-open: only a file path, never a URL.
  return { home, log: log && path.isAbsolute(log) ? log : undefined }
}

/** Who a home's runner works for, from its state.json (the way Languid.app reads it). */
export function runnerAccount(home: string): { handle: string; service?: string } {
  let state: any = {}
  try {
    state = JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8'))
  } catch {}
  const accounts = (Array.isArray(state.accounts) ? state.accounts : []).filter((a: any) => a?.runner)
  const handles = accounts.map((a: any) => a.handle).filter((h: unknown) => typeof h === 'string')
  const handle = handles.length ? handles.join(', ') : (state.login?.handle ?? path.basename(home))
  const service = accounts[0]?.url ?? (state.computer ?? state.machine)?.serviceUrl
  return { handle, service: webUrl(service) }
}

/** A web address the tray may hand to xdg-open: http or https only, never a file or another scheme. */
export function webUrl(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:' ? s : undefined
  } catch {
    return undefined
  }
}

export const RUNNER_UNIT = /^languid-runner(-[0-9a-f]{8})?\.service$/

/** Every runner that setup made on this computer, from its systemd user units. */
export function trayRunners(dir = systemdUserDir()): TrayRunner[] {
  let files: string[] = []
  try {
    files = fs.readdirSync(dir).filter((f) => RUNNER_UNIT.test(f)).sort()
  } catch {}
  return files.flatMap((unit) => {
    const { home, log } = parseUnit(fs.readFileSync(path.join(dir, unit), 'utf8'))
    if (!home) return []
    return [{ unit, home, log, ...runnerAccount(home) }]
  })
}

export type LogStatus = 'starting' | 'connected' | 'reconnecting'

/** What a runner's log says it's doing, and the tools it called, in order. */
export function readLog(text: string): { status?: LogStatus; calls: string[] } {
  let status: LogStatus | undefined
  const calls: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '')
    if (line.includes(' polling ')) status = 'starting'
    else if (line.includes('connected to ')) status = 'connected'
    else if (line.includes('lost the service') || line.includes('poll failed')) status = 'reconnecting'
    else {
      const i = line.indexOf('→ ')
      if (i >= 0) {
        calls.push(line.slice(i + 2).split(' ')[0] || 'tool')
        status = 'connected'
      }
    }
  }
  return { status, calls }
}

export type Status = LogStatus | 'paused' | 'signedOut' | { failed: string }

/** A unit's state from systemd, and its log, as Languid.app's status. */
export function runnerStatus(unit: { ActiveState?: string; ExecMainStatus?: string } | undefined, log: LogStatus | undefined): Status {
  const active = unit?.ActiveState
  if (active === 'active') return log ?? 'starting'
  if (active === 'activating' || active === 'reloading') return 'reconnecting'
  if (Number(unit?.ExecMainStatus) === EXIT_REVOKED) return 'signedOut'
  if (active === 'failed') return { failed: `exit status ${unit?.ExecMainStatus ?? '?'}` }
  return 'paused'
}

export function statusLine(s: Status, host: string): string {
  if (s === 'starting') return 'Starting…'
  if (s === 'connected') return `Connected to ${host}`
  if (s === 'reconnecting') return `Reconnecting to ${host}…`
  if (s === 'paused') return 'Paused'
  if (s === 'signedOut') return 'Signed out. Run: languid computer setup'
  return `Stopped: ${s.failed}`
}

export function ago(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 24 ? `${h} hr ago` : `${Math.round(h / 24)} d ago`
}

// MARK: The menu

export interface MenuItem {
  label?: string
  enabled?: boolean
  separator?: boolean
  checked?: boolean
  children?: MenuItem[]
  action?: () => void
}

export interface RunnerView {
  runner: TrayRunner
  status: Status
  lastCall?: { tool: string; at: number }
}

export interface MenuActions {
  togglePause: (r: TrayRunner, running: boolean) => void
  open: (url: string) => void
  toggleLogin: () => void
  quit: () => void
  /** Start or stop `languid server` (src/local-server.ts). */
  server?: (start: boolean) => void
}

/** `languid server` as the menu shows it: undefined until it has been started once. */
export interface ServerView {
  phase: 'stopped' | 'installing' | 'starting' | 'creating the owner' | 'ready' | 'stopping' | 'failed'
  error?: string
  url: string
  log: string
}

/** The server's line in the menu. */
export function serverLine(v: ServerView): string {
  switch (v.phase) {
    case 'ready': return `Running at ${new URL(v.url).host}`
    case 'stopped': return 'Stopped'
    case 'failed': return `Didn't start: ${(v.error ?? 'see the log').slice(0, 80)}`
    default: return `${v.phase[0].toUpperCase()}${v.phase.slice(1)}…`
  }
}

/** The "Languid on this computer" submenu: the server's state, Start or Stop, Open, Show Log. */
function serverItems(v: ServerView | undefined, act: MenuActions): MenuItem[] {
  if (!act.server) return []
  const server = act.server
  if (!v) return [{ label: 'Run Languid on This Computer', action: () => server(true) }, { separator: true }]
  const sub: MenuItem[] = [{ label: serverLine(v), enabled: false }]
  if (v.phase === 'ready') sub.push({ label: 'Open Languid', action: () => act.open(v.url) })
  sub.push(v.phase === 'stopped' || v.phase === 'failed' ? { label: 'Start', action: () => server(true) } : { label: 'Stop', enabled: v.phase !== 'stopping', action: () => server(false) })
  sub.push({ label: 'Show Log', action: () => act.open(v.log) })
  return [{ label: 'Languid on This Computer', children: sub }, { label: serverLine(v), enabled: false }, { separator: true }]
}

/** The menu, the same as Languid.app's (refresh() in mac/Languid.swift). */
export function buildMenu(views: RunnerView[], startsAtLogin: boolean, act: MenuActions, now = Date.now(), server?: ServerView): MenuItem[] {
  const items: MenuItem[] = [...serverItems(server, act)]
  if (!views.length) items.push({ label: 'No runners. Run: languid computer setup', enabled: false })
  for (const { runner, status, lastCall } of views) {
    const running = status === 'starting' || status === 'connected' || status === 'reconnecting'
    const sub: MenuItem[] = []
    if (status !== 'signedOut') sub.push({ label: running ? 'Pause' : 'Resume', action: () => act.togglePause(runner, running) })
    if (runner.service) sub.push({ label: 'Open Languid', action: () => act.open(runner.service!) })
    if (runner.log) sub.push({ label: 'Show Log', action: () => act.open(runner.log!) })
    items.push({ label: runner.handle, children: sub })
    let host = 'Languid'
    try {
      if (runner.service) host = new URL(runner.service).host
    } catch {}
    items.push({ label: statusLine(status, host), enabled: false })
    if (lastCall) items.push({ label: `Last tool call: ${lastCall.tool}, ${ago(now - lastCall.at)}`, enabled: false })
    items.push({ separator: true })
  }
  items.push({ label: 'Start at Login', checked: startsAtLogin, action: act.toggleLogin })
  items.push({ label: 'Quit Languid', action: act.quit })
  return items
}

type Node = [number, Record<string, Variant>, Variant[]]

/** Menu items as dbusmenu's layout: ids count up from 1 in order; 0 is the root. */
export function menuLayout(items: MenuItem[]): { root: Node; actions: Map<number, () => void>; nodes: Map<number, Node> } {
  let next = 1
  const actions = new Map<number, () => void>()
  const nodes = new Map<number, Node>()
  const build = (item: MenuItem): Node => {
    const id = next++
    const props: Record<string, Variant> = {}
    if (item.separator) props.type = variant('s', 'separator')
    else props.label = variant('s', (item.label ?? '').replaceAll('_', '__'))
    if (item.enabled === false) props.enabled = variant('b', false)
    if (item.checked !== undefined) {
      props['toggle-type'] = variant('s', 'checkmark')
      props['toggle-state'] = variant('i', item.checked ? 1 : 0)
    }
    if (item.children) props['children-display'] = variant('s', 'submenu')
    if (item.action) actions.set(id, item.action)
    const node: Node = [id, props, (item.children ?? []).map((c) => variant('(ia{sv}av)', build(c)))]
    nodes.set(id, node)
    return node
  }
  const root: Node = [0, { 'children-display': variant('s', 'submenu') }, items.map((i) => variant('(ia{sv}av)', build(i)))]
  nodes.set(0, root)
  return { root, actions, nodes }
}

function prune(node: Node, depth: number): Node {
  if (depth === 0) return [node[0], node[1], []]
  return [node[0], node[1], node[2].map((v) => variant('(ia{sv}av)', prune(v.value as Node, depth - 1)))]
}

// MARK: Running it

function systemctl(...args: string[]) {
  return spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' })
}

/** systemd's ActiveState, ExecMainStatus and UnitFileState for each unit, by unit name. */
function unitStates(units: string[]): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>()
  if (!units.length) return out
  const r = systemctl('show', ...units, '-p', 'Id', '-p', 'ActiveState', '-p', 'ExecMainStatus', '-p', 'UnitFileState')
  for (const block of (r.stdout ?? '').split(/\n\s*\n/)) {
    const kv = Object.fromEntries(block.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    if (kv.Id) out.set(kv.Id, kv)
  }
  return out
}

function openDetached(target: string) {
  spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

/** The desktop's autostart entry that starts the tray at login. */
export function autostartEntry(exec: string[], enabled = true): string {
  const quote = (s: string) => (/[\s"'\\$`]/.test(s) ? `"${s.replace(/(["`$\\])/g, '\\$1')}"` : s)
  return `[Desktop Entry]
Type=Application
Name=Languid
Comment=Runs tools for your Languid agents on this computer
Exec=${exec.map(quote).join(' ')}
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=${enabled}
Hidden=${!enabled}
`
}

export interface TrayOptions {
  /** SNAIL's path data (snailPaths in mac-app.ts). */
  snail: string[]
  /** How long to wait for a tray host before giving up. */
  waitMs?: number
  log?: (line: string) => void
  /** Called with errors the tray hit, for the ops log. */
  report?: (e: unknown) => void
}

/** Show the tray until Quit. Resolves false when another tray already runs or no tray host shows up. */
export async function runTray(opts: TrayOptions): Promise<boolean> {
  const log = opts.log ?? console.log
  const bus = await Bus.connect()
  if (!(await bus.requestName(TRAY_NAME))) {
    log('the Languid tray is already running')
    bus.close()
    return false
  }
  const segs = snailSegments(opts.snail)
  const icons = (dim: boolean) => [22, 32, 48].map((s) => snailPixmap(segs, s, dim))
  const bright = icons(false)
  const dimmed = icons(true)

  const offsets = new Map<string, number>()
  const logStatus = new Map<string, LogStatus | undefined>()
  const lastCalls = new Map<string, { tool: string; at: number }>()
  let runners: TrayRunner[] = []
  let views: RunnerView[] = []
  let login = false
  let revision = 1
  let layout = menuLayout([])
  let shape = ''
  let anyRunning: boolean | undefined

  /** New log lines since the last look; the first look reads the tail for the status only. */
  const readNew = (r: TrayRunner) => {
    if (!r.log) return
    let size = 0
    try {
      size = fs.statSync(r.log).size
    } catch {
      return
    }
    const from = offsets.get(r.unit)
    const first = from === undefined
    const start = first ? Math.max(0, size - 16_384) : from > size ? 0 : from
    offsets.set(r.unit, size)
    if (size <= start) return
    const fd = fs.openSync(r.log, 'r')
    try {
      const buf = Buffer.alloc(size - start)
      fs.readSync(fd, buf, 0, buf.length, start)
      const { status, calls } = readLog(buf.toString('utf8'))
      if (status) logStatus.set(r.unit, status)
      if (!first && calls.length) lastCalls.set(r.unit, { tool: calls[calls.length - 1], at: Date.now() })
    } finally {
      fs.closeSync(fd)
    }
  }

  const actions: MenuActions = {
    togglePause: (r, running) => {
      const res = systemctl(running ? 'stop' : 'start', r.unit)
      if (res.status !== 0) opts.report?.(new Error(`systemctl --user ${running ? 'stop' : 'start'} failed: ${(res.stderr || '').trim()}`))
      if (!running) logStatus.set(r.unit, 'starting')
      refresh()
    },
    open: openDetached,
    server: (on) => {
      // In the background: a first start installs the PDS and takes a minute; the menu follows server.json.
      spawn(process.execPath, [fileURLToPath(new URL('./cli.ts', import.meta.url)), 'server', on ? 'start' : 'stop'], { detached: true, stdio: 'ignore' })
        .on('error', (e) => opts.report?.(e))
        .unref()
      setTimeout(refresh, 1000)
    },
    toggleLogin: () => {
      const on = !login
      const units = runners.map((r) => r.unit)
      if (units.length) systemctl(on ? 'enable' : 'disable', ...units)
      try {
        const file = autostartFile()
        const text = fs.readFileSync(file, 'utf8')
        fs.writeFileSync(file, text.replace(/^X-GNOME-Autostart-enabled=.*$/m, `X-GNOME-Autostart-enabled=${on}`).replace(/^Hidden=.*$/m, `Hidden=${!on}`))
      } catch {}
      refresh()
    },
    quit: () => {
      const units = runners.map((r) => r.unit)
      if (units.length) systemctl('stop', ...units)
      bus.close()
      process.exit(0)
    },
  }

  const refresh = (): boolean => {
    runners = trayRunners()
    const states = unitStates(runners.map((r) => r.unit))
    for (const r of runners) readNew(r)
    views = runners.map((r) => ({ runner: r, status: runnerStatus(states.get(r.unit), logStatus.get(r.unit)), lastCall: lastCalls.get(r.unit) }))
    login = runners.length > 0 && runners.every((r) => states.get(r.unit)?.UnitFileState === 'enabled')
    const items = buildMenu(views, login, actions, Date.now(), serverView())
    const next = menuLayout(items)
    const nextShape = JSON.stringify(next.root)
    const running = views.some((v) => v.status === 'starting' || v.status === 'connected' || v.status === 'reconnecting')
    if (running !== anyRunning) {
      if (anyRunning !== undefined) bus.emit(ITEM_PATH, SNI, 'NewIcon')
      anyRunning = running
    }
    layout = next
    if (nextShape === shape) return false
    shape = nextShape
    revision++
    bus.emit(MENU_PATH, DBUSMENU, 'LayoutUpdated', 'ui', [revision, 0])
    return true
  }

  const tooltip = () => ['', [], 'Languid', views.map((v) => `${v.runner.handle}: ${statusLine(v.status, (() => { try { return new URL(v.runner.service ?? '').host } catch { return 'Languid' } })())}`).join('\n')]

  bus.export(ITEM_PATH, SNI, {
    methods: {
      Activate: { in: 'ii', fn: () => {} },
      SecondaryActivate: { in: 'ii', fn: () => {} },
      ContextMenu: { in: 'ii', fn: () => {} },
      Scroll: { in: 'is', fn: () => {} },
    },
    properties: {
      Category: { sig: 's', get: () => 'ApplicationStatus' },
      Id: { sig: 's', get: () => 'languid' },
      Title: { sig: 's', get: () => 'Languid' },
      Status: { sig: 's', get: () => 'Active' },
      WindowId: { sig: 'i', get: () => 0 },
      IconName: { sig: 's', get: () => '' },
      IconThemePath: { sig: 's', get: () => '' },
      IconPixmap: { sig: 'a(iiay)', get: () => (anyRunning ? bright : dimmed) },
      OverlayIconName: { sig: 's', get: () => '' },
      OverlayIconPixmap: { sig: 'a(iiay)', get: () => [] },
      AttentionIconName: { sig: 's', get: () => '' },
      AttentionIconPixmap: { sig: 'a(iiay)', get: () => [] },
      AttentionMovieName: { sig: 's', get: () => '' },
      ToolTip: { sig: '(sa(iiay)ss)', get: tooltip },
      ItemIsMenu: { sig: 'b', get: () => true },
      Menu: { sig: 'o', get: () => MENU_PATH },
    },
    signals: { NewTitle: '', NewIcon: '', NewAttentionIcon: '', NewOverlayIcon: '', NewToolTip: '', NewStatus: 's' },
  })

  const find = (id: number) => layout.nodes.get(id)
  const click = (id: number, event: string) => {
    if (event !== 'clicked') return
    try {
      layout.actions.get(id)?.()
    } catch (e) {
      opts.report?.(e)
    }
  }
  bus.export(MENU_PATH, DBUSMENU, {
    methods: {
      GetLayout: {
        in: 'iias',
        out: 'u(ia{sv}av)',
        fn: (parent: number, depth: number) => {
          const node = find(parent) ?? layout.root
          return [revision, depth < 0 ? node : prune(node, depth)]
        },
      },
      GetGroupProperties: {
        in: 'aias',
        out: 'a(ia{sv})',
        fn: (ids: number[]) => (ids.length ? ids : [...layout.nodes.keys()]).flatMap((id) => (find(id) ? [[id, find(id)![1]]] : [])),
      },
      GetProperty: {
        in: 'is',
        out: 'v',
        fn: (id: number, name: string) => find(id)?.[1][name] ?? variant('s', ''),
      },
      Event: { in: 'isvu', fn: (id: number, event: string) => click(id, event) },
      EventGroup: {
        in: 'a(isvu)',
        out: 'ai',
        fn: (events: [number, string][]) => {
          for (const [id, event] of events) click(id, event)
          return events.filter(([id]) => !find(id)).map(([id]) => id)
        },
      },
      AboutToShow: { in: 'i', out: 'b', fn: () => refresh() },
      AboutToShowGroup: { in: 'ai', out: '(aiai)', fn: () => [refresh() ? [0] : [], []] },
    },
    properties: {
      Version: { sig: 'u', get: () => 3 },
      TextDirection: { sig: 's', get: () => 'ltr' },
      Status: { sig: 's', get: () => 'normal' },
      IconThemePath: { sig: 'as', get: () => [] },
    },
    signals: { LayoutUpdated: 'ui', ItemsPropertiesUpdated: 'a(ia{sv})a(ias)', ItemActivationRequested: 'iu' },
  })

  refresh()
  const itemName = `org.kde.StatusNotifierItem-${process.pid}-1`
  await bus.requestName(itemName)
  const register = async () => {
    try {
      await bus.call({ destination: WATCHER, path: '/StatusNotifierWatcher', interface: WATCHER, member: 'RegisterStatusNotifierItem', signature: 's', body: [itemName] })
      log('the snail is in the tray')
      return true
    } catch (e: any) {
      log(`no tray host took the snail: ${e?.message ?? e}`)
      return false
    }
  }
  // The panel can start after the tray at login, and restart later: register whenever a host appears.
  await bus.on({ interface: 'org.freedesktop.DBus', member: 'NameOwnerChanged', path: '/org/freedesktop/DBus' }, (m) => {
    const [name, , owner] = (m.body ?? []) as string[]
    if (name === WATCHER && owner) void register()
  })
  let shown = (await bus.nameHasOwner(WATCHER)) && (await register())
  const deadline = Date.now() + (opts.waitMs ?? 60_000)
  while (!shown && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000))
    shown = await bus.nameHasOwner(WATCHER)
  }
  if (!shown) {
    log('no tray on this desktop (on GNOME, the AppIndicator extension adds one); the runners keep running without it')
    bus.close()
    return false
  }
  const closed = new Promise<void>((resolve) => (bus.onClose = resolve))
  const timer = setInterval(() => {
    try {
      refresh()
    } catch (e) {
      opts.report?.(e)
    }
  }, 3000)
  await closed
  clearInterval(timer)
  return true
}
