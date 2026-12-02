[CmdletBinding()]
param(
  [string] $OpenCodeExe = $env:KOSMOX_OPENCODE,
  [string] $SkillCache,
  [string] $RustBin,
  [string] $CargoCache
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$toolchain = 'E:/kx-work/toolchains/rust-1.100.0-x86_64-pc-windows-msvc-20261112'
if (!$RustBin -and !(Get-Command cargo.exe -ErrorAction SilentlyContinue) -and (Test-Path "$toolchain/prefix/bin/cargo.exe")) {
  $RustBin = "$toolchain/prefix/bin"
}
if ($RustBin) { $env:Path = "$RustBin;$env:Path" }
if (!$CargoCache -and (Test-Path "$toolchain/cargo-home/registry")) { $CargoCache = "$toolchain/cargo-home" }
if ($CargoCache) { $env:CARGO_HOME = $CargoCache }
if (!(Get-Command link.exe -ErrorAction SilentlyContinue)) {
  $finder = "${env:ProgramFiles(x86)}/Microsoft Visual Studio/Installer/vswhere.exe"
  $vs = & $finder -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  if (!$vs) { throw 'Install Visual Studio C++ Build Tools or open its x64 developer shell.' }
  & (Join-Path $vs 'Common7/Tools/Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation
}
if (!$OpenCodeExe) {
  $local = (Get-Command opencode.exe -ErrorAction SilentlyContinue).Source
  $preview = Join-Path $root '../../Shenyan-OpenScience-preview/target/debug/opencode.exe'
  $OpenCodeExe = @($local, $preview) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
}
if (!$OpenCodeExe -or !(Test-Path -LiteralPath $OpenCodeExe)) { throw 'Pass -OpenCodeExe with the Windows OpenCode 2.2.5 executable.' }
$OpenCodeExe = (Resolve-Path -LiteralPath $OpenCodeExe).Path
if ((& $OpenCodeExe --version) -notmatch '(^|\s)v?2\.2\.5$') { throw 'This host requires OpenCode 2.2.5.' }
Push-Location -LiteralPath $root
try {
  & (Join-Path $PSScriptRoot 'Prepare-SkillPacks.ps1') -SkillCache $SkillCache
  $env:CI = '1'
  if ((& pnpm --version).Trim() -ne '9.4.0') { throw 'Use the pinned pnpm 9.4.0.' }
  & pnpm install --frozen-lockfile --prefer-offline
  if ($LASTEXITCODE) { throw 'pnpm install failed.' }
  & pnpm --filter '@ai4s/desktop' build
  if ($LASTEXITCODE -or !(Test-Path 'apps/desktop/dist/index.html')) { throw 'Frontend build failed.' }
  $env:CARGO_TARGET_DIR = Join-Path $root 'target'
  & cargo.exe build --locked -p osd-cli
  if ($LASTEXITCODE) { throw 'Gateway build failed.' }
  $destination = Join-Path $root 'target/debug/opencode.exe'
  if ([IO.Path]::GetFullPath($OpenCodeExe) -ne [IO.Path]::GetFullPath($destination)) {
    Copy-Item -LiteralPath $OpenCodeExe -Destination $destination -Force
  }
  Write-Output (Join-Path $root 'target/debug/osd.exe')
} finally { Pop-Location }
