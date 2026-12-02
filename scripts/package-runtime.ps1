[CmdletBinding()]
param(
  [ValidateSet("windows-x86_64")]
  [string]$Runtime = "windows-x86_64",
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$cargoToml = Get-Content -LiteralPath (Join-Path $root "Cargo.toml") -Raw
if ([string]::IsNullOrWhiteSpace($Version)) {
  $match = [regex]::Match($cargoToml, '(?m)^version\s*=\s*"([^"]+)"')
  if (-not $match.Success) {
    throw "无法从 Cargo.toml 读取版本号。"
  }
  $Version = $match.Groups[1].Value
}
$Version = $Version -replace '^v', ''
$tag = "v$Version"
$target = "x86_64-pc-windows-msvc"

Push-Location $root
try {
  cargo build --release --locked --bin fux-runtime --target $target
  if ($LASTEXITCODE -ne 0) {
    throw "cargo build 失败。"
  }
} finally {
  Pop-Location
}

$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Path $dist -Force | Out-Null
$stage = Join-Path $dist (".stage-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
  $binary = Join-Path $root "target\$target\release\fux-runtime.exe"
  Copy-Item -LiteralPath $binary -Destination (Join-Path $stage "fux-runtime.exe")
  Copy-Item -LiteralPath (Join-Path $root "docs\RUNTIME.md") -Destination (Join-Path $stage "README.md")

  $archiveName = "fux-runtime-$tag-$Runtime.zip"
  $archive = Join-Path $dist $archiveName
  Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $archive -Force
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
  Write-Host "已生成：$archive"
  Write-Host "SHA256：$hash"
} finally {
  Remove-Item -LiteralPath $stage -Recurse -Force
}
