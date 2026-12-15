// Languid.app: a small menu-bar app that runs this Mac's runners as its children (mac/Languid.swift).
// One app, one LaunchAgent (ai.languid.app) and one menu-bar snail serve every Languid home here:
// each home's runner is a config file in ~/Library/Application Support/Languid/runners.
//
// macOS credits what a process touches to the app that started it, so with the runner under
// Languid.app, permission prompts and Login Items say "Languid" instead of "node". The app is built
// here with swiftc (Xcode's command line tools) and installed in ~/Applications. It is rebuilt only
// when its source changes: an ad-hoc signature is tied to the build, so a rebuild asks for every
// permission again, while languid updates (the runner's own code) keep the grants.
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getEnv } from './config.ts'

export const BUNDLE_ID = 'ai.languid.app'

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** SNAIL's path data, read from src/web-assets.ts (or src/web.ts), so the app's icon is the site's logo. */
export function snailPaths(root: string): string[] {
  for (const rel of ['src/web-assets.ts', 'src/web.ts']) {
    const file = path.join(root, rel)
    if (!fs.existsSync(file)) continue
    const web = fs.readFileSync(file, 'utf8')
    const snail = /^(?:export )?const SNAIL = '(.*)'$/m.exec(web)?.[1]
    if (snail) return [...snail.matchAll(/ d="([^"]+)"/g)].map((m) => m[1])
  }
  throw new Error('could not find SNAIL in src/web-assets.ts or src/web.ts')
}

export function infoPlist(version: string, snail: string[], sourceHash: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleName</key><string>Languid</string>
  <key>CFBundleDisplayName</key><string>Languid</string>
  <key>CFBundleExecutable</key><string>Languid</string>
  <key>CFBundleIconFile</key><string>Languid</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${xml(version)}</string>
  <key>CFBundleVersion</key><string>${xml(version)}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHumanReadableCopyright</key><string>Runs tools for your Languid agents on this Mac.</string>
  <key>LanguidSourceHash</key><string>${sourceHash}</string>
  <key>LanguidSnail</key>
  <array>${snail.map((d) => `<string>${xml(d)}</string>`).join('')}</array>
</dict>
</plist>
`
}

export const appPath = () => path.join(os.homedir(), 'Applications/Languid.app')

/**
 * Build Languid.app into ~/Applications unless the one there is from the same source. Returns the
 * app's executable, or why it couldn't (no swiftc: the runner then goes under launchd as node).
 * LANGUID_SIGN_IDENTITY signs with that certificate (a Developer ID) instead of ad hoc.
 */
export function ensureMacApp(root: string): { executable: string; built: boolean } | { error: string } {
  if (spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status !== 0) {
    return { error: 'no swiftc; install the command line tools with: xcode-select --install' }
  }
  const source = fs.readFileSync(path.join(root, 'mac/Languid.swift'))
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version ?? '0'
  const snail = snailPaths(root)
  const identity = getEnv('LANGUID_SIGN_IDENTITY') || '-'
  const hash = crypto.createHash('sha256').update(source).update(JSON.stringify([version, snail, identity])).digest('hex').slice(0, 16)
  const app = appPath()
  const executable = path.join(app, 'Contents/MacOS/Languid')
  const plistFile = path.join(app, 'Contents/Info.plist')
  if (fs.existsSync(executable) && fs.readFileSync(plistFile, 'utf8').includes(`<string>${hash}</string>`)) {
    return { executable, built: false }
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-app-'))
  try {
    const bundle = path.join(work, 'Languid.app')
    fs.mkdirSync(path.join(bundle, 'Contents/MacOS'), { recursive: true })
    fs.mkdirSync(path.join(bundle, 'Contents/Resources'), { recursive: true })
    fs.writeFileSync(path.join(bundle, 'Contents/Info.plist'), infoPlist(version, snail, hash))
    const bin = path.join(bundle, 'Contents/MacOS/Languid')
    run('xcrun', ['swiftc', '-O', '-target', `${os.arch() === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos13.0`, '-o', bin, path.join(root, 'mac/Languid.swift')])
    // The binary draws its own icon; it reads the snail from the bundle's Info.plist.
    const iconset = path.join(work, 'Languid.iconset')
    run(bin, ['--icon', iconset])
    run('iconutil', ['-c', 'icns', iconset, '-o', path.join(bundle, 'Contents/Resources/Languid.icns')])
    const sign = ['--force', '--sign', identity, '--identifier', BUNDLE_ID]
    if (identity !== '-') sign.push('--options', 'runtime', '--timestamp')
    run('codesign', [...sign, bundle])
    fs.mkdirSync(path.dirname(app), { recursive: true })
    fs.rmSync(app, { recursive: true, force: true })
    fs.renameSync(bundle, app)
    return { executable, built: true }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} failed: ${r.error?.message || (r.stderr || r.stdout).trim()}`)
}

export const APP_LABEL = 'ai.languid.app'

/** One home's runner, for the app to run (Config in mac/Languid.swift). */
export interface RunnerConfig { label: string; node: string; cli: string; home: string; log: string; path: string }

export const runnersDir = () => path.join(os.homedir(), 'Library/Application Support/Languid/runners')

export function appPlist(executable: string, log: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${APP_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(executable)}</string><string>--run</string></array>
  <key>AssociatedBundleIdentifiers</key><string>${BUNDLE_ID}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`
}

/**
 * Hand a home's runner to Languid.app: record it for the app, retire the runner's own LaunchAgent
 * from before the app (or from a Mac without swiftc), and (re)start the app so it picks it up.
 */
export async function installAppRunner(executable: string, config: RunnerConfig) {
  const domain = `gui/${process.getuid!()}`
  const launchctl = (...args: string[]) => spawnSync('launchctl', args, { encoding: 'utf8' })
  const loaded = (label: string) => launchctl('print', `${domain}/${label}`).status === 0
  const gone = async (label: string) => {
    for (let i = 0; i < 50 && loaded(label); i++) await new Promise((r) => setTimeout(r, 200))
  }

  fs.mkdirSync(runnersDir(), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(runnersDir(), `${config.label}.json`), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })

  const old = path.join(os.homedir(), 'Library/LaunchAgents', `${config.label}.plist`)
  if (loaded(config.label)) {
    launchctl('bootout', `${domain}/${config.label}`)
    await gone(config.label)
  }
  fs.rmSync(old, { force: true })

  const plist = path.join(os.homedir(), 'Library/LaunchAgents', `${APP_LABEL}.plist`)
  const log = path.join(os.homedir(), 'Library/Logs/languid/app.log')
  fs.mkdirSync(path.dirname(plist), { recursive: true })
  fs.mkdirSync(path.dirname(log), { recursive: true, mode: 0o700 })
  // The app's own log: owner-only, like the runners'.
  fs.closeSync(fs.openSync(log, 'a', 0o600))
  fs.chmodSync(log, 0o600)
  fs.writeFileSync(plist, appPlist(executable, log))
  // Restart it so it runs this runner too: bootout, wait for launchd to let go, bootstrap.
  if (loaded(APP_LABEL)) {
    launchctl('bootout', `${domain}/${APP_LABEL}`)
    await gone(APP_LABEL)
  }
  launchctl('enable', `${domain}/${APP_LABEL}`)
  const r = launchctl('bootstrap', domain, plist)
  if (r.status !== 0) throw new Error(`launchctl bootstrap ${domain} ${plist} failed: ${(r.stderr || r.stdout).trim()}`)
}
