# Installs the languid CLI on Windows, or updates it: irm https://languid.ai/install.ps1 | iex
#
# Needs Node 22.18 or newer, and Git for Windows for the bash your agents run commands in. The code
# goes in ~\.languid\app and a `languid` command in ~\.local\bin, which joins your PATH. Running it
# again updates both and restarts the Languid tray. Then, on a first install, it signs you in
# (LANGUID_NO_LOGIN=1 skips that).
#
# The service fills in @SERVICE@ and @TARBALL@ when it serves this file.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Fail($msg) { Write-Host "languid install: $msg" -ForegroundColor Red; throw "languid install: $msg" }

$Service = if ($env:LANGUID_SERVER) { $env:LANGUID_SERVER } else { '@SERVICE@' }
$Tarball = if ($env:LANGUID_TARBALL) { $env:LANGUID_TARBALL } else { '@TARBALL@' }
$ReleaseVersion = if ($env:LANGUID_RELEASE_VERSION) { $env:LANGUID_RELEASE_VERSION } else { '@VERSION@' }
$ReleaseRevision = if ($env:LANGUID_RELEASE_REVISION) { $env:LANGUID_RELEASE_REVISION } else { '@REVISION@' }
$ReleaseSha256 = if ($env:LANGUID_RELEASE_SHA256) { $env:LANGUID_RELEASE_SHA256 } else { '@SHA256@' }
if ($ReleaseVersion -cnotmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$' -or $ReleaseRevision -cnotmatch '^[a-f0-9]{40}$' -or $ReleaseSha256 -cnotmatch '^[a-f0-9]{64}$') { Fail 'missing or invalid versioned release metadata' }
$App = if ($env:LANGUID_APP_DIR) { $env:LANGUID_APP_DIR } else { Join-Path $HOME '.languid\app' }
$Bin = if ($env:LANGUID_BIN_DIR) { $env:LANGUID_BIN_DIR } else { Join-Path $HOME '.local\bin' }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'needs Node 22.18 or newer: https://nodejs.org' }
if (-not (Get-Command npx -ErrorAction SilentlyContinue)) { Fail 'needs npx, which comes with Node: https://nodejs.org' }
if (-not (Get-Command tar -ErrorAction SilentlyContinue)) { Fail 'needs tar, which comes with Windows 10 and later' }
& node -e "const [a, b] = process.versions.node.split('.').map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)"
if ($LASTEXITCODE -ne 0) { Fail "needs Node 22.18 or newer (this is $(node --version)): https://nodejs.org" }
$gitBash = @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $gitBash) { Write-Host 'Your agents run commands in bash, which comes with Git for Windows: https://git-scm.com/download/win' -ForegroundColor Yellow }

New-Item -ItemType Directory -Force -Path (Split-Path $App), $Bin | Out-Null
$New = "$App.new.$PID"
$Old = "$App.old.$PID"
$Tgz = "$New.tgz"
$Committed = $false
$Swapped = $false
$LockPath = "$App.install.lock"
try { $Lock = [IO.File]::Open($LockPath, 'CreateNew', 'Write', 'None') } catch { Fail "another installer is running (lock: $LockPath)" }
try {
  Write-Host 'downloading languid…'
  try { Invoke-WebRequest -Uri $Tarball -OutFile $Tgz -UseBasicParsing } catch { Fail "could not download $Tarball" }
  if ((Get-FileHash -Path $Tgz -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ReleaseSha256) { Fail 'release checksum mismatch; nothing changed' }
  New-Item -ItemType Directory -Force -Path $New | Out-Null
  & tar -xzf $Tgz -C $New --strip-components=1
  if ($LASTEXITCODE -ne 0) { Fail "could not unpack $Tarball" }
  if (-not (Test-Path (Join-Path $New 'src\cli.ts'))) { Fail "$Tarball doesn't look like languid" }

  # The tray holds files in the old copy open; stop it before the swap, and start it again after.
  $tray = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" | Where-Object { $_.CommandLine -like "*$App\windows\Languid.ps1*" }
  $tray | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  # Swap it in before installing: pnpm writes absolute paths into node_modules\.bin.
  $first = -not (Test-Path $App)
  if (-not $first) { Move-Item $App $Old; $Swapped = $true }
  Move-Item $New $App
  $Swapped = $true
  Write-Host 'installing its dependencies…'
  Push-Location $App
  try {
    $pnpm = (& node -p "require('./package.json').packageManager.split('@')[1]")
    if ($LASTEXITCODE -ne 0) { Fail 'could not read the pinned package manager' }
    $env:NPM_CONFIG_UPDATE_NOTIFIER = 'false'
    & npx --yes "pnpm@$pnpm" install --frozen-lockfile --reporter=silent
    $ok = $LASTEXITCODE -eq 0
  } finally { Pop-Location }
  if (-not $ok) {
    Fail 'installing dependencies failed; restoring the previous installation'
  }
  @{ version=$ReleaseVersion; revision=$ReleaseRevision; sha256=$ReleaseSha256; service=$Service; binDir=[IO.Path]::GetFullPath($Bin) } | ConvertTo-Json | Set-Content -Path (Join-Path $App 'client-install.json') -Encoding UTF8
  $Wrapper = Join-Path $Bin ".languid.new.$PID.cmd"
  Set-Content -Path $Wrapper -Encoding ASCII -Value "@echo off`r`nnode `"$App\src\cli.ts`" %*"
  Move-Item -Force $Wrapper (Join-Path $Bin 'languid.cmd')
  Copy-Item -Force (Join-Path $Bin 'languid.cmd') (Join-Path $Bin 'marshell.cmd')
  $Committed = $true
  if (Test-Path $Old) { Remove-Item -Recurse -Force $Old -ErrorAction SilentlyContinue }
} finally {
  if ($Swapped -and -not $Committed) {
    Remove-Item -Recurse -Force $App -ErrorAction SilentlyContinue
    if (Test-Path $Old) { Move-Item $Old $App }
    if ($tray) { Start-Process -WindowStyle Hidden -FilePath powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$App\windows\Languid.ps1`"") }
  }
  $Lock.Dispose()
  Remove-Item -Force $LockPath -ErrorAction SilentlyContinue
  Remove-Item -Force $Tgz -ErrorAction SilentlyContinue
  if (Test-Path $New) { Remove-Item -Recurse -Force $New -ErrorAction SilentlyContinue }
}

Write-Host "installed languid ${ReleaseVersion}: $Bin\languid.cmd (and $Bin\marshell.cmd)"

# A computer set up from this install keeps running the old code until the tray restarts it.
if ($tray) {
  Start-Process -WindowStyle Hidden -FilePath powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$App\windows\Languid.ps1`"")
  Write-Host 'restarted the Languid tray'
}

# Put ~\.local\bin on the user's PATH, once.
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($userPath -split ';') -contains $Bin)) {
  [Environment]::SetEnvironmentVariable('Path', ($(if ($userPath) { "$userPath;" } else { '' }) + $Bin), 'User')
  Write-Host "added $Bin to your PATH"
}
if (-not (($env:Path -split ';') -contains $Bin)) { $env:Path = "$env:Path;$Bin" }

if (-not $first) {
  Write-Host 'updated'
} elseif (-not $env:LANGUID_NO_LOGIN -and [Environment]::UserInteractive) {
  Write-Host ''
  & "$Bin\languid.cmd" login --url $Service
  if ($LASTEXITCODE -eq 0) { Write-Host ''; Write-Host 'run: languid' } else { Write-Host ''; Write-Host 'sign in with: languid login' }
} else {
  Write-Host ''
  Write-Host 'sign in with: languid login'
}
