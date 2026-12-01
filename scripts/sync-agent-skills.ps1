$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo '.agents\skills'
$roots = @(
  (Join-Path $HOME '.workbuddy\skills'),
  (Join-Path $HOME '.zcode\skills')
)

foreach ($root in $roots) {
  if (-not (Test-Path -LiteralPath $root)) {
    New-Item -ItemType Directory -Path $root -Force | Out-Null
  }
}

Get-ChildItem -LiteralPath $source -Directory | ForEach-Object {
  $skill = $_
  foreach ($root in $roots) {
    $target = Join-Path $root $skill.Name
    if (Get-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue) { continue }
    try {
      New-Item -ItemType Junction -Path $target -Target $skill.FullName -ErrorAction Stop | Out-Null
    } catch {
      Copy-Item -LiteralPath $skill.FullName -Destination $target -Recurse -Force
    }
  }
}
