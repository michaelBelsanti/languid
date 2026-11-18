// Languid.app: the menu-bar face of this computer's runner.
//
// launchd starts this app at login (the LaunchAgent `languid computer setup` writes), and the app
// runs `node src/cli.ts computer run` as its child. macOS credits whatever the runner and its tools
// touch to the app that started them, so permission prompts and Login Items say "Languid" rather
// than "node", and a grant lasts as long as this app's signature does, across languid updates.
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

// MARK: The runner

/** Exit status `languid computer run` uses when the service revoked this computer (EXIT_REVOKED). */
let exitRevoked: Int32 = 3

func arg(_ name: String) -> String? {
  guard let i = CommandLine.arguments.firstIndex(of: name), i + 1 < CommandLine.arguments.count else { return nil }
  return CommandLine.arguments[i + 1]
}

let env = ProcessInfo.processInfo.environment
let domain = "gui/\(getuid())"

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

/** Whether launchd starts this runner at login: its LaunchAgent isn't disabled. */
func startsAtLogin(_ label: String) -> Bool {
  !launchctl(["print-disabled", domain]).output.contains("\"\(label)\" => disabled")
}
let languidHome = env["LANGUID_HOME"] ?? (NSHomeDirectory() + "/.languid")

struct Computer { var name = "This computer"; var serviceUrl: URL? }

func readComputer() -> Computer {
  guard let data = FileManager.default.contents(atPath: languidHome + "/state.json"),
        let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let computer = state["computer"] as? [String: Any] else { return Computer() }
  return Computer(name: computer["name"] as? String ?? "This computer",
                  serviceUrl: (computer["serviceUrl"] as? String).flatMap(URL.init(string:)))
}

enum Status: Equatable { case starting, connected, reconnecting, paused, signedOut, failed(String) }

final class Runner {
  let node: String, cli: String
  var process: Process?
  var status = Status.starting { didSet { onChange() } }
  var lastCall: (tool: String, at: Date)? { didSet { onChange() } }
  var paused = false
  var onChange: () -> Void = {}
  private var stopping = false

  init(node: String, cli: String) { self.node = node; self.cli = cli }

  func start() {
    guard process == nil, !paused else { return }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: node)
    p.arguments = [cli, "computer", "run"]
    p.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
    var e = env
    e["LANGUID_APP"] = "1" // the runner exits when its stdin closes, so it never outlives this app
    p.environment = e
    let out = Pipe()
    p.standardOutput = out
    p.standardError = out
    p.standardInput = Pipe()
    out.fileHandleForReading.readabilityHandler = { [weak self] h in
      let data = h.availableData
      guard !data.isEmpty else { return }
      FileHandle.standardOutput.write(data) // launchd sends it to the runner log
      let text = String(decoding: data, as: UTF8.self)
      DispatchQueue.main.async { self?.read(text) }
    }
    p.terminationHandler = { [weak self] p in DispatchQueue.main.async { self?.exited(p.terminationStatus) } }
    do {
      try p.run()
      process = p
      status = .starting
    } catch {
      status = .failed("can't start node at \(node)")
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

// MARK: The menu

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
  let runner: Runner
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  let menu = NSMenu()
  var computer = readComputer()
  var signals: [DispatchSourceSignal] = []

  init(runner: Runner) { self.runner = runner }

  func applicationDidFinishLaunching(_ note: Notification) {
    item.button?.image = menuBarImage()
    item.button?.toolTip = "Languid"
    menu.delegate = self
    menu.autoenablesItems = false
    item.menu = menu
    runner.onChange = { [weak self] in self?.refresh() }
    for sig in [SIGTERM, SIGINT] {
      signal(sig, SIG_IGN)
      let s = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      s.setEventHandler { NSApp.terminate(nil) }
      s.resume()
      signals.append(s)
    }
    runner.start()
    refresh()
  }

  func applicationWillTerminate(_ note: Notification) { runner.stop() }

  func menuWillOpen(_ menu: NSMenu) { computer = readComputer(); refresh() }

  var statusLine: String {
    let host = computer.serviceUrl?.host ?? "Languid"
    switch runner.status {
    case .starting: return "Starting…"
    case .connected: return "Connected to \(host)"
    case .reconnecting: return "Reconnecting to \(host)…"
    case .paused: return "Paused"
    case .signedOut: return "Signed out. Run: languid computer setup"
    case .failed(let why): return "Stopped: \(why)"
    }
  }

  func refresh() {
    item.button?.appearsDisabled = [.paused, .signedOut].contains(runner.status) || { if case .failed = runner.status { return true }; return false }()
    menu.removeAllItems()
    let title = NSMenuItem(title: computer.name, action: nil, keyEquivalent: "")
    title.isEnabled = false
    title.attributedTitle = NSAttributedString(string: computer.name, attributes: [.font: NSFont.boldSystemFont(ofSize: NSFont.systemFontSize)])
    menu.addItem(title)
    menu.addItem(disabled(statusLine))
    if let last = runner.lastCall {
      let ago = RelativeDateTimeFormatter().localizedString(for: last.at, relativeTo: Date())
      menu.addItem(disabled("Last tool call: \(last.tool), \(ago)"))
    }
    menu.addItem(.separator())
    if runner.status != .signedOut {
      menu.addItem(action(runner.paused ? "Resume" : "Pause", #selector(togglePause)))
    }
    if let label = arg("--label") {
      let login = action("Start at Login", #selector(toggleLogin))
      login.state = startsAtLogin(label) ? .on : .off
      menu.addItem(login)
    }
    if computer.serviceUrl != nil { menu.addItem(action("Open Languid", #selector(openService))) }
    if arg("--log") != nil { menu.addItem(action("Show Log", #selector(showLog))) }
    menu.addItem(.separator())
    menu.addItem(action("Quit Languid", #selector(quit), key: "q"))
  }

  func disabled(_ s: String) -> NSMenuItem {
    let m = NSMenuItem(title: s, action: nil, keyEquivalent: "")
    m.isEnabled = false
    return m
  }

  func action(_ s: String, _ sel: Selector, key: String = "") -> NSMenuItem {
    let m = NSMenuItem(title: s, action: sel, keyEquivalent: key)
    m.target = self
    return m
  }

  @objc func togglePause() { runner.setPaused(!runner.paused) }
  @objc func toggleLogin() {
    guard let label = arg("--label") else { return }
    launchctl([startsAtLogin(label) ? "disable" : "enable", "\(domain)/\(label)"])
    refresh()
  }
  @objc func openService() { if let u = computer.serviceUrl { NSWorkspace.shared.open(u) } }
  @objc func showLog() { if let l = arg("--log") { NSWorkspace.shared.open(URL(fileURLWithPath: l)) } }
  @objc func quit() { NSApp.terminate(nil) }
}

/**
 * Opened from Finder or Spotlight (no arguments): start this Mac's runners through launchd, whose
 * LaunchAgents run this app with arguments, then get out of the way.
 */
func startRunners() -> Never {
  let dir = NSHomeDirectory() + "/Library/LaunchAgents"
  let me = Bundle.main.bundlePath
  var started = 0
  for file in (try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? [] where file.hasPrefix("ai.languid.runner") && file.hasSuffix(".plist") {
    let plist = dir + "/" + file
    guard let text = try? String(contentsOfFile: plist, encoding: .utf8), text.contains(me) else { continue }
    let label = String(file.dropLast(".plist".count))
    if launchctl(["print", "\(domain)/\(label)"]).status != 0 { launchctl(["bootstrap", domain, plist]) }
    if launchctl(["kickstart", "\(domain)/\(label)"]).status == 0 { started += 1 }
  }
  if started == 0 {
    NSApplication.shared.setActivationPolicy(.accessory)
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = "This Mac doesn't run tools for Languid yet"
    alert.informativeText = "Set it up with: languid computer setup"
    alert.runModal()
  }
  exit(0)
}

guard let node = arg("--node"), let cli = arg("--cli") else { startRunners() }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate(runner: Runner(node: node, cli: cli))
app.delegate = delegate
app.run()
