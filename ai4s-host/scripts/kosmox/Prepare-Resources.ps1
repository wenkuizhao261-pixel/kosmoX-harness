# Match the folder names that osd-core requests. Junctions keep a checkout's
# current plugin and harness visible without copying a stale version over them.
param([string] $Destination)
$ErrorActionPreference = 'Stop'
$checkout = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$Destination) { $Destination = Join-Path $checkout 'target/debug/resources' }
$mounts = @{
  'osd-plugin'='runtime/osd-plugin'; 'computer'='runtime/computer'; 'harness'='runtime/harness'
  'skills-kosmox'='runtime/skills/kosmox'; 'profile/agent'='runtime/opencode-profile/agent'
  'profile/command'='runtime/opencode-profile/command'; 'acp-server'='runtime/acp-server'
  'skills-office'='runtime/skills/external/anthropic-skills'; 'skills-agent-browser'='runtime/skills/external/agent-browser'
}
$optional = @{
  'computer-use'='apps/desktop/src-tauri/computer-use'
}
foreach ($key in $optional.Keys) {
  if (Test-Path -LiteralPath (Join-Path $checkout $optional[$key])) { $mounts[$key] = $optional[$key] }
}
foreach ($mount in $mounts.GetEnumerator()) {
  $src = (Resolve-Path -LiteralPath (Join-Path $checkout $mount.Value)).Path
  $dst = Join-Path $destination $mount.Key
  if (Test-Path -LiteralPath $dst) {
    $existing = Get-Item -LiteralPath $dst
    if ($existing.LinkType -ne 'Junction' -or [IO.Path]::GetFullPath([string]$existing.Target) -ne $src) {
      throw "Unexpected resource entry: $dst"
    }
  } else {
    [IO.Directory]::CreateDirectory((Split-Path -Parent $dst)) | Out-Null
    New-Item -ItemType Junction -Path $dst -Target $src | Out-Null
  }
}
