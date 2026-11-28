# Languid's tray app on Windows: the snail in the notification area, with Languid.app's menu.
#
# It runs this computer's runners as its children, one per languid home, each from a config file in
# %APPDATA%\Languid\runners (written by `languid computer setup`; RunnerConfig in src/mac-app.ts).
# A runner's stdin is a pipe from here, so it exits when the tray does (LANGUID_APP). Setup starts
# it, and the HKCU Run key starts it at login, both through Languid.vbs so no console window opens.
# One tray runs per login: a second one exits.
#
# Windows PowerShell 5.1 and WinForms, which come with Windows: nothing to build or install.
$ErrorActionPreference = 'Stop'

# The tray's own log, next to the runners': what it started and anything that stopped it. Setup
# sends its end along when a runner doesn't connect (src/main.ts waitForRunner).
$LogDir = Join-Path $(if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }) 'Languid\Logs'
$TrayLog = Join-Path $LogDir 'tray.log'
function Write-TrayLog([string]$line) {
  try {
    New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
    Add-Content -Path $TrayLog -Value "$((Get-Date).ToString('s')) $line" -Encoding UTF8
  } catch {}
}
Write-TrayLog "tray $PID starting (PowerShell $($PSVersionTable.PSVersion))"
trap { Write-TrayLog "stopped: $_ $($_.ScriptStackTrace -replace '\r?\n', ' | ')"; break }

Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$Root = Join-Path $env:APPDATA 'Languid'
$RunnersDir = Join-Path $Root 'runners'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$ExitRevoked = 3
$TrayScript = $PSCommandPath
# What the Run key starts at login: Languid.vbs, which starts this script with no console window.
$LoginCommand = "wscript.exe `"$(Join-Path $PSScriptRoot 'Languid.vbs')`""

$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\ai.languid.Tray', [ref]$created)
if (-not $created) { Write-TrayLog "tray $PID exiting: another tray is running"; exit 0 }

# MARK: Error reports: crashes go to the ops log through the CLI (src/computer-report.ts).
# Sends the message, the exception's type and the script frames; never runner output.
function Report-Error($err, [string]$level = 'error', $cfg = $null, [string]$source = 'tray') {
  try {
    if (-not $cfg) { $cfg = Get-ChildItem $RunnersDir -Filter *.json -ErrorAction SilentlyContinue | Select-Object -First 1 | Get-Content -Raw -Encoding UTF8 | ConvertFrom-Json }
    if ($cfg) {
      $msg = "$err"
      if ($msg.Length -gt 900) { $msg = $msg.Substring(0, 900) }
      $env:LANGUID_REPORT_MESSAGE = $msg
      $env:LANGUID_REPORT_LEVEL = $level
      $env:LANGUID_REPORT_NAME = if ($err -is [System.Management.Automation.ErrorRecord]) { $err.Exception.GetType().FullName } else { '' }
      $env:LANGUID_REPORT_STACK = if ($err -is [System.Management.Automation.ErrorRecord]) { "$($err.ScriptStackTrace)" } else { '' }
      $env:LANGUID_HOME = $cfg.home
      Start-Process -WindowStyle Hidden -FilePath $cfg.node -ArgumentList @("`"$($cfg.cli)`"", 'computer', 'report', $source) -Wait
    }
  } catch {}
}

# MARK: The icon: SNAIL's path data, drawn light with a dark edge so it reads on any taskbar.
function New-SnailPath([string[]]$data) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  foreach ($d in $data) {
    $tokens = ($d -replace ',', ' ' -replace '([MLHQC])', ' $1 ').Trim() -split '\s+'
    $i = 0; $cmd = ''; $x = 0.0; $y = 0.0; $started = $false
    while ($i -lt $tokens.Count) {
      $t = $tokens[$i]
      if ($t -match '^[A-Z]$') { $cmd = $t; $i++; continue }
      switch ($cmd) {
        'M' { $x = [double]$tokens[$i]; $y = [double]$tokens[$i + 1]; $i += 2; $p.StartFigure(); $cmd = 'L' }
        'L' { $nx = [double]$tokens[$i]; $ny = [double]$tokens[$i + 1]; $i += 2; $p.AddLine([single]$x, [single]$y, [single]$nx, [single]$ny); $x = $nx; $y = $ny }
        'H' { $nx = [double]$tokens[$i]; $i += 1; $p.AddLine([single]$x, [single]$y, [single]$nx, [single]$y); $x = $nx }
        'Q' {
          $cx = [double]$tokens[$i]; $cy = [double]$tokens[$i + 1]; $ex = [double]$tokens[$i + 2]; $ey = [double]$tokens[$i + 3]; $i += 4
          $p.AddBezier([single]$x, [single]$y, [single]($x + 2 / 3 * ($cx - $x)), [single]($y + 2 / 3 * ($cy - $y)), [single]($ex + 2 / 3 * ($cx - $ex)), [single]($ey + 2 / 3 * ($cy - $ey)), [single]$ex, [single]$ey)
          $x = $ex; $y = $ey
        }
        'C' {
          $v = $tokens[$i..($i + 5)] | ForEach-Object { [single]$_ }; $i += 6
          $p.AddBezier([single]$x, [single]$y, $v[0], $v[1], $v[2], $v[3], $v[4], $v[5]); $x = [double]$v[4]; $y = [double]$v[5]
        }
        default { $i++ }
      }
    }
  }
  return $p
}

function New-SnailIcon($path, [int]$size, [bool]$dim) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  # Fit the ink box (SNAIL_INK_VIEWBOX in src/web.ts: 6.5 18.5 53.5 38.5) into the square.
  $pad = $size / 16
  $scale = ($size - 2 * $pad) / 53.5
  $g.TranslateTransform([single]($pad - 6.5 * $scale), [single](($size - 38.5 * $scale) / 2 - 18.5 * $scale))
  $g.ScaleTransform([single]$scale, [single]$scale)
  $alpha = if ($dim) { 115 } else { 255 }
  $edge = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb([int]($alpha * 0.6), 0, 0, 0), [single](5.5 + 2 * [Math]::Max(1, $size / 22) / $scale))
  $ink = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb($alpha, 255, 255, 255), [single]5.5)
  foreach ($pen in $edge, $ink) { $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round' }
  $g.DrawPath($edge, $path)
  $g.DrawPath($ink, $path)
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}

$snailFile = Join-Path $Root 'snail.json'
$snail = if (Test-Path $snailFile) { Get-Content -Raw -Encoding UTF8 $snailFile | ConvertFrom-Json } else { @() }
$snailPath = New-SnailPath ([string[]]$snail)
$iconSize = [System.Windows.Forms.SystemInformation]::SmallIconSize.Width
$brightIcon = New-SnailIcon $snailPath $iconSize $false
$dimIcon = New-SnailIcon $snailPath $iconSize $true

# MARK: Runners

# Process events fire on threadpool threads, where PowerShell script blocks can't run: a little C#
# (compiled by Add-Type, which comes with Windows) moves each line onto a queue the UI timer drains.
Add-Type -TypeDefinition @'
using System.Collections.Concurrent;
using System.Diagnostics;
public static class LanguidPump {
  public static void Attach(Process p, string label, ConcurrentQueue<object[]> q) {
    DataReceivedEventHandler line = (s, e) => { if (e.Data != null) q.Enqueue(new object[] { label, "line", e.Data }); };
    p.OutputDataReceived += line;
    p.ErrorDataReceived += line;
    p.EnableRaisingEvents = true;
    p.Exited += (s, e) => q.Enqueue(new object[] { label, "exit", ((Process)s).ExitCode });
  }
}
'@
$queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[object[]]'
$runners = [ordered]@{}

function Get-Account([string]$dir) {
  $handle = Split-Path $dir -Leaf; $service = $null
  try {
    $state = Get-Content -Raw -Encoding UTF8 (Join-Path $dir 'state.json') | ConvertFrom-Json
    $accounts = @($state.accounts | Where-Object { $_.runner })
    $handles = @($accounts | ForEach-Object { $_.handle } | Where-Object { $_ })
    if ($handles.Count) { $handle = $handles -join ', ' } elseif ($state.login.handle) { $handle = $state.login.handle }
    if ($accounts.Count -and $accounts[0].url) { $service = $accounts[0].url } elseif ($state.computer.serviceUrl) { $service = $state.computer.serviceUrl }
  } catch {}
  # Open Languid hands it to Start-Process: a web address only, never a program or file.
  if ($service -and -not ("$service" -match '^https?://[^\s"]+$')) { $service = $null }
  return @{ handle = $handle; service = $service }
}

function Start-Runner($r) {
  if ($r.process -or $r.paused) { return }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $r.config.node
  $psi.Arguments = "`"$($r.config.cli)`" computer run"
  $psi.WorkingDirectory = $HOME
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables['LANGUID_HOME'] = $r.config.home
  $psi.EnvironmentVariables['LANGUID_APP'] = '1'
  if ($r.config.path) { $psi.EnvironmentVariables['PATH'] = $r.config.path }
  $p = New-Object System.Diagnostics.Process
  $p.StartInfo = $psi
  [LanguidPump]::Attach($p, $r.config.label, $queue)
  try {
    [void]$p.Start()
    $p.BeginOutputReadLine()
    $p.BeginErrorReadLine()
    $r.process = $p
    $r.status = 'starting'
    Write-TrayLog "started runner $($r.config.label) (pid $($p.Id))"
  } catch {
    $r.status = "Stopped: can't start node at $($r.config.node)"
    Write-TrayLog "couldn't start runner $($r.config.label) with $($r.config.node): $($_.Exception.Message)"
    Report-Error $_ 'error' $r.config
  }
}

function Stop-Runner($r) {
  $p = $r.process
  if (-not $p) { return }
  $r.stopping = $true
  try { $p.StandardInput.Close() } catch {}
  if (-not $p.WaitForExit(3000)) { & taskkill /PID $p.Id /T /F 2>$null | Out-Null }
  $r.process = $null
}

function Sync-Runners {
  $files = @(Get-ChildItem $RunnersDir -Filter *.json -ErrorAction SilentlyContinue)
  foreach ($f in $files) {
    try { $config = Get-Content -Raw -Encoding UTF8 $f.FullName | ConvertFrom-Json } catch { Write-TrayLog "skipped $($f.Name): $($_.Exception.Message)"; continue }
    if (-not $runners.Contains($config.label)) {
      $runners[$config.label] = @{ config = $config; process = $null; paused = $false; stopping = $false; status = 'starting'; lastCall = $null; account = (Get-Account $config.home) }
      Start-Runner $runners[$config.label]
    }
  }
}

function Write-Log($r, [string]$line) {
  try { Add-Content -Path $r.config.log -Value $line -Encoding UTF8 } catch {}
  $plain = $line -replace "$([char]27)\[[0-9;]*m", ''
  if ($plain.Contains(' polling ')) { $r.status = 'starting' }
  elseif ($plain.Contains('connected to ')) { $r.status = 'connected' }
  elseif ($plain.Contains('lost the service') -or $plain.Contains('poll failed')) { $r.status = 'reconnecting' }
  else {
    $i = $plain.IndexOf([string][char]0x2192 + ' ')
    if ($i -ge 0) { $r.lastCall = @{ tool = ($plain.Substring($i + 2) -split ' ')[0]; at = Get-Date }; $r.status = 'connected' }
  }
}

function On-Exit($r, $code) {
  $r.process = $null
  if ($r.stopping) { $r.stopping = $false; return }
  Write-TrayLog "runner $($r.config.label) exited with code $code"
  if ($code -eq $ExitRevoked) { $r.status = 'signedOut'; return }
  # A runner that dies before its own handler runs (a broken install, a missing module) says
  # nothing itself; report the first exit per run of the tray, not every 5-second restart.
  if ($code -ne 0 -and -not $r.reported) { $r.reported = $true; Report-Error "the runner exited with code $code" 'warn' $r.config 'runner' }
  $r.status = 'reconnecting'
  $r.restartAt = (Get-Date).AddSeconds(5)
}

# MARK: The menu (refresh() in mac/Languid.swift)

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Text = 'Languid'
$tray.Icon = $brightIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$tray.ContextMenuStrip = $menu

function Get-StatusLine($r) {
  $hostName = 'Languid'
  try { if ($r.account.service) { $hostName = ([Uri]$r.account.service).Host } } catch {}
  switch ($r.status) {
    'starting' { return 'Starting...' }
    'connected' { return "Connected to $hostName" }
    'reconnecting' { return "Reconnecting to $hostName..." }
    'paused' { return 'Paused' }
    'signedOut' { return 'Signed out. Run: languid computer setup' }
    default { return $r.status }
  }
}

function Get-Ago($at) {
  $s = ((Get-Date) - $at).TotalSeconds
  if ($s -lt 60) { return 'just now' }
  $m = [Math]::Round($s / 60); if ($m -lt 60) { return "$m min ago" }
  $h = [Math]::Round($m / 60); if ($h -lt 24) { return "$h hr ago" }
  return "$([Math]::Round($h / 24)) d ago"
}

function Test-StartsAtLogin { return [bool](Get-ItemProperty -Path $RunKey -Name 'Languid' -ErrorAction SilentlyContinue) }

# Older setups wrote a Run key that starts powershell.exe straight away, which leaves a console
# window open at login; closing it quits the tray. Point it at Languid.vbs instead.
try {
  $old = (Get-ItemProperty -Path $RunKey -Name 'Languid' -ErrorAction SilentlyContinue).Languid
  if ($old -and $old -ne $LoginCommand) { Set-ItemProperty -Path $RunKey -Name 'Languid' -Value $LoginCommand; Write-TrayLog 'login item now starts Languid.vbs' }
} catch {}

function Disabled($text) { $i = New-Object System.Windows.Forms.ToolStripMenuItem($text); $i.Enabled = $false; return $i }

function Update-Menu {
  $menu.Items.Clear()
  if ($runners.Count -eq 0) { [void]$menu.Items.Add((Disabled 'No runners. Run: languid computer setup')) }
  foreach ($r in $runners.Values) {
    $header = New-Object System.Windows.Forms.ToolStripMenuItem($r.account.handle)
    $header.Font = New-Object System.Drawing.Font($header.Font, [System.Drawing.FontStyle]::Bold)
    $running = $r.status -in 'starting', 'connected', 'reconnecting'
    $rr = $r
    if ($r.status -ne 'signedOut') {
      $toggle = New-Object System.Windows.Forms.ToolStripMenuItem($(if ($running) { 'Pause' } else { 'Resume' }))
      $toggle.add_Click({ if ($rr.paused -or -not $rr.process) { $rr.paused = $false; Start-Runner $rr } else { $rr.paused = $true; Stop-Runner $rr; $rr.status = 'paused' }; Update-Menu }.GetNewClosure())
      [void]$header.DropDownItems.Add($toggle)
    }
    if ($r.account.service) {
      $open = New-Object System.Windows.Forms.ToolStripMenuItem('Open Languid')
      $open.add_Click({ Start-Process $rr.account.service }.GetNewClosure())
      [void]$header.DropDownItems.Add($open)
    }
    $log = New-Object System.Windows.Forms.ToolStripMenuItem('Show Log')
    $log.add_Click({ Start-Process notepad.exe -ArgumentList "`"$($rr.config.log)`"" }.GetNewClosure())
    [void]$header.DropDownItems.Add($log)
    [void]$menu.Items.Add($header)
    [void]$menu.Items.Add((Disabled ('   ' + (Get-StatusLine $r))))
    if ($r.lastCall) { [void]$menu.Items.Add((Disabled "   Last tool call: $($r.lastCall.tool), $(Get-Ago $r.lastCall.at)")) }
    [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
  }
  $login = New-Object System.Windows.Forms.ToolStripMenuItem('Start at Login')
  $login.Checked = Test-StartsAtLogin
  $login.add_Click({
    if (Test-StartsAtLogin) { Remove-ItemProperty -Path $RunKey -Name 'Languid' }
    else {
      Set-ItemProperty -Path $RunKey -Name 'Languid' -Value $LoginCommand
    }
    Update-Menu
  })
  [void]$menu.Items.Add($login)
  $quit = New-Object System.Windows.Forms.ToolStripMenuItem('Quit Languid')
  $quit.add_Click({ [System.Windows.Forms.Application]::Exit() })
  [void]$menu.Items.Add($quit)
  $anyRunning = @($runners.Values | Where-Object { $_.status -in 'starting', 'connected', 'reconnecting' }).Count -gt 0
  $tray.Icon = if ($anyRunning) { $brightIcon } else { $dimIcon }
}

$menu.add_Opening({ Update-Menu })
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { $m = [System.Windows.Forms.NotifyIcon].GetMethod('ShowContextMenu', [System.Reflection.BindingFlags]'Instance,NonPublic'); $m.Invoke($tray, $null) } })

# The output events arrive on other threads; this timer hands them to the UI thread.
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 500
$ticks = 0
$timer.add_Tick({
  try {
    $item = $null
    $changed = $false
    while ($queue.TryDequeue([ref]$item)) {
      $r = $runners[$item[0]]
      if (-not $r) { continue }
      if ($item[1] -eq 'line') { Write-Log $r $item[2] } else { On-Exit $r $item[2] }
      $changed = $true
    }
    foreach ($r in @($runners.Values)) {
      if ($r.restartAt -and (Get-Date) -ge $r.restartAt) { $r.restartAt = $null; Start-Runner $r; $changed = $true }
    }
    # New runners from setup: look every 5 seconds.
    if ((++$script:ticks % 10) -eq 0) { $before = $runners.Count; Sync-Runners; if ($runners.Count -ne $before) { $changed = $true } }
    if ($changed) { Update-Menu }
  } catch { Report-Error $_ }
})

try {
  New-Item -ItemType Directory -Force -Path $RunnersDir | Out-Null
  Sync-Runners
  Write-TrayLog "tray $PID running with $($runners.Count) runner(s)"
  Update-Menu
  $tray.Visible = $true
  $timer.Start()
  [System.Windows.Forms.Application]::Run()
} catch {
  Write-TrayLog "stopped: $_ $($_.ScriptStackTrace -replace '\r?\n', ' | ')"
  Report-Error $_
  throw
} finally {
  $timer.Stop()
  foreach ($r in @($runners.Values)) { Stop-Runner $r }
  $tray.Visible = $false
  $tray.Dispose()
  $mutex.ReleaseMutex()
}
