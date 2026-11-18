// launchd restarts failed runners, but a revoked token must stay stopped.
import crypto from 'node:crypto'
import path from 'node:path'
import { BUNDLE_ID } from './mac-app.ts'

export const RUNNER_LABEL = 'ai.languid.runner'

/**
 * The names of a languid home's runner service. Each home (`LANGUID_HOME`) holds one sign-in and one
 * computer registration, so each gets its own LaunchAgent or systemd unit and runs beside the others.
 * The default home keeps the plain names.
 */
export function runnerService(home: string, defaultHome: string) {
  if (path.resolve(home) === path.resolve(defaultHome)) return { label: RUNNER_LABEL, unit: 'languid-runner.service', log: 'runner.log' }
  const id = crypto.createHash('sha256').update(path.resolve(home)).digest('hex').slice(0, 8)
  return { label: `${RUNNER_LABEL}.${id}`, unit: `languid-runner-${id}.service`, log: `runner-${id}.log` }
}

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
const shell = (s: string) => `'${s.replaceAll("'", "'\\''")}'`

export function runnerCommand(execPath: string, cli: string, revoked: number): string {
  return `${[execPath, cli, 'computer', 'run'].map(shell).join(' ')}; status=$?; if [ "$status" -eq ${revoked} ]; then exit 0; fi; exit "$status"`
}

/**
 * The runner's LaunchAgent. With `app` (Languid.app's executable, see mac-app.ts) launchd starts the
 * menu-bar app, which runs the runner as its child, so macOS names it "Languid"; without, it starts
 * node itself.
 */
export function runnerPlist(options: { label?: string; execPath: string; cli: string; home: string; cwd: string; path: string; log: string; revoked: number; app?: string }): string {
  const { label = RUNNER_LABEL, execPath, cli, home, cwd, path, log, revoked, app } = options
  const program = app
    ? [app, '--node', execPath, '--cli', cli, '--log', log, '--label', label]
    : ['/bin/sh', '-c', runnerCommand(execPath, cli, revoked)]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>${program.map((a) => `<string>${xml(a)}</string>`).join('')}</array>${app ? `
  <key>AssociatedBundleIdentifiers</key><string>${BUNDLE_ID}</string>` : ''}
  <key>EnvironmentVariables</key>
  <dict><key>LANGUID_HOME</key><string>${xml(home)}</string><key>PATH</key><string>${xml(path)}</string></dict>
  <key>WorkingDirectory</key><string>${xml(cwd)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`
}
