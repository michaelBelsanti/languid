// launchd restarts failed runners, but a revoked token must stay stopped.
export const RUNNER_LABEL = 'ai.languid.runner'

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
const shell = (s: string) => `'${s.replaceAll("'", "'\\''")}'`

export function runnerCommand(execPath: string, cli: string, revoked: number): string {
  return `${[execPath, cli, 'computer', 'run'].map(shell).join(' ')}; status=$?; if [ "$status" -eq ${revoked} ]; then exit 0; fi; exit "$status"`
}

export function runnerPlist(options: { execPath: string; cli: string; home: string; cwd: string; path: string; log: string; revoked: number }): string {
  const { execPath, cli, home, cwd, path, log, revoked } = options
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${RUNNER_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/sh</string><string>-c</string><string>${xml(runnerCommand(execPath, cli, revoked))}</string></array>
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
