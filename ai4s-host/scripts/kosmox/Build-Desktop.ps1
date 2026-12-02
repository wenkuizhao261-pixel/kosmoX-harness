[CmdletBinding()]
param(
  [string] $TargetDir,
  [string] $SidecarCache,
  [string] $SkillCache,
  [string] $RustBin,
  [string] $CargoCache,
  [switch] $FusionPreview,
  [switch] $CanvasDesktop,
  [switch] $ProjectCanvas,
  [switch] $WorkspaceContinuity,
  [switch] $ProjectMap,
  [switch] $ReuseFrontend,
  [switch] $Offline
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$previous = Join-Path $root '../../Shenyan-OpenScience-preview'
if (!$SidecarCache) { $SidecarCache = Join-Path $previous 'apps/desktop/src-tauri/binaries' }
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
  if (!$vs) { throw 'Open the Visual Studio x64 developer shell or install its C++ Build Tools.' }
  & (Join-Path $vs 'Common7/Tools/Launch-VsDevShell.ps1') -Arch amd64 -HostArch amd64 -SkipAutomaticLocation
}
function Copy-Binary([string]$SourceFile, [string]$DestinationFile) {
  if ((Test-Path -LiteralPath $DestinationFile) -and
      (Get-FileHash -Algorithm SHA256 -LiteralPath $DestinationFile).Hash -eq
      (Get-FileHash -Algorithm SHA256 -LiteralPath $SourceFile).Hash) { return }
  Copy-Item -LiteralPath $SourceFile -Destination $DestinationFile -Force
}
Push-Location -LiteralPath $root
try {
  if ((@($CanvasDesktop,$ProjectCanvas,$WorkspaceContinuity,$ProjectMap,$FusionPreview) | Where-Object { $_ }).Count -gt 1) { throw 'Choose one desktop edition.' }
  if (!$TargetDir -and $ProjectMap) { $TargetDir = Join-Path $root 'target/kosmox-project-map' }
  if (!$TargetDir -and $WorkspaceContinuity) { $TargetDir = Join-Path $root 'target/kosmox-workspace-continuity' }
  if (!$TargetDir -and $ProjectCanvas) { $TargetDir = Join-Path $root 'target/kosmox-project-canvas' }
  if (!$TargetDir -and $CanvasDesktop) { $TargetDir = Join-Path $root 'target/kosmox-structured-desktop' }
  if (!$TargetDir -and $FusionPreview) { $TargetDir = Join-Path $root 'target/kosmox-fusion-v1' }
  if (!$TargetDir) { $TargetDir = Join-Path $root 'target/kosmox-steps-v1' }
  $env:CARGO_TARGET_DIR = [IO.Path]::GetFullPath($TargetDir)
  # Share Cargo intermediates with the gateway build while staging a separate desktop.
  $env:CARGO_BUILD_BUILD_DIR = Join-Path $root 'target'
  $cargoFlags = @('--locked')
  if ($Offline) { $cargoFlags += '--offline' }
  if (!$ReuseFrontend) {
    $env:CI = '1'
    if ((& pnpm --version).Trim() -ne '9.4.0') { throw 'Use pnpm 9.4.0.' }
    & pnpm install --frozen-lockfile --prefer-offline
    if ($LASTEXITCODE) { throw 'Locked dependency installation failed.' }
    & pnpm --filter '@ai4s/desktop' build
    if ($LASTEXITCODE) { throw 'Frontend build failed.' }
  }
  if (!(Test-Path 'apps/desktop/dist/index.html')) { throw 'Build the frontend first.' }
  & node (Join-Path $PSScriptRoot 'canvas-bundle.mjs') --verify-dist (Join-Path $root 'apps/desktop/dist')
  if ($LASTEXITCODE) { throw 'Build the current Work canvas before packaging.' }
  $target = Join-Path $env:CARGO_TARGET_DIR 'debug'
  $binaries = Join-Path $root 'apps/desktop/src-tauri/binaries'
  [IO.Directory]::CreateDirectory($binaries) | Out-Null
  $pins = @{'opencode'='2.2.5'; 'uv'='0.11.26'; 'agent-browser'='0.41.2'}
  foreach ($name in $pins.Keys) {
    $file = "$name-x86_64-pc-windows-msvc.exe"
    $staged = Join-Path $binaries $file
    if (!(Test-Path -LiteralPath $staged)) { Copy-Binary (Join-Path $SidecarCache $file) $staged }
    $reported = (& $staged --version) -join ' '
    if ($LASTEXITCODE -or $reported -notmatch ('(?<![\d.])'+[regex]::Escape($pins[$name])+'(?![\d.])')) {
      throw "Incorrect $name executable. Expected $($pins[$name])."
    }
  }
  & (Join-Path $PSScriptRoot 'Prepare-SkillPacks.ps1') -SkillCache $SkillCache
  & node scripts/build-acp-server.mjs
  if ($LASTEXITCODE) { throw 'ACP resource staging failed.' }
  & node scripts/dev/build-computer-use.mjs
  if ($LASTEXITCODE) { throw 'Computer-use resource staging failed.' }
  & cargo.exe build @cargoFlags -p osd-cli
  if ($LASTEXITCODE) { throw 'The CLI sidecar did not build.' }
  Copy-Binary (Join-Path $target 'osd.exe') (Join-Path $binaries 'osd-x86_64-pc-windows-msvc.exe')
  $desktopConfig = if ($ProjectMap) { 'tauri.project-map.windows.json' } elseif ($WorkspaceContinuity) { 'tauri.workspace-continuity.windows.json' } elseif ($ProjectCanvas) { 'tauri.project-canvas.windows.json' } elseif ($CanvasDesktop) { 'tauri.canvas-desktop.windows.json' } elseif ($FusionPreview) { 'tauri.fusion-preview.windows.json' } else { 'tauri.desktop.windows.json' }
  $env:TAURI_CONFIG = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot $desktopConfig)
  & cargo.exe build @cargoFlags -p ai4s-workbench --features tauri/custom-protocol
  if ($LASTEXITCODE) { throw 'Tauri desktop build failed.' }
  foreach ($name in $pins.Keys) { Copy-Binary (Join-Path $binaries "$name-x86_64-pc-windows-msvc.exe") (Join-Path $target "$name.exe") }
  & (Join-Path $PSScriptRoot 'Prepare-Resources.ps1') -Destination (Join-Path $target 'resources')
  foreach ($directory in Get-ChildItem -Directory -LiteralPath (Join-Path $target 'resources')) {
    # Ignore legacy sample mounts when reusing an older build directory.
    if ($directory.Name -eq 'examples') { continue }
    $dest = Join-Path $target $directory.Name
    if (!(Test-Path -LiteralPath $dest)) { New-Item -ItemType Junction -Path $dest -Target $directory.FullName | Out-Null }
  }
  if (!(Test-Path -LiteralPath 'runtime/kosmox/.venv-0.1.8/.kosmox-ready')) { & (Join-Path $PSScriptRoot 'Install-Core.ps1') }
  Write-Output (Join-Path $target 'ai4s-workbench.exe')
} finally { Pop-Location }
