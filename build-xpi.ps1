$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$stage = Join-Path $env:TEMP "svb-xpi-build"
$xpi = Join-Path $root "firefox-volume-booster.xpi"

$include = @(
  "manifest.json",
  "background.js",
  "content.js",
  "page-boost.js",
  "page-hook.js",
  "lib",
  "popup",
  "icons",
  "capture"
)

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Path $stage | Out-Null

foreach ($item in $include) {
  $srcPath = Join-Path $root $item
  if (-not (Test-Path $srcPath)) {
    throw "Missing build input: $srcPath"
  }
  Copy-Item -Recurse -Force $srcPath (Join-Path $stage $item)
}

if (Test-Path $xpi) { Remove-Item -Force $xpi }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$zip = [System.IO.Compression.ZipFile]::Open($xpi, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  Get-ChildItem -Path $stage -Recurse -File | ForEach-Object {
    $relative = $_.FullName.Substring($stage.Length + 1).Replace("\", "/")
    $entry = $zip.CreateEntry($relative, [System.IO.Compression.CompressionLevel]::Optimal)
    $stream = $entry.Open()
    try {
      $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
      $stream.Write($bytes, 0, $bytes.Length)
    } finally {
      $stream.Close()
    }
    Write-Host $relative
  }
} finally {
  $zip.Dispose()
}

Remove-Item -Recurse -Force $stage
Write-Host "Built $xpi"
