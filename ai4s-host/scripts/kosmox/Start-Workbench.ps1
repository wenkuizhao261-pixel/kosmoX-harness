[CmdletBinding()]
param(
  [ValidateRange(1,65535)][int] $Port = 46172,
  [Alias('Profile')][string] $ProfilePath = (Join-Path $env:LOCALAPPDATA 'KosmoX-AI4S'),
  [string] $Python = $env:KOSMOX_PYTHON,
  [switch] $NoBrowser
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$Python) {
  $Python = Join-Path $root 'runtime/kosmox/.venv-0.1.10/Scripts/python.exe'
  if (!(Test-Path -LiteralPath (Join-Path $root 'runtime/kosmox/.venv-0.1.10/.kosmox-ready'))) { & (Join-Path $PSScriptRoot 'Install-Core.ps1') }
}
if (!(Test-Path -LiteralPath $Python)) { throw 'Set KOSMOX_PYTHON or pass -Python with the Python that has kosmox-local-core installed.' }
$Python = (Resolve-Path -LiteralPath $Python).Path
& (Join-Path $PSScriptRoot 'Prepare-Resources.ps1')
$options = @('-B', (Join-Path $PSScriptRoot 'serve-workbench.py'), '--port', $Port, '--profile', $ProfilePath)
if ($NoBrowser) { $options += '--no-browser' }
& $Python @options
exit $LASTEXITCODE
