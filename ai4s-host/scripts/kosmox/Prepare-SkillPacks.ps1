[CmdletBinding()]
param([string] $SkillCache)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$SkillCache) { $SkillCache = Join-Path $root '../../Shenyan-OpenScience-preview/runtime/skills/external' }
$ext = Join-Path $root 'runtime/skills/external'
[IO.Directory]::CreateDirectory($ext) | Out-Null
$sources = @{'anthropic-skills'='9d2f1ae187231d8199c64b5b762e1bdf2244733d';'agent-browser'='0.41.2'}
foreach ($name in $sources.Keys) {
  $pack = Join-Path $ext $name
  if (!(Test-Path -LiteralPath $pack)) {
    $cached = Join-Path $SkillCache $name
    if (!(Test-Path -LiteralPath $cached)) { throw "Missing pinned $name pack. Fetch the external resources or provide their directory using -SkillCache." }
    Copy-Item -Recurse -LiteralPath $cached -Destination $pack
  }
  $pinFile = if ($name -eq 'agent-browser') {'.version'} else {'.commit'}
  if ((Get-Content -Raw -LiteralPath (Join-Path $pack $pinFile)).Trim() -ne $sources[$name]) { throw "Unexpected $name resource version." }
}

# Older pinned browser bundles contain a host-written adapter inserted ahead of
# the official guide. Refresh its display name without changing the MCP id.
$guide = Join-Path $ext 'agent-browser/open-science-browser/SKILL.md'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$before = [IO.File]::ReadAllText($guide, $utf8)
$after = $before.Replace('Open Science Desktop', 'KosmoX').Replace('Shenyan Studio', 'KosmoX')
if ($before -cne $after) { [IO.File]::WriteAllText($guide, $after, $utf8) }
