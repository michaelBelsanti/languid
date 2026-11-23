# Computers and desktop apps

- **Mac**: Languid.app (menu-bar app, `mac/`).
- **Linux**: `languid computer tray` (`src/tray.ts`, StatusNotifierItem via the in-repo D-Bus client `src/dbus.ts`). systemd user units run the runners; the tray only starts/stops units and reads logs. Live v190.
- **Windows**: `scripts/install.ps1` (served at /install.ps1) and the `windows/Languid.ps1` tray. Live but **never run on real Windows** and never parsed by pwsh. Most likely to break: the "Connect this computer?" prompt under `irm | iex` (setup skips without a TTY), the tray, Git Bash command runs, and the PowerShell MCP snippet. Tester guide: docs/site/windows.md; update it when testers report.
- **Consent**: connecting a computer shows "What your agents run is saved" (`src/computer-risk.ts`, one source for web, CLI and docs). CLI setup asks [y/N]; without a TTY, `computer join`/setup refuse unless `--yes`.
- **Cua** (2026-11-21 research, **not decided**): the recommended path is running `cua-driver` (MIT) through the runner on connected computers, with actions going through approvals. Avoid Cua's FSL-licensed desktop images for anything hosted (commercial licence required) and its relay-based Modal mode.
- **socialweb.computer** (atproto VM market): could be a second `SandboxProvider` beside Modal. Not built; waiting on Cameron.
