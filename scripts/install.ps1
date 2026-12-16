# Installs the languid CLI on Windows, or updates it: irm https://languid.ai/install.ps1 | iex
#
# Uses this PC's Node 22.18+ and Git for Windows (for the bash your agents run commands in), or gets
# its own copies of both under ~\.languid when they're missing. The code
# goes in ~\.languid\app and a `languid` command in ~\.local\bin, which joins your PATH. Running it
# again updates both and restarts the Languid tray. Then, on a first install, it signs you in
# (LANGUID_NO_LOGIN=1 skips that).
#
# The service fills in @SERVICE@ and @TARBALL@ when it serves this file.
# Under `irm | iex` these land in the person's own PowerShell window: put them back at the end.
$LanguidSaved = @{ ErrorAction = $ErrorActionPreference; Progress = $ProgressPreference; Tls = [Net.ServicePointManager]::SecurityProtocol }
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Windows PowerShell 5.1 on an older .NET may not offer TLS 1.2, which nodejs.org and GitHub require.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
# Belt and braces for any .ps1 a tool brings along (npx.ps1 is why: r-jt6iaa). Only this PowerShell
# window; Group Policy can forbid it, and then the install goes on without it.
try { Set-ExecutionPolicy Bypass -Scope Process -Force -ErrorAction Stop } catch {}

function Fail($msg) { throw "languid install: $msg" }

# MARK: Problem reports. When a step fails, the service's ops log gets the step, the error and the
# Windows, PowerShell and Node versions (ai.languid.ops.report; LANGUID_NO_REPORTS=1 turns it off).
# The installer's output and a note go too only if the person says yes.
$script:LanguidStep = 'check'
$script:LanguidOutput = New-Object System.Collections.Generic.List[string]
function Say([string]$msg, [string]$color) {
  $script:LanguidOutput.Add($msg)
  if ($color) { Write-Host $msg -ForegroundColor $color } else { Write-Host $msg }
}
function Hide-Private([string]$s) {
  if (-not $s) { return $s }
  if ($HOME) { $s = $s.Replace($HOME, '~') }
  if ($env:USERNAME -and $env:USERNAME.Length -ge 3) { $s = $s -replace [regex]::Escape($env:USERNAME), '<user>' }
  $s
}
function Post-LanguidReport($body) {
  try {
    $json = $body | ConvertTo-Json -Compress
    $r = Invoke-RestMethod -Method Post -Uri "$Service/xrpc/ai.languid.ops.report" -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 10 -UseBasicParsing
    return $r.id
  } catch { return $null }
}
function Send-LanguidReport($err, [string]$step, [string]$level = 'error') {
  if ($env:LANGUID_NO_REPORTS) { return }
  $msg = if ($err -is [System.Management.Automation.ErrorRecord]) { $err.Exception.Message } else { "$err" }
  $nodeVersion = $(try { "$(& $(if ($script:NodeExe) { $script:NodeExe } else { 'node' }) --version 2>$null)" } catch { '' })
  $hasBash = [bool](Find-GitBash)
  $body = [ordered]@{
    step = $step; level = $level; message = (Hide-Private $msg)
    platform = "win32/$env:PROCESSOR_ARCHITECTURE"; os = [Environment]::OSVersion.VersionString
    shell = "PowerShell $($PSVersionTable.PSVersion)$(if ($hasBash) { ', Git Bash' } else { ', no Git Bash' })"
    node = $(if ($nodeVersion) { "node $nodeVersion" } else { 'no node' }); version = "client-$ReleaseVersion"
  }
  if ($err -is [System.Management.Automation.ErrorRecord]) {
    $body['name'] = $err.Exception.GetType().FullName
    $body['stack'] = Hide-Private "$($err.ScriptStackTrace)"
  }
  $id = Post-LanguidReport $body
  if ($id) { Write-Host "Languid got a report of this error ($id): the step that failed, the error, and your Windows, PowerShell and Node versions." }
  # A missing Node or tar is fixed by installing it; asking for the output wouldn't help.
  if ($step -eq 'check' -or $env:LANGUID_NO_PROMPT -or -not [Environment]::UserInteractive) { return }
  try {
    $yes = (Read-Host "Send the installer's output and a note too, to help fix it? [y/N]") -match '^\s*y(es)?\s*$'
    if (-not $yes) { return }
    $note = Read-Host 'What were you doing? (Enter to skip)'
  } catch { return }
  $details = @($script:LanguidOutput) + @('', ($err | Out-String))
  $more = [ordered]@{ step = $step; level = $level; message = $body.message; platform = $body.platform; os = $body.os; shell = $body.shell; node = $body.node; version = $body.version; log = (Hide-Private ($details -join "`n")) }
  if ($id) { $more['id'] = $id }
  if ($note) { $more['note'] = Hide-Private $note }
  $sent = Post-LanguidReport $more
  if ($sent) { Write-Host "Sent ($sent). Thanks." } else { Write-Host "Couldn't reach $Service to send it." -ForegroundColor Yellow }
}

$Service = if ($env:LANGUID_SERVER) { $env:LANGUID_SERVER } else { '@SERVICE@' }
$Tarball = if ($env:LANGUID_TARBALL) { $env:LANGUID_TARBALL } else { '@TARBALL@' }
$ReleaseVersion = if ($env:LANGUID_RELEASE_VERSION) { $env:LANGUID_RELEASE_VERSION } else { '@VERSION@' }
$ReleaseRevision = if ($env:LANGUID_RELEASE_REVISION) { $env:LANGUID_RELEASE_REVISION } else { '@REVISION@' }
$ReleaseSha256 = if ($env:LANGUID_RELEASE_SHA256) { $env:LANGUID_RELEASE_SHA256 } else { '@SHA256@' }
if ($ReleaseVersion -cnotmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$' -or $ReleaseRevision -cnotmatch '^[a-f0-9]{40}$' -or $ReleaseSha256 -cnotmatch '^[a-f0-9]{64}$') { Fail 'missing or invalid versioned release metadata' }
$App = if ($env:LANGUID_APP_DIR) { $env:LANGUID_APP_DIR } else { Join-Path $HOME '.languid\app' }
$Bin = if ($env:LANGUID_BIN_DIR) { $env:LANGUID_BIN_DIR } else { Join-Path $HOME '.local\bin' }

# MARK: Node and Git Bash. When this PC has no Node 22.18+ or no Git for Windows, the installer gets
# its own copies under ~\.languid (no admin, nothing system-wide): Node's official zip from
# nodejs.org and Git for Windows' PortableGit from its GitHub release, each checked against its
# published SHA-256. LANGUID_NO_TOOLS=1 skips this and fails as before.
$Tools = if ($env:LANGUID_HOME) { $env:LANGUID_HOME } else { Join-Path $HOME '.languid' }
$OwnNode = Join-Path $Tools 'node'
$OwnGit = Join-Path $Tools 'git'
$Arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }

function Test-NodeOk([string]$exe) {
  if (-not $exe -or -not (Test-Path $exe)) { return $false }
  & $exe -e "const [a, b] = process.versions.node.split('.').map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)" 2>$null
  return $LASTEXITCODE -eq 0
}
function Find-GitBash {
  @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe", (Join-Path $OwnGit 'bin\bash.exe')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
# The file's SHA-256 as lowercase hex. Get-FileHash lives in a script module that Windows PowerShell 5.1 can fail to
# load, as under Git Bash (client 1.34.0); then .NET hashes the file, then certutil. Nothing found throws.
function Get-Sha256([string]$path) {
  if (Get-Command Get-FileHash -ErrorAction SilentlyContinue) {
    try { return (Get-FileHash -Path $path -Algorithm SHA256).Hash.ToLowerInvariant() } catch {}
  }
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($path)
    try { return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() } finally { $stream.Dispose(); $sha.Dispose() }
  } catch {}
  $certutil = 'certutil.exe'
  if ($env:SystemRoot -and (Test-Path (Join-Path $env:SystemRoot 'System32\certutil.exe'))) { $certutil = Join-Path $env:SystemRoot 'System32\certutil.exe' }
  try {
    $hex = (& $certutil -hashfile $path SHA256) | ForEach-Object { ($_ -replace '\s', '').ToLowerInvariant() } | Where-Object { $_ -match '^[0-9a-f]{64}$' } | Select-Object -First 1
    if ($LASTEXITCODE -eq 0 -and $hex) { return $hex }
  } catch {}
  Fail "could not compute a SHA-256 checksum of $path (no Get-FileHash, .NET SHA256 or certutil)"
}
function Get-Verified([string]$url, [string]$out, [string]$sha256) {
  try { Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing } catch { Fail "could not download ${url}: $($_.Exception.Message)" }
  if ((Get-Sha256 $out) -cne $sha256.ToLowerInvariant()) { Remove-Item -Force $out -ErrorAction SilentlyContinue; Fail "checksum mismatch for $url" }
}
function Install-OwnNode {
  Say 'getting Node (this PC has no Node 22.18 or newer)...'
  $dist = 'https://nodejs.org/dist'
  try { $index = Invoke-RestMethod -Uri "$dist/index.json" -UseBasicParsing } catch { Fail "could not reach nodejs.org: $($_.Exception.Message)" }
  $release = $index | Where-Object { $_.lts -and ($_.files -contains "win-$Arch-zip") } | Select-Object -First 1
  if (-not $release) { Fail "found no Node LTS for Windows $Arch on nodejs.org" }
  $name = "node-$($release.version)-win-$Arch"
  $sums = (Invoke-WebRequest -Uri "$dist/$($release.version)/SHASUMS256.txt" -UseBasicParsing).Content
  $line = ($sums -split "`n") | Where-Object { $_ -match "\s$([regex]::Escape("$name.zip"))\s*$" } | Select-Object -First 1
  if (-not $line) { Fail "nodejs.org has no checksum for $name.zip" }
  $zip = Join-Path $Tools "$name.$PID.zip"
  $tmp = "$OwnNode.new.$PID"
  New-Item -ItemType Directory -Force -Path $Tools | Out-Null
  try {
    Get-Verified "$dist/$($release.version)/$name.zip" $zip ($line -split '\s+')[0]
    # Windows' own tar reads zips in seconds; Expand-Archive on PowerShell 5.1 takes minutes.
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    & tar -xf $zip -C $tmp 2>$null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path (Join-Path $tmp "$name\node.exe"))) { Expand-Archive -Path $zip -DestinationPath $tmp -Force }
    if (Test-Path $OwnNode) { Remove-Item -Recurse -Force $OwnNode }
    Move-Item (Join-Path $tmp $name) $OwnNode
  } finally {
    Remove-Item -Force $zip -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
  Say "installed Node $($release.version) in $OwnNode"
}
function Install-OwnGit {
  Say 'getting Git Bash for your agents'' commands (this PC has no Git for Windows)...'
  try { $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' -UseBasicParsing -Headers @{ 'User-Agent' = 'languid-installer' } } catch { Fail "could not reach GitHub for Git for Windows: $($_.Exception.Message)" }
  $suffix = if ($Arch -eq 'arm64') { 'arm64' } else { '64-bit' }
  $asset = $rel.assets | Where-Object { $_.name -match "^PortableGit-.+-$suffix\.7z\.exe$" } | Select-Object -First 1
  if (-not $asset) { Fail "found no PortableGit for Windows $Arch in Git for Windows $($rel.tag_name)" }
  $sha = if ($asset.digest -match '^sha256:([a-f0-9]{64})$') { $Matches[1] } elseif ($rel.body -match "$([regex]::Escape($asset.name))\s*\|\s*([a-fA-F0-9]{64})") { $Matches[1] } else { $null }
  if (-not $sha) { Fail "Git for Windows publishes no checksum for $($asset.name)" }
  $exe = Join-Path $Tools "$($asset.name).$PID"
  $tmp = "$OwnGit.new.$PID"
  New-Item -ItemType Directory -Force -Path $Tools | Out-Null
  try {
    Get-Verified $asset.browser_download_url "$exe.exe" $sha
    $p = Start-Process -FilePath "$exe.exe" -ArgumentList @("-o`"$tmp`"", '-y') -Wait -PassThru -WindowStyle Hidden
    if ($p.ExitCode -ne 0 -or -not (Test-Path (Join-Path $tmp 'bin\bash.exe'))) { Fail "could not unpack $($asset.name) (exit $($p.ExitCode))" }
    if (Test-Path $OwnGit) { Remove-Item -Recurse -Force $OwnGit }
    Move-Item $tmp $OwnGit
  } finally {
    Remove-Item -Force "$exe.exe" -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
  Say "installed Git Bash ($($rel.tag_name)) in $OwnGit"
}

# Appends a folder to the user's PATH in the registry as it's stored, so entries like
# %USERPROFILE%\AppData\Local\Microsoft\WindowsApps stay unexpanded (.NET's SetEnvironmentVariable
# would write them back expanded), then has .NET announce the change so new terminals see it.
function Add-UserPath([string]$dir) {
  $key = Get-Item 'HKCU:\Environment'
  $raw = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  if (-not (($raw -split ';') -contains $dir)) {
    $kind = if ($raw -and $key.GetValueKind('Path') -eq 'String') { 'String' } else { 'ExpandString' }
    Set-ItemProperty -Path 'HKCU:\Environment' -Name 'Path' -Type $kind -Value ($(if ($raw) { "$($raw.TrimEnd(';'));" } else { '' }) + $dir)
    [Environment]::SetEnvironmentVariable('LANGUID_PATH_CHANGED', '1', 'User')
    [Environment]::SetEnvironmentVariable('LANGUID_PATH_CHANGED', $null, 'User')
    Say "added $dir to your PATH"
  }
  if (-not (($env:Path -split ';') -contains $dir)) { $env:Path = "$env:Path;$dir" }
}

# MARK: The install, as a function so a failing step can be reported (and nothing leaks into the session).
# Starts the tray with no console window: through Languid.vbs (wscript.exe is windowless), or in an
# older copy without one, through powershell.exe hidden.
function Start-Tray([string]$dir) {
  $vbs = Join-Path $dir 'windows\Languid.vbs'
  if (Test-Path $vbs) { Start-Process -FilePath wscript.exe -ArgumentList @("`"$vbs`"") }
  else { Start-Process -WindowStyle Hidden -FilePath powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$dir\windows\Languid.ps1`"") }
}

function Install-Languid {
  if (-not (Get-Command tar -ErrorAction SilentlyContinue)) { Fail 'needs tar, which comes with Windows 10 and later' }
  # Node: this PC's own if it's new enough, else ours (kept from an earlier install, or fetched now).
  $script:NodeExe = $null
  $pathNode = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if (Test-NodeOk $pathNode) { $script:NodeExe = $pathNode }
  else {
    $own = Join-Path $OwnNode 'node.exe'
    if (-not (Test-NodeOk $own)) {
      if ($env:LANGUID_NO_TOOLS) { Fail 'needs Node 22.18 or newer: https://nodejs.org' }
      $script:LanguidStep = 'tools'
      Install-OwnNode
      if (-not (Test-NodeOk $own)) { Fail "the Node in $OwnNode doesn't run" }
    }
    $script:NodeExe = $own
    # Ours goes first in this session, so npx below is ours too.
    $env:Path = "$OwnNode;$env:Path"
  }
  if (-not (Find-GitBash)) {
    if ($env:LANGUID_NO_TOOLS) { Say 'Your agents run commands in bash, which comes with Git for Windows: https://git-scm.com/download/win' Yellow }
    else {
      $script:LanguidStep = 'tools'
      try { Install-OwnGit } catch {
        # Languid itself still installs; only your agents' commands need bash.
        Say "$($_.Exception.Message)" Yellow
        Send-LanguidReport $_ 'tools' 'warn'
        Say 'Your agents run commands in bash, which comes with Git for Windows: https://git-scm.com/download/win' Yellow
      }
    }
  }
  $script:LanguidStep = 'check'
  # npx.cmd, never a bare `npx`: PowerShell prefers npx.ps1, which a PC's default execution policy
  # (Restricted) refuses to run (problem report r-jt6iaa). The one beside our Node first.
  $script:Npx = Join-Path (Split-Path $script:NodeExe) 'npx.cmd'
  if (-not (Test-Path $script:Npx)) { $script:Npx = (Get-Command npx.cmd -ErrorAction SilentlyContinue | Select-Object -First 1).Source }
  if (-not $script:Npx) { Fail 'needs npx, which comes with Node: https://nodejs.org' }

  $script:LanguidStep = 'download'
  New-Item -ItemType Directory -Force -Path (Split-Path $App), $Bin | Out-Null
  $New = "$App.new.$PID"
  $Old = "$App.old.$PID"
  $Tgz = "$New.tgz"
  $Committed = $false
  $Swapped = $false
  $LockPath = "$App.install.lock"
  try { $Lock = [IO.File]::Open($LockPath, 'CreateNew', 'Write', 'None') } catch { Fail "another installer is running (lock: $LockPath)" }
  try {
    Say 'downloading languid...'
    try { Invoke-WebRequest -Uri $Tarball -OutFile $Tgz -UseBasicParsing } catch { Fail "could not download ${Tarball}: $($_.Exception.Message)" }
    if ((Get-Sha256 $Tgz) -cne $ReleaseSha256) { Fail 'release checksum mismatch; nothing changed' }
    $script:LanguidStep = 'unpack'
    New-Item -ItemType Directory -Force -Path $New | Out-Null
    & tar -xzf $Tgz -C $New --strip-components=1
    if ($LASTEXITCODE -ne 0) { Fail "could not unpack $Tarball" }
    if (-not (Test-Path (Join-Path $New 'src\cli.ts'))) { Fail "$Tarball doesn't look like languid" }

    $script:LanguidStep = 'dependencies'
    # The tray holds files in the old copy open; stop it before the swap, and start it again after.
    $tray = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object { $_.CommandLine -like "*$App\windows\Languid.ps1*" }
    $tray | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    # Its runners (node, running this copy's cli.ts) exit when the tray goes; don't wait on them.
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*$App\src\cli.ts*computer run*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    # Swap it in before installing: pnpm writes absolute paths into node_modules\.bin.
    $first = -not (Test-Path $App)
    if (-not $first) {
      # Windows won't rename a folder while a file in it is open: give exiting processes a moment.
      for ($try = 1; ; $try++) {
        try { Move-Item $App $Old -ErrorAction Stop; break } catch {
          if ($try -ge 10) { Fail "couldn't replace $App because a program still has files in it open. Close any open languid chats and try again" }
          Start-Sleep -Milliseconds 500
        }
      }
      $Swapped = $true
    }
    Move-Item $New $App
    $Swapped = $true
    Say 'installing its dependencies...'
    Push-Location $App
    try {
      $pnpm = (& $script:NodeExe -p "require('./package.json').packageManager.split('@')[1]")
      if ($LASTEXITCODE -ne 0) { Fail 'could not read the pinned package manager' }
      $env:NPM_CONFIG_UPDATE_NOTIFIER = 'false'
      # Its output goes in the installer's output, for a problem report; npx's warnings on stderr mustn't stop the script.
      $ErrorActionPreference = 'Continue'
      try {
        $out = & $script:Npx --yes "pnpm@$pnpm" install --frozen-lockfile --ignore-scripts --reporter=silent 2>&1
        $ok = $LASTEXITCODE -eq 0
      } finally { $ErrorActionPreference = 'Stop' }
      foreach ($line in @($out)) { if ("$line") { Say "$line" } }
    } finally { Pop-Location }
    if (-not $ok) {
      Fail 'installing dependencies failed; restoring the previous installation'
    }
    $script:LanguidStep = 'wrapper'
    @{ version=$ReleaseVersion; revision=$ReleaseRevision; sha256=$ReleaseSha256; service=$Service; binDir=[IO.Path]::GetFullPath($Bin) } | ConvertTo-Json | Set-Content -Path (Join-Path $App 'client-install.json') -Encoding UTF8
    $Wrapper = Join-Path $Bin ".languid.new.$PID.cmd"
    # Our own Node isn't on PATH ahead of an older one, so the wrapper names it.
    # cmd expands %NAME% even inside quotes, so a % in a path is doubled.
    # Paths under your user folder are written as %USERPROFILE%, which cmd expands itself: the file is
    # ASCII, and a user folder with a name like Jose with an accent would otherwise come out as '?'.
    function ConvertTo-CmdPath([string]$p) {
      $p = $p -replace '%', '%%'
      $h = $env:USERPROFILE -replace '%', '%%'
      if ($p.StartsWith("$h\", [StringComparison]::OrdinalIgnoreCase)) { $p = '%USERPROFILE%' + $p.Substring($h.Length) }
      return $p
    }
    $nodeCmd = if ($script:NodeExe -like "$OwnNode\*") { "`"$(ConvertTo-CmdPath $script:NodeExe)`"" } else { 'node' }
    $cliPath = ConvertTo-CmdPath "$App\src\cli.ts"
    Set-Content -Path $Wrapper -Encoding ASCII -Value "@echo off`r`n$nodeCmd `"$cliPath`" %*"
    Move-Item -Force $Wrapper (Join-Path $Bin 'languid.cmd')
    Copy-Item -Force (Join-Path $Bin 'languid.cmd') (Join-Path $Bin 'marshell.cmd')
    # languid-acp: `languid acp` for apps that start an agent with no arguments.
    Set-Content -Path (Join-Path $Bin 'languid-acp.cmd') -Encoding ASCII -Value "@echo off`r`n$nodeCmd `"$cliPath`" acp %*"
    $Committed = $true
    if (Test-Path $Old) { Remove-Item -Recurse -Force $Old -ErrorAction SilentlyContinue }
  } finally {
    if ($Swapped -and -not $Committed) {
      Remove-Item -Recurse -Force $App -ErrorAction SilentlyContinue
      if (Test-Path $Old) { Move-Item $Old $App }
      if ($tray) { Start-Tray $App }
    }
    $Lock.Dispose()
    Remove-Item -Force $LockPath -ErrorAction SilentlyContinue
    Remove-Item -Force $Tgz -ErrorAction SilentlyContinue
    if (Test-Path $New) { Remove-Item -Recurse -Force $New -ErrorAction SilentlyContinue }
  }

  $script:LanguidStep = 'path'
  Say "installed languid ${ReleaseVersion}: $Bin\languid.cmd (and $Bin\marshell.cmd, $Bin\languid-acp.cmd)"

  # A computer set up from this install keeps running the old code until the tray restarts it.
  if ($tray) {
    Start-Tray $App
    Say 'restarted the Languid tray'
  }

  # Put ~\.local\bin on the user's PATH, once; and our own Node too (last, so it never shadows
  # another), so node and npx work in new terminals and for MCP servers your agents start with npx.
  Add-UserPath $Bin
  if ($script:NodeExe -like "$OwnNode\*") { Add-UserPath $OwnNode }

  if (-not $first) {
    Write-Host 'updated'
  } elseif (-not $env:LANGUID_NO_LOGIN -and [Environment]::UserInteractive) {
    Write-Host ''
    $script:LanguidStep = 'login'
    & "$Bin\languid.cmd" login --url $Service
    $code = $LASTEXITCODE
    if ($code -eq 0) { Write-Host ''; Write-Host 'run: languid' } else {
      Write-Host ''
      Send-LanguidReport "languid login exited with code $code" 'login' 'warn'
      Write-Host 'sign in with: languid login'
    }
  } else {
    Write-Host ''
    Write-Host 'sign in with: languid login'
  }
}

try {
  Install-Languid
} catch {
  $m = $_.Exception.Message
  Write-Host $(if ($m -like 'languid install:*') { $m } else { "languid install: $m" }) -ForegroundColor Red
  Send-LanguidReport $_ $script:LanguidStep
  if (-not [Environment]::UserInteractive) { throw }
} finally {
  $ErrorActionPreference = $LanguidSaved.ErrorAction
  $ProgressPreference = $LanguidSaved.Progress
  try { [Net.ServicePointManager]::SecurityProtocol = $LanguidSaved.Tls } catch {}
}
