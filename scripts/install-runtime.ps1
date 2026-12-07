[CmdletBinding()]
param(
  [string]$Version = "latest",
  [string]$Repository = "wosledon/fux",
  [string]$BaseUrl = "",
  [string]$ControlUrl = "",
  [string]$NodeName = "fux-node",
  [string]$InstallDir = "",
  [switch]$Join,
  [switch]$NoPath,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($InstallDir)) {
  $InstallDir = Join-Path $env:LOCALAPPDATA "Programs\fux-runtime"
}

$headers = @{ "User-Agent" = "fux-runtime-installer" }
$archiveMode = $false
if (-not [string]::IsNullOrWhiteSpace($BaseUrl)) {
  $BaseUrl = $BaseUrl.TrimEnd('/')
  $assetName = "windows-x86_64/fux-runtime.exe"
  $assetUrl = "$BaseUrl/$assetName"
  $checksumUrl = "$BaseUrl/SHA256SUMS"
} else {
  $archiveMode = $true
  $api = "https://api.github.com/repos/$Repository/releases"
  if ($Version -eq "latest") {
    $release = Invoke-RestMethod -Uri "$api/latest" -Headers $headers
  } else {
    $tag = if ($Version.StartsWith("v")) { $Version } else { "v$Version" }
    $release = Invoke-RestMethod -Uri "$api/tags/$tag" -Headers $headers
  }

  $asset = @($release.assets | Where-Object {
    $_.name -match '^fux-runtime-.*-windows-x86_64\.zip$'
  } | Select-Object -First 1)
  if (-not $asset) {
    throw "当前 Release 没有 Windows x86_64 的 fux-runtime 安装包。"
  }
  $checksumAsset = $release.assets | Where-Object { $_.name -eq "SHA256SUMS" } | Select-Object -First 1
  if (-not $checksumAsset) {
    throw "当前 Release 缺少 SHA256SUMS，拒绝安装未校验的二进制。"
  }
  $assetName = $asset.name
  $assetUrl = $asset.browser_download_url
  $checksumUrl = $checksumAsset.browser_download_url
}

if ($DryRun) {
  Write-Host "下载地址：$assetUrl"
  Write-Host "安装目录：$InstallDir"
  return
}

$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("fux-runtime-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempRoot | Out-Null
try {
  $downloadPath = if ($archiveMode) { Join-Path $tempRoot $assetName } else { Join-Path $tempRoot "fux-runtime.exe" }
  $checksumPath = Join-Path $tempRoot "SHA256SUMS"
  Invoke-WebRequest -UseBasicParsing -Uri $assetUrl -Headers $headers -OutFile $downloadPath
  Invoke-WebRequest -UseBasicParsing -Uri $checksumUrl -Headers $headers -OutFile $checksumPath

  $checksumLine = Select-String -LiteralPath $checksumPath -Pattern ([regex]::Escape($assetName)) |
    Select-Object -First 1
  if (-not $checksumLine) {
    throw "SHA256SUMS 中找不到 $assetName。"
  }
  $expected = ($checksumLine.Line -split '\s+')[0].ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $downloadPath).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    throw "SHA256 校验失败，安装已中止。"
  }

  if ($archiveMode) {
    $extractDir = Join-Path $tempRoot "extracted"
    Expand-Archive -LiteralPath $downloadPath -DestinationPath $extractDir
    $source = Join-Path $extractDir "fux-runtime.exe"
  } else {
    $source = $downloadPath
  }
  if (-not (Test-Path -LiteralPath $source)) {
    throw "安装包中缺少 fux-runtime.exe。"
  }
  & $source --version
  if ($LASTEXITCODE -ne 0) {
    throw "fux-runtime 无法运行。"
  }

  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  $destination = Join-Path $InstallDir "fux-runtime.exe"
  Copy-Item -LiteralPath $source -Destination $destination -Force

  if (-not $NoPath) {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $entries = @($userPath -split ';' | Where-Object { $_ })
    if ($entries -notcontains $InstallDir) {
      [Environment]::SetEnvironmentVariable("Path", (($entries + $InstallDir) -join ';'), "User")
    }
    $env:Path = "$InstallDir;$env:Path"
  }

  Write-Host "安装完成：$destination"
  if ($Join) {
    if ([string]::IsNullOrWhiteSpace($ControlUrl)) {
      $ControlUrl = $BaseUrl -replace '/runtime/?$', ''
    }
    if ([string]::IsNullOrWhiteSpace($ControlUrl)) {
      throw "自动授权需要 -BaseUrl 或 -ControlUrl。"
    }
    Write-Host "正在打开浏览器授权页…"
    & $destination join --base-url $ControlUrl --name $NodeName
    return
  }
  Write-Host "下一步：fux-runtime join --base-url http://<控制面Web地址>（配对后默认后台运行）"
} finally {
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force
  }
}
