[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$packageDir = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../runtime/kosmox')).Path
$version = '0.1.8'
$wheel = Join-Path $packageDir "kosmox_local_core-$version-py3-none-any.whl"
$expected = '8e93f550cacf50be03be332fde9a7a31e9c2d7c58db47d63cbe9d979ad693ce9'
if ((Get-FileHash -LiteralPath $wheel -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) {
    throw 'The bundled research core does not match its pinned digest.'
}
$environment = Join-Path $packageDir ".venv-$version"
$python = Join-Path $environment 'Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) {
    & uv venv --python 3.12 $environment
    if ($LASTEXITCODE) { throw 'Could not create the Python 3.12 research environment.' }
}
& uv pip install --python $python --reinstall-package kosmox-local-core $wheel
if ($LASTEXITCODE) { throw 'Could not install the pinned KosmoX research core.' }
& $python -I -c "import importlib.metadata as m, kosmox.service, numpy; assert m.version('kosmox-local-core') == '$version' and numpy.__version__ == '2.2.6'"
if ($LASTEXITCODE) { throw 'The research core failed its import check.' }
[System.IO.File]::WriteAllText((Join-Path $environment '.kosmox-ready'), $expected)
Write-Output $python
