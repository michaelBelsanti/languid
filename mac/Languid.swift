// Languid.app: the menu-bar face of this computer's runner.
//
// launchd starts this app at login (the ai.languid.app LaunchAgent `languid computer setup` writes),
// and the app runs `node src/cli.ts computer run` as its child, once for each Languid home on this Mac
// (each is one account's runner, listed in ~/Library/Application Support/Languid/runners). macOS credits whatever the runner and its tools
// touch to the app that started them, so permission prompts and Login Items say "Languid" rather
// than "node", and a grant lasts as long as this app's signature does, across languid updates.
//
// It also starts, stops and opens `languid server` (src/local-server.ts), the whole of Languid on
// this Mac, as "Languid on This Computer" at the top of the menu, like the Linux tray (src/tray.ts).
//
// Built by src/mac-app.ts with swiftc; no Xcode project. `Languid --icon <dir>` renders the icon set.

import AppKit

// MARK: The snail, from SNAIL in src/web.ts (the build puts its path data in Info.plist)

/** The snail's strokes in its 64-unit box, y down. Only the commands SNAIL uses: M L H Q C. */
func snailPath(_ data: [String]) -> NSBezierPath {
  let p = NSBezierPath()
  for d in data {
    let tokens = d.replacingOccurrences(of: ",", with: " ")
      .replacingOccurrences(of: "([MLHQC])", with: " $1 ", options: .regularExpression)
      .split(separator: " ").map(String.init)
    var i = 0
    var cmd = ""
    func num() -> CGFloat { defer { i += 1 }; return CGFloat(Double(tokens[i]) ?? 0) }
    while i < tokens.count {
      if let c = tokens[i].first, c.isLetter { cmd = tokens[i]; i += 1; continue }
      switch cmd {
      case "M": p.move(to: NSPoint(x: num(), y: num())); cmd = "L"
      case "L": p.line(to: NSPoint(x: num(), y: num()))
      case "H": p.line(to: NSPoint(x: num(), y: p.currentPoint.y))
      case "Q":
        let c = NSPoint(x: num(), y: num()), e = NSPoint(x: num(), y: num()), s = p.currentPoint
        p.curve(to: e, controlPoint1: NSPoint(x: s.x + 2 / 3 * (c.x - s.x), y: s.y + 2 / 3 * (c.y - s.y)),
                controlPoint2: NSPoint(x: e.x + 2 / 3 * (c.x - e.x), y: e.y + 2 / 3 * (c.y - e.y)))
      case "C":
        let c1 = NSPoint(x: num(), y: num()), c2 = NSPoint(x: num(), y: num())
        p.curve(to: NSPoint(x: num(), y: num()), controlPoint1: c1, controlPoint2: c2)
      default: i += 1
      }
    }
  }
  return p
}

let snailData = (Bundle.main.object(forInfoDictionaryKey: "LanguidSnail") as? [String]) ?? []
/** The ink's box in SNAIL's units, strokes included (SNAIL_INK_VIEWBOX in src/web.ts). */
let ink = NSRect(x: 6.5, y: 18.5, width: 53.5, height: 38.5)

/** Draw the snail in `rect`, fitted to its ink, with SNAIL's 5.5-unit stroke scaled to match. */
func drawSnail(in rect: NSRect, color: NSColor, lineWidth: CGFloat = 5.5) {
  let s = min(rect.width / ink.width, rect.height / ink.height)
  let t = AffineTransform(translationByX: rect.midX, byY: rect.midY)
  var m = AffineTransform(scaleByX: s, byY: -s) // SVG's y runs down
  m.append(t)
  var f = AffineTransform(translationByX: -ink.midX, byY: -ink.midY)
  f.append(m)
  let p = snailPath(snailData)
  p.transform(using: f)
  p.lineWidth = lineWidth * s
  p.lineCapStyle = .round
  p.lineJoinStyle = .round
  color.setStroke()
  p.stroke()
}

func menuBarImage() -> NSImage {
  let img = NSImage(size: NSSize(width: 22, height: 16), flipped: false) { r in
    drawSnail(in: r.insetBy(dx: 1, dy: 1.5), color: .black, lineWidth: 6.5)
    return true
  }
  img.isTemplate = true
  return img
}

/** The app icon: the snail in ink on paper, in macOS's rounded square. */
func renderIcon(size: Int) -> Data {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
                             samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                             bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  let n = CGFloat(size)
  let tile = NSRect(x: n * 0.1, y: n * 0.1, width: n * 0.8, height: n * 0.8)
  NSColor(white: 1, alpha: 1).setFill()
  let shape = NSBezierPath(roundedRect: tile, xRadius: n * 0.18, yRadius: n * 0.18)
  shape.fill()
  NSColor(white: 0.91, alpha: 1).setStroke() // the site's hairline, so the tile shows on white
  shape.lineWidth = max(1, n / 256)
  shape.stroke()
  drawSnail(in: tile.insetBy(dx: n * 0.14, dy: n * 0.14), color: NSColor(white: 0.067, alpha: 1))
  NSGraphicsContext.restoreGraphicsState()
  return rep.representation(using: .png, properties: [:])!
}

if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--icon" {
  let dir = URL(fileURLWithPath: CommandLine.arguments[2])
  try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  for base in [16, 32, 128, 256, 512] {
    try! renderIcon(size: base).write(to: dir.appendingPathComponent("icon_\(base)x\(base).png"))
    try! renderIcon(size: base * 2).write(to: dir.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
  }
  exit(0)
}

// MARK: The runners

/** Exit status `languid computer run` uses when the service revoked this computer (EXIT_REVOKED). */
let exitRevoked: Int32 = 3
let appLabel = "ai.languid.app"
let domain = "gui/\(getuid())"
let support = NSHomeDirectory() + "/Library/Application Support/Languid/runners"

@discardableResult
func launchctl(_ args: [String]) -> (status: Int32, output: String) {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
  p.arguments = args
  let out = Pipe()
  p.standardOutput = out
  p.standardError = out
  guard (try? p.run()) != nil else { return (-1, "") }
  let data = out.fileHandleForReading.readDataToEndOfFile()
  p.waitUntilExit()
  return (p.terminationStatus, String(decoding: data, as: UTF8.self))
}

/** Whether launchd starts Languid at login: its LaunchAgent isn't disabled. */
func startsAtLogin() -> Bool {
  !launchctl(["print-disabled", domain]).output.contains("\"\(appLabel)\" => disabled")
}

/** One account's runner, as `languid computer setup` wrote it (src/mac-app.ts, RunnerConfig). */
struct Config: Decodable { let label, node, cli, home, log, path: String }

func readJSON(_ file: String) -> [String: Any]? {
  guard let data = FileManager.default.contents(atPath: file) else { return nil }
  return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
}

/** Whether only this user can change a file or folder: it's theirs, and not group- or world-writable. */
func ownedPrivately(_ path: String) -> Bool {
  var st = stat()
  guard lstat(path, &st) == 0 else { return false }
  return st.st_uid == getuid() && (st.st_mode & S_IFMT) != S_IFLNK && (st.st_mode & (S_IWGRP | S_IWOTH)) == 0
}

/**
 * The runners setup recorded. A config names the programs this app runs, so one is used only when
 * this user wrote it (nobody else could have changed it) and its paths are absolute.
 */
func loadConfigs() -> [Config] {
  guard ownedPrivately(support) else { return [] }
  let files = ((try? FileManager.default.contentsOfDirectory(atPath: support)) ?? []).filter { $0.hasSuffix(".json") }.sorted()
  return files.compactMap { f in
    let file = support + "/" + f
    guard ownedPrivately(file) else { return nil }
    guard let c = FileManager.default.contents(atPath: file).flatMap({ try? JSONDecoder().decode(Config.self, from: $0) }) else { return nil }
    guard [c.node, c.cli, c.home, c.log].allSatisfy({ $0.hasPrefix("/") }) else { return nil }
    return c
  }
}

enum Status: Equatable { case starting, connected, reconnecting, paused, signedOut, failed(String) }

final class Runner {
  let config: Config
  var process: Process?
  var status = Status.starting { didSet { onChange() } }
  var lastCall: (tool: String, at: Date)? { didSet { onChange() } }
  var paused = false
  var onChange: () -> Void = {}
  private var stopping = false
  private let log: FileHandle?

  init(_ config: Config) {
    self.config = config
    try? FileManager.default.createDirectory(atPath: (config.log as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    if !FileManager.default.fileExists(atPath: config.log) { FileManager.default.createFile(atPath: config.log, contents: nil, attributes: [.posixPermissions: 0o600]) }
    // Tool calls and errors: for this user's eyes only.
    chmod(config.log, 0o600)
    log = FileHandle(forWritingAtPath: config.log)
    log?.seekToEndOfFile()
  }

  /** The accounts this runner serves (handles) and the service, read fresh from the home's state.json. */
  var account: (handle: String, service: URL?) {
    let state = readJSON(config.home + "/state.json") ?? [:]
    let accounts = (state["accounts"] as? [[String: Any]] ?? []).filter { $0["runner"] != nil }
    let login = state["login"] as? [String: Any]
    let computer = (state["computer"] ?? state["machine"]) as? [String: Any]
    let handles = accounts.compactMap { $0["handle"] as? String }
    let handle = handles.isEmpty ? (login?["handle"] as? String ?? (config.home as NSString).lastPathComponent) : handles.joined(separator: ", ")
    let url = (accounts.first?["url"] as? String) ?? (computer?["serviceUrl"] as? String)
    return (handle, url.flatMap(URL.init(string:)))
  }

  func start() {
    guard process == nil, !paused else { return }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: config.node)
    p.arguments = [config.cli, "computer", "run"]
    p.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
    var e = ProcessInfo.processInfo.environment
    e["LANGUID_HOME"] = config.home
    e["PATH"] = config.path
    e["LANGUID_APP"] = "1" // the runner exits when its stdin closes, so it never outlives this app
    p.environment = e
    let out = Pipe()
    p.standardOutput = out
    p.standardError = out
    p.standardInput = Pipe()
    out.fileHandleForReading.readabilityHandler = { [weak self] h in
      let data = h.availableData
      guard !data.isEmpty else { return }
      self?.log?.write(data)
      let text = String(decoding: data, as: UTF8.self)
      DispatchQueue.main.async { self?.read(text) }
    }
    p.terminationHandler = { [weak self] p in DispatchQueue.main.async { self?.exited(p.terminationStatus) } }
    do {
      try p.run()
      process = p
      status = .starting
    } catch {
      status = .failed("can't start node at \(config.node)")
    }
  }

  func stop() {
    guard let p = process else { return }
    stopping = true
    p.terminate()
    p.waitUntilExit()
  }

  func setPaused(_ on: Bool) {
    paused = on
    if on { stop(); status = .paused } else { start() }
  }

  private func read(_ text: String) {
    let plain = text.replacingOccurrences(of: "\u{1b}\\[[0-9;]*m", with: "", options: .regularExpression)
    for line in plain.split(separator: "\n") {
      if line.contains("connected to ") { status = .connected }
      else if line.contains("lost the service") || line.contains("poll failed") { status = .reconnecting }
      else if let r = line.range(of: "→ ") {
        let tool = line[r.upperBound...].split(separator: " ").first.map(String.init) ?? "tool"
        lastCall = (tool, Date())
        status = .connected
      }
    }
  }

  private func exited(_ code: Int32) {
    process = nil
    if stopping { stopping = false; return }
    if code == exitRevoked { status = .signedOut; return }
    status = .reconnecting
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.start() }
  }
}


// MARK: Languid on this computer (`languid server`, src/local-server.ts)

/** Which CLI runs `languid server`, as `languid server start` wrote it (ServerAppConfig in src/mac-app.ts). */
struct ServerConfig: Decodable { let node, cli, home, path: String }

let serverConfigFile = NSHomeDirectory() + "/Library/Application Support/Languid/server.json"

/** The server's CLI: the one that last started it, else the first runner's, so the menu can offer it. */
func loadServerConfig(_ runners: [Config]) -> ServerConfig? {
  if ownedPrivately(serverConfigFile),
     let c = FileManager.default.contents(atPath: serverConfigFile).flatMap({ try? JSONDecoder().decode(ServerConfig.self, from: $0) }),
     [c.node, c.cli, c.home].allSatisfy({ $0.hasPrefix("/") }) {
    return c
  }
  return runners.first.map { ServerConfig(node: $0.node, cli: $0.cli, home: $0.home, path: $0.path) }
}

func pidAlive(_ pid: Int) -> Bool { pid > 0 && (kill(pid_t(pid), 0) == 0 || errno == EPERM) }

/** The server as the menu shows it: nil until it has been started once (view() in src/local-server.ts). */
struct ServerView: Equatable {
  var phase: String // stopped, installing, starting, creating the owner, ready, stopping, failed
  var error: String?
  var url: URL
}

final class LocalServer {
  let config: ServerConfig
  var dir: String { config.home + "/server" }
  var log: String { dir + "/logs/server.log" }
  /** A `languid server start` or `stop` this app is running. */
  var busy: Process?
  var onChange: () -> Void = {}

  init(_ config: ServerConfig) { self.config = config }

  var view: ServerView? {
    guard FileManager.default.fileExists(atPath: dir + "/secrets.env") else { return nil }
    let info = readJSON(dir + "/server.json")
    let url = (info?["url"] as? String).flatMap(URL.init(string:)) ?? URL(string: "http://127.0.0.1:2590")!
    let phase = info?["phase"] as? String
    let error = info?["error"] as? String
    if let pid = info?["pid"] as? Int, pidAlive(pid), let phase { return ServerView(phase: phase, error: error, url: url) }
    if phase == "failed" { return ServerView(phase: "failed", error: error, url: url) }
    return ServerView(phase: "stopped", error: nil, url: url)
  }

  /** The owner's handle and password, from the service's state, once made. */
  var owner: (handle: String, password: String)? {
    guard let o = readJSON(dir + "/home/state.json")?["owner"] as? [String: Any],
          let handle = o["handle"] as? String, let password = o["password"] as? String else { return nil }
    return (handle, password)
  }

  /** Run `languid server start|stop`. Starting returns at once: the supervisor goes on by itself. */
  func run(_ command: String) {
    guard busy == nil else { return }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: config.node)
    p.arguments = [config.cli, "server", command]
    p.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
    var e = ProcessInfo.processInfo.environment
    e["LANGUID_HOME"] = config.home
    e["PATH"] = config.path
    e["LANGUID_FROM_APP"] = "1" // so `server start` leaves this app be
    p.environment = e
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    p.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.busy = nil; self?.onChange() } }
    do { try p.run(); busy = p } catch { NSLog("Languid: can't start node at \(config.node)") }
    onChange()
  }
}

/** The server's line in the menu (serverLine in src/tray.ts). */
func serverLine(_ v: ServerView) -> String {
  switch v.phase {
  case "ready": return "Running at \(v.url.host ?? "127.0.0.1"):\(v.url.port ?? 2590)"
  case "stopped": return "Stopped"
  case "failed": return "Didn't start: \(String((v.error ?? "see the log").prefix(80)))"
  default: return v.phase.prefix(1).uppercased() + v.phase.dropFirst() + "…"
  }
}

// MARK: The menu

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
  let runners = loadConfigs().map(Runner.init)
  lazy var server: LocalServer? = loadServerConfig(runners.map(\.config)).map(LocalServer.init)
  /** The server's view at the last refresh, to redraw only when it changes. */
  var shownServer: ServerView?
  /** Set by Run Languid on This Computer: when it's ready, show the password and open it. */
  var welcomePending = false
  var timer: Timer?
  /** `Languid --menu`: build the menu and print it, with no menu bar item and no runners. */
  var headless = false
  lazy var item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  let menu = NSMenu()
  var signals: [DispatchSourceSignal] = []

  func applicationDidFinishLaunching(_ note: Notification) {
    item.button?.image = menuBarImage()
    item.button?.toolTip = "Languid"
    menu.delegate = self
    menu.autoenablesItems = false
    item.menu = menu
    for sig in [SIGTERM, SIGINT] {
      signal(sig, SIG_IGN)
      let s = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      s.setEventHandler { NSApp.terminate(nil) }
      s.resume()
      signals.append(s)
    }
    for r in runners {
      r.onChange = { [weak self] in self?.refresh() }
      r.start()
    }
    server?.onChange = { [weak self] in self?.refresh() }
    if serverAtLogin, let ph = server?.view?.phase, ph == "stopped" || ph == "failed" { server?.run("start") }
    // server.json changes under us (the supervisor writes it); in .common mode this runs while the menu is open.
    let t = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.pollServer() }
    RunLoop.main.add(t, forMode: .common)
    timer = t
    refresh()
  }

  func pollServer() {
    guard let s = server, s.view != shownServer else { return }
    refresh()
  }

  func applicationWillTerminate(_ note: Notification) { runners.forEach { $0.stop() } }

  func menuWillOpen(_ menu: NSMenu) { refresh() }

  func statusLine(_ r: Runner, host: String) -> String {
    switch r.status {
    case .starting: return "Starting…"
    case .connected: return "Connected to \(host)"
    case .reconnecting: return "Reconnecting to \(host)…"
    case .paused: return "Paused"
    case .signedOut: return "Signed out. Run: languid computer setup"
    case .failed(let why): return "Stopped: \(why)"
    }
  }

  func refresh() {
    let sv = server?.view
    shownServer = sv
    if !headless { item.button?.appearsDisabled = !runners.contains { [.starting, .connected, .reconnecting].contains($0.status) } && sv?.phase != "ready" }
    menu.removeAllItems()
    if let s = server { addServerItems(s, sv) }
    if welcomePending, let v = sv, v.phase == "ready" || v.phase == "failed" {
      welcomePending = false
      if v.phase == "ready" && !headless { DispatchQueue.main.async { self.welcome() } }
    }
    if runners.isEmpty && server == nil { menu.addItem(disabled("No runners. Run: languid computer setup")) }
    for (i, r) in runners.enumerated() {
      let account = r.account
      let header = NSMenuItem(title: account.handle, action: nil, keyEquivalent: "")
      header.attributedTitle = NSAttributedString(string: account.handle, attributes: [.font: NSFont.boldSystemFont(ofSize: NSFont.systemFontSize)])
      let sub = NSMenu()
      sub.autoenablesItems = false
      if r.status != .signedOut { sub.addItem(action(r.paused ? "Resume" : "Pause", #selector(togglePause), tag: i)) }
      if let service = account.service, isSafeServiceURL(service) { sub.addItem(action("Open Languid", #selector(openService), tag: i)) }
      sub.addItem(action("Show Log", #selector(showLog), tag: i))
      header.submenu = sub
      menu.addItem(header)
      menu.addItem(disabled(statusLine(r, host: account.service?.host ?? "Languid")))
      if let last = r.lastCall {
        let ago = RelativeDateTimeFormatter().localizedString(for: last.at, relativeTo: Date())
        menu.addItem(disabled("Last tool call: \(last.tool), \(ago)"))
      }
      menu.addItem(.separator())
    }
    let login = action("Start at Login", #selector(toggleLogin))
    login.state = startsAtLogin() ? .on : .off
    menu.addItem(login)
    menu.addItem(action("Quit Languid", #selector(quit), key: "q"))
  }

  /** "Languid on This Computer": its state, Open, Start or Stop, Copy Password, Show Log (serverItems in src/tray.ts). */
  func addServerItems(_ s: LocalServer, _ v: ServerView?) {
    guard let v else {
      let run = action("Run Languid on This Computer", #selector(runServer))
      run.isEnabled = s.busy == nil
      menu.addItem(run)
      if s.busy != nil { menu.addItem(disabled("Starting…")) }
      menu.addItem(.separator())
      return
    }
    let header = NSMenuItem(title: "Languid on This Computer", action: nil, keyEquivalent: "")
    header.attributedTitle = NSAttributedString(string: header.title, attributes: [.font: NSFont.boldSystemFont(ofSize: NSFont.systemFontSize)])
    let sub = NSMenu()
    sub.autoenablesItems = false
    if v.phase == "ready" { sub.addItem(action("Open Languid", #selector(openServer))) }
    if v.phase == "stopped" || v.phase == "failed" {
      let start = action("Start", #selector(startServer))
      start.isEnabled = s.busy == nil
      sub.addItem(start)
    } else {
      let stop = action("Stop", #selector(stopServer))
      stop.isEnabled = v.phase != "stopping" && s.busy == nil
      sub.addItem(stop)
    }
    if s.owner != nil { sub.addItem(action("Copy Password", #selector(copyPassword))) }
    sub.addItem(action("Show Log", #selector(showServerLog)))
    sub.addItem(.separator())
    let login = action("Start at Login", #selector(toggleServerLogin))
    login.state = serverAtLogin ? .on : .off
    sub.addItem(login)
    header.submenu = sub
    menu.addItem(header)
    menu.addItem(disabled(s.busy != nil && v.phase == "stopped" ? "Starting…" : serverLine(v)))
    menu.addItem(.separator())
  }

  /** After a first start: the handle and password to sign in with, then open it. */
  func welcome() {
    guard let s = server, let o = s.owner, let url = s.view?.url else { return }
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "Languid is running on this Mac"
    alert.informativeText = "Sign in as \(o.handle) with this password:\n\n\(o.password)\n\nCopy it again from Languid on This Computer in the menu bar."
    alert.addButton(withTitle: "Copy Password and Open")
    alert.addButton(withTitle: "Close")
    if alert.runModal() == .alertFirstButtonReturn {
      copy(o.password)
      if isSafeServiceURL(url) { NSWorkspace.shared.open(url) }
    }
  }

  func copy(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }

  /** Whether this app starts the server when it starts (at login, when Start at Login is on too). */
  var serverAtLogin: Bool {
    get { UserDefaults.standard.bool(forKey: "serverAtLogin") }
    set { UserDefaults.standard.set(newValue, forKey: "serverAtLogin") }
  }
  @objc func toggleServerLogin() {
    serverAtLogin.toggle()
    refresh()
  }

  @objc func runServer() {
    welcomePending = true
    server?.run("start")
  }
  @objc func startServer() { server?.run("start") }
  @objc func stopServer() { server?.run("stop") }
  @objc func openServer() {
    guard let u = server?.view?.url, isSafeServiceURL(u) else { return }
    NSWorkspace.shared.open(u)
  }
  @objc func copyPassword() {
    if let o = server?.owner { copy(o.password) }
  }
  @objc func showServerLog() {
    guard let s = server else { return }
    NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: s.log)])
  }

  func disabled(_ s: String) -> NSMenuItem {
    let m = NSMenuItem(title: s, action: nil, keyEquivalent: "")
    m.isEnabled = false
    m.indentationLevel = 1
    return m
  }

  func action(_ s: String, _ sel: Selector, key: String = "", tag: Int = 0) -> NSMenuItem {
    let m = NSMenuItem(title: s, action: sel, keyEquivalent: key)
    m.target = self
    m.tag = tag
    return m
  }

  private func isSafeServiceURL(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
    guard let host = url.host, !host.isEmpty else { return false }
    return true
  }

  @objc func togglePause(_ m: NSMenuItem) {
    guard runners.indices.contains(m.tag) else { return }
    let r = runners[m.tag]
    r.setPaused(!r.paused)
  }
  @objc func openService(_ m: NSMenuItem) {
    guard runners.indices.contains(m.tag), let u = runners[m.tag].account.service, isSafeServiceURL(u) else { return }
    NSWorkspace.shared.open(u)
  }
  @objc func showLog(_ m: NSMenuItem) {
    guard runners.indices.contains(m.tag) else { return }
    NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: runners[m.tag].config.log)])
  }
  @objc func toggleLogin() {
    launchctl([startsAtLogin() ? "disable" : "enable", "\(domain)/\(appLabel)"])
    refresh()
  }
  @objc func quit() { NSApp.terminate(nil) }
}

/**
 * Opened from Finder or Spotlight (no --run): start Languid through launchd, whose LaunchAgent runs
 * this app with --run, then get out of the way. One copy runs, however often it's opened.
 */
func startThroughLaunchd() -> Never {
  let plist = NSHomeDirectory() + "/Library/LaunchAgents/\(appLabel).plist"
  var ok = false
  if FileManager.default.fileExists(atPath: plist) {
    if launchctl(["print", "\(domain)/\(appLabel)"]).status != 0 { launchctl(["bootstrap", domain, plist]) }
    ok = launchctl(["kickstart", "\(domain)/\(appLabel)"]).status == 0
  }
  if !ok {
    NSApplication.shared.setActivationPolicy(.accessory)
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "This Mac doesn't run tools for Languid yet"
    alert.informativeText = "Set it up with: languid computer setup"
    alert.runModal()
  }
  exit(0)
}

/**
 * `Languid --menu [Title/Sub ...]`: print the menu, choose each item named (a submenu's item after a
 * slash), wait for the server to settle, and print it again. For testing the menu without a screen.
 */
func menuTest(_ paths: [String]) -> Never {
  let d = AppDelegate()
  d.headless = true
  func dump(_ m: NSMenu, _ depth: Int = 0) {
    for i in m.items {
      if i.isSeparatorItem { print(String(repeating: "  ", count: depth) + "---"); continue }
      let flags = (i.isEnabled ? "" : " (disabled)") + (i.state == .on ? " (on)" : "")
      print(String(repeating: "  ", count: depth) + i.title + flags)
      if let sub = i.submenu { dump(sub, depth + 1) }
    }
  }
  func settle() {
    let until = Date().addingTimeInterval(180)
    repeat { RunLoop.main.run(until: Date().addingTimeInterval(0.5)) }
    while Date() < until && (d.server?.busy != nil || !["ready", "stopped", "failed"].contains(d.server?.view?.phase ?? "stopped"))
  }
  d.refresh()
  dump(d.menu)
  for path in paths {
    var menu: NSMenu? = d.menu
    var found: NSMenuItem?
    for title in path.split(separator: "/").map(String.init) {
      found = menu?.items.first { $0.title == title }
      menu = found?.submenu
    }
    guard let item = found, let sel = item.action else { print("no item \(path)"); exit(1) }
    print("> \(path)")
    NSApp.sendAction(sel, to: item.target, from: item)
    settle()
    d.refresh()
    dump(d.menu)
  }
  exit(0)
}

if CommandLine.arguments.count >= 2 && CommandLine.arguments[1] == "--menu" {
  _ = NSApplication.shared
  menuTest(Array(CommandLine.arguments.dropFirst(2)))
}

if !CommandLine.arguments.contains("--run") { startThroughLaunchd() }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
