[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ModelFile,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$Python,
    [string]$BundleDirectory,
    [string]$Codex,
    [string]$Goal = 'Test whether axial translation symmetry accounts for the neutral direction at q=0 on the supplied nine-mode Maxwell-Kerr stripe. State the limits of the conclusion.',
    [ValidateRange(1,10000)][int]$MaxDispatches = 14,
    [ValidateRange(1,10000)][int]$ParallelLimit = 3
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$Python) { $Python = Join-Path $repo 'runtime/kosmox/.venv-0.1.10/Scripts/python.exe' }
if (!$BundleDirectory) { $BundleDirectory = Join-Path $repo 'runtime/acp-server' }
if (!$Codex) { $Codex = (Get-Command codex -CommandType Application).Source }
$pythonExe = (Resolve-Path -LiteralPath $Python).Path
$bridge = (Resolve-Path -LiteralPath (Join-Path $BundleDirectory 'codex-acp-2.12.1.mjs')).Path
$driver = (Resolve-Path -LiteralPath (Join-Path $BundleDirectory 'coordination-driver.mjs')).Path
$worker = (Resolve-Path -LiteralPath (Join-Path $BundleDirectory 'routing-review-host.mjs')).Path
$model = (Resolve-Path -LiteralPath $ModelFile).Path
$output = [IO.Path]::GetFullPath($OutputDirectory)
$records = Join-Path $output 'project'
$state = Join-Path $output 'private'
[void][IO.Directory]::CreateDirectory($records)
[void][IO.Directory]::CreateDirectory($state)
$keys = @('floquet.goldstone.symmetry', 'floquet.goldstone.q0')
$targets = @($keys | ForEach-Object { @{runtime='cli-codex'; adapter_id='codex-acp'; account_id='default'; responsibility='executor'; capability=$_} })
$config = Join-Path $output 'host-config.json'
$settings = @{python=$pythonExe; bridge=$bridge; worker=$worker; codex=$Codex; records=$records;
    state=$state; plan_id='hypothesis'; goal=$Goal; targets=$targets; max_parallel=$ParallelLimit;
    max_attempts=$MaxDispatches; materials=@($model)}
if (!(Test-Path -LiteralPath $config)) {
    $stream = [IO.File]::Open($config, [IO.FileMode]::CreateNew)
    try {
        $data = [Text.UTF8Encoding]::new($false).GetBytes(($settings | ConvertTo-Json -Depth 8))
        $stream.Write($data, 0, $data.Length)
    } finally { $stream.Dispose() }
} else {
    $saved = Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($saved.goal -ne $Goal -or $saved.max_attempts -ne $MaxDispatches -or $saved.max_parallel -ne $ParallelLimit -or
        [IO.Path]::GetFullPath([string]$saved.materials[0]) -ne $model) {
        throw 'Existing trial has a different goal, input, or budget. Select a new output directory.'
    }
}
& node $driver $config
exit $LASTEXITCODE
